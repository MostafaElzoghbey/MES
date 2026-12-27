import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OUTPUT_PRODUCT_TYPES,
  buildProductionDetailBody,
  countPopulatedRecipeLines,
  formatRecipeLinesForExcel,
  getAllowedAccountsForRecipeRole,
  getDefaultAccountsForRecipeRole,
  getOutputTargetKey,
  isPopulatedRecipeLine,
  parsePositiveRecipeQuantity,
  parseRecipeLines,
  parseRecipeLinesFromExcel,
  prepareProductionDetailSaveBody,
  resolveProductionOperationRoles,
  validateProductionDetailPayload,
} from "../frontend/js/services/productionDetailsService.js";

const SETS = [
  { id: "set_wh", name: "مخزن", is_active: true, is_stock_holding: true },
  { id: "set_mfg", name: "تصنيع", is_active: true, is_stock_holding: false },
  { id: "set_cus", name: "عميل", is_active: true, is_stock_holding: false },
];

const ACCOUNTS = [
  { id: "acc_main", name: "مخزن الخامات الرئيسي", account_set: "set_wh", is_active: true },
  { id: "acc_line_wh", name: "مخزن التشغيل", account_set: "set_wh", is_active: true },
  { id: "acc_fg", name: "مخزن المنتج التام", account_set: "set_wh", is_active: true },
  { id: "acc_op", name: "حساب تشغيل", account_set: "set_mfg", is_active: true },
  { id: "acc_cus", name: "عميل 1", account_set: "set_cus", is_active: true },
  { id: "acc_inactive", name: "مخزن معطل", account_set: "set_wh", is_active: false },
];

const OPERATION_TYPES = [
  {
    id: "op_issue",
    name: "صرف خامات للإنتاج",
    tone: "issue",
    allowed_from_sets: ["set_wh"],
    allowed_to_sets: ["set_wh", "set_mfg"],
    default_from_account: "acc_main",
    default_to_account: "acc_line_wh",
    is_active: true,
  },
  {
    id: "op_prod",
    name: "إنتاج",
    tone: "production",
    allowed_from_sets: ["set_mfg", "set_wh"],
    allowed_to_sets: ["set_wh"],
    default_from_account: "acc_op",
    default_to_account: "acc_fg",
    is_active: true,
  },
];

const ITEMS = [
  { id: "itm_milk", name: "لبن خام", item_set: "set_raw", is_active: true },
  { id: "itm_cheese", name: "جبن قريش", item_set: "set_fg", is_active: true },
  { id: "itm_whey", name: "شرش لبن", item_set: "set_fg", is_active: true },
  { id: "itm_pkg", name: "طبق تعبئة", item_set: "set_pkg", is_active: true },
  { id: "itm_pkg_2", name: "غطاء عبوة", item_set: "set_pkg", is_active: true },
];

const RELATIONS = [
  { id: "rel_1", item: "itm_milk", unit: "unit_kg", conversion_factor: 1, is_base: true },
  { id: "rel_2", item: "itm_cheese", unit: "unit_kg", conversion_factor: 1, is_base: true },
  { id: "rel_3", item: "itm_cheese", unit: "unit_pack", conversion_factor: 0.5, is_base: false },
  { id: "rel_4", item: "itm_whey", unit: "unit_kg", conversion_factor: 1, is_base: true },
  { id: "rel_5", item: "itm_pkg", unit: "unit_piece", conversion_factor: 1, is_base: true },
  { id: "rel_6", item: "itm_pkg_2", unit: "unit_piece", conversion_factor: 1, is_base: true },
];

const CTX = {
  items: ITEMS,
  accounts: ACCOUNTS,
  accountSets: SETS,
  operationTypes: OPERATION_TYPES,
  itemUnitsRelations: RELATIONS,
  existingRecords: [{ id: "pd_1", name: "جبن قريش" }],
};

