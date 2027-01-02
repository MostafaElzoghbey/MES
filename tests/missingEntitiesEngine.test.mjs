import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  executeMissingEntitiesPlan,
  parseVoucherPasteText,
  resolveExistingRecord,
  scanMissingEntities,
  validateMissingEntityDraft,
} from "../frontend/js/utils/missingEntitiesEngine.js";
import { applyQuickEntryPasteMatrix } from "../frontend/js/utils/quickEntryEngine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function createLookupFixtures() {
  return {
    units: [
      { id: "u_kg", name: "كيلوجرام", is_active: true },
      { id: "u_ctn", name: "كرتونة", is_active: true },
      { id: "u_sack", name: "شيكارة 50 كجم", is_active: true },
    ],
    itemSets: [{ id: "is_raw", name: "خامات", is_active: true }],
    itemFamilies: [],
    uomGroups: [],
    productionLines: [],
    accountSets: [
      { id: "as_sup", name: "موردون", is_stock_holding: false, is_active: true },
      { id: "as_wh", name: "مخازن", is_stock_holding: true, is_active: true },
      { id: "as_cust", name: "عملاء", is_stock_holding: false, is_active: true },
    ],
    accounts: [
      { id: "acc_wh1", name: "مخزن الخامات", account_set: "as_wh", is_active: true },
    ],
    items: [
      { id: "it_milk", name: "لبن جاموسي خام", item_code: "MILK-01", barcode: "622100000001", is_active: true },
      { id: "it_cheese250", name: "جبن أبيض 250 جم", is_active: true },
    ],
    itemUnitsRelations: [
      { id: "rel_milk_kg", item: "it_milk", unit: "u_kg", is_base: true, conversion_factor: 1 },
      { id: "rel_cheese_empty", item: "it_cheese250", unit: "", is_base: true, conversion_factor: 1 },
    ],
    operationTypes: [
      {
        id: "op_buy",
        name: "شراء",
        allowed_from_sets: ["as_sup"],
        allowed_to_sets: ["as_wh"],
        is_active: true,
      },
    ],
  };
}

