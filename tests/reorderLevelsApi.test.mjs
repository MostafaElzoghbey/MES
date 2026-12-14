import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18100;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_reorder_test");
const REORDER_URL = `${BASE_URL}/api/collections/reorderLevels/records`;
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const UNITS_URL = `${BASE_URL}/api/collections/units/records`;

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

test("PocketBase reorderLevels API, hooks, migrations, and static frontend", async (t) => {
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
    "frontend/js/pages/reorderLevelsPage.js",
    "frontend/js/services/reorderLevelsService.js",
  ]) {
    const urlPath = rel.slice("frontend".length);
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `Static file ${urlPath} should be served`);
  }

  // 2. Seeded reorderLevels exist (6 records expanded with warehouse, item, unit)
  const listRes = await fetch(
    `${REORDER_URL}?perPage=50&expand=warehouse,item,unit,source_warehouse`
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, 6);

  const milkReorder = listJson.items.find(
    (r) =>
      r.expand?.warehouse?.name === "مخزن الخامات والتعبئة الرئيسي" &&
      r.expand?.item?.name === "لبن جاموسي خام"
  );
  assert.ok(milkReorder, "Seeded reorder level for لبن جاموسي خام should exist");
  assert.equal(milkReorder.warehouse_type, "طلب شراء");
  assert.equal(milkReorder.reorder_point, 50);
  assert.equal(milkReorder.safety_stock, 20);
  assert.equal(milkReorder.current_stock, 120);
  assert.equal(milkReorder.expand?.unit?.name, "جركن");
  assert.equal("is_active" in milkReorder, false);

  // Fetch accounts, items, and units for validation tests
  const accountsJson = await (await fetch(`${ACCOUNTS_URL}?perPage=50&expand=account_set`)).json();
  const itemsJson = await (await fetch(`${ITEMS_URL}?perPage=50`)).json();
  const unitsJson = await (await fetch(`${UNITS_URL}?perPage=50`)).json();

  const mainWarehouse = accountsJson.items.find((a) => a.name === "مخزن الخامات والتعبئة الرئيسي");
  const subWarehouse = accountsJson.items.find((a) => a.name === "مخزن تشغيل خط الجبن الأبيض");
  const nonWarehouseAccount = accountsJson.items.find((a) => a.expand?.account_set?.name !== "مخزن");
  const rawMilk = itemsJson.items.find((i) => i.name === "لبن جاموسي خام");
  const cheeseItem = itemsJson.items.find((i) => i.name === "جبن أبيض طازج 500 جم");
  const kgUnit = unitsJson.items.find((u) => u.name === "كيلو");
  assert.ok(mainWarehouse && subWarehouse && nonWarehouseAccount && rawMilk && cheeseItem && kgUnit);

  // 3. Reject non-warehouse account, invalid type, safety > reorder, self-transfer, and duplicate (warehouse, item)
  const nonWarehouseRes = await fetch(REORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      warehouse: nonWarehouseAccount.id,
      warehouse_type: "طلب شراء",
      item: cheeseItem.id,
      unit: kgUnit.id,
      reorder_point: 10,
    }),
  });
  assert.equal(nonWarehouseRes.status, 400);

  const badSafetyRes = await fetch(REORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      warehouse: mainWarehouse.id,
      warehouse_type: "طلب شراء",
      item: cheeseItem.id,
      unit: kgUnit.id,
      reorder_point: 10,
      safety_stock: 25,
    }),
  });
  assert.equal(badSafetyRes.status, 400);

  const selfTransferRes = await fetch(REORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      warehouse: subWarehouse.id,
      warehouse_type: "سحب من مخزن آخر",
      source_warehouse: subWarehouse.id,
      item: cheeseItem.id,
      unit: kgUnit.id,
      reorder_point: 10,
    }),
  });
  assert.equal(selfTransferRes.status, 400);

  const dupRes = await fetch(REORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      warehouse: mainWarehouse.id,
      warehouse_type: "طلب شراء",
      item: rawMilk.id,
      unit: kgUnit.id,
      reorder_point: 30,
    }),
  });
  assert.equal(dupRes.status, 400);

  // 4. Create, update (manual current_stock is ignored/computed automatically), referential-integrity guard, and delete
  const createRes = await fetch(REORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      warehouse: subWarehouse.id,
      warehouse_type: "سحب من مخزن آخر",
      source_warehouse: mainWarehouse.id,
      item: rawMilk.id,
      unit: kgUnit.id,
      reorder_point: 25,
      safety_stock: 10,
      current_stock: 999,
      max_stock: 80,
      notes: "  ملاحظة   تجريبية  ",
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.warehouse, subWarehouse.id);
  assert.equal(created.warehouse_type, "سحب من مخزن آخر");
  assert.equal(created.source_warehouse, mainWarehouse.id);
  assert.equal(created.reorder_point, 25);
  assert.equal(created.safety_stock, 10);
  assert.equal(created.current_stock, 0);
  assert.equal(created.max_stock, 80);
  assert.equal(created.notes, "ملاحظة تجريبية");

  // Deleting warehouse account used in reorderLevels must be blocked
  const delUsedWarehouseRes = await fetch(`${ACCOUNTS_URL}/${subWarehouse.id}`, {
    method: "DELETE",
  });
  assert.equal(delUsedWarehouseRes.status, 400);

  // Partial PATCH updates cleanly and prevents manual current_stock override
  const patchRes = await fetch(`${REORDER_URL}/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ current_stock: 500 }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.current_stock, 0);
  assert.equal(patched.reorder_point, 25);
  assert.equal("is_active" in patched, false);

  const delRes = await fetch(`${REORDER_URL}/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(delRes.status, 204);
});
