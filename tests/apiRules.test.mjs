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

test("anonymous clients are refused on every data collection, signed-in clients still work", async (t) => {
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
  const authHeaders = await loginSuperuser(baseUrl);

  // 1. Every data collection answers an anonymous list with no records at all.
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

  // 2. The same lists return the seeded data once signed in.
  const unitsRes = await fetch(`${baseUrl}/api/collections/units/records?perPage=100`, {
    headers: authHeaders,
  });
  assert.equal(unitsRes.status, 200);
  const unitsJson = await unitsRes.json();
  assert.equal(unitsJson.totalItems, 39, "Signed-in client should still see the 39 seeded units");

  for (const collection of DATA_COLLECTIONS) {
    const res = await fetch(`${baseUrl}/api/collections/${collection}/records?perPage=1`, {
      headers: authHeaders,
    });
    assert.equal(res.status, 200, `Signed-in list on ${collection} should succeed`);
  }

  // 3. Anonymous single-record access is refused, and the record stays intact.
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
    headers: authHeaders,
  });
  assert.equal(afterAttempts.status, 200, "The record must survive anonymous update/delete attempts");
  const afterAttemptsJson = await afterAttempts.json();
  assert.notEqual(
    afterAttemptsJson.notes,
    "anonymous edit",
    "Anonymous update must not change the record"
  );

  // 4. Anonymous create is rejected and leaves nothing behind.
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
    { headers: authHeaders }
  );
  assert.equal(probe.status, 200);
  const probeJson = await probe.json();
  assert.equal(probeJson.totalItems, 0, "Anonymous create must not create a record");

  // 5. Signed-in create/update/delete round trip still works.
  const created = await fetch(`${baseUrl}/api/collections/units/records`, {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "وحدة اختبار الصلاحيات", is_active: true }),
  });
  assert.equal(created.status, 200, "Signed-in create should succeed");
  const createdJson = await created.json();

  const updated = await fetch(`${baseUrl}/api/collections/units/records/${createdJson.id}`, {
    method: "PATCH",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ notes: "تم التعديل" }),
  });
  assert.equal(updated.status, 200, "Signed-in update should succeed");

  const deleted = await fetch(`${baseUrl}/api/collections/units/records/${createdJson.id}`, {
    method: "DELETE",
    headers: authHeaders,
  });
  assert.equal(deleted.status, 204, "Signed-in delete should succeed");

  // 6. The stored rules are exactly the authenticated-only rule.
  for (const collection of DATA_COLLECTIONS) {
    const rules = await fetchRules(baseUrl, authHeaders, collection);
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

  // 7. The internal idempotency collection stays superuser-only.
  const internalAnon = await fetch(`${baseUrl}/api/collections/${INTERNAL_COLLECTION}/records`);
  assert.equal(internalAnon.status, 403, "Internal collection must refuse anonymous reads");
  const internalRules = await fetchRules(baseUrl, authHeaders, INTERNAL_COLLECTION);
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
