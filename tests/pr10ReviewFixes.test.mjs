import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { pbClient } from "../frontend/js/api/pbClient.js";
import { itemsService } from "../frontend/js/services/itemsService.js";
import { mergeUomTemplateSubUnits } from "../frontend/js/components/itemCardModal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadHookModule(relPath, mocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const src = fs.readFileSync(fullPath, "utf8");
  class BadRequestError extends Error {
    constructor(msg) {
      super(msg);
      this.name = "BadRequestError";
    }
  }
  const moduleObj = { exports: {} };
  const handlers = { onRecordDelete: null, onRecordValidate: null };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    __hooks: path.join(ROOT, "backend/pb_hooks"),
    BadRequestError,
    require: (modPath) => {
      const base = path.basename(modPath);
      if (mocks.modules && mocks.modules[base]) return mocks.modules[base];
      return loadHookModule(path.join("backend/pb_hooks", base), mocks).exports;
    },
    $app: mocks.$app,
    onRecordValidate: (fn) => { handlers.onRecordValidate = fn; },
    onRecordCreateRequest: () => {},
    onRecordDeleteRequest: () => {},
    onRecordDelete: (fn) => { handlers.onRecordDelete = fn; },
    onRecordAfterCreateSuccess: () => {},
    console,
  };
  vm.runInNewContext(src, sandbox, { filename: fullPath });
  return { exports: moduleObj.exports, handlers, BadRequestError };
}