test("scanMissingEntities enforces topological order (Tier 0 -> Tier 1 -> Tier 2) and infers item unit/price", () => {
  const lookupSources = createLookupFixtures();
  const rows = [
    {
      rowNumber: 2,
      values: {
        transaction_type: "شراء",
        from_account: "مزارع الدلتا",
        to_account: "مخزن الخامات",
        item: "جبن موزاريلا",
        unit: "جركن جديد",
        price_list: "سعر شراء",
        unit_price: "185",
      },
    },
    {
      rowNumber: 3,
      values: {
        transaction_type: "شراء",
        from_account: "مزارع الدلتا",
        to_account: "مخزن الخامات",
        item: "لبن جاموسي خام",
        unit: "كرتونة",
        price_list: "سعر شراء",
        unit_price: "240",
      },
    },
    {
      rowNumber: 4,
      values: {
        transaction_type: "شراء",
        from_account: "مزارع الدلتا",
        to_account: "مخزن الخامات",
        item: "جبن موزاريلا",
        unit: "كرتونة",
        price_list: "سعر شراء",
        unit_price: "900",
      },
    },
    {
      rowNumber: 5,
      values: {
        transaction_type: "شراء",
        from_account: "مزارع الدلتا",
        to_account: "مخزن الخامات",
        item: "جبن أبيض 250 جم",
        unit: "كيلوجرام",
      },
    },
  ];

  const { entries, summary } = scanMissingEntities({
    rows,
    fields: [
      { key: "transaction_type", label: "نوع العملية", entity: "operationType" },
      {
        key: "from_account",
        label: "من حساب",
        entity: "account",
        getAllowedSetIds: () => ["as_sup"],
      },
      { key: "to_account", label: "إلى حساب", entity: "account", getAllowedSetIds: () => ["as_wh"] },
      { key: "item", label: "الصنف", entity: "item", unitFieldKey: "unit" },
      { key: "unit", label: "الوحدة", entity: "unit" },
    ],
    relationPairs: [
      { itemFieldKey: "item", unitFieldKey: "unit", priceFieldKey: "unit_price", priceListKey: "price_list" },
    ],
    lookupSources,
  });

  // Tiers must be monotonically non-decreasing: 0 -> 1 -> 2
  for (let i = 1; i < entries.length; i++) {
    assert.ok(entries[i].tier >= entries[i - 1].tier);
  }

  assert.equal(summary.tier0, 1); // جركن جديد
  const unitEntry = entries.find((e) => e.entity === "unit" && e.rawValue === "جركن جديد");
  assert.ok(unitEntry);
  assert.equal(unitEntry.tier, 0);

  const itemEntry = entries.find((e) => e.entity === "item" && e.rawValue === "جبن موزاريلا");
  assert.ok(itemEntry);
  assert.equal(itemEntry.tier, 1);
  // Inferred base unit points to Tier-0 queued unit and price was inferred from row 2
  assert.equal(itemEntry.draft.base_unit, `__ref:${unitEntry.key}`);
  assert.equal(itemEntry.draft.purchase_price, 185);

  const accEntry = entries.find((e) => e.entity === "account" && e.rawValue === "مزارع الدلتا");
  assert.ok(accEntry);
  assert.deepEqual(accEntry.constraints.allowedSetIds, ["as_sup"]);
  // Unambiguous single allowed set auto-selected safely
  assert.equal(accEntry.draft.account_set, "as_sup");

  // Tier 2 relations:
  // 1) milk <-> carton (add_sub, required conversion_factor left blank!)
  const milkCartonRel = entries.find(
    (e) => e.entity === "itemUnitRelation" && e.rawValue.includes("لبن جاموسي خام") && e.rawValue.includes("كرتونة")
  );
  assert.ok(milkCartonRel);
  assert.equal(milkCartonRel.relationMeta.relationMode, "add_sub");
  assert.equal(milkCartonRel.draft.conversion_factor, "");

  // 2) mozzarella <-> carton (second unit for new item — base unit জركن must NOT be duplicated in Tier 2!)
  const mozCartonRel = entries.find(
    (e) => e.entity === "itemUnitRelation" && e.rawValue.includes("جبن موزاريلا") && e.rawValue.includes("كرتونة")
  );
  assert.ok(mozCartonRel);
  const mozJarRel = entries.find(
    (e) => e.entity === "itemUnitRelation" && e.rawValue.includes("جبن موزاريلا") && e.rawValue.includes("جركن جديد")
  );
  assert.equal(mozJarRel, undefined);

  // 3) cheese250 <-> kg (empty base relation exists -> assign_base locked at 1)
  const cheeseBaseRel = entries.find(
    (e) => e.entity === "itemUnitRelation" && e.rawValue.includes("جبن أبيض 250 جم") && e.rawValue.includes("كيلوجرام")
  );
  assert.ok(cheeseBaseRel);
  assert.equal(cheeseBaseRel.relationMeta.relationMode, "assign_base");
  assert.equal(cheeseBaseRel.relationMeta.existingBaseRelationId, "rel_cheese_empty");
  assert.equal(cheeseBaseRel.draft.conversion_factor, "1");
});

test("scanMissingEntities auto-links Arabic unit synonyms & protects different numeric sizes", () => {
  const lookupSources = createLookupFixtures();
  const { entries } = scanMissingEntities({
    rows: [
      { rowNumber: 1, values: { unit: "كيلو", item: "جبن أبيض 500 جم" } },
    ],
    fields: [
      { key: "unit", label: "الوحدة", entity: "unit" },
      { key: "item", label: "الصنف", entity: "item" },
    ],
    lookupSources,
  });

  const kiloEntry = entries.find((e) => e.entity === "unit" && e.rawValue === "كيلو");
  assert.ok(kiloEntry);
  assert.equal(kiloEntry.action, "link");
  assert.equal(kiloEntry.targetId, "u_kg");

  // "جبن أبيض 500 جم" must NOT auto-link to "جبن أبيض 250 جم"!
  const cheese500 = entries.find((e) => e.entity === "item" && e.rawValue === "جبن أبيض 500 جم");
  assert.ok(cheese500);
  assert.equal(cheese500.action, "create");
  assert.equal(cheese500.targetId, "");
});

