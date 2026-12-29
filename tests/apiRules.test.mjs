import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachLogTail, loginSuperuser, waitForHealth } from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PB_BIN = path.join(ROOT, "backend", "pocketbase");
const MIGRATIONS_DIR = path.join(ROOT, "backend", "pb_migrations");
const HOOKS_DIR = path.join(ROOT, "backend", "pb_hooks");

const AUTHENTICATED_RULE = '@request.auth.id != ""';
const APP_USER_EMAIL = "app-user@local.test";
const APP_USER_PASSWORD = "Passw0rd!234";

/** Collections the app reads and writes, and the rules each one must carry. */
const DATA_COLLECTIONS = [
  "units",
  "itemsSets",
  "items",
  "itemFamilies",
  "itemUnitsRelations",
  "accountsSets",
  "accounts",
  "reorderLevels",
  "dailyTransactions",
  "operationTypes",
  "productionLines",
  "productionDetails",
  "systemSettings",
];

/** `systemSettings` deliberately keeps its superuser-only delete rule. */
const DELETE_RULE_EXEMPT = new Set(["systemSettings"]);

/** Internal bookkeeping collection: superuser only, every action. */
const INTERNAL_COLLECTION = "productionBatchRequests";

function startServer({ port, dataDir, migrationsDir = MIGRATIONS_DIR }) {
  const child = spawn(
    PB_BIN,
    [
      "serve",
      `--http=127.0.0.1:${port}`,
      `--dir=${dataDir}`,
      `--migrationsDir=${migrationsDir}`,
      `--hooksDir=${HOOKS_DIR}`,
      `--publicDir=${path.join(ROOT, "frontend")}`,
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DISPLAY: "",
        WAYLAND_DISPLAY: "",
        DBUS_SESSION_BUS_ADDRESS: "",
        BROWSER: "true",
      },
    }
  );
  return { child, readLog: attachLogTail(child) };
}

function seedSuperuser({ dataDir, migrationsDir = MIGRATIONS_DIR }) {
  const result = spawnSync(
    PB_BIN,
    [
      "superuser",
      "upsert",
      "test@local.test",
      "1234567890",
      `--dir=${dataDir}`,
      `--migrationsDir=${migrationsDir}`,
      `--hooksDir=${HOOKS_DIR}`,
    ],
    { stdio: "ignore" }
  );
  assert.equal(result.status, 0, "Superuser upsert should succeed");
}

async function stopServer(child) {
  // A server that died during startup has already emitted `exit`, so waiting
  // for that event again would hang the teardown.
  if (child.exitCode !== null || child.signalCode !== null) return;
  const stopped = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await stopped;
}

/** The action rules PocketBase reports for one collection. */
async function fetchRules(baseUrl, authHeaders, collection) {
  const res = await fetch(`${baseUrl}/api/collections/${collection}`, {
    headers: authHeaders,
  });
  assert.equal(res.status, 200, `Collection ${collection} should be readable by a superuser`);
  const json = await res.json();
  return {
    listRule: json.listRule,
    viewRule: json.viewRule,
    createRule: json.createRule,
    updateRule: json.updateRule,
    deleteRule: json.deleteRule,
  };
}

/**
 * Create an ordinary app user (the way an admin would) and sign in as it.
 * Superuser requests skip API rules, so only a normal user token proves that
 * the rule expression lets the app through.
 */
