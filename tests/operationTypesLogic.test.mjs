import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOperationTypeBody,
  filterAccountsByAllowedSetIds,
  validateOperationTypePayload,
} from "../frontend/js/services/operationTypesService.js";
import {
  filterAccountsForTransaction,
  findReorderSourceWarehouse,
  getTransactionTypeOptions,
  resolveSmartAccountDefaults,
  suggestDefaultPriceList,
  syncQuickEntryTransactionRow,
  validateDailyTransactionPayload,
} from "../frontend/js/services/dailyTransactionsService.js";

const SETS = [
  { id: "set_sup", name: "مورد", is_active: true },
  { id: "set_wh", name: "مخزن", is_active: true },
  { id: "set_cus", name: "عميل", is_active: true },
  { id: "set_exp", name: "مصاريف", is_active: true },
];

const ACCOUNTS = [
  { id: "acc_sup1", name: "مورد 1", account_set: "set_sup", is_active: true },
  { id: "acc_sup2", name: "مورد 2", account_set: "set_sup", is_active: true },
  { id: "acc_wh_main", name: "مخزن الخامات الرئيسي", account_set: "set_wh", is_active: true },
  { id: "acc_wh_prod", name: "مخزن التشغيل", account_set: "set_wh", is_active: true },
  { id: "acc_cus1", name: "عميل خاص", account_set: "set_cus", is_active: true },
  { id: "acc_exp1", name: "مصروف تالف", account_set: "set_exp", is_active: true },
  { id: "acc_inactive", name: "حساب معطل", account_set: "set_wh", is_active: false },
];

const RELATIONS = [
  {
    id: "rel_1",
    item: "itm_1",
    unit: "unit_kg",
    conversion_factor: 1,
    purchase_price: 25,
    wholesale_price: 35,
    retail_price: 40,
    is_base: true,
    is_active: true,
  },
];

test("validateOperationTypePayload enforces required name, uniqueness, and default account rules", () => {
  const existing = [{ id: "op_1", name: "شراء" }];

  assert.match(validateOperationTypePayload({ name: "  " }, existing, ACCOUNTS), /اسم نوع العملية/);
  assert.match(validateOperationTypePayload({ name: "شراء" }, existing, ACCOUNTS), /مسجل بالفعل/);
  assert.equal(validateOperationTypePayload({ name: "شراء" }, existing, ACCOUNTS, "op_1"), null);

  assert.match(
    validateOperationTypePayload(
      {
        name: "عملية خاصة",
        allowed_from_sets: ["set_wh"],
        allowed_to_sets: ["set_wh"],
        default_from_account: "acc_wh_main",
        default_to_account: "acc_wh_main",
      },
      existing,
      ACCOUNTS
    ),
    /نفس الحساب الافتراضي/
  );

  assert.match(
    validateOperationTypePayload(
      {
        name: "عملية خاصة",
        allowed_from_sets: ["set_sup"],
        allowed_to_sets: ["set_wh"],
        default_from_account: "acc_wh_main",
      },
      existing,
      ACCOUNTS
    ),
    /لا ينتمي إلى فئات/
  );

  // Empty allowed sets on create are rejected instead of meaning "any account"
  assert.match(
    validateOperationTypePayload({ name: "عملية بلا فئات" }, existing, ACCOUNTS),
    /لحسابات المصدر المسموحة/
  );
  assert.match(
    validateOperationTypePayload(
      { name: "عملية بلا فئات وجهة", allowed_from_sets: ["set_sup"], allowed_to_sets: [] },
      existing,
      ACCOUNTS
    ),
    /حسابات الوجهة المسموحة/
  );

  // A disabled default account cannot be saved as the type's default
  assert.match(
    validateOperationTypePayload(
      {
        name: "عملية افتراضي معطل",
        allowed_from_sets: ["set_wh"],
        allowed_to_sets: ["set_wh"],
        default_from_account: "acc_inactive",
      },
      existing,
      ACCOUNTS
    ),
    /معطّل/
  );

  // Legacy type with empty stored lists: resubmitting them unchanged on
  // edit stays valid, but changing a list to empty is rejected
  const legacyExisting = [
    { id: "op_old", name: "قديم", allowed_from_sets: [], allowed_to_sets: [] },
  ];
  assert.equal(
    validateOperationTypePayload(
      { name: "قديم", allowed_from_sets: [], allowed_to_sets: [] },
      legacyExisting,
      ACCOUNTS,
      "op_old"
    ),
    null
  );
  assert.match(
    validateOperationTypePayload(
      { name: "معدل", allowed_from_sets: [], allowed_to_sets: ["set_wh"] },
      [{ id: "op_old", name: "قديم", allowed_from_sets: ["set_sup"], allowed_to_sets: [] }],
      ACCOUNTS,
      "op_old"
    ),
    /لحسابات المصدر المسموحة/
  );

  // An unchanged disabled default account does not trap unrelated edits
  // (the notes change below is the unrelated edit being performed)
  assert.equal(
    validateOperationTypePayload(
      {
        name: "قديم",
        notes: "ملاحظة معدّلة لا علاقة لها بالحساب الافتراضي",
        allowed_from_sets: ["set_wh"],
        allowed_to_sets: ["set_wh"],
        default_from_account: "acc_inactive",
      },
      [
        {
          id: "op_old",
          name: "قديم",
          allowed_from_sets: ["set_wh"],
          allowed_to_sets: ["set_wh"],
          default_from_account: "acc_inactive",
        },
      ],
      ACCOUNTS,
      "op_old"
    ),
    null
  );

  assert.equal(
    validateOperationTypePayload(
      {
        name: "عملية صالحة",
        tone: "transfer",
        allowed_from_sets: ["set_sup"],
        allowed_to_sets: ["set_wh"],
        default_from_account: "acc_sup1",
        default_to_account: "acc_wh_main",
        default_price_list: "سعر شراء",
        is_quick_preset: true,
        preset_label: "شراء مباشر",
      },
      existing,
      ACCOUNTS
    ),
    null
  );

  const built = buildOperationTypeBody({
    name: "  عملية   معدلة ",
    allowed_from_sets: ["set_sup", "set_sup", ""],
  });
  assert.equal(built.name, "عملية معدلة");
  assert.deepEqual(built.allowed_from_sets, ["set_sup"]);
  assert.equal("sort_order" in built, false);
});

