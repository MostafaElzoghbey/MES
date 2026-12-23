import test from "node:test";
import assert from "node:assert/strict";
import { ApiError, pbClient } from "../frontend/js/api/pbClient.js";
import { dailyTransactionsService } from "../frontend/js/services/dailyTransactionsService.js";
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

test("validateProductionBatchLines warns (not blocks) on low current stock & postProductionBatch posts zero-price lines with shared OP numbers", async () => {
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
  // Stock is server-authoritative: a low *current* balance only warns
  // here (backdated batches are judged on their own date by the server).
  assert.equal(lowStockRes.valid, true);
  assert.equal(lowStockRes.errors.length, 0);
  assert.ok(lowStockRes.warnings.length >= 1);
  assert.match(lowStockRes.warnings[0], /تنبيه رصيد/);
  assert.ok(lowStockRes.payloadLines.length > 0);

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
  // Original order preserved (input -> output -> output -> packaging), while
  // input + packaging still share OP-20261216-001 across the outputs between them.
  assert.equal(createdPayloads[0].item, "itm_milk");
  assert.equal(createdPayloads[1].item, "itm_cheese");
  assert.equal(createdPayloads[2].item, "itm_whey");
  assert.equal(createdPayloads[3].item, "itm_bag");
  assert.equal(createdPayloads[0].transaction_number, "OP-20261216-001");
  assert.equal(createdPayloads[1].transaction_number, "OP-20261216-002");
  assert.equal(createdPayloads[2].transaction_number, "OP-20261216-002");
  assert.equal(createdPayloads[3].transaction_number, "OP-20261216-001");
  // zero prices across every posted row
  assert.ok(createdPayloads.every((p) => p.price_list === "يدوي" && p.unit_price === 0));
});

test("postProductionBatch attaches already-created records to a mid-batch failure (no silent partials)", async () => {
  const draft = buildProductionDraftFromRecipe(RECIPE, {
    multiplier: 1,
    operationTypes: OPERATION_TYPES,
  });
  let calls = 0;
  await assert.rejects(
    postProductionBatch({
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
        { status: "معتمد", transaction_date: "2026-12-15", from_account: "acc_op", to_account: "acc_main", item: "itm_milk", total_quantity: 20 },
        { status: "معتمد", transaction_date: "2026-12-15", from_account: "acc_op", to_account: "acc_main", item: "itm_bag", total_quantity: 100 },
      ],
      createRecordFn: async (body) => {
        calls += 1;
        if (calls === 2) throw new Error("server rejected line 2");
        return { id: `tx_${calls}`, ...body, transaction_number: "OP-20261216-001" };
      },
    }),
    (err) => {
      assert.equal(err.partial, true);
      assert.equal(err.createdRecords.length, 1);
      assert.deepEqual(err.transactionNumbers, ["OP-20261216-001"]);
      return true;
    }
  );
});

test("validateProductionBatchLines rejects notes whose recipe tag pushes the total over 500 chars", () => {
  const draft = buildProductionDraftFromRecipe(RECIPE, {
    multiplier: 1,
    operationTypes: OPERATION_TYPES,
  });
  const res = validateProductionBatchLines({
    recipe: { ...RECIPE, name: "و".repeat(120) },
    transactionDate: "2026-12-16",
    status: "مسودة",
    multiplier: 1,
    inputs: draft.inputs,
    outputs: draft.outputs,
    packaging: draft.packaging,
    notes: "ن".repeat(400),
    accounts: ACCOUNTS,
    accountSets: SETS,
    items: ITEMS,
    itemUnitsRelations: RELATIONS,
    operationTypes: OPERATION_TYPES,
    dailyTransactions: [],
  });
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((m) => /500/.test(m)), res.errors.join(" | "));
});

test("packaging math uses 6-decimal precision and never sums across different units", () => {
  const tiny = recalculatePackagingFromOutputs({
    outputs: [{ item: "itm_cheese", unit: "u_kg", quantity: 1 }],
    packaging: [
      {
        item: "itm_bag",
        unit: "u_piece",
        target_output_item: "itm_cheese",
        target_output_unit: "u_kg",
        per_unit_quantity: 0.00001,
        default_quantity: 0.00001,
      },
    ],
  });
  assert.equal(tiny[0].quantity, 0.00001);

  const mixedUnits = recalculatePackagingFromOutputs({
    outputs: [
      { item: "itm_cheese", unit: "u_kg", quantity: 10 },
      { item: "itm_cheese", unit: "u_piece", quantity: 100 },
    ],
    packaging: [
      {
        item: "itm_bag",
        unit: "u_piece",
        target_output_item: "itm_cheese",
        target_output_unit: "",
        per_unit_quantity: 1,
        default_quantity: 1,
      },
    ],
  });
  assert.equal(mixedUnits[0].linked_output_quantity, 0);
  assert.equal(mixedUnits[0].quantity, 0);
});