test("itemsService.saveWithUnits omits absent notes, prices, barcodes, and subUnits on partial updates", async () => {
  const origSave = pbClient.saveItemWithUnits;
  let captured = null;
  pbClient.saveItemWithUnits = async (arg) => {
    captured = arg;
    return { item: { id: "it1" }, relations: [] };
  };
  try {
    await itemsService.saveWithUnits({
      existingItemId: "it1",
      item: { name: "جبن أبيض معدل" },
      baseUnit: { unit: "u1" },
      subUnits: [{ id: "rel_sub_1" }],
    });
    assert.deepEqual(captured, {
      existingItemId: "it1",
      item: { name: "جبن أبيض معدل" },
      baseUnit: { unit: "u1" },
      subUnits: [{ id: "rel_sub_1" }],
    });
    assert.equal(Object.prototype.hasOwnProperty.call(captured.baseUnit, "notes"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(captured.subUnits[0], "notes"), false);

    // Reject non-array subUnits client-side before sending
    await assert.rejects(
      () => itemsService.saveWithUnits({ existingItemId: "it1", item: { name: "س" }, subUnits: null }),
      /مصفوفة/
    );
  } finally {
    pbClient.saveItemWithUnits = origSave;
  }
});

test("mergeUomTemplateSubUnits omits the destination base from saved and template rows", () => {
  const merged = mergeUomTemplateSubUnits({
    baseUnitId: "box",
    existingDrafts: [
      { id: "rel_box", unit: "box", conversion_factor: "12" },
      { id: "rel_pallet", unit: "pallet", conversion_factor: "120", barcode: "PALLET" },
    ],
    templateSubs: [
      { unit: "box", conversion_factor: 1 },
      { unit: "pallet", conversion_factor: 10 },
    ],
  });
  assert.deepEqual(merged.map(({ id, unit, conversion_factor, barcode }) =>
    ({ id, unit, conversion_factor, barcode })), [
    { id: "rel_pallet", unit: "pallet", conversion_factor: "10", barcode: "PALLET" },
  ]);
});

test("mergeUomTemplateSubUnits preserves saved IDs, prices, barcodes, locked rows, and manual drafts", () => {
  const existingDrafts = [
    { unit: "u_plain", conversion_factor: "24" },
    {
      id: "rel_carton",
      unit: "u_carton",
      conversion_factor: "12",
      purchase_price: "100",
      retail_price: "150",
      wholesale_price: "130",
      special_price: "120",
      barcode: "BC-CARTON",
      showPrices: true,
      fromTemplate: false,
      touched: {},
    },
    {
      id: "rel_locked",
      unit: "u_used",
      conversion_factor: "6",
      purchase_price: "55",
      retail_price: "",
      wholesale_price: "",
      special_price: "",
      barcode: "BC-USED",
      showPrices: true,
      fromTemplate: false,
      touched: {},
    },
    {
      id: "",
      unit: "u_manual",
      conversion_factor: "4",
      purchase_price: "33",
      retail_price: "",
      wholesale_price: "",
      special_price: "",
      barcode: "",
      showPrices: true,
      fromTemplate: false,
      touched: { purchase_price: true },
    },
    {
      id: "",
      unit: "u_old_tpl",
      conversion_factor: "2",
      purchase_price: "",
      retail_price: "",
      wholesale_price: "",
      special_price: "",
      barcode: "",
      showPrices: false,
      fromTemplate: true,
      touched: {},
    },
  ];

  const merged = mergeUomTemplateSubUnits({
    existingDrafts,
    templateSubs: [
      { unit: "u_carton", conversion_factor: 24 },
      { unit: "u_used", conversion_factor: 99 }, // locked -> must keep factor 6!
      { unit: "u_pallet", conversion_factor: 100 }, // new from template
    ],
    lockedUnitIds: ["u_used"],
  });

  const carton = merged.find((r) => r.unit === "u_carton");
  assert.equal(carton.id, "rel_carton", "Matching relation ID must be preserved");
  assert.equal(carton.purchase_price, "100", "Matching prices must be preserved");
  assert.equal(carton.barcode, "BC-CARTON", "Matching barcode must be preserved");
  assert.equal(carton.conversion_factor, "24", "Unlocked matching factor updates from template");
  assert.equal(carton.touched.conversion_factor, true);

  const locked = merged.find((r) => r.unit === "u_used");
  assert.equal(locked.id, "rel_locked");
  assert.equal(locked.conversion_factor, "6", "Locked unit factor must not be overwritten by template");
  assert.equal(locked.barcode, "BC-USED");

  assert.equal(merged.find((r) => r.unit === "u_plain")?.conversion_factor, "24");
  const manual = merged.find((r) => r.unit === "u_manual");
  assert.ok(manual, "Manual unsaved draft with custom prices must be preserved");
  assert.equal(manual.purchase_price, "33");

  const newTpl = merged.find((r) => r.unit === "u_pallet");
  assert.ok(newTpl, "New template unit must be added");
  assert.equal(newTpl.fromTemplate, true, "New template rows must be flagged fromTemplate: true");
  assert.equal(newTpl.id, "");

  assert.equal(merged.find((r) => r.unit === "u_old_tpl"), undefined, "Old unedited template row is replaced");
});

test("backend barcode, normalization, and delete guards fail closed with Arabic errors on unexpected DB/JSON failures", () => {
  const dbBoom = new Error("SQLITE_BUSY: database is locked");

  // 1. barcodeGuard.assertUniqueBarcode fails closed for BOTH items and itemUnitsRelations separately
  const bg = loadHookModule("backend/pb_hooks/barcodeGuard.js", { $app: {} });
  for (const failingCollection of ["items", "itemUnitsRelations"]) {
    assert.throws(
      () => bg.exports.assertUniqueBarcode(
        {
          findCollectionByNameOrId: () => ({ fields: { getByName: () => ({}) } }),
          findRecordsByFilter: (colName) => {
            if (colName === failingCollection) throw dbBoom;
            return [];
          },
        },
        "622111222"
      ),
      failingCollection === "items"
        ? /تعذر التحقق من تفرد الباركود في جدول الأصناف/
        : /تعذر التحقق من تفرد الباركود في جدول وحدات الأصناف/
    );
  }
  assert.throws(
    () => bg.exports.assertUniqueItemCode(
      {
        findCollectionByNameOrId: () => { throw dbBoom; },
      },
      "SKU-1"
    ),
    /تعذر التحقق من تفرد كود الصنف/
  );
  assert.throws(
    () => bg.exports.assertUniqueItemCode(
      {
        findCollectionByNameOrId: () => ({ fields: { getByName: () => ({}) } }),
        findRecordsByFilter: () => { throw dbBoom; },
      },
      "SKU-2"
    ),
    /تعذر التحقق من تفرد كود الصنف/
  );

  // 2. arabicNormalize.assertUniqueNormalizedName fails closed on DB errors
  const an = loadHookModule("backend/pb_hooks/arabicNormalize.js", { $app: {} });
  assert.throws(
    () => an.exports.assertUniqueNormalizedName(
      { findAllRecords: () => { throw dbBoom; } },
      "items",
      "جبن أبيض",
      "",
      "صنف"
    ),
    /تعذر التحقق من عدم تكرار اسم/
  );

  // 3. units.pb.js onRecordDelete fails closed on DB error and corrupt uomGroups JSON
  const unitsHookDb = loadHookModule("backend/pb_hooks/units.pb.js", {
    $app: {
      findCollectionByNameOrId: () => { throw dbBoom; },
    },
  });
  assert.throws(
    () => unitsHookDb.handlers.onRecordDelete({ record: { id: "u1" }, next: () => "ALLOWED" }),
    /تعذر التحقق/
  );

  const unitsHookBadJson = loadHookModule("backend/pb_hooks/units.pb.js", {
    $app: {
      findCollectionByNameOrId: (name) => (name === "uomGroups" ? { name } : null),
      findAllRecords: () => [{
        getString: (k) => (k === "name" ? "قالب تالف" : k === "base_unit" ? "u9" : "{bad-json"),
      }],
    },
  });
  assert.throws(
    () => unitsHookBadJson.handlers.onRecordDelete({ record: { id: "u1" }, next: () => "ALLOWED" }),
    /قالب الوحدات/
  );

  // 4. itemUnitsRelations.pb.js onRecordDelete fails closed on dailyTransactions DB error
  const iurHook = loadHookModule("backend/pb_hooks/itemUnitsRelations.pb.js", {
    $app: {
      findCollectionByNameOrId: (name) => (name === "dailyTransactions" ? { name } : null),
      findRecordsByFilter: () => { throw dbBoom; },
    },
  });
  assert.throws(
    () => iurHook.handlers.onRecordDelete({
      record: { getString: (k) => (k === "item" ? "i1" : "u1") },
      next: () => "ALLOWED",
    }),
    /سجل الحركات اليومية/
  );

  // 5. uomGroups.pb.js onRecordDelete fails closed on items DB error
  const uomHook = loadHookModule("backend/pb_hooks/uomGroups.pb.js", {
    $app: {
      findCollectionByNameOrId: () => { throw dbBoom; },
    },
  });
  assert.throws(
    () => uomHook.handlers.onRecordDelete({ record: { id: "g1" }, next: () => "ALLOWED" }),
    /تعذر التحقق من ارتباط قالب الوحدات/
  );
});

test("productionDetailsPage exposes getDefaultAccountsForRecipeRole and getOperationTypeOptionsForRole without ReferenceError", () => {
  const src = fs.readFileSync(path.join(ROOT, "frontend/js/pages/productionDetailsPage.js"), "utf8");
  assert.match(src, /import\s*\{[\s\S]*getDefaultAccountsForRecipeRole[\s\S]*\}\s*from\s*"\.\.\/services\/productionDetailsService\.js"/);
  assert.match(src, /function getOperationTypeOptionsForRole\(role,\s*selectedId = ""\)/);

  const recipeModalSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/recipeFormModal.js"), "utf8");
  assert.match(recipeModalSrc, /resolveProductionOperationRoles\(dataCtx\.operationTypes\)\[role\]\?\.operationType/);
  assert.match(recipeModalSrc, /if \(!op\) return \[\];/);
  assert.match(recipeModalSrc, /if \(saving && !savedSuccessfully\) return false;/);
});

test("itemsService.saveWithUnits forwards expectedSubUnitIds through pbClient.saveItemWithUnits into the HTTP body", async () => {
  const origRequest = pbClient.request;
  let capturedPath = "";
  let capturedOpts = null;
  pbClient.request = async (reqPath, opts) => {
    capturedPath = reqPath;
    capturedOpts = opts;
    return { item: { id: "it_1" }, relations: [] };
  };
  try {
    await itemsService.saveWithUnits({
      existingItemId: "it_1",
      item: { name: "صنف محدث" },
      baseUnit: { unit: "u_1" },
      subUnits: [{ id: "rel_1", expectedUnit: "u_box", expectedUpdated: "2026-12-30 01:00:00Z" }],
      expectedSubUnitIds: ["rel_1", "rel_2"],
    });
    assert.equal(capturedPath, "/api/items-with-units/it_1");
    assert.equal(capturedOpts.method, "PUT");
    const body = JSON.parse(capturedOpts.body);
    assert.deepEqual(body.expectedSubUnitIds, ["rel_1", "rel_2"]);
    assert.deepEqual(body.subUnits, [{ id: "rel_1", expectedUnit: "u_box", expectedUpdated: "2026-12-30 01:00:00Z" }]);

    // Omit expectedSubUnitIds when not supplied
    await itemsService.saveWithUnits({
      existingItemId: "it_1",
      item: { name: "صنف محدث" },
      baseUnit: { unit: "u_1" },
    });
    const bodyWithoutToken = JSON.parse(capturedOpts.body);
    assert.equal(Object.prototype.hasOwnProperty.call(bodyWithoutToken, "expectedSubUnitIds"), false);
  } finally {
    pbClient.request = origRequest;
  }
});

test("itemsPage quickEntry clears copied base_unit and sub_units when uom_group is cleared", () => {
  const src = fs.readFileSync(path.join(ROOT, "frontend/js/pages/itemsPage.js"), "utf8");
  const match = src.match(/onFieldChange:\s*(\(draft,\s*key\)\s*=>\s*\{[\s\S]*?\n\s*\}),\s*\n\s*validate:/);
  assert.ok(match, "Expected onFieldChange handler on itemsPage quickEntry");

  const handler = vm.runInNewContext(`(${match[1]})`, {
    state: {
      uomGroups: [
        { id: "grp_1", base_unit: "u_kg", sub_units: [{ unit: "u_box", conversion_factor: 12 }] },
      ],
    },
    normalizeText: (v) => String(v ?? "").trim(),
    parseSubUnits: (arr) => (Array.isArray(arr) ? arr : []),
  });

  const draft = { uom_group: "grp_1", base_unit: "", sub_units: [] };
  handler(draft, "uom_group");
  assert.equal(draft.base_unit, "u_kg");
  assert.deepEqual(
    JSON.parse(JSON.stringify(draft.sub_units)),
    [{ unit: "u_box", conversion_factor: 12 }]
  );

  // Changing base_unit away from the selected template clears the template and derived sub-units
  draft.base_unit = "u_liter";
  handler(draft, "base_unit");
  assert.equal(draft.uom_group, "");
  assert.deepEqual(JSON.parse(JSON.stringify(draft.sub_units)), []);

  // Reapply template, then clear uom_group
  draft.uom_group = "grp_1";
  handler(draft, "uom_group");
  assert.equal(draft.base_unit, "u_kg");
  draft.uom_group = "";
  handler(draft, "uom_group");
  assert.equal(draft.base_unit, "");
  assert.deepEqual(JSON.parse(JSON.stringify(draft.sub_units)), []);

  // Initial carry-over pass (key === null) with no group preserves manually carried-over base_unit
  const manualDraft = {
    uom_group: "",
    base_unit: "u_piece",
    sub_units: [{ unit: "u_box", conversion_factor: 12, purchase_price: 50, barcode: "BC-OLD-1" }],
  };
  handler(manualDraft, null);
  assert.equal(manualDraft.base_unit, "u_piece");
  assert.deepEqual(
    JSON.parse(JSON.stringify(manualDraft.sub_units)),
    [{ unit: "u_box", conversion_factor: 12, purchase_price: 50, barcode: "" }]
  );
});

test("itemsPage quickEntry exposes full item, base-unit, and sub-unit fields including special_price and barcodes", () => {
  const src = fs.readFileSync(path.join(ROOT, "frontend/js/pages/itemsPage.js"), "utf8");
  const qeStart = src.indexOf("quickEntry: {");
  assert.ok(qeStart > 0);
  const qeSlice = src.slice(qeStart, src.indexOf("primaryAction:", qeStart));

  for (const key of [
    "name",
    "item_set",
    "item_family",
    "net_weight",
    "item_code",
    "barcode",
    "uom_group",
    "base_unit",
    "purchase_price",
    "retail_price",
    "wholesale_price",
    "special_price",
    "base_barcode",
    "sub_units",
    "notes",
  ]) {
    assert.match(qeSlice, new RegExp(`key:\\s*"${key}"`), `quickEntry must include field ${key}`);
  }

  // onCreateRow forwards all fields (including special_price, retail_price, and barcodes)
  assert.match(qeSlice, /item_code:\s*record\.item_code/);
  assert.match(qeSlice, /barcode:\s*record\.barcode/);
  assert.match(qeSlice, /special_price:\s*record\.special_price/);
  assert.match(qeSlice, /barcode:\s*record\.base_barcode/);
  assert.match(qeSlice, /retail_price:\s*s\.retail_price/);
  assert.match(qeSlice, /special_price:\s*s\.special_price/);
  assert.match(qeSlice, /barcode:\s*s\.barcode/);
});

test("itemBundleHelper treats Arabic-digit price-only rows as content and validates expectedBaseUnitId", () => {
  function makeMockApp({ items = [], relations = [] } = {}) {
    const col = (name, fieldNames) => ({
      name,
      fields: { getByName: (f) => (fieldNames.includes(f) ? {} : null) },
    });
    const wrapRec = (obj) => {
      const data = { ...obj };
      return {
        id: data.id || `id_${Math.random().toString(36).slice(2, 8)}`,
        getString: (k) => String(data[k] ?? ""),
        getBool: (k) => Boolean(data[k]),
        set: (k, v) => { data[k] = v; },
        publicExport: () => ({ ...data }),
      };
    };
    const itemRecs = items.map(wrapRec);
    const relRecs = relations.map(wrapRec);
    const txApp = {
      findCollectionByNameOrId: (name) => {
        if (name === "items") return col("items", ["name", "item_set", "item_family", "uom_group", "item_code", "barcode", "net_weight", "notes", "is_active"]);
        if (name === "itemUnitsRelations") return col("itemUnitsRelations", ["item", "unit", "is_base", "conversion_factor", "purchase_price", "retail_price", "wholesale_price", "special_price", "barcode", "notes"]);
        return null;
      },
      findRecordById: (name, id) => {
        if (name === "items") return itemRecs.find((r) => r.id === id) || null;
        return null;
      },
      findRecordsByFilter: (name, _filter, _sort, _limit, _offset, params = {}) => {
        if (name === "itemUnitsRelations") return relRecs.filter((r) => r.getString("item") === params.item);
        return [];
      },
      db: () => ({ newQuery: () => ({ bind: () => ({ execute: () => {} }) }) }),
      save: () => {},
      delete: () => {},
    };
    const helper = loadHookModule("backend/pb_hooks/itemBundleHelper.js", { $app: txApp });
    const app = { runInTransaction: (fn) => fn(txApp) };
    return { app, helper };
  }

  const arabicOnly = makeMockApp();
  assert.throws(
    () => arabicOnly.helper.exports.saveItemWithUnitsTransaction(arabicOnly.app, {
      payload: {
        item: { name: "صنف عربي" },
        baseUnit: { unit: "u_kg" },
        subUnits: [{ purchase_price: "١٢٠" }],
      },
    }),
    /يرجى اختيار الوحدة في السطر الفرعي/
  );

  const staleBase = makeMockApp({
    items: [{ id: "it_1", name: "صنف قديم", item_set: "", notes: "" }],
    relations: [
      { id: "rel_base", item: "it_1", unit: "u_kg", is_base: true, conversion_factor: 1 },
    ],
  });
  assert.throws(
    () => staleBase.helper.exports.saveItemWithUnitsTransaction(staleBase.app, {
      existingItemId: "it_1",
      payload: {
        item: { name: "صنف قديم" },
        expectedBaseUnitId: "u_other",
        subUnits: [],
      },
    }),
    /تغيرت الوحدة الأساسية للصنف/
  );

  const staleSub = makeMockApp({
    items: [{ id: "it_2", name: "صنف فرعي", item_set: "", notes: "" }],
    relations: [
      { id: "rel_base2", item: "it_2", unit: "u_kg", is_base: true, conversion_factor: 1 },
      { id: "rel_sub2", item: "it_2", unit: "u_box", is_base: false, conversion_factor: 12, updated: "2026-12-30 01:00:00Z" },
    ],
  });
  assert.throws(
    () => staleSub.helper.exports.saveItemWithUnitsTransaction(staleSub.app, {
      existingItemId: "it_2",
      payload: {
        item: { name: "صنف فرعي" },
        subUnits: [{ id: "rel_sub2", expectedUnit: "u_other", purchase_price: 99 }],
      },
    }),
    /تغيرت بيانات إحدى الوحدات الفرعية/
  );
  assert.throws(
    () => staleSub.helper.exports.saveItemWithUnitsTransaction(staleSub.app, {
      existingItemId: "it_2",
      payload: {
        item: { name: "صنف فرعي" },
        subUnits: [{ id: "rel_sub2", expectedUpdated: "2026-12-29 00:00:00Z", purchase_price: 99 }],
      },
    }),
    /تغيرت بيانات إحدى الوحدات الفرعية/
  );
});
