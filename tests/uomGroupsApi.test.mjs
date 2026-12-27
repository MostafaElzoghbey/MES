import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachLogTail, waitForHealth } from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18106;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_uom_groups_test");
const UOM_URL = `${BASE_URL}/api/collections/uomGroups/records`;
const UNITS_URL = `${BASE_URL}/api/collections/units/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;

test("PocketBase uomGroups API, validation hooks, delete guards, and static assets", async (t) => {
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
  assert.equal(seedSuperuser.status, 0);

  const pb = spawn(
    pbBin,
    ["serve", `--http=127.0.0.1:${TEST_PORT}`, ...commonFlags, `--publicDir=${path.join(ROOT, "frontend")}`],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, DISPLAY: "", WAYLAND_DISPLAY: "", DBUS_SESSION_BUS_ADDRESS: "", BROWSER: "true" },
    }
  );
  const readLog = attachLogTail(pb);
  t.after(() => {
    pb.kill("SIGTERM");
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });
  await waitForHealth(BASE_URL, 10000, readLog);

  // Static files served
  for (const urlPath of [
    "/js/services/uomGroupsService.js",
    "/js/components/itemCardModal.js",
    "/js/components/masterQuickModals.js",
    "/js/components/duplicateWarningBanner.js",
    "/js/utils/fuzzyArabic.js",
  ]) {
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `${urlPath} should be served`);
  }

  // Create dedicated test units
  const createUnit = async (name) => {
    const res = await fetch(UNITS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, is_active: true }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const piece = await createUnit("وحدة اختبار قطعة");
  const carton = await createUnit("وحدة اختبار كرتونة");
  const pallet = await createUnit("وحدة اختبار بالتة");

  // Reject invalid payloads
  const badSameBase = await fetch(UOM_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "قالب خاطئ",
      base_unit: piece.id,
      sub_units: [{ unit: piece.id, conversion_factor: 10 }],
    }),
  });
  assert.equal(badSameBase.status, 400, "Sub-unit matching base_unit must fail");

  const badFactor = await fetch(UOM_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "قالب معامل صفر",
      base_unit: piece.id,
      sub_units: [{ unit: carton.id, conversion_factor: 0 }],
    }),
  });
  assert.equal(badFactor.status, 400, "Zero conversion factor must fail");

  // Create valid group (defaults is_active = true when omitted)
  const createRes = await fetch(UOM_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "تعبئة قياسية 24",
      base_unit: piece.id,
      sub_units: [
        { unit: carton.id, conversion_factor: 24, notes: "كرتونة 24" },
        { unit: pallet.id, conversion_factor: 480, notes: "بالتة 20 كرتونة" },
      ],
    }),
  });
  assert.equal(createRes.status, 200);
  const group = await createRes.json();
  assert.equal(group.is_active, true);
  assert.equal(group.sub_units.length, 2);

  // Reject duplicate name
  const dupRes = await fetch(UOM_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "تعبئة قياسية 24",
      base_unit: piece.id,
      sub_units: [],
    }),
  });
  assert.equal(dupRes.status, 400, "Duplicate group name must fail");

  // Unit used in uomGroups cannot be deleted
  const delBaseUnitRes = await fetch(`${UNITS_URL}/${piece.id}`, { method: "DELETE" });
  assert.equal(delBaseUnitRes.status, 400, "Unit used as base_unit in uomGroups cannot be deleted");

  const delSubUnitRes = await fetch(`${UNITS_URL}/${carton.id}`, { method: "DELETE" });
  assert.equal(delSubUnitRes.status, 400, "Unit used in sub_units of uomGroups cannot be deleted");

  // Item linked to uom_group prevents deleting the group (and template edit doesn't change item relations)
  const bundleRes = await fetch(`${BASE_URL}/api/items-with-units`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف اختبار قالب", uom_group: group.id },
      baseUnit: { unit: piece.id, retail_price: 10 },
      subUnits: [{ unit: carton.id, conversion_factor: 24, wholesale_price: 220 }],
    }),
  });
  assert.equal(bundleRes.status, 200);
  const bundle = await bundleRes.json();

  const delGroupRes = await fetch(`${UOM_URL}/${group.id}`, { method: "DELETE" });
  assert.equal(delGroupRes.status, 400, "Group linked to an item cannot be deleted");

  // Updating group sub_units MUST NOT retroactively alter existing item conversion factor
  const updGroupRes = await fetch(`${UOM_URL}/${group.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "تعبئة قياسية 24",
      base_unit: piece.id,
      sub_units: [{ unit: carton.id, conversion_factor: 30 }],
    }),
  });
  assert.equal(updGroupRes.status, 200);

  const relCheck = await (
    await fetch(`${BASE_URL}/api/collections/itemUnitsRelations/records?filter=item='${bundle.item.id}'`)
  ).json();
  const cartonRel = relCheck.items.find((r) => r.unit === carton.id);
  assert.equal(cartonRel.conversion_factor, 24, "Existing item relation factor must stay frozen at 24");

  // Unlink & delete test item -> group & units clean
  const unlinkRes = await fetch(`${ITEMS_URL}/${bundle.item.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uom_group: "" }),
  });
  assert.equal(unlinkRes.status, 200);
  const delGroupAfterRes = await fetch(`${UOM_URL}/${group.id}`, { method: "DELETE" });
  assert.equal(delGroupAfterRes.status, 204);
});