test("productionDetails helpers parse lines, target keys, operation roles, and allowed accounts", () => {
  assert.deepEqual(OUTPUT_PRODUCT_TYPES, ["منتج أساسي", "منتج فرعي"]);
  assert.equal(parsePositiveRecipeQuantity("١٢.٥"), 12.5);
  assert.equal(parsePositiveRecipeQuantity(""), null);
  assert.equal(getOutputTargetKey("itm_cheese", "unit_kg"), "itm_cheese::unit_kg");

  const roles = resolveProductionOperationRoles(OPERATION_TYPES);
  assert.equal(roles.input.name, "صرف خامات للإنتاج");
  assert.equal(roles.packaging.name, "صرف خامات للإنتاج");
  assert.equal(roles.output.name, "إنتاج");

  const inputAllowed = getAllowedAccountsForRecipeRole(ACCOUNTS, SETS, OPERATION_TYPES, "input");
  assert.deepEqual(
    inputAllowed.fromAccounts.map((a) => a.id),
    ["acc_main", "acc_line_wh", "acc_fg"]
  );

  const outputAllowed = getAllowedAccountsForRecipeRole(ACCOUNTS, SETS, OPERATION_TYPES, "output");
  assert.deepEqual(
    outputAllowed.toAccounts.map((a) => a.id),
    ["acc_main", "acc_line_wh", "acc_fg"]
  );

  const inputDefs = getDefaultAccountsForRecipeRole(ACCOUNTS, SETS, OPERATION_TYPES, "input");
  assert.deepEqual(inputDefs, { from_account: "acc_main", to_account: "acc_line_wh" });

  const parsedOut = parseRecipeLines(
    JSON.stringify([{ item: " itm_cheese ", unit: " unit_kg ", default_quantity: "٥", from_account: "acc_op", to_account: "acc_fg" }]),
    { role: "output" }
  );
  assert.equal(parsedOut.length, 1);
  assert.equal(parsedOut[0].default_quantity, 5);
  assert.equal(parsedOut[0].output_type, "منتج أساسي");
});

