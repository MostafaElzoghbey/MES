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

  // 1. barcodeGuard.assertUniqueBarcode fails closed when items or itemUnitsRelations throws
  const bg = loadHookModule("backend/pb_hooks/barcodeGuard.js", {
    $app: {
      findCollectionByNameOrId: () => ({ fields: { getByName: () => ({}) } }),
      findRecordsByFilter: () => { throw dbBoom; },
    },
  });
  assert.throws(
    () => bg.exports.assertUniqueBarcode(
      {
        findCollectionByNameOrId: () => ({ fields: { getByName: () => ({}) } }),
        findRecordsByFilter: () => { throw dbBoom; },
      },
      "622111222"
    ),
    /تعذر التحقق من تفرد الباركود/
  );
  assert.throws(
    () => bg.exports.assertUniqueItemCode(
      {
        findCollectionByNameOrId: () => { throw dbBoom; },
      },
      "SKU-1"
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
  assert.match(recipeModalSrc, /if \(!opId\) return undefined;\s*\n\s*const op = [\s\S]*?if \(!op\) return \[\];\s*\n\s*const raw = side === "from" \? op\.allowed_from_sets : op\.allowed_to_sets;\s*\n\s*return Array\.isArray\(raw\) \? raw\.filter\(Boolean\) : \[\];/);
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
      subUnits: [{ id: "rel_1" }],
      expectedSubUnitIds: ["rel_1", "rel_2"],
    });
    assert.equal(capturedPath, "/api/items-with-units/it_1");
    assert.equal(capturedOpts.method, "PUT");
    const body = JSON.parse(capturedOpts.body);
    assert.deepEqual(body.expectedSubUnitIds, ["rel_1", "rel_2"]);
    assert.deepEqual(body.subUnits, [{ id: "rel_1" }]);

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
    parseSubUnits: (arr) => (Array.isArray(arr) ? arr : []),
  });

  const draft = { uom_group: "grp_1", base_unit: "", sub_units: [] };
  handler(draft, "uom_group");
  assert.equal(draft.base_unit, "u_kg");
  assert.deepEqual(
    JSON.parse(JSON.stringify(draft.sub_units)),
    [{ unit: "u_box", conversion_factor: 12 }]
  );

  // Clearing uom_group clears the copied base and sub-unit data
  draft.uom_group = "";
  handler(draft, "uom_group");
  assert.equal(draft.base_unit, "");
  assert.deepEqual(JSON.parse(JSON.stringify(draft.sub_units)), []);

  // Initial carry-over pass (key === null) with no group preserves manually carried-over base_unit
  const manualDraft = { uom_group: "", base_unit: "u_piece", sub_units: [] };
  handler(manualDraft, null);
  assert.equal(manualDraft.base_unit, "u_piece");
});