test("filterAccountsByAllowedSetIds and dynamic operationTypes account filtering", () => {
  const onlySup = filterAccountsByAllowedSetIds(ACCOUNTS, ["set_sup"]);
  assert.deepEqual(
    onlySup.map((a) => a.id),
    ["acc_sup1", "acc_sup2"]
  );

  // Empty allowed set IDs means "not configured yet", not "all accounts":
  // only an explicitly retained account stays available
  const unconfigured = filterAccountsByAllowedSetIds(ACCOUNTS, []);
  assert.deepEqual(unconfigured, []);
  assert.deepEqual(
    filterAccountsByAllowedSetIds(ACCOUNTS, [], "acc_sup1").map((a) => a.id),
    ["acc_sup1"]
  );

  const opTypes = [
    {
      id: "op_custom",
      name: "عينات تسويقية",
      tone: "sale",
      allowed_from_sets: ["set_wh"],
      allowed_to_sets: ["set_cus"],
      default_from_account: "acc_wh_main",
      default_to_account: "",
      default_price_list: "سعر خاص",
      is_active: true,
    },
    {
      id: "op_inactive",
      name: "عملية قديمة",
      tone: "adjustment",
      is_active: false,
    },
  ];

  const typeOpts = getTransactionTypeOptions(opTypes);
  assert.deepEqual(
    typeOpts.map((t) => t.value),
    ["عينات تسويقية"]
  );

  const validFrom = filterAccountsForTransaction(ACCOUNTS, SETS, "عينات تسويقية", "from", {
    operationTypes: opTypes,
  });
  assert.deepEqual(
    validFrom.map((a) => a.id),
    ["acc_wh_main", "acc_wh_prod"]
  );

  // Reversal swaps allowed sets
  const revFrom = filterAccountsForTransaction(ACCOUNTS, SETS, "عينات تسويقية", "from", {
    operationTypes: opTypes,
    isReversal: true,
  });
  assert.deepEqual(
    revFrom.map((a) => a.id),
    ["acc_cus1"]
  );

  // Price list default reads dynamic default_price_list when available, else falls back
  assert.equal(
    suggestDefaultPriceList(
      "عينات تسويقية",
      [{ value: "سعر خاص" }, { value: "يدوي" }],
      opTypes
    ),
    "سعر خاص"
  );
  assert.equal(
    suggestDefaultPriceList(
      "عينات تسويقية",
      [{ value: "سعر شراء" }, { value: "يدوي" }],
      opTypes
    ),
    "يدوي"
  );

  // Dynamic payload validation rejects invalid account & unknown operation type
  assert.match(
    validateDailyTransactionPayload(
      {
        transaction_date: "2026-02-01",
        transaction_type: "عينات تسويقية",
        from_account: "acc_sup1",
        to_account: "acc_cus1",
        item: "itm_1",
        unit: "unit_kg",
        quantity: 2,
        price_list: "يدوي",
        unit_price: 0,
        status: "معتمد",
      },
      RELATIONS,
      null,
      null,
      { accounts: ACCOUNTS, accountSets: SETS, operationTypes: opTypes }
    ),
    /غير صالح لنوع العملية/
  );

  assert.equal(
    validateDailyTransactionPayload(
      {
        transaction_date: "2026-02-01",
        transaction_type: "عينات تسويقية",
        from_account: "acc_wh_main",
        to_account: "acc_cus1",
        item: "itm_1",
        unit: "unit_kg",
        quantity: 2,
        price_list: "يدوي",
        unit_price: 0,
        status: "معتمد",
      },
      RELATIONS,
      null,
      null,
      { accounts: ACCOUNTS, accountSets: SETS, operationTypes: opTypes }
    ),
    null
  );
});