test("validateProductionDetailPayload enforces outputs type, linked packaging target, and excludes production_line", () => {
  // Missing name
  const noName = validateProductionDetailPayload({ name: "  " }, CTX);
  assert.equal(noName.valid, false);
  assert.match(noName.errors[0], /اسم وصفة التصنيع/);

  // Duplicate name
  const dup = validateProductionDetailPayload(
    {
      name: "جبن قريش",
      input_items: [{ item: "itm_milk", unit: "unit_kg", default_quantity: 10, from_account: "acc_main", to_account: "acc_line_wh" }],
      output_items: [{ item: "itm_cheese", unit: "unit_kg", default_quantity: 2, output_type: "منتج أساسي", from_account: "acc_op", to_account: "acc_fg" }],
    },
    CTX
  );
  assert.equal(dup.valid, false);
  assert.match(dup.errors[0], /مستخدم بالفعل/);

  // Invalid output_type rejected
  const badOutType = validateProductionDetailPayload(
    {
      name: "وصفة تصنيف خاطئ",
      input_items: [{ item: "itm_milk", unit: "unit_kg", default_quantity: 10, from_account: "acc_main", to_account: "acc_line_wh" }],
      output_items: [{ item: "itm_cheese", unit: "unit_kg", default_quantity: 2, output_type: "خام", from_account: "acc_op", to_account: "acc_fg" }],
    },
    CTX
  );
  assert.equal(badOutType.valid, false);
  assert.match(badOutType.errors.join(" "), /منتج أساسي أو منتج فرعي/);

  // Packaging without target_output_item rejected
  const missingTarget = validateProductionDetailPayload(
    {
      name: "وصفة بلا مخرج للتعبئة",
      input_items: [{ item: "itm_milk", unit: "unit_kg", default_quantity: 10, from_account: "acc_main", to_account: "acc_line_wh" }],
      output_items: [{ item: "itm_cheese", unit: "unit_kg", default_quantity: 2, output_type: "منتج أساسي", from_account: "acc_op", to_account: "acc_fg" }],
      packaging_items: [{ item: "itm_pkg", unit: "unit_piece", default_quantity: 1, from_account: "acc_main", to_account: "acc_line_wh" }],
    },
    CTX
  );
  assert.equal(missingTarget.valid, false);
  assert.match(missingTarget.errors.join(" "), /المنتج المخرج المرتبط/);

  // Packaging targeting an output NOT in output_items rejected
  const missingTargetMatch = validateProductionDetailPayload(
    {
      name: "وصفة بمخرج غير موجود",
      input_items: [{ item: "itm_milk", unit: "unit_kg", default_quantity: 10, from_account: "acc_main", to_account: "acc_line_wh" }],
      output_items: [{ item: "itm_cheese", unit: "unit_kg", default_quantity: 2, output_type: "منتج أساسي", from_account: "acc_op", to_account: "acc_fg" }],
      packaging_items: [{ item: "itm_pkg", unit: "unit_piece", target_output_item: "itm_whey", target_output_unit: "unit_kg", default_quantity: 1, from_account: "acc_main", to_account: "acc_line_wh" }],
    },
    CTX
  );
  assert.equal(missingTargetMatch.valid, false);
  assert.match(missingTargetMatch.errors.join(" "), /غير موجود ضمن المخرجات/);

  // Disallowed warehouse set rejected
  const badWarehouse = validateProductionDetailPayload(
    {
      name: "وصفة مخزن غير مسموح",
      input_items: [{ item: "itm_milk", unit: "unit_kg", default_quantity: 10, from_account: "acc_main", to_account: "acc_cus" }],
      output_items: [{ item: "itm_cheese", unit: "unit_kg", default_quantity: 2, from_account: "acc_op", to_account: "acc_fg" }],
    },
    CTX
  );
  assert.equal(badWarehouse.valid, false);
  assert.match(badWarehouse.errors.join(" "), /غير متاح لدور/);

  // Multi-output + multi-packaging explicitly linked per output passes and builds clean body without production_line
  const validPayload = {
    name: "  جبن   قريش  مع  شرش ",
    production_line: "should_be_ignored",
    input_items: [
      { item: "itm_milk", unit: "unit_kg", default_quantity: "١٠", from_account: "acc_main", to_account: "acc_line_wh" },
    ],
    output_items: [
      { item: "itm_cheese", unit: "unit_kg", output_type: "منتج أساسي", default_quantity: 2, from_account: "acc_op", to_account: "acc_fg" },
      { item: "itm_whey", unit: "unit_kg", output_type: "منتج فرعي", default_quantity: 5, from_account: "acc_op", to_account: "acc_fg" },
    ],
    packaging_items: [
      { item: "itm_pkg", unit: "unit_piece", target_output_item: "itm_cheese", target_output_unit: "unit_kg", default_quantity: 1, from_account: "acc_main", to_account: "acc_line_wh" },
      { item: "itm_pkg_2", unit: "unit_piece", target_output_item: "itm_cheese", target_output_unit: "unit_kg", default_quantity: 1, from_account: "acc_main", to_account: "acc_line_wh" },
    ],
    notes: "  وصفة   ممتازة ",
  };

  const validRes = validateProductionDetailPayload(validPayload, CTX);
  assert.equal(validRes.valid, true, JSON.stringify(validRes.errors));

  const body = buildProductionDetailBody(validPayload, CTX);
  assert.equal(body.name, "جبن قريش مع شرش");
  assert.equal("production_line" in body, false);
  assert.equal(body.output_items[0].output_type, "منتج أساسي");
  assert.equal(body.output_items[1].output_type, "منتج فرعي");
  assert.equal(body.packaging_items.length, 2);
  assert.equal(body.packaging_items[0].target_output_item, "itm_cheese");
  assert.equal(body.notes, "وصفة ممتازة");
  assert.equal(body.input_operation_type, "op_issue");
  assert.equal(body.output_operation_type, "op_prod");
  assert.equal(body.packaging_operation_type, "op_issue");

  // Excel round-trip preserves readable item/unit/account names & types
  const excelCtx = {
    items: ITEMS,
    units: [
      { id: "unit_kg", name: "كيلو" },
      { id: "unit_piece", name: "قطعة" },
    ],
    accounts: ACCOUNTS,
  };
  const outText = formatRecipeLinesForExcel(body.output_items, "output", excelCtx);
  assert.match(outText, /جبن قريش \| كيلو \| 2 \| منتج أساسي/);
  assert.match(outText, /شرش لبن \| كيلو \| 5 \| منتج فرعي/);
  const parsedOutExcel = parseRecipeLinesFromExcel(outText, "output", excelCtx);
  assert.equal(parsedOutExcel.length, 2);
  assert.equal(parsedOutExcel[0].item, "itm_cheese");
  assert.equal(parsedOutExcel[1].output_type, "منتج فرعي");

  const pkgText = formatRecipeLinesForExcel(body.packaging_items, "packaging", excelCtx);
  assert.match(pkgText, /طبق تعبئة \| قطعة \| 1 \| جبن قريش \(كيلو\)/);
  const parsedPkgExcel = parseRecipeLinesFromExcel(pkgText, "packaging", excelCtx);
  assert.equal(parsedPkgExcel.length, 2);
  assert.equal(parsedPkgExcel[0].target_output_item, "itm_cheese");
  assert.equal(parsedPkgExcel[0].target_output_unit, "unit_kg");
});

