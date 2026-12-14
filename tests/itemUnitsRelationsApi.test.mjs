import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18097;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_iur_test");
const REL_URL = `${BASE_URL}/api/collections/itemUnitsRelations/records`;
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

test("PocketBase itemUnitsRelations API, hooks, migrations, and static frontend", async (t) => {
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
    "frontend/js/pages/itemUnitsRelationsPage.js",
    "frontend/js/services/itemUnitsRelationsService.js",
  ]) {
    const urlPath = rel.slice("frontend".length);
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `Static file ${urlPath} should be served`);
  }

  // 2. Seeded itemUnitsRelations exist (10 seeded + 5 auto-created base relations for remaining seeded items = 15)
  const listRes = await fetch(`${REL_URL}?perPage=50&expand=item,unit`);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, 15);
  const unassignedBase = listJson.items.filter((r) => r.is_base && !r.unit);
  assert.equal(unassignedBase.length, 5, "Remaining 5 seeded items should have unassigned base relations");

  const milkBase = listJson.items.find(
    (r) => r.expand?.item?.name === "لبن جاموسي خام" && r.expand?.unit?.name === "جركن"
  );
  assert.ok(milkBase, "Seeded relation لبن جاموسي خام -> جركن should exist");
  assert.equal(milkBase.is_base, true);
  assert.equal(milkBase.conversion_factor, 1);
  assert.equal(milkBase.purchase_price, 280);
  assert.equal(milkBase.retail_price, 350);
  assert.equal(milkBase.wholesale_price, 320);
  assert.equal("item_set" in milkBase, false, "item_set should not exist on itemUnitsRelations");
  assert.equal("is_active" in milkBase, false, "is_active should be removed from itemUnitsRelations");

  // Fetch items & units for creating new relations
  const itemsJson = await (await fetch(`${ITEMS_URL}?perPage=50`)).json();
  const unitsJson = await (await fetch(`${UNITS_URL}?perPage=50`)).json();

  const rawMilk = itemsJson.items.find((i) => i.name === "لبن جاموسي خام");
  const gramUnit = unitsJson.items.find((u) => u.name === "جم");
  const existingUnit = unitsJson.items.find((u) => u.name === "جركن");
  assert.ok(rawMilk && gramUnit && existingUnit);

  // 3. Reject zero/negative conversion factor, negative price, duplicate (item, unit), duplicate base unit
  const zeroFactorRes = await fetch(REL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: rawMilk.id,
      unit: gramUnit.id,
      is_base: false,
      conversion_factor: 0,
    }),
  });
  assert.equal(zeroFactorRes.status, 400);

  const negPriceRes = await fetch(REL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: rawMilk.id,
      unit: gramUnit.id,
      is_base: false,
      conversion_factor: 0.001,
      retail_price: -1,
    }),
  });
  assert.equal(negPriceRes.status, 400);

  const dupPairRes = await fetch(REL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: rawMilk.id,
      unit: existingUnit.id,
      is_base: false,
      conversion_factor: 1,
    }),
  });
  assert.equal(dupPairRes.status, 400);

  const dupBaseRes = await fetch(REL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: rawMilk.id,
      unit: gramUnit.id,
      is_base: true,
      conversion_factor: 0.001,
    }),
  });
  assert.equal(dupBaseRes.status, 400);

  // 4. Create with fractional conversion factor & optional prices including special_price
  const createRes = await fetch(REL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: rawMilk.id,
      unit: gramUnit.id,
      is_base: false,
      conversion_factor: 0.001,
      purchase_price: 0.028,
      special_price: 0.031,
      notes: "  علاقة   بالجرام  ",
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.item, rawMilk.id);
  assert.equal(created.unit, gramUnit.id);
  assert.equal(created.is_base, false);
  assert.equal(created.conversion_factor, 0.001);
  assert.equal(created.purchase_price, 0.028);
  assert.equal(created.retail_price, 0);
  assert.equal(created.wholesale_price, 0);
  assert.equal(created.special_price, 0.031);
  assert.equal(created.notes, "علاقة بالجرام");

  // 5. Update and delete sub-unit relation
  const patchRes = await fetch(`${REL_URL}/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ retail_price: 0.035, special_price: 0.033 }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.retail_price, 0.035);
  assert.equal(patched.special_price, 0.033);
  assert.equal("is_active" in patched, false);

  const delRes = await fetch(`${REL_URL}/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(delRes.status, 204);

  // 6. Deleting a unit used in itemUnitsRelations should be blocked with an explanatory message
  const delUsedUnitRes = await fetch(`${UNITS_URL}/${existingUnit.id}`, {
    method: "DELETE",
  });
  assert.equal(delUsedUnitRes.status, 400);
  const delUsedUnitErr = await delUsedUnitRes.json();
  assert.match(delUsedUnitErr.message || "", /لا يمكن حذف وحدة القياس/);

  // 7. Creating an item automatically creates a base relation (unit empty, factor=1, empty prices),
  //    base relation cannot be deleted or converted to sub-unit, can assign unit & prices,
  //    and deleting the item cascade-deletes all its relations.
  const setsJson = await (await fetch(`${BASE_URL}/api/collections/itemsSets/records?perPage=10`)).json();
  const tempItemRes = await fetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "صنف مؤقت للحذف المتتالي",
      item_set: setsJson.items[0].id,
      net_weight: 1,
    }),
  });
  assert.equal(tempItemRes.status, 200);
  const tempItem = await tempItemRes.json();

  const autoRelRes = await fetch(`${REL_URL}?filter=${encodeURIComponent(`item="${tempItem.id}"`)}`);
  assert.equal(autoRelRes.status, 200);
  const autoRelJson = await autoRelRes.json();
  assert.equal(autoRelJson.totalItems, 1, "Creating an item must auto-create 1 base relation");
  const autoBaseRel = autoRelJson.items[0];
  assert.equal(autoBaseRel.is_base, true);
  assert.equal(autoBaseRel.conversion_factor, 1);
  assert.equal(autoBaseRel.unit, "");
  assert.equal(autoBaseRel.purchase_price, 0);
  assert.equal(autoBaseRel.retail_price, 0);
  assert.equal(autoBaseRel.wholesale_price, 0);
  assert.equal(autoBaseRel.special_price, 0);

  // Cannot delete base relation directly
  const delBaseRes = await fetch(`${REL_URL}/${autoBaseRel.id}`, { method: "DELETE" });
  assert.equal(delBaseRes.status, 400);

  // Cannot convert base relation to sub-unit or change conversion_factor
  const demoteBaseRes = await fetch(`${REL_URL}/${autoBaseRel.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_base: false }),
  });
  assert.equal(demoteBaseRes.status, 400);

  const changeFactorRes = await fetch(`${REL_URL}/${autoBaseRel.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversion_factor: 5 }),
  });
  assert.equal(changeFactorRes.status, 400);

  // Can assign unit and prices (including special_price) to the auto-created base relation
  const assignBaseRes = await fetch(`${REL_URL}/${autoBaseRel.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ unit: gramUnit.id, special_price: 50 }),
  });
  assert.equal(assignBaseRes.status, 200);
  const assignedBase = await assignBaseRes.json();
  assert.equal(assignedBase.unit, gramUnit.id);
  assert.equal(assignedBase.special_price, 50);

  // Deleting the item cascade-deletes the base relation
  const delTempItemRes = await fetch(`${ITEMS_URL}/${tempItem.id}`, {
    method: "DELETE",
  });
  assert.equal(delTempItemRes.status, 204);

  const checkTempRelRes = await fetch(`${REL_URL}/${autoBaseRel.id}`);
  assert.equal(checkTempRelRes.status, 404, "Cascade delete should remove itemUnitsRelations when item is deleted");
});