test("strict accounting safety: operationType never auto-creates, accountSet requires explicit stock flag, sub-unit needs factor", () => {
  const lookupSources = createLookupFixtures();
  const { entries } = scanMissingEntities({
    rows: [
      {
        rowNumber: 1,
        values: {
          transaction_type: "تحويل خاص جديد",
          account_set: "سيارات توزيع",
          item: "لبن جاموسي خام",
          unit: "كرتونة",
        },
      },
    ],
    fields: [
      { key: "transaction_type", label: "نوع العملية", entity: "operationType" },
      { key: "account_set", label: "فئة الحساب", entity: "accountSet" },
      { key: "item", label: "الصنف", entity: "item" },
      { key: "unit", label: "الوحدة", entity: "unit" },
    ],
    relationPairs: [{ itemFieldKey: "item", unitFieldKey: "unit" }],
    lookupSources,
  });

  const opEntry = entries.find((e) => e.entity === "operationType");
  assert.ok(opEntry);
  assert.equal(opEntry.sensitive, true);
  assert.equal(opEntry.action, "skip"); // NEVER defaults to silent create!
  opEntry.action = "create";
  assert.ok(validateMissingEntityDraft(opEntry, new Map(), lookupSources));

  const setEntry = entries.find((e) => e.entity === "accountSet");
  assert.ok(setEntry);
  assert.equal(setEntry.draft.is_stock_holding, null);
  assert.ok(validateMissingEntityDraft(setEntry, new Map(), lookupSources));
  setEntry.draft.is_stock_holding = true;
  assert.equal(validateMissingEntityDraft(setEntry, new Map(), lookupSources), null);

  const relEntry = entries.find((e) => e.entity === "itemUnitRelation");
  assert.ok(relEntry);
  assert.ok(validateMissingEntityDraft(relEntry, new Map(), lookupSources));
  relEntry.draft.conversion_factor = "0";
  assert.ok(validateMissingEntityDraft(relEntry, new Map(), lookupSources));
  relEntry.draft.conversion_factor = "12";
  assert.equal(validateMissingEntityDraft(relEntry, new Map(), lookupSources), null);

  // Item net_weight validation & createdRecordId bypass (full item card modal)
  const itemEntry = {
    key: "item::صنف كامل",
    entity: "item",
    action: "create",
    draft: { name: "صنف كامل", net_weight: "-2" },
  };
  assert.ok(validateMissingEntityDraft(itemEntry, new Map(), lookupSources));
  itemEntry.draft.net_weight = "0.5";
  assert.equal(validateMissingEntityDraft(itemEntry, new Map(), lookupSources), null);
  itemEntry.draft.createdRecordId = "it_done";
  itemEntry.draft.net_weight = "-999";
  assert.equal(validateMissingEntityDraft(itemEntry, new Map(), lookupSources), null);
});