test("buildProductionDetailBody throws on invalid payloads instead of silently zeroing quantities", () => {
  assert.throws(
    () =>
      buildProductionDetailBody(
        {
          name: "وصفة فاسدة",
          input_items: [
            { item: "itm_milk", unit: "unit_kg", default_quantity: "abc", from_account: "acc_main", to_account: "acc_line_wh" },
          ],
          output_items: [
            { item: "itm_cheese", unit: "unit_kg", default_quantity: -3, from_account: "acc_op", to_account: "acc_fg" },
          ],
        },
        CTX
      ),
    (err) => {
      assert.ok(Array.isArray(err.validationErrors) && err.validationErrors.length > 0);
      assert.ok(err.fieldErrors);
      return true;
    }
  );
});

test("allowed accounts fail closed when operation types are missing or unconfigured", () => {
  const noOps = getAllowedAccountsForRecipeRole(ACCOUNTS, SETS, [], "input");
  assert.equal(noOps.fromAccounts.length, 0);
  assert.equal(noOps.toAccounts.length, 0);

  // Stored accounts of the record being edited stay selectable.
  const withKeep = getAllowedAccountsForRecipeRole(ACCOUNTS, SETS, [], "input", {
    includeFromIds: ["acc_main"],
    includeToIds: ["acc_line_wh"],
  });
  assert.deepEqual(withKeep.fromAccounts.map((a) => a.id), ["acc_main"]);
  assert.deepEqual(withKeep.toAccounts.map((a) => a.id), ["acc_line_wh"]);

  // A type whose allowed sets are empty offers nothing (only kept ids).
  const unconfigured = getAllowedAccountsForRecipeRole(
    ACCOUNTS,
    SETS,
    [{ id: "op_x", name: "صرف خامات للإنتاج", tone: "issue", allowed_from_sets: [], allowed_to_sets: [], is_active: true }],
    "input"
  );
  assert.equal(unconfigured.fromAccounts.length, 0);
  assert.equal(unconfigured.toAccounts.length, 0);
});