test("resolveSmartAccountDefaults applies reorderLevels transfer rule, op defaults, single-option, and MRU priority", () => {
  const opTypes = [
    {
      id: "op_sample",
      name: "صرف مصروف",
      tone: "issue",
      allowed_from_sets: ["set_wh"],
      allowed_to_sets: ["set_exp"], // only 1 expense account in ACCOUNTS -> single_option!
      default_from_account: "acc_wh_main",
      default_to_account: "",
      default_price_list: "سعر شراء",
      is_active: true,
    },
    {
      id: "op_transfer",
      name: "نقل مخزني",
      tone: "transfer",
      allowed_from_sets: ["set_wh"],
      allowed_to_sets: ["set_wh"],
      default_from_account: "",
      default_to_account: "",
      default_price_list: "يدوي",
      is_active: true,
    },
  ];

  // 1. op_default + single_option auto-select
  const smart1 = resolveSmartAccountDefaults({
    transactionType: "صرف مصروف",
    accounts: ACCOUNTS,
    accountSets: SETS,
    operationTypes: opTypes,
    mruOverride: { from_account: "acc_wh_prod", to_account: "" },
  });
  assert.equal(smart1.from_account, "acc_wh_main");
  assert.equal(smart1.fromSource, "op_default");
  assert.equal(smart1.to_account, "acc_exp1");
  assert.equal(smart1.toSource, "single_option");

  // 2. MRU when no op_default and multiple candidates exist
  const smartMru = resolveSmartAccountDefaults({
    transactionType: "نقل مخزني",
    accounts: ACCOUNTS,
    accountSets: SETS,
    operationTypes: opTypes,
    mruOverride: { from_account: "acc_wh_prod", to_account: "acc_wh_main" },
  });
  assert.equal(smartMru.to_account, "acc_wh_main");
  assert.equal(smartMru.toSource, "mru");
  assert.equal(smartMru.from_account, "acc_wh_prod");
  assert.equal(smartMru.fromSource, "mru");

  // 3. Reorder level "سحب من مخزن آخر" overrides source warehouse for transfer
  const reorderLevels = [
    {
      id: "rl_1",
      warehouse: "acc_wh_prod",
      item: "itm_1",
      warehouse_type: "سحب من مخزن آخر",
      source_warehouse: "acc_wh_main",
      is_active: true,
    },
  ];
  assert.equal(
    findReorderSourceWarehouse({ reorderLevels, toAccount: "acc_wh_prod", item: "itm_1" }),
    "acc_wh_main"
  );

  const smartTransfer = resolveSmartAccountDefaults({
    transactionType: "نقل مخزني",
    accounts: ACCOUNTS,
    accountSets: SETS,
    operationTypes: opTypes,
    reorderLevels,
    toAccount: "acc_wh_prod",
    item: "itm_1",
  });
  assert.equal(smartTransfer.from_account, "acc_wh_main");
  assert.equal(smartTransfer.fromSource, "reorder_rule");

  // 4. syncQuickEntryTransactionRow auto-fills accounts and price list
  const rowData = {
    transaction_type: "صرف مصروف",
    from_account: "",
    to_account: "",
    item: "itm_1",
    unit: "unit_kg",
    quantity: "2",
    price_list: "",
    unit_price: "",
  };
  syncQuickEntryTransactionRow(rowData, "transaction_type", RELATIONS, {
    accounts: ACCOUNTS,
    accountSets: SETS,
    operationTypes: opTypes,
    reorderLevels,
    applySmartDefaults: true,
  });
  assert.equal(rowData.from_account, "acc_wh_main");
  assert.equal(rowData.to_account, "acc_exp1");
  assert.equal(rowData.price_list, "سعر شراء");
  assert.equal(rowData.unit_price, "25");
});
