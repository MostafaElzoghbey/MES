import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18099;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_accounts_test");
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const SETS_URL = `${BASE_URL}/api/collections/accountsSets/records`;

async function waitForHealth(timeoutMs = 10000, readLog = () => "") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch (_) {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const tail = String(readLog() || "").trim().slice(-2048);
  throw new Error(
    "PocketBase test server did not become healthy in time." +
      (tail ? `\n--- pocketbase output (tail) ---\n${tail}` : "")
  );
}

test("PocketBase accounts API, hooks, migrations, and static frontend", async (t) => {
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });

  const pbBin = path.join(ROOT, "backend", "pocketbase");
  const commonFlags = [
    `--dir=${TEST_DATA_DIR}`,
    `--migrationsDir=${path.join(ROOT, "backend", "pb_migrations")}`,
    `--hooksDir=${path.join(ROOT, "backend", "pb_hooks")}`,
  ];

  const seedSuperuser = spawnSync(
    pbBin,
    ["superuser", "upsert", "test@local.test", "1234567890", ...commonFlags],
    { stdio: "ignore" }
  );
  assert.equal(seedSuperuser.status, 0, "Superuser upsert should succeed");

  const pb = spawn(
    pbBin,
    [
      "serve",
      `--http=127.0.0.1:${TEST_PORT}`,
      ...commonFlags,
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

  const serverLog = [];
  let serverLogBytes = 0;
  const captureServerLog = (chunk) => {
    serverLog.push(chunk);
    serverLogBytes += chunk.length;
    while (serverLogBytes > 2048 && serverLog.length > 1) {
      serverLogBytes -= serverLog.shift().length;
    }
  };
  pb.stdout.on("data", captureServerLog);
  pb.stderr.on("data", captureServerLog);

  t.after(() => {
    pb.kill("SIGTERM");
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });

  await waitForHealth(10000, () => Buffer.concat(serverLog).toString("utf8"));

  // 1. Frontend static files served cleanly
  for (const rel of [
    "frontend/js/pages/accountsPage.js",
    "frontend/js/services/accountsService.js",
  ]) {
    const urlPath = rel.slice("frontend".length);
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `Static file ${urlPath} should be served`);
  }

  // 2. Seeded accounts exist (7 base accounts + 3 seeded warehouse accounts = 10, expanded with account_set)
  const listRes = await fetch(`${ACCOUNTS_URL}?perPage=50&sort=name&expand=account_set`);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, 10);

  const mainWarehouse = listJson.items.find((a) => a.name === "مخزن الخامات والتعبئة الرئيسي");
  assert.ok(mainWarehouse, "Seeded warehouse account مخزن الخامات والتعبئة الرئيسي should exist");
  assert.equal(mainWarehouse.expand?.account_set?.name, "مخزن");

  const mainCash = listJson.items.find((a) => a.name === "الخزينة الرئيسية");
  assert.ok(mainCash, "Seeded account الخزينة الرئيسية should exist");
  assert.equal(mainCash.contact_name, "أمين الخزينة");
  assert.equal(mainCash.phone, "01000000001");
  assert.equal(mainCash.is_active, true);
  assert.equal(mainCash.expand?.account_set?.name, "خزينة");

  const setsRes = await fetch(`${SETS_URL}?perPage=50`);
  const setsJson = await setsRes.json();
  const cashSet = setsJson.items.find((s) => s.name === "خزينة");
  assert.ok(cashSet, "خزينة accountSet should exist");

  // 3. Reject empty name, missing account_set, and duplicate name
  const emptyNameRes = await fetch(ACCOUNTS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "   ",
      account_set: cashSet.id,
      is_active: true,
    }),
  });
  assert.equal(emptyNameRes.status, 400);

  const missingSetRes = await fetch(ACCOUNTS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "حساب بدون فئة",
      account_set: "",
      is_active: true,
    }),
  });
  assert.equal(missingSetRes.status, 400);

  const dupNameRes = await fetch(ACCOUNTS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "الخزينة الرئيسية",
      account_set: cashSet.id,
      is_active: true,
    }),
  });
  assert.equal(dupNameRes.status, 400);

  // 4. Create, update, and delete an account
  const createRes = await fetch(ACCOUNTS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "  شركة   الوادي   للتوزيع ",
      account_set: cashSet.id,
      contact_name: "  كريم   حسن ",
      phone: " ٠١٠٩٩٨٨٧٧٦٦ ",
      address: "  مدينة   نصر - القاهرة ",
      notes: "  وصف   تجريبي ",
      is_active: true,
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.name, "شركة الوادي للتوزيع");
  assert.equal(created.account_set, cashSet.id);
  assert.equal(created.contact_name, "كريم حسن");
  assert.equal(created.phone, "01099887766");
  assert.equal(created.address, "مدينة نصر - القاهرة");
  assert.equal(created.notes, "وصف تجريبي");
  assert.equal(created.is_active, true);

  const patchRes = await fetch(`${ACCOUNTS_URL}/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phone: "01111222333",
      is_active: false,
      notes: "ملاحظة محدثة",
    }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.phone, "01111222333");
  assert.equal(patched.is_active, false);
  assert.equal(patched.notes, "ملاحظة محدثة");

  const delRes = await fetch(`${ACCOUNTS_URL}/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(delRes.status, 204);
});