test("validateProductionDetailPayload rejects a newly selected disabled operation type", () => {
  const ctxWithDisabledIssue = {
    ...CTX,
    operationTypes: OPERATION_TYPES.map((op) =>
      op.id === "op_issue" ? { ...op, is_active: false } : op
    ),
  };
  const res = validateProductionDetailPayload(
    {
      name: "وصفة بنوع معطل",
      input_operation_type: "op_issue",
      input_items: [{ item: "itm_milk", unit: "unit_kg", default_quantity: 10, from_account: "acc_main", to_account: "acc_line_wh" }],
      output_items: [{ item: "itm_cheese", unit: "unit_kg", default_quantity: 2, from_account: "acc_op", to_account: "acc_fg" }],
    },
    ctxWithDisabledIssue
  );
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((m) => /معطّل/.test(m)), res.errors.join(" | "));
});

test("parsePositiveRecipeQuantity returns null when rounded value is zero", () => {
  assert.equal(parsePositiveRecipeQuantity("0.0000001"), null);
  assert.equal(parsePositiveRecipeQuantity("0.000001"), 0.000001);
});

test("validateProductionDetailPayload grandfathers only unchanged lines and revalidates changed lines and operation changes", () => {
  const existing = {
    id: "pd_legacy",
    name: "وصفة قديمة",
    input_operation_type: "op_issue",
    output_operation_type: "op_prod",
    packaging_operation_type: "op_issue",
    input_items: [
      { item: "itm_milk", unit: "unit_kg", default_quantity: 5, from_account: "acc_cus", to_account: "acc_line_wh" },
    ],
    output_items: [
      { item: "itm_cheese", unit: "unit_kg", output_type: "منتج أساسي", default_quantity: 2, from_account: "acc_op", to_account: "acc_fg" },
    ],
    packaging_items: [],
  };
  const ctxWithLegacy = { ...CTX, existingRecords: [existing], currentId: "pd_legacy" };

  // Unchanged legacy line stays valid
  const unchangedRes = validateProductionDetailPayload(
    { ...existing, notes: "تعديل ملاحظة فقط" },
    ctxWithLegacy
  );
  assert.equal(unchangedRes.valid, true, unchangedRes.errors.join(" | "));

  // Newly added/changed line reusing the legacy disallowed account must fail
  const reuseDisallowedRes = validateProductionDetailPayload(
    {
      ...existing,
      input_items: [
        ...existing.input_items,
        { item: "itm_whey", unit: "unit_kg", default_quantity: 1, from_account: "acc_cus", to_account: "acc_line_wh" },
      ],
    },
    ctxWithLegacy
  );
  assert.equal(reuseDisallowedRes.valid, false);
  assert.ok(reuseDisallowedRes.errors.some((m) => /غير متاح لدور/.test(m)), reuseDisallowedRes.errors.join(" | "));

  // Changing section operation type must revalidate unchanged lines against the new op
  const restrictedOpCtx = {
    ...ctxWithLegacy,
    operationTypes: [
      ...OPERATION_TYPES,
      {
        id: "op_strict",
        name: "عملية مقيدة",
        tone: "issue",
        allowed_from_sets: ["set_wh"],
        allowed_to_sets: ["set_mfg"],
        is_active: true,
      },
    ],
  };
  const changedOpRes = validateProductionDetailPayload(
    {
      ...existing,
      input_operation_type: "op_strict",
    },
    restrictedOpCtx
  );
  assert.equal(changedOpRes.valid, false);
});

test("parseRecipeLinesFromExcel does not silently pick between duplicate names", () => {
  const dupCtx = {
    items: [
      { id: "itm_a", name: "سكر" },
      { id: "itm_b", name: "سكر" },
    ],
    units: [{ id: "unit_kg", name: "كيلو" }],
    accounts: ACCOUNTS,
  };
  const parsed = parseRecipeLinesFromExcel(
    "سكر | كيلو | 3 | مخزن الخامات الرئيسي -> مخزن التشغيل",
    "input",
    dupCtx
  );
  assert.equal(parsed.length, 1);
  // Ambiguous name stays unresolved (raw text) so validation rejects it
  // instead of silently binding to an arbitrary duplicate record.
  assert.notEqual(parsed[0].item, "itm_a");
  assert.notEqual(parsed[0].item, "itm_b");
});