test("executeMissingEntitiesPlan executes topologically, resolves aliases, assigns empty base, and isolates partial failure", async () => {
  const lookupSources = createLookupFixtures();
  const { entries } = scanMissingEntities({
    rows: [
      { rowNumber: 1, values: { unit: "جركن جديد", item: "قشطة طازجة", from_account: "مورد 1" } },
      { rowNumber: 2, values: { unit: "كيلو", item: "جبن أبيض 250 جم" } },
      { rowNumber: 3, values: { item: "صنف يفشل" } },
    ],
    fields: [
      { key: "unit", label: "الوحدة", entity: "unit" },
      { key: "item", label: "الصنف", entity: "item", unitFieldKey: "unit" },
      { key: "from_account", label: "من حساب", entity: "account", getAllowedSetIds: () => ["as_sup"] },
    ],
    relationPairs: [{ itemFieldKey: "item", unitFieldKey: "unit" }],
    lookupSources,
  });

  const callOrder = [];
  const services = {
    createUnit: async (data) => {
      callOrder.push(`unit:${data.name}`);
      const rec = { id: "u_new_jar", ...data };
      lookupSources.units.push(rec);
      return rec;
    },
    createItemWithUnits: async (req) => {
      callOrder.push(`itemWithUnits:${req.item.name}:${req.baseUnit.unit}`);
      if (req.item.name === "صنف يفشل") {
        throw new Error("تضارب مفتاح الصنف");
      }
      const item = { id: "it_cream", ...req.item };
      const rel = { id: "rel_cream_jar", item: item.id, unit: req.baseUnit.unit, is_base: true, conversion_factor: 1 };
      lookupSources.items.push(item);
      lookupSources.itemUnitsRelations.push(rel);
      return { item, relations: [rel], baseRelation: rel };
    },
    createItem: async (data) => {
      callOrder.push(`item:${data.name}`);
      if (data.name === "صنف يفشل") {
        throw new Error("تضارب في الخادم");
      }
      const rec = { id: "it_new", ...data };
      lookupSources.items.push(rec);
      return rec;
    },
    createAccount: async (data) => {
      callOrder.push(`account:${data.name}:${data.account_set}`);
      const rec = { id: "acc_sup1", ...data };
      lookupSources.accounts.push(rec);
      return rec;
    },
    updateItemUnitRelation: async (id, data) => {
      callOrder.push(`updateRel:${id}:${data.unit}`);
      const rec = { id, ...data };
      return rec;
    },
    createItemUnitRelation: async (data) => {
      callOrder.push(`createRel:${data.item}:${data.unit}`);
      return { id: "rel_sub_new", ...data };
    },
  };

  const result = await executeMissingEntitiesPlan({ entries, services, lookupSources });

  // Tier 0 executed BEFORE Tier 1 item bundle & Tier 2 empty base assignment
  const unitIdx = callOrder.findIndex((s) => s.startsWith("unit:"));
  const itemIdx = callOrder.findIndex((s) => s.startsWith("itemWithUnits:قشطة طازجة:u_new_jar"));
  const baseRelIdx = callOrder.findIndex((s) => s.startsWith("updateRel:rel_cheese_empty:u_kg"));
  assert.ok(unitIdx >= 0 && itemIdx > unitIdx && baseRelIdx > itemIdx);

  // Partial failure isolated without losing successful items/links
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].entry.rawValue, "صنف يفشل");
  assert.equal(result.failed[0].message, "تضارب في الخادم");
  assert.ok(result.created.length >= 4);
  assert.ok(result.linked.length >= 1);

  // Alias map resolves "كيلو" -> existing u_kg immediately for re-binding
  const resolvedKilo = resolveExistingRecord("unit", "كيلو", lookupSources, result.aliasMap);
  assert.equal(resolvedKilo?.id, "u_kg");
});

test("parseVoucherPasteText handles header auto-skip, 1..5 columns, and Arabic digits", () => {
  const pasted = [
    "الصنف\tالوحدة\tالكمية\tالسعر\tملاحظة",
    "لبن جاموسي\tكجم\t١٠\t٢٨\tصباحي",
    "جبن أبيض\tكرتونة\t5\t420",
    "سمن بلدي\t3\t250",
    "622100000001\t12",
    "زبدة طبيعي",
  ].join("\n");

  const rows = parseVoucherPasteText(pasted);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0].values, {
    item: "لبن جاموسي",
    unit: "كجم",
    quantity: "10",
    unit_price: "28",
    notes: "صباحي",
  });
  assert.deepEqual(rows[1].values, {
    item: "جبن أبيض",
    unit: "كرتونة",
    quantity: "5",
    unit_price: "420",
    notes: "",
  });
  assert.deepEqual(rows[2].values, {
    item: "سمن بلدي",
    unit: "",
    quantity: "3",
    unit_price: "250",
    notes: "",
  });
  assert.deepEqual(rows[3].values, {
    item: "622100000001",
    unit: "",
    quantity: "12",
    unit_price: "",
    notes: "",
  });
  assert.deepEqual(rows[4].values, {
    item: "زبدة طبيعي",
    unit: "",
    quantity: "1",
    unit_price: "",
    notes: "",
  });
});

