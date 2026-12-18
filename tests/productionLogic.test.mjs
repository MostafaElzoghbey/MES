import test from "node:test";
import assert from "node:assert/strict";
import {
  buildProductionDraftFromRecipe,
  buildStockAvailabilityLookup,
  computeProductionSummaryCounts,
  extractProductionMeta,
  formatProductionNote,
  isProductionTransaction,
  postProductionBatch,
  recalculatePackagingFromOutputs,
  validateProductionBatchLines,
} from "../frontend/js/services/productionService.js";

const SETS = [
  { id: "set_wh", name: "مخزن", is_active: true, is_stock_holding: true },
  { id: "set_mfg", name: "تصنيع", is_active: true, is_stock_holding: false },
  { id: "set_exp", name: "مصاريف", is_active: true, is_stock_holding: false },
];

const ACCOUNTS = [
  { id: "acc_main", name: "مخزن الخامات الرئيسي", account_set: "set_wh", is_active: true },
  { id: "acc_line_wh", name: "مخزن التشغيل", account_set: "set_wh", is_active: true },
  { id: "acc_fg", name: "مخزن المنتج التام", account_set: "set_wh", is_active: true },
  { id: "acc_op", name: "حساب تشغيل", account_set: "set_mfg", is_active: true },
  { id: "acc_exp", name: "مصروف الهالك", account_set: "set_exp", is_active: true },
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
    default_price_list: "سعر شراء",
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
    default_price_list: "يدوي",
    is_active: true,
  },
  {
    id: "op_scrap",
    name: "تالف / هالك",
    tone: "scrap",
    allowed_from_sets: ["set_wh", "set_mfg"],
    allowed_to_sets: ["set_exp"],
    default_from_account: "",
    default_to_account: "acc_exp",
    default_price_list: "سعر شراء",
    is_active: true,
  },
];

const ITEMS = [
  { id: "itm_milk", name: "لبن خام", is_active: true },
  { id: "itm_cheese", name: "جبن قريش", is_active: true },
  { id: "itm_whey", name: "شرش لبن", is_active: true },
  { id: "itm_bag", name: "كيس تغليف", is_active: true },
];

const RELATIONS = [
  { id: "r1", item: "itm_milk", unit: "u_jerrican", conversion_factor: 1, purchase_price: 250, is_base: true },
  { id: "r2", item: "itm_cheese", unit: "u_kg", conversion_factor: 1, wholesale_price: 90, is_base: true },
  { id: "r3", item: "itm_whey", unit: "u_kg", conversion_factor: 1, wholesale_price: 10, is_base: true },
  { id: "r4", item: "itm_bag", unit: "u_piece", conversion_factor: 1, purchase_price: 2, is_base: true },
];

const RECIPE = {
  id: "rec_1",
  name: "جبن قريش",
  is_active: true,
  input_items: [
    { item: "itm_milk", unit: "u_jerrican", default_quantity: 5, from_account: "acc_main", to_account: "acc_line_wh" },
  ],
  output_items: [
    { item: "itm_cheese", unit: "u_kg", output_type: "منتج أساسي", default_quantity: 12, from_account: "acc_op", to_account: "acc_fg" },
    { item: "itm_whey", unit: "u_kg", output_type: "منتج فرعي", default_quantity: 30, from_account: "acc_op", to_account: "acc_fg" },
  ],
  packaging_items: [
    {
      item: "itm_bag",
      unit: "u_piece",
      target_output_item: "itm_cheese",
      target_output_unit: "u_kg",
      default_quantity: 2, // 2 bags per 1 unit of cheese
      from_account: "acc_main",
      to_account: "acc_line_wh",
    },
  ],
};