test("prepareProductionDetailSaveBody defaults active on create, preserves duplicate status, and strips is_active on edit", () => {
  const validLines = {
    name: "وصفة اختبار التفعيل",
    tone: "production",
    input_items: [
      { item: "itm_milk", unit: "unit_kg", default_quantity: 5, from_account: "acc_main", to_account: "acc_line_wh" },
    ],
    output_items: [
      { item: "itm_cheese", unit: "unit_kg", output_type: "منتج أساسي", default_quantity: 2, from_account: "acc_op", to_account: "acc_fg" },
    ],
    packaging_items: [],
  };

  // Ordinary create (form or quick-entry) omits is_active -> defaults to true.
  const createBody = prepareProductionDetailSaveBody(validLines, CTX, { isEdit: false });
  assert.equal(createBody.is_active, true);

  // Explicit undefined/null on create -> still defaults to true.
  assert.equal(prepareProductionDetailSaveBody({ ...validLines, is_active: undefined }, CTX).is_active, true);
  assert.equal(prepareProductionDetailSaveBody({ ...validLines, is_active: null }, CTX).is_active, true);

  // Duplicating an inactive recipe preserves is_active: false.
  const dupInactiveBody = prepareProductionDetailSaveBody(
    { ...validLines, name: "وصفة منسوخة معطلة", is_active: false },
    CTX,
    { isEdit: false }
  );
  assert.equal(dupInactiveBody.is_active, false);

  // Edit path strips is_active so toggling stays strictly in the activate/deactivate button.
  const editBody = prepareProductionDetailSaveBody(
    { ...validLines, name: "وصفة معدلة", is_active: false },
    CTX,
    { isEdit: true }
  );
  assert.equal("is_active" in editBody, false);

  // Placeholder / blank rows are excluded from live summary counts.
  assert.equal(isPopulatedRecipeLine({ item: "", unit: "", default_quantity: "" }), false);
  assert.equal(isPopulatedRecipeLine({ item: "itm_milk", unit: "", default_quantity: 5 }), false);
  assert.equal(isPopulatedRecipeLine({ item: "itm_milk", unit: "unit_kg", default_quantity: 0 }), false);
  assert.equal(isPopulatedRecipeLine({ item: "itm_milk", unit: "unit_kg", default_quantity: 5 }), true);
  assert.equal(
    countPopulatedRecipeLines([
      { item: "", unit: "", default_quantity: "" },
      { item: "itm_milk", unit: "unit_kg", default_quantity: "2.5" },
      { item: "itm_whey", unit: "unit_kg", default_quantity: "" },
    ]),
    1
  );

  // Both the Add/Edit modal submit and quickEntry.onCreateRow route through the shared helper.
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(__dirname, "..");
  const pageSrc = fs.readFileSync(path.join(root, "frontend/js/pages/productionDetailsPage.js"), "utf8");
  const modalSrc = fs.readFileSync(path.join(root, "frontend/js/components/recipeFormModal.js"), "utf8");
  const cssSrc = fs.readFileSync(path.join(root, "frontend/css/components.css"), "utf8");
  assert.doesNotMatch(pageSrc, /createSwitchControl/);
  assert.doesNotMatch(modalSrc, /createSwitchControl/);
  assert.equal((pageSrc.match(/prepareProductionDetailSaveBody\(/g) || []).length >= 1, true);
  assert.equal((modalSrc.match(/prepareProductionDetailSaveBody\(/g) || []).length >= 1, true);
  const quickEntryMatch = pageSrc.match(/quickEntry:\s*\{[\s\S]*?renderInlineBar:/);
  assert.ok(quickEntryMatch, "quickEntry section must exist");
  assert.doesNotMatch(quickEntryMatch[0], /key:\s*"is_active"/);
  assert.match(cssSrc, /\.pd-line-row__accounts\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/);
  assert.match(cssSrc, /\.pd-detail-table\s+th,\s*\.pd-detail-table\s+td\s*\{[\s\S]*?white-space:\s*nowrap/);
});