test("applyQuickEntryPasteMatrix captures dependent read-only enum values when parent fails to match", () => {
  const fields = [
    {
      key: "item",
      label: "الصنف",
      type: "enum",
      options: [{ value: "it_milk", label: "لبن" }],
    },
    {
      key: "unit",
      label: "الوحدة",
      type: "enum",
      isReadOnly: (row) => !row.item,
      getOptions: (row) => (row.item ? [{ value: "u_kg", label: "كيلوجرام" }] : []),
    },
    {
      key: "total",
      label: "الإجمالي",
      type: "number",
      isCalculated: true,
      readOnly: true,
    },
  ];
  const rows = [{ item: "", unit: "", total: "" }];
  const { unmatched } = applyQuickEntryPasteMatrix(rows, fields, [["صنف غير مسجل", "كيلو", "999"]]);

  assert.equal(unmatched.length, 2);
  assert.equal(unmatched[0].fieldKey, "item");
  assert.equal(unmatched[0].rawValue, "صنف غير مسجل");
  assert.equal(unmatched[0].rowNumber, 1);
  assert.equal(unmatched[1].fieldKey, "unit");
  assert.equal(unmatched[1].rawValue, "كيلو");
  assert.equal(unmatched[1].skippedReadOnly, true);
  // Calculated column must NOT be overwritten or flagged as unmatched
  assert.equal(rows[0].total, "");
});

test("Phase 4 wiring contract: all 7 pages wire missingEntities, wizard omits is_active, importmap synced", () => {
  const requiredPages = [
    "dailyTransactionsPage.js",
    "itemsPage.js",
    "itemUnitsRelationsPage.js",
    "accountsPage.js",
    "reorderLevelsPage.js",
    "productionDetailsPage.js",
  ];
  for (const name of requiredPages) {
    const src = fs.readFileSync(path.join(ROOT, "frontend/js/pages", name), "utf8");
    assert.ok(src.includes("missingEntities:"), `${name} should configure missingEntities`);
  }

  const vouchersSrc = fs.readFileSync(path.join(ROOT, "frontend/js/pages/vouchersPage.js"), "utf8");
  assert.ok(vouchersSrc.includes("openQuickEntryGridModal"), "vouchersPage should use unified openQuickEntryGridModal");
  assert.ok(vouchersSrc.includes("missingEntities:"), "vouchersPage quick entry grid should wire missingEntities");
  assert.ok(!vouchersSrc.includes("openVoucherPasteModal"), "vouchersPage should not use legacy textarea paste modal");

  const wizardSrc = fs.readFileSync(
    path.join(ROOT, "frontend/js/components/missingEntitiesWizardModal.js"),
    "utf8"
  );
  assert.ok(!wizardSrc.includes("name: \"is_active\""), "wizard must not expose is_active field");
  assert.ok(!wizardSrc.includes("createSwitchControl"), "wizard must not expose is_active toggle");
  assert.ok(wizardSrc.includes("item_family"), "wizard item card should include item_family");
  assert.ok(wizardSrc.includes("net_weight"), "wizard item card should include net_weight");
  assert.ok(wizardSrc.includes("barcode"), "wizard item card should include barcode");
  assert.ok(wizardSrc.includes("special_price"), "wizard item card should include all 4 prices");
  assert.ok(wizardSrc.includes("openItemCardModal"), "wizard item card should offer full item card modal");
  // Ensure every append(...) block with conditional `: null` wraps children in .filter(Boolean)
  const rawAppendBlocks = wizardSrc.match(/\.append\([^;]*\);/g) || [];
  for (const blk of rawAppendBlocks) {
    if (blk.includes(": null")) {
      assert.ok(blk.includes(".filter(Boolean)"), `append block with null must use .filter(Boolean): ${blk.slice(0, 80)}`);
    }
  }

  const qeModalSrc = fs.readFileSync(
    path.join(ROOT, "frontend/js/components/quickEntryGridModal.js"),
    "utf8"
  );
  assert.ok(qeModalSrc.includes("lastMissingBannerSignature"), "quickEntryGridModal must keep banner button DOM node stable across focusout");

  const indexHtml = fs.readFileSync(path.join(ROOT, "frontend/index.html"), "utf8");
  assert.ok(indexHtml.includes('"/js/utils/missingEntitiesEngine.js"'));
  assert.ok(indexHtml.includes('"/js/components/missingEntitiesWizardModal.js"'));
});