async function createAppUserAndLogin(baseUrl, adminHeaders, email = APP_USER_EMAIL) {
  const created = await fetch(`${baseUrl}/api/collections/users/records`, {
    method: "POST",
    headers: { ...adminHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: APP_USER_PASSWORD,
      passwordConfirm: APP_USER_PASSWORD,
      verified: true,
    }),
  });
  assert.equal(created.status, 200, "A superuser should be able to create an app user");

  const login = await fetch(`${baseUrl}/api/collections/users/auth-with-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: email, password: APP_USER_PASSWORD }),
  });
  assert.equal(login.status, 200, "The app user should be able to sign in");
  const json = await login.json();
  assert.ok(json.token, "Sign-in should return a token");
  return { Authorization: json.token };
}

test("anonymous clients are refused everywhere the app writes, a normal user is not", async (t) => {
  const port = 18106;
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mes-rules-fresh-"));

  seedSuperuser({ dataDir });
  const { child, readLog } = startServer({ port, dataDir });
  t.after(async () => {
    await stopServer(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await waitForHealth(baseUrl, 15000, readLog);
  const adminHeaders = await loginSuperuser(baseUrl);
  const userHeaders = await createAppUserAndLogin(baseUrl, adminHeaders);

  // 1. Anonymous sign-up is closed: it would otherwise mint a token that
  //    satisfies every `@request.auth.id != ""` rule.
  const signup = await fetch(`${baseUrl}/api/collections/users/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "intruder@local.test",
      password: APP_USER_PASSWORD,
      passwordConfirm: APP_USER_PASSWORD,
    }),
  });
  assert.ok(
    signup.status >= 400 && signup.status < 500,
    `Anonymous sign-up should be refused, got ${signup.status}`
  );

  const intruderLogin = await fetch(`${baseUrl}/api/collections/users/auth-with-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: "intruder@local.test", password: APP_USER_PASSWORD }),
  });
  assert.equal(intruderLogin.status, 400, "A self-registered account must not exist");

  // 2. Every data collection answers an anonymous list with no records at all.
  for (const collection of DATA_COLLECTIONS) {
    const res = await fetch(`${baseUrl}/api/collections/${collection}/records?perPage=5`);
    assert.ok(
      res.status === 403 || res.status === 200,
      `Anonymous list on ${collection} returned unexpected status ${res.status}`
    );
    if (res.status === 200) {
      const json = await res.json();
      assert.equal(json.totalItems, 0, `Anonymous list on ${collection} must not expose records`);
      assert.deepEqual(json.items, [], `Anonymous list on ${collection} must return no items`);
    }
  }

  // 3. The same lists return the seeded data for a signed-in app user.
  const unitsRes = await fetch(`${baseUrl}/api/collections/units/records?perPage=100`, {
    headers: userHeaders,
  });
  assert.equal(unitsRes.status, 200);
  const unitsJson = await unitsRes.json();
  assert.equal(unitsJson.totalItems, 39, "Signed-in client should still see the 39 seeded units");

  for (const collection of DATA_COLLECTIONS) {
    const res = await fetch(`${baseUrl}/api/collections/${collection}/records?perPage=1`, {
      headers: userHeaders,
    });
    assert.equal(res.status, 200, `Signed-in list on ${collection} should succeed`);
  }

  // 4. Anonymous single-record access is refused, and the record stays intact.
  const seededUnit = unitsJson.items[0];
  const viewRes = await fetch(`${baseUrl}/api/collections/units/records/${seededUnit.id}`);
  assert.equal(viewRes.status, 404, "Anonymous view must not find the record");

  const updateRes = await fetch(`${baseUrl}/api/collections/units/records/${seededUnit.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes: "anonymous edit" }),
  });
  assert.equal(updateRes.status, 404, "Anonymous update must not find the record");

  const deleteRes = await fetch(`${baseUrl}/api/collections/units/records/${seededUnit.id}`, {
    method: "DELETE",
  });
  assert.equal(deleteRes.status, 404, "Anonymous delete must not find the record");

  const afterAttempts = await fetch(`${baseUrl}/api/collections/units/records/${seededUnit.id}`, {
    headers: userHeaders,
  });
  assert.equal(afterAttempts.status, 200, "The record must survive anonymous update/delete attempts");
  const afterAttemptsJson = await afterAttempts.json();
  assert.notEqual(
    afterAttemptsJson.notes,
    "anonymous edit",
    "Anonymous update must not change the record"
  );

  // 5. Anonymous create is rejected and leaves nothing behind.
  const createRes = await fetch(`${baseUrl}/api/collections/units/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "وحدة مجهولة", is_active: true }),
  });
  assert.ok(
    createRes.status >= 400 && createRes.status < 500,
    `Anonymous create should be a 4xx rejection, got ${createRes.status}`
  );

  const probe = await fetch(
    `${baseUrl}/api/collections/units/records?filter=${encodeURIComponent('name="وحدة مجهولة"')}`,
    { headers: userHeaders }
  );
  assert.equal(probe.status, 200);
  const probeJson = await probe.json();
  assert.equal(probeJson.totalItems, 0, "Anonymous create must not create a record");

  // 6. The custom batch route writes through the app context, bypassing
  //    collection rules, so it must refuse anonymous callers itself.
  const anonBatch = await fetch(`${baseUrl}/api/production-batches`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lines: [] }),
  });
  assert.equal(anonBatch.status, 401, "Anonymous production batch must be rejected");

  // 7. Signed-in create/update/delete round trip still works.
  const created = await fetch(`${baseUrl}/api/collections/units/records`, {
    method: "POST",
    headers: { ...userHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "وحدة اختبار الصلاحيات", is_active: true }),
  });
  assert.equal(created.status, 200, "Signed-in create should succeed");
  const createdJson = await created.json();

  const updated = await fetch(`${baseUrl}/api/collections/units/records/${createdJson.id}`, {
    method: "PATCH",
    headers: { ...userHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ notes: "تم التعديل" }),
  });
  assert.equal(updated.status, 200, "Signed-in update should succeed");

  const deleted = await fetch(`${baseUrl}/api/collections/units/records/${createdJson.id}`, {
    method: "DELETE",
    headers: userHeaders,
  });
  assert.equal(deleted.status, 204, "Signed-in delete should succeed");

  // 8. The stored rules are exactly the authenticated-only rule.
  for (const collection of DATA_COLLECTIONS) {
    const rules = await fetchRules(baseUrl, adminHeaders, collection);
    for (const action of ["listRule", "viewRule", "createRule", "updateRule"]) {
      assert.equal(
        rules[action],
        AUTHENTICATED_RULE,
        `${collection}.${action} should require an authenticated request`
      );
    }
    if (DELETE_RULE_EXEMPT.has(collection)) {
      assert.equal(rules.deleteRule, null, `${collection}.deleteRule should stay superuser-only`);
    } else {
      assert.equal(
        rules.deleteRule,
        AUTHENTICATED_RULE,
        `${collection}.deleteRule should require an authenticated request`
      );
    }
  }

  // 9. Sign-up stays closed and the internal collection stays superuser-only.
  const usersRules = await fetchRules(baseUrl, adminHeaders, "users");
  assert.equal(usersRules.createRule, null, "users.createRule should refuse anonymous sign-ups");

  const internalAnon = await fetch(`${baseUrl}/api/collections/${INTERNAL_COLLECTION}/records`);
  assert.equal(internalAnon.status, 403, "Internal collection must refuse anonymous reads");
  const internalRules = await fetchRules(baseUrl, adminHeaders, INTERNAL_COLLECTION);
  for (const action of ["listRule", "viewRule", "createRule", "updateRule", "deleteRule"]) {
    assert.equal(
      internalRules[action],
      null,
      `${INTERNAL_COLLECTION}.${action} should stay superuser-only`
    );
  }
});

test("the lock migration also upgrades an existing, already-migrated database", async (t) => {
  const oldPort = 18107;
  const newPort = 18108;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mes-rules-existing-"));
  const oldMigrationsDir = fs.mkdtempSync(path.join(os.tmpdir(), "mes-rules-old-migrations-"));

  // Rebuild the pre-lock state: every migration except the lock itself.
  const lockFile = "1796279500_lock_collection_api_rules.js";
  let copied = 0;
  for (const entry of fs.readdirSync(MIGRATIONS_DIR)) {
    if (!entry.endsWith(".js") || entry === lockFile) continue;
    fs.copyFileSync(path.join(MIGRATIONS_DIR, entry), path.join(oldMigrationsDir, entry));
    copied += 1;
  }
  assert.ok(copied > 0, "Expected the pre-lock migrations to be copied");
  assert.equal(
    fs.existsSync(path.join(oldMigrationsDir, lockFile)),
    false,
    "The pre-lock migration set must not contain the lock migration"
  );

  let current = null;
  t.after(async () => {
    if (current) await stopServer(current.child);
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(oldMigrationsDir, { recursive: true, force: true });
  });

  // Phase 1: an existing database whose rules are still wide open.
  seedSuperuser({ dataDir, migrationsDir: oldMigrationsDir });
  const oldBaseUrl = `http://127.0.0.1:${oldPort}`;
  current = startServer({ port: oldPort, dataDir, migrationsDir: oldMigrationsDir });
  await waitForHealth(oldBaseUrl, 15000, current.readLog);
  const oldAuth = await loginSuperuser(oldBaseUrl);

  const openRules = await fetchRules(oldBaseUrl, oldAuth, "units");
  assert.equal(openRules.listRule, "", "Pre-lock database should still carry open rules");
  const openUsers = await fetchRules(oldBaseUrl, oldAuth, "users");
  assert.equal(openUsers.createRule, "", "Pre-lock database still allows anonymous sign-up");

  const openAnonList = await fetch(`${oldBaseUrl}/api/collections/units/records?perPage=100`);
  assert.equal(openAnonList.status, 200);
  const openAnonJson = await openAnonList.json();
  assert.equal(
    openAnonJson.totalItems,
    39,
    "Pre-lock database leaks every record to an anonymous client"
  );

  await stopServer(current.child);
  current = null;

  // Phase 2: restart the same database against the full migration set.
  const newBaseUrl = `http://127.0.0.1:${newPort}`;
  current = startServer({ port: newPort, dataDir });
  await waitForHealth(newBaseUrl, 15000, current.readLog);
  const newAuth = await loginSuperuser(newBaseUrl);

  const lockedRules = await fetchRules(newBaseUrl, newAuth, "units");
  assert.equal(
    lockedRules.listRule,
    AUTHENTICATED_RULE,
    "Existing database should be locked after the upgrade"
  );
  assert.equal(lockedRules.deleteRule, AUTHENTICATED_RULE);

  const lockedUsers = await fetchRules(newBaseUrl, newAuth, "users");
  assert.equal(lockedUsers.createRule, null, "Existing database should stop accepting sign-ups");

  const lockedAnonList = await fetch(`${newBaseUrl}/api/collections/units/records?perPage=100`);
  assert.ok(lockedAnonList.status === 403 || lockedAnonList.status === 200);
  if (lockedAnonList.status === 200) {
    const lockedAnonJson = await lockedAnonList.json();
    assert.equal(lockedAnonJson.totalItems, 0, "Upgraded database must stop leaking records");
  }

  const keptData = await fetch(`${newBaseUrl}/api/collections/units/records?perPage=100`, {
    headers: newAuth,
  });
  assert.equal(keptData.status, 200);
  const keptJson = await keptData.json();
  assert.equal(keptJson.totalItems, 39, "Existing data must survive the upgrade");

  for (const collection of DATA_COLLECTIONS) {
    const rules = await fetchRules(newBaseUrl, newAuth, collection);
    assert.equal(
      rules.listRule,
      AUTHENTICATED_RULE,
      `${collection} should be locked on the upgraded database too`
    );
  }
});