test("summary counts exclude zero-quantity draft rows", () => {
  const summary = computeProductionSummaryCounts({
    inputs: [{ quantity: 0 }, { quantity: 2 }, { quantity: "" }],
    outputs: [{ quantity: 3, output_type: "منتج أساسي" }, { quantity: 0, output_type: "منتج فرعي" }],
    packaging: [{ quantity: 0 }],
  });
  assert.equal(summary.inputCount, 1);
  assert.equal(summary.outputCount, 1);
  assert.equal(summary.subOutputCount, 0);
  assert.equal(summary.packagingCount, 0);
  assert.equal(summary.totalLines, 2);
});

test("stock simulation credits outputs before packaging draws from produced stock", () => {
  const draft = buildProductionDraftFromRecipe(RECIPE, {
    multiplier: 1,
    operationTypes: OPERATION_TYPES,
  });
  const res = validateProductionBatchLines({
    recipe: RECIPE,
    transactionDate: "2026-12-16",
    status: "معتمد",
    multiplier: 1,
    inputs: draft.inputs,
    outputs: draft.outputs,
    // Packaging draws 5 kg of the just-produced cheese from the FG
    // warehouse (which starts empty): only valid if outputs are
    // credited before packaging is simulated.
    packaging: [
      {
        item: "itm_cheese",
        unit: "u_kg",
        quantity: 5,
        per_unit_quantity: 5 / 12,
        default_quantity: 5 / 12,
        target_output_item: "itm_cheese",
        target_output_unit: "u_kg",
        from_account: "acc_fg",
        to_account: "acc_line_wh",
        transaction_type: "صرف خامات للإنتاج",
      },
    ],
    accounts: ACCOUNTS,
    accountSets: SETS,
    items: ITEMS,
    itemUnitsRelations: RELATIONS,
    operationTypes: OPERATION_TYPES,
    dailyTransactions: [
      { status: "معتمد", transaction_date: "2026-12-15", from_account: "acc_op", to_account: "acc_main", item: "itm_milk", total_quantity: 20 },
    ],
  });
  assert.equal(res.valid, true, res.errors.join(" | "));
  assert.ok(
    !res.warnings.some((w) => /جبن قريش/.test(w)),
    `packaging should not warn about FG cheese stock: ${res.warnings.join(" | ")}`
  );
});

test("stock lookup honors conversion factors and ignores drafts/cancelled movements", () => {
  const lookup = buildStockAvailabilityLookup({
    accounts: ACCOUNTS,
    accountSets: SETS,
    itemUnitsRelations: [
      { id: "rx", item: "itm_cheese", unit: "u_pack", conversion_factor: 0.5 },
    ],
    dailyTransactions: [
      { status: "معتمد", from_account: "acc_op", to_account: "acc_fg", item: "itm_cheese", unit: "u_pack", quantity: 20, total_quantity: 10 },
      { status: "مسودة", from_account: "acc_op", to_account: "acc_fg", item: "itm_cheese", unit: "u_pack", quantity: 999, total_quantity: 999 },
      { status: "ملغى", from_account: "acc_op", to_account: "acc_fg", item: "itm_cheese", unit: "u_pack", quantity: 999, total_quantity: 999 },
    ],
  });
  assert.equal(lookup.getBaseBalance("acc_fg", "itm_cheese"), 10);
  assert.equal(lookup.getAvailableInUnit("acc_fg", "itm_cheese", "u_pack"), 20);
});

test("formatProductionNote and extractProductionMeta safely round-trip delimiter characters", () => {
  for (const name of ["جبن | [خاص] 100%", "وصفة %7C تجربة", "خلطة ] نهائية [", "جبن قريش"]) {
    const note = formatProductionNote({
      recipeName: name,
      sectionLabel: "مدخلات",
      userNotes: "ملاحظة اختبار",
    });
    const meta = extractProductionMeta(note);
    assert.equal(meta.hasTag, true, `Tag should parse for "${name}"`);
    assert.equal(meta.recipeName, name);
    assert.equal(meta.sectionLabel, "مدخلات");
    assert.equal(meta.userNotes, "ملاحظة اختبار");
  }
});

test("validateProductionBatchLines rejects empty or invalid dates instead of falling back to today", () => {
  const draft = buildProductionDraftFromRecipe(RECIPE, {
    multiplier: 1,
    operationTypes: OPERATION_TYPES,
  });
  for (const badDate of ["", "   ", "not-a-date"]) {
    const res = validateProductionBatchLines({
      recipe: RECIPE,
      transactionDate: badDate,
      status: "مسودة",
      multiplier: 1,
      inputs: draft.inputs,
      outputs: draft.outputs,
      packaging: draft.packaging,
      accounts: ACCOUNTS,
      accountSets: SETS,
      items: ITEMS,
      itemUnitsRelations: RELATIONS,
      operationTypes: OPERATION_TYPES,
      dailyTransactions: [],
    });
    assert.equal(res.valid, false, `Expected "${badDate}" to be rejected`);
    assert.ok(res.errors.some((m) => /تاريخ/.test(m)), res.errors.join(" | "));
  }
});