test("buildProductionDraftFromRecipe calculates packaging from linked output and disables pricing", () => {
  const draft = buildProductionDraftFromRecipe(RECIPE, {
    multiplier: 2,
    operationTypes: OPERATION_TYPES,
  });

  assert.equal(draft.inputs.length, 1);
  assert.equal(draft.inputs[0].quantity, 10);
  assert.equal(draft.inputs[0].price_list, "يدوي");
  assert.equal(draft.inputs[0].unit_price, 0);

  assert.equal(draft.outputs.length, 2);
  assert.equal(draft.outputs[0].quantity, 24);
  assert.equal(draft.outputs[0].output_type, "منتج أساسي");
  assert.equal(draft.outputs[1].quantity, 60);
  assert.equal(draft.outputs[1].output_type, "منتج فرعي");

  // Packaging is defined for 1 unit (2 per kg of cheese) * 24 kg = 48 bags (readonly!)
  assert.equal(draft.packaging.length, 1);
  assert.equal(draft.packaging[0].quantity, 48);
  assert.equal(draft.packaging[0].is_quantity_readonly, true);

  // Editing cheese output live recalculates packaging immediately
  draft.outputs[0].quantity = 15;
  const recalculated = recalculatePackagingFromOutputs({
    outputs: draft.outputs,
    packaging: draft.packaging,
  });
  assert.equal(recalculated[0].linked_output_quantity, 15);
  assert.equal(recalculated[0].quantity, 30);

  const summary = computeProductionSummaryCounts({
    inputs: draft.inputs,
    packaging: recalculated,
    outputs: draft.outputs,
  });
  assert.equal(summary.mainOutputCount, 1);
  assert.equal(summary.subOutputCount, 1);
  assert.equal(summary.totalLines, 4);
  // Renamed/custom operation types linked via relation ID resolve dynamically in buildProductionDraftFromRecipe
  const customOps = [
    ...OPERATION_TYPES,
    {
      id: "op_custom_issue",
      name: "صرف مطبخ الألبان",
      tone: "issue",
      allowed_from_sets: ["set_wh"],
      allowed_to_sets: ["set_wh", "set_mfg"],
      is_active: true,
    },
    {
      id: "op_custom_prod",
      name: "توريد تصنيع مخصص",
      tone: "production",
      allowed_from_sets: ["set_mfg", "set_wh"],
      allowed_to_sets: ["set_wh"],
      is_active: true,
    },
  ];
  const customDraft = buildProductionDraftFromRecipe(
    {
      ...RECIPE,
      input_operation_type: "op_custom_issue",
      packaging_operation_type: "op_custom_issue",
      output_operation_type: "op_custom_prod",
    },
    {
      multiplier: 1,
      operationTypes: customOps,
    }
  );
  assert.equal(customDraft.inputs[0].transaction_type, "صرف مطبخ الألبان");
  assert.equal(customDraft.packaging[0].transaction_type, "صرف مطبخ الألبان");
  assert.equal(customDraft.outputs[0].transaction_type, "توريد تصنيع مخصص");
});

test("formatProductionNote, isProductionTransaction (excluding scrap), and stock lookup", () => {
  const note = formatProductionNote({
    recipeName: "جبن قريش",
    sectionLabel: "مدخلات",
    userNotes: "وردية صباحية",
  });
  assert.equal(note.includes("PRD-"), false);
  const parsed = extractProductionMeta(note);
  assert.equal(parsed.hasTag, true);
  assert.equal(parsed.recipeName, "جبن قريش");
  assert.equal(parsed.sectionLabel, "مدخلات");
  assert.equal(parsed.userNotes, "وردية صباحية");

  // Scrap / waste is excluded from production ledger filter
  assert.equal(
    isProductionTransaction({ transaction_type: "تالف / هالك", notes: "" }, OPERATION_TYPES),
    false
  );
  assert.equal(
    isProductionTransaction({ transaction_type: "إنتاج", notes: "" }, OPERATION_TYPES),
    true
  );

  const lookup = buildStockAvailabilityLookup({
    accounts: ACCOUNTS,
    accountSets: SETS,
    itemUnitsRelations: RELATIONS,
    dailyTransactions: [
      {
        status: "معتمد",
        transaction_date: "2026-12-15",
        from_account: "acc_op",
        to_account: "acc_main",
        item: "itm_milk",
        total_quantity: 20,
      },
      {
        status: "معتمد",
        transaction_date: "2026-12-16",
        from_account: "acc_main",
        to_account: "acc_line_wh",
        item: "itm_milk",
        total_quantity: 5,
      },
    ],
  });

  assert.equal(lookup.isWarehouseAccount("acc_main"), true);
  assert.equal(lookup.isWarehouseAccount("acc_op"), false);
  assert.equal(lookup.getAvailableInUnit("acc_main", "itm_milk", "u_jerrican"), 15);
  assert.equal(lookup.getAvailableInUnit("acc_line_wh", "itm_milk", "u_jerrican"), 5);
});

