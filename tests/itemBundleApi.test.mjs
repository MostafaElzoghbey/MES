import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachLogTail, waitForHealth } from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18107;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_item_bundle_test");
const BUNDLE_URL = `${BASE_URL}/api/items-with-units`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const REL_URL = `${BASE_URL}/api/collections/itemUnitsRelations/records`;
const UNITS_URL = `${BASE_URL}/api/collections/units/records`;
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const TX_URL = `${BASE_URL}/api/collections/dailyTransactions/records`;

test("Atomic /api/items-with-units endpoint, barcode guards, rollback, and ledger delete protection", async (t) => {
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

  const unitsJson = await (await fetch(`${UNITS_URL}?perPage=50`)).json();
  const u1 = unitsJson.items[0];
  const u2 = unitsJson.items[1];
  const u3 = unitsJson.items[2];
  assert.ok(u1 && u2 && u3, "Seeded units should exist");

  // 1. Atomic POST creates item + reuses auto-created base relation (NO duplicate empty base row!) + 2 sub-units
  const createRes = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: {
        name: "صنف ذري موحّد",
        item_code: "SKU-1001",
        barcode: "٦٢٢٠٠٠٠٠٠١٠١",
        net_weight: 0.5,
        notes: "اختبار البطاقة الموحدة",
      },
      baseUnit: {
        unit: u1.id,
        purchase_price: 40,
        wholesale_price: 50,
        retail_price: 60,
        special_price: 48,
        barcode: "622000000102",
      },
      subUnits: [
        { unit: u2.id, conversion_factor: 12, wholesale_price: 580, barcode: "622000000103" },
        { unit: u3.id, conversion_factor: 24, wholesale_price: 1120 },
      ],
    }),
  });
  assert.equal(createRes.status, 200, "Atomic item bundle create should succeed");
  const created = await createRes.json();
  assert.equal(created.item.name, "صنف ذري موحّد");
  assert.equal(created.item.item_code, "SKU-1001");
  assert.equal(created.item.barcode, "622000000101", "Arabic digits in barcode must normalize to western");
  assert.equal(created.item.is_active, true, "New item must default to active");

  const storedRels = await (await fetch(`${REL_URL}?filter=item='${created.item.id}'`)).json();
  assert.equal(storedRels.totalItems, 3, "Must have exactly 1 base + 2 sub-units (no orphan empty base row)");
  assert.equal(storedRels.items.filter((r) => r.is_base).length, 1);
  const baseRel = storedRels.items.find((r) => r.is_base);
  assert.equal(baseRel.unit, u1.id);
  assert.equal(baseRel.conversion_factor, 1);
  assert.equal(baseRel.barcode, "622000000102");

  // 2. Rollback check: failing sub-unit must leave ZERO created item
  const beforeCount = (await (await fetch(`${ITEMS_URL}?perPage=1`)).json()).totalItems;
  const badSubRes = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف يجب أن يتراجع" },
      baseUnit: { unit: u1.id },
      subUnits: [
        { unit: u2.id, conversion_factor: 10 },
        { unit: u3.id, conversion_factor: 0 }, // invalid!
      ],
    }),
  });
  assert.equal(badSubRes.status, 400);
  const afterCount = (await (await fetch(`${ITEMS_URL}?perPage=1`)).json()).totalItems;
  assert.equal(afterCount, beforeCount, "Failed bundle create must roll back item creation");

  // 2b. Missing baseUnit must be rejected unconditionally on /api/items-with-units
  const missingBaseRes = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف بلا وحدة أساسية" },
    }),
  });
  assert.equal(missingBaseRes.status, 400, "Bundle endpoint must require baseUnit");

  // 3. Cross-collection barcode & SKU uniqueness
  const dupCodeRes = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف كود مكرر", item_code: "SKU-1001" },
      baseUnit: { unit: u1.id },
    }),
  });
  assert.equal(dupCodeRes.status, 400, "Duplicate item_code must be rejected");

  const crossBcItemToRel = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف باركود يعارض وحدة", barcode: "622000000103" },
      baseUnit: { unit: u1.id },
    }),
  });
  assert.equal(crossBcItemToRel.status, 400, "Item barcode matching a relation barcode must be rejected");

  const crossBcRelToItem = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف آخر" },
      baseUnit: { unit: u1.id, barcode: "622000000101" },
    }),
  });
  assert.equal(crossBcRelToItem.status, 400, "Relation barcode matching an item barcode must be rejected");

  const intraDupBc = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف باركود متكرر داخلياً", barcode: "999888777" },
      baseUnit: { unit: u1.id, barcode: "999888777" },
    }),
  });
  assert.equal(intraDupBc.status, 400, "Intra-card duplicate barcode must be rejected");

  // 4. Empty SKU/barcodes never collide across multiple items
  const emptyCodes1 = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ item: { name: "صنف بلا كود 1" }, baseUnit: { unit: u1.id } }),
  });
  const emptyCodes2 = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ item: { name: "صنف بلا كود 2" }, baseUnit: { unit: u1.id } }),
  });
  assert.equal(emptyCodes1.status, 200);
  assert.equal(emptyCodes2.status, 200);

  // 5. PUT updates item, keeps is_active=false when omitted, updates sub-unit, deletes unused sub-unit
  await fetch(`${ITEMS_URL}/${created.item.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  const subU2 = storedRels.items.find((r) => r.unit === u2.id);
  const putRes = await fetch(`${BUNDLE_URL}/${created.item.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف ذري محدّث", item_code: "SKU-1001", barcode: "622000000101" },
      baseUnit: { unit: u1.id, purchase_price: 45, barcode: "622000000102" },
      subUnits: [
        { id: subU2.id, unit: u2.id, conversion_factor: 15, wholesale_price: 600, barcode: "622000000103" },
        // u3 omitted -> deleted cleanly (not used anywhere)
      ],
    }),
  });
  assert.equal(putRes.status, 200);
  const updated = await putRes.json();
  assert.equal(updated.item.name, "صنف ذري محدّث");
  assert.equal(updated.item.is_active, false, "PUT omitting is_active must preserve deactivated status");
  const afterPutRels = await (await fetch(`${REL_URL}?filter=item='${created.item.id}'`)).json();
  assert.equal(afterPutRels.totalItems, 2);
  assert.equal(afterPutRels.items.find((r) => r.id === subU2.id).conversion_factor, 15);

  // Re-activate item & record a draft transaction using u2, then verify u2 cannot be removed/deleted!
  await fetch(`${ITEMS_URL}/${created.item.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: true }),
  });

  const accJson = await (await fetch(`${ACCOUNTS_URL}?perPage=50&expand=account_set`)).json();
  const supplier = accJson.items.find((a) => a.expand?.account_set?.name === "مورد");
  const warehouse = accJson.items.find((a) => a.expand?.account_set?.name === "مخزن");
  assert.ok(supplier && warehouse);

  const txRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-12-27",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplier.id,
      to_account: warehouse.id,
      item: created.item.id,
      unit: u2.id,
      quantity: 2,
      price_list: "يدوي",
      unit_price: 600,
      status: "مسودة",
    }),
  });
  assert.equal(txRes.status, 200, "Draft tx on new bundle item+sub-unit should succeed");

  const directDelRelRes = await fetch(`${REL_URL}/${subU2.id}`, { method: "DELETE" });
  assert.equal(directDelRelRes.status, 400, "Deleting relation used in dailyTransactions must fail");

  const changeUsed = await fetch(`${BUNDLE_URL}/${created.item.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { barcode: subU2.barcode },
      subUnits: [{ id: subU2.id, unit: u3.id, barcode: "" }],
    }),
  });
  assert.equal(changeUsed.status, 400, "Staging must not bypass references to the original unit");
  const retained = await (await fetch(`${REL_URL}/${subU2.id}`)).json();
  assert.equal(retained.unit, u2.id);
  assert.equal(retained.barcode, subU2.barcode);

  const putRemoveUsedSub = await fetch(`${BUNDLE_URL}/${created.item.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "اسم لا يجب أن يُحفظ" },
      baseUnit: { unit: u1.id, purchase_price: 45 },
      subUnits: [], // tries to delete u2 which is referenced in dailyTransactions!
    }),
  });
  assert.equal(putRemoveUsedSub.status, 400, "PUT removing used sub-unit must fail");
  const checkItemAfterRollback = await (await fetch(`${ITEMS_URL}/${created.item.id}`)).json();
  assert.equal(checkItemAfterRollback.name, "صنف ذري محدّث", "Item name change must roll back with failed sub-unit delete");

  // 6. Legacy POST /api/collections/items/records still auto-creates unassigned base relation
  const legacyRes = await fetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "صنف تقليدي قديم", is_active: true }),
  });
  assert.equal(legacyRes.status, 200);
  const legacyItem = await legacyRes.json();
  const legacyRels = await (await fetch(`${REL_URL}?filter=item='${legacyItem.id}'`)).json();
  assert.equal(legacyRels.totalItems, 1);
  assert.equal(legacyRels.items[0].is_base, true);
  assert.equal(legacyRels.items[0].unit, "");

  // Assigning base unit to that legacy orphan via PUT works in-place
  const assignBaseRes = await fetch(`${BUNDLE_URL}/${legacyItem.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف تقليدي قديم" },
      baseUnit: { unit: u1.id, purchase_price: 15 },
      subUnits: [],
    }),
  });
  assert.equal(assignBaseRes.status, 200);
  const assignBaseJson = await assignBaseRes.json();
  assert.equal(assignBaseJson.preferredUnitId, u1.id, "PUT must return preferredUnitId");
  const legacyAfter = await (await fetch(`${REL_URL}?filter=item='${legacyItem.id}'`)).json();
  assert.equal(legacyAfter.totalItems, 1);
  assert.equal(legacyAfter.items[0].unit, u1.id);

  // 8. Normalized Arabic duplicate rejection on backend hooks (units & items)
  const normUnitRes = await fetch(UNITS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "كرتونـه" }),
  });
  // Existing u2 is "كرتونة" — after stripping tatweel & normalizing ة->ه it collides
  assert.equal(normUnitRes.status, 400, "Normalized Arabic unit duplicate must be rejected");

  const dupItemBase = await fetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "شيكارة دقيق", is_active: true }),
  });
  assert.equal(dupItemBase.status, 200);
  const normItemRes = await fetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "شيكاره   دقيق", is_active: true }),
  });
  assert.equal(normItemRes.status, 400, "Normalized Arabic item duplicate must be rejected");

  // 9. PUT omitting subUnits preserves existing sub-units; freeing sub-unit barcode allows reuse on item
  const u4Res = await fetch(UNITS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "وحدة قياس اختبار 99", is_active: true }),
  });
  assert.equal(u4Res.status, 200);
  const u4 = await u4Res.json();
  const createWithSubRes = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف اختبار التحديث", barcode: "" },
      baseUnit: { unit: u1.id, purchase_price: 10 },
      subUnits: [{ unit: u4.id, conversion_factor: 100, barcode: "BC-FREE-999" }],
    }),
  });
  assert.equal(createWithSubRes.status, 200);
  const createdWithSub = await createWithSubRes.json();
  assert.equal(createdWithSub.preferredUnitId, u1.id, "POST must return preferredUnitId");
  assert.equal(createdWithSub.relations.length, 2);

  // Omitting subUnits keeps the existing sub-unit untouched
  const omitSubRes = await fetch(`${BUNDLE_URL}/${createdWithSub.item.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف اختبار التحديث", notes: "تعديل ملاحظة فقط" },
      baseUnit: { unit: u1.id, purchase_price: 12 },
    }),
  });
  assert.equal(omitSubRes.status, 200);
  const relsAfterOmit = await (await fetch(`${REL_URL}?filter=item='${createdWithSub.item.id}'`)).json();
  assert.equal(relsAfterOmit.totalItems, 2, "Omitting subUnits on PUT must preserve existing sub-units");

  // Explicit subUnits: [] removes sub-unit BEFORE saving itemRec so its barcode can move to item in the same PUT
  const reuseBarcodeRes = await fetch(`${BUNDLE_URL}/${createdWithSub.item.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف اختبار التحديث", barcode: "BC-FREE-999" },
      baseUnit: { unit: u1.id, purchase_price: 12 },
      subUnits: [],
    }),
  });
  assert.equal(reuseBarcodeRes.status, 200, "Freed sub-unit barcode must be reusable on item in same PUT");
  const reuseJson = await reuseBarcodeRes.json();
  assert.equal(reuseJson.item.barcode, "BC-FREE-999");
  assert.equal(reuseJson.relations.length, 1);

  // 10. GET /api/item-unit-usage/{id} reports units referenced in dailyTransactions
  const usageRes = await fetch(`${BASE_URL}/api/item-unit-usage/${created.item.id}`);
  assert.equal(usageRes.status, 200);
  const usageJson = await usageRes.json();
  assert.ok(Array.isArray(usageJson.usedUnitIds));
  assert.ok(usageJson.usedUnitIds.includes(u2.id), "Expected u2 to be reported as used in dailyTransactions");

  // 11. Malformed subUnits (null, {}, string) must be rejected with HTTP 400 and delete NOTHING
  const partialSeedRes = await fetch(BUNDLE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف اختبار الحفظ الجزئي", barcode: "BC-PART-MAIN", notes: "ملاحظة الصنف" },
      baseUnit: {
        unit: u1.id,
        purchase_price: 25,
        retail_price: 40,
        wholesale_price: 35,
        special_price: 30,
        barcode: "BC-PART-BASE",
        notes: "ملاحظة الأساسية",
      },
      subUnits: [
        {
          unit: u4.id,
          conversion_factor: 20,
          purchase_price: 480,
          retail_price: 750,
          wholesale_price: 680,
          special_price: 600,
          barcode: "BC-PART-SUB",
          notes: "ملاحظة الفرعية",
        },
      ],
    }),
  });
  assert.equal(partialSeedRes.status, 200);
  const partialItem = await partialSeedRes.json();
  const partialSub = partialItem.relations.find((r) => !r.is_base);
  assert.ok(partialSub);

  for (const badSubUnits of [null, {}, "invalid", 123]) {
    const badRes = await fetch(`${BUNDLE_URL}/${partialItem.item.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        item: { name: "صنف اختبار الحفظ الجزئي" },
        baseUnit: { unit: u1.id },
        subUnits: badSubUnits,
      }),
    });
    assert.equal(badRes.status, 400, `Malformed subUnits (${JSON.stringify(badSubUnits)}) must return 400`);
    const badBody = await badRes.json();
    assert.match(badBody.message || "", /مصفوفة/);
  }
  const relsAfterMalformed = await (await fetch(`${REL_URL}?filter=item='${partialItem.item.id}'`)).json();
  assert.equal(relsAfterMalformed.totalItems, 2, "Malformed subUnits must not delete any relation");

  // 12. Partial PUT (name-only or omitted notes/prices/barcode) preserves all existing relation data
  const nameOnlyRes = await fetch(`${BUNDLE_URL}/${partialItem.item.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف اختبار الحفظ الجزئي - معدل" },
      baseUnit: { unit: u1.id },
      subUnits: [{ id: partialSub.id }],
    }),
  });
  assert.equal(nameOnlyRes.status, 200);
  const afterPartial = await nameOnlyRes.json();
  assert.equal(afterPartial.item.name, "صنف اختبار الحفظ الجزئي - معدل");
  assert.equal(afterPartial.item.notes, "ملاحظة الصنف");
  assert.equal(afterPartial.item.barcode, "BC-PART-MAIN");
  assert.equal(afterPartial.baseRelation.purchase_price, 25);
  assert.equal(afterPartial.baseRelation.retail_price, 40);
  assert.equal(afterPartial.baseRelation.wholesale_price, 35);
  assert.equal(afterPartial.baseRelation.special_price, 30);
  assert.equal(afterPartial.baseRelation.barcode, "BC-PART-BASE");
  assert.equal(afterPartial.baseRelation.notes, "ملاحظة الأساسية");
  const afterPartialSub = afterPartial.relations.find((r) => r.id === partialSub.id);
  assert.equal(afterPartialSub.conversion_factor, 20);
  assert.equal(afterPartialSub.purchase_price, 480);
  assert.equal(afterPartialSub.retail_price, 750);
  assert.equal(afterPartialSub.wholesale_price, 680);
  assert.equal(afterPartialSub.special_price, 600);
  assert.equal(afterPartialSub.barcode, "BC-PART-SUB");
  assert.equal(afterPartialSub.notes, "ملاحظة الفرعية");

  const updatePartial = (body) => fetch(`${BUNDLE_URL}/${partialItem.item.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const added = await updatePartial({
    subUnits: [{ id: partialSub.id }, { unit: u2.id, conversion_factor: 2 }],
  });
  assert.equal(added.status, 200);
  const second = (await added.json()).relations.find((r) => r.unit === u2.id);
  const stale = await updatePartial({ expectedSubUnitIds: [partialSub.id], subUnits: [] });
  assert.equal(stale.status, 400);
  const swapped = await updatePartial({
    expectedSubUnitIds: [partialSub.id, second.id],
    item: { barcode: "BC-PART-SUB" },
    subUnits: [
      { id: partialSub.id, unit: u2.id, barcode: "" },
      { id: second.id, unit: u4.id },
    ],
  });
  const result = await swapped.json();
  assert.equal(swapped.status, 200, result.message);
  assert.equal(result.item.barcode, "BC-PART-SUB");
  assert.equal(result.relations.find((r) => r.id === partialSub.id).unit, u2.id);
  assert.equal(result.relations.find((r) => r.id === second.id).unit, u4.id);

  // Explicit subUnits: [] deletes ONLY unused sub-units
  const explicitClearRes = await fetch(`${BUNDLE_URL}/${partialItem.item.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف اختبار الحفظ الجزئي - معدل" },
      subUnits: [],
    }),
  });
  assert.equal(explicitClearRes.status, 200);
  const relsAfterExplicitClear = await (await fetch(`${REL_URL}?filter=item='${partialItem.item.id}'`)).json();
  assert.equal(relsAfterExplicitClear.totalItems, 1, "Explicit subUnits: [] must remove unused sub-units");
  assert.equal(relsAfterExplicitClear.items[0].is_base, true);
});