test("postProductionBatch atomic path falls back to sequential creates only on HTTP 404", async () => {
  const draft = buildProductionDraftFromRecipe(RECIPE, {
    multiplier: 1,
    operationTypes: OPERATION_TYPES,
  });
  const baseArgs = {
    recipe: RECIPE,
    transactionDate: "2026-12-16",
    status: "مسودة",
    multiplier: 1,
    inputs: draft.inputs,
    outputs: draft.outputs,
    packaging: draft.packaging,
    accounts: ACCOUNTS,
    accountSets: SETS,
    items: ITEMS,
    itemUnitsRelations: RELATIONS,
    operationTypes: OPERATION_TYPES,
    dailyTransactions: [],
  };

  const origBatch = pbClient.createProductionBatch;
  const origCreate = dailyTransactionsService.create;
  try {
    // 1. Success via atomic endpoint (no sequential calls)
    let seqCalls = 0;
    dailyTransactionsService.create = async (body) => {
      seqCalls += 1;
      return { id: `seq_${seqCalls}`, ...body, transaction_number: "OP-20261216-001" };
    };
    pbClient.createProductionBatch = async (lines, opts) => ({
      createdRecords: lines.map((l, i) => ({ id: `a_${i}`, ...l, transaction_number: "OP-20261216-001" })),
      transactionNumbers: ["OP-20261216-001"],
      groupCount: 1,
      idempotencyKey: opts?.idempotencyKey,
      replayed: true,
    });
    const okRes = await postProductionBatch({ ...baseArgs, idempotencyKey: "fixed-key-123" });
    assert.equal(okRes.atomic, true);
    assert.equal(okRes.idempotencyKey, "fixed-key-123");
    assert.equal(okRes.replayed, true);
    assert.equal(seqCalls, 0);

    // 1b. Network error preserves the generated idempotency key on the thrown error
    let capturedKey = "";
    pbClient.createProductionBatch = async (_lines, opts) => {
      capturedKey = opts?.idempotencyKey || "";
      throw new ApiError("Timeout", 0);
    };
    await assert.rejects(
      postProductionBatch(baseArgs),
      (err) => {
        assert.equal(err.status, 0);
        assert.ok(capturedKey.length > 0);
        assert.equal(err.idempotencyKey, capturedKey);
        return true;
      }
    );

    // 2. HTTP 404 falls back to sequential creates
    seqCalls = 0;
    pbClient.createProductionBatch = async () => {
      throw new ApiError("Not Found", 404);
    };
    const fallbackRes = await postProductionBatch(baseArgs);
    assert.equal(Boolean(fallbackRes.atomic), false);
    assert.equal(seqCalls, 4);

    // 2b. Lost response (status 0) on the FIRST sequential create marks ambiguousCommit=true
    dailyTransactionsService.create = async () => {
      throw new ApiError("Timeout on line 1", 0);
    };
    await assert.rejects(
      postProductionBatch(baseArgs),
      (err) => {
        assert.equal(err.sequentialFallback, true);
        assert.equal(err.attemptedCount, 1);
        assert.equal(err.partial, false);
        assert.equal(err.ambiguousCommit, true);
        return true;
      }
    );

    // 2c. Clean 400 rejection on the first sequential create is NOT ambiguous
    dailyTransactionsService.create = async () => {
      throw new ApiError("Rejected", 400);
    };
    await assert.rejects(
      postProductionBatch(baseArgs),
      (err) => {
        assert.equal(err.sequentialFallback, true);
        assert.equal(err.ambiguousCommit, false);
        return true;
      }
    );

    // 3. HTTP 400 does NOT fall back
    seqCalls = 0;
    pbClient.createProductionBatch = async () => {
      throw new ApiError("Bad Request", 400);
    };
    await assert.rejects(postProductionBatch(baseArgs), (err) => err.status === 400);
    assert.equal(seqCalls, 0);

    // 4. Network failure (status 0) does NOT fall back
    seqCalls = 0;
    pbClient.createProductionBatch = async () => {
      throw new ApiError("Network Error", 0);
    };
    await assert.rejects(postProductionBatch(baseArgs), (err) => err.status === 0);
    assert.equal(seqCalls, 0);
  } finally {
    pbClient.createProductionBatch = origBatch;
    dailyTransactionsService.create = origCreate;
  }
});