test("validateProductionBatchLines enforces warehouse stock & postProductionBatch posts zero-price lines with shared OP numbers", async () => {
  const draft = buildProductionDraftFromRecipe(RECIPE, {
    multiplier: 1,
    operationTypes: OPERATION_TYPES,
  });

  const lowStockRes = validateProductionBatchLines({
    recipe: RECIPE,
    transactionDate: "2026-12-16",
    status: "معتمد",
    multiplier: 1,
    inputs: draft.inputs,
    outputs: draft.outputs,
    packaging: draft.packaging,
    accounts: ACCOUNTS,
    accountSets: SETS,
    items: ITEMS,
    itemUnitsRelations: RELATIONS,
    operationTypes: OPERATION_TYPES,
    dailyTransactions: [
      {
        status: "معتمد",
        transaction_date: "2026-12-15",
        from_account: "acc_op",
        to_account: "acc_main",
        item: "itm_milk",
        total_quantity: 3, // needs 5
      },
    ],
  });
  assert.equal(lowStockRes.valid, false);
  assert.match(lowStockRes.errors[0], /الرصيد المتاح/);

  const sufficientTxs = [
    {
      status: "معتمد",
      transaction_date: "2026-12-15",
      from_account: "acc_op",
      to_account: "acc_main",
      item: "itm_milk",
      total_quantity: 20,
    },
    {
      status: "معتمد",
      transaction_date: "2026-12-15",
      from_account: "acc_op",
      to_account: "acc_main",
      item: "itm_bag",
      total_quantity: 100,
    },
  ];

  const createdPayloads = [];
  let seq = 1;
  const result = await postProductionBatch({
    recipe: RECIPE,
    transactionDate: "2026-12-16",
    status: "معتمد",
    multiplier: 1,
    inputs: draft.inputs,
    outputs: draft.outputs,
    packaging: draft.packaging,
    accounts: ACCOUNTS,
    accountSets: SETS,
    items: ITEMS,
    itemUnitsRelations: RELATIONS,
    operationTypes: OPERATION_TYPES,
    dailyTransactions: sufficientTxs,
    createRecordFn: async (body) => {
      const txNum = body.transaction_number === "AUTO" ? `OP-20261216-00${seq++}` : body.transaction_number;
      const saved = { id: `tx_${createdPayloads.length + 1}`, ...body, transaction_number: txNum };
      createdPayloads.push(saved);
      return saved;
    },
  });

  assert.equal(result.createdRecords.length, 4);
  // input + packaging share header -> share OP-20261216-001
  assert.equal(createdPayloads[0].transaction_number, "OP-20261216-001");
  assert.equal(createdPayloads[1].transaction_number, "OP-20261216-001");
  // both outputs share header -> share OP-20261216-002
  assert.equal(createdPayloads[2].transaction_number, "OP-20261216-002");
  assert.equal(createdPayloads[3].transaction_number, "OP-20261216-002");
  // zero prices across every posted row
  assert.ok(createdPayloads.every((p) => p.price_list === "يدوي" && p.unit_price === 0));
});
