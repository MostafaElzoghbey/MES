import test from "node:test";
import assert from "node:assert/strict";
import {
  computeDailyTransactionKpis,
  computeTransactionTotals,
  computeWarehouseStockBalances,
  dailyTransactionsService,
  filterAccountsForTransaction,
  findMatchingTransactionRecord,
  findMatchingTransactionRecords,
  formatDateDmy,
  generateNextTransactionNumber,
  getAvailablePriceOptionsForRelation,
  getDailyTransactionsBulkDeleteGuard,
  getDailyTransactionsBulkEditGuard,
  getItemLinkedUnitRelations,
  getRecentTransactionGroups,
  getTodayIsoDate,
  getTomorrowIsoDate,
  isUnchangedLockedTransactionRecord,
  resolvePriceFromRelation,
  suggestDefaultPriceList,
  syncQuickEntryTransactionRow,
  toIsoDateString,
  validateDailyTransactionPayload,
  validateDailyTransactionsBulkEdit,
} from "../frontend/js/services/dailyTransactionsService.js";
import { computeStockAlertStatus } from "../frontend/js/services/reorderLevelsService.js";
import { coerceImportedValue } from "../frontend/js/utils/excelEngine.js";

const SAMPLE_SETS = [
  { id: "s_sup", name: "مورد لبن" },
  { id: "s_wh", name: "مخزن" },
  { id: "s_cust", name: "عميل" },
];

const SAMPLE_OPERATION_TYPES = [
  {
    id: "op_purchase",
    name: "شراء",
    tone: "purchase",
    allowed_from_sets: ["s_sup"],
    allowed_to_sets: ["s_wh"],
    default_price_list: "سعر شراء",
    is_active: true,
    sort_order: 1,
  },
  {
    id: "op_sale",
    name: "بيع",
    tone: "sale",
    allowed_from_sets: ["s_wh"],
    allowed_to_sets: ["s_cust"],
    default_price_list: "سعر جملة",
    is_active: true,
    sort_order: 2,
  },
];

const SAMPLE_RELATIONS = [
  {
    id: "rel_milk_can",
    item: "itm_milk",
    unit: "unit_can",
    is_base: true,
    conversion_factor: 1,
    purchase_price: 280,
    wholesale_price: 320,
    retail_price: 350,
    special_price: 0,
    is_active: true,
  },
  {
    id: "rel_milk_qist",
    item: "itm_milk",
    unit: "unit_qist",
    is_base: false,
    conversion_factor: 4,
    purchase_price: 1100,
    wholesale_price: 1250,
    retail_price: 0,
    special_price: 1200,
    is_active: true,
  },
  {
    id: "rel_milk_inactive",
    item: "itm_milk",
    unit: "unit_old",
    is_base: false,
    conversion_factor: 2,
    purchase_price: 500,
    is_active: false,
  },
  {
    id: "rel_cheese_unassigned",
    item: "itm_cheese",
    unit: "",
    is_base: true,
    conversion_factor: 1,
    is_active: true,
  },
  {
    id: "rel_cheese_box",
    item: "itm_cheese",
    unit: "unit_box",
    is_base: false,
    conversion_factor: 24,
    purchase_price: 0,
    wholesale_price: 1360,
    retail_price: 1500,
    special_price: 0,
    is_active: true,
  },
];

test("getItemLinkedUnitRelations returns all assigned units for the selected item", () => {
  const milkUnits = getItemLinkedUnitRelations(SAMPLE_RELATIONS, "itm_milk");
  assert.deepEqual(
    milkUnits.map((r) => r.unit),
    ["unit_can", "unit_old", "unit_qist"]
  );

  const milkWithOld = getItemLinkedUnitRelations(SAMPLE_RELATIONS, "itm_milk", {
    includeUnitId: "unit_old",
  });
  assert.deepEqual(
    milkWithOld.map((r) => r.unit),
    ["unit_can", "unit_old", "unit_qist"]
  );

  const cheeseUnits = getItemLinkedUnitRelations(SAMPLE_RELATIONS, "itm_cheese");
  assert.deepEqual(
    cheeseUnits.map((r) => r.unit),
    ["unit_box"]
  );
});

test("getAvailablePriceOptionsForRelation exposes only existing indicative prices plus manual", () => {
  const canPrices = getAvailablePriceOptionsForRelation(SAMPLE_RELATIONS[0]);
  assert.deepEqual(
    canPrices.map((p) => p.value),
    ["سعر شراء", "سعر جملة", "سعر قطاعي", "يدوي"]
  );

  const qistPrices = getAvailablePriceOptionsForRelation(SAMPLE_RELATIONS[1]);
  assert.deepEqual(
    qistPrices.map((p) => p.value),
    ["سعر شراء", "سعر جملة", "سعر خاص", "يدوي"]
  );

  const boxPrices = getAvailablePriceOptionsForRelation(SAMPLE_RELATIONS[4]);
  assert.deepEqual(
    boxPrices.map((p) => p.value),
    ["سعر جملة", "سعر قطاعي", "يدوي"]
  );

  assert.equal(resolvePriceFromRelation(SAMPLE_RELATIONS[1], "سعر خاص"), 1200);
  assert.equal(resolvePriceFromRelation(SAMPLE_RELATIONS[1], "سعر قطاعي"), null);
  assert.equal(resolvePriceFromRelation(SAMPLE_RELATIONS[1], "يدوي"), null);

  assert.equal(suggestDefaultPriceList("شراء", boxPrices, SAMPLE_OPERATION_TYPES), "يدوي");
  assert.equal(suggestDefaultPriceList("بيع", boxPrices, SAMPLE_OPERATION_TYPES), "سعر جملة");
  assert.equal(suggestDefaultPriceList("شراء", canPrices, SAMPLE_OPERATION_TYPES), "سعر شراء");
});

test("DD/MM/YYYY date formatting, parsing, totals, and transaction_number generator work accurately", () => {
  assert.equal(formatDateDmy("2026-12-10 00:00:00.000Z"), "10/12/2026");
  assert.equal(toIsoDateString("10/12/2026"), "2026-12-10");
  assert.equal(toIsoDateString("١٠/١٢/٢٠٢٦"), "2026-12-10");
  assert.equal(toIsoDateString("2026-02-31"), "");
  assert.equal(toIsoDateString("31/02/2026"), "");
  assert.match(getTodayIsoDate(new Date(2026, 11, 10)), /^2026-12-10$/);
  assert.equal(getTomorrowIsoDate(new Date(2026, 11, 10)), "2026-12-11");

  const totals = computeTransactionTotals({
    quantity: "٥",
    conversionFactor: 4,
    unitPrice: "1100",
  });
  assert.equal(totals.total_quantity, 20);
  assert.equal(totals.total_price, 5500);

  const existing = [
    { transaction_number: "OP-20261210-001", transaction_date: "2026-12-10", transaction_type: "شراء", total_price: 100 },
    { transaction_number: "OP-20261210-001", transaction_date: "2026-12-10", transaction_type: "شراء", total_price: 250 },
    { transaction_number: "OP-20261210-004", transaction_date: "2026-12-10", transaction_type: "بيع", total_price: 500 },
  ];
  assert.equal(generateNextTransactionNumber(existing, "10/12/2026"), "OP-20261210-005");
  assert.equal(generateNextTransactionNumber(existing, "11/12/2026"), "OP-20261211-001");

  const groups = getRecentTransactionGroups(existing);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].transaction_number, "OP-20261210-004");
  assert.equal(groups[1].count, 2);
  assert.equal(groups[1].total_amount, 350);
});

test("syncQuickEntryTransactionRow keeps quick entry synced with form logic", () => {
  const row = {
    transaction_type: "شراء",
    item: "itm_milk",
    unit: "",
    quantity: "3",
    price_list: "",
    unit_price: "",
  };

  syncQuickEntryTransactionRow(row, "item", SAMPLE_RELATIONS, { operationTypes: SAMPLE_OPERATION_TYPES });
  assert.equal(row.unit, "unit_can");
  assert.equal(row.conversion_factor, "1");
  assert.equal(row.price_list, "سعر شراء");
  assert.equal(row.unit_price, "280");
  assert.equal(row.total_quantity, "3");
  assert.equal(row.total_price, "840");

  // Switch unit to qist (factor 4, purchase_price 1100)
  row.unit = "unit_qist";
  syncQuickEntryTransactionRow(row, "unit", SAMPLE_RELATIONS, { operationTypes: SAMPLE_OPERATION_TYPES });
  assert.equal(row.conversion_factor, "4");
  assert.equal(row.unit_price, "1100");
  assert.equal(row.total_quantity, "12");
  assert.equal(row.total_price, "3300");

  // Switch price_list to manual -> clears unit_price
  row.price_list = "يدوي";
  syncQuickEntryTransactionRow(row, "price_list", SAMPLE_RELATIONS, { operationTypes: SAMPLE_OPERATION_TYPES });
  assert.equal(row.unit_price, "");
  assert.equal(row.total_price, "");
});

test("validateDailyTransactionPayload enforces status, audit immutability, and field rules", () => {
  const baseValid = {
    // Derived from the running clock so fixtures that must pass date
    // validation stay in the past on any run date (only the dedicated
    // future-date case below uses an explicit far-future date)
    transaction_date: getTodayIsoDate(),
    transaction_number: "OP-20261210-001",
    transaction_type: "شراء",
    from_account: "acc_sup",
    to_account: "acc_wh",
    item: "itm_milk",
    unit: "unit_qist",
    quantity: 10,
    price_list: "سعر شراء",
    unit_price: 1100,
    status: "معتمد",
  };

  assert.equal(
    validateDailyTransactionPayload(baseValid, SAMPLE_RELATIONS, null, null, {
      operationTypes: SAMPLE_OPERATION_TYPES,
    }),
    null
  );
  assert.equal(
    validateDailyTransactionPayload(
      { ...baseValid, transaction_date: getTomorrowIsoDate() },
      SAMPLE_RELATIONS,
      null,
      null,
      { operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    null
  );

  // Without a matching operationType record, validation must reject (no static fallback)
  assert.match(
    validateDailyTransactionPayload(baseValid, SAMPLE_RELATIONS, null, null, { operationTypes: [] }),
    /غير معرّف في جدول أنواع العمليات/
  );

  // Editing an approved or cancelled transaction directly is blocked
  assert.match(
    validateDailyTransactionPayload(baseValid, SAMPLE_RELATIONS, "tx_1", { status: "معتمد" }, {
      operationTypes: SAMPLE_OPERATION_TYPES,
    }),
    /لا يمكن تعديل الحركة المعتمدة/
  );
  assert.match(
    validateDailyTransactionPayload(baseValid, SAMPLE_RELATIONS, "tx_2", { status: "ملغى" }, {
      operationTypes: SAMPLE_OPERATION_TYPES,
    }),
    /لا يمكن تعديل حركة ملغاة/
  );
  // Editing a draft is allowed
  assert.equal(
    validateDailyTransactionPayload(
      { ...baseValid, status: "مسودة" },
      SAMPLE_RELATIONS,
      "tx_3",
      { status: "مسودة" },
      { operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    null
  );

  // Cancelling a draft without a documented reason is rejected
  assert.match(
    validateDailyTransactionPayload(
      { ...baseValid, status: "ملغى", cancel_reason: "" },
      SAMPLE_RELATIONS,
      "tx_4",
      { status: "مسودة" },
      { operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    /سبب الإلغاء/
  );

  // A record cannot be born cancelled
  assert.match(
    validateDailyTransactionPayload(
      { ...baseValid, status: "ملغى", cancel_reason: "سبب" },
      SAMPLE_RELATIONS,
      null,
      null,
      { operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    /ملغاة مباشرة/
  );

  // Future-dated movements are rejected
  assert.match(
    validateDailyTransactionPayload(
      { ...baseValid, transaction_date: "10/12/2099" },
      SAMPLE_RELATIONS,
      null,
      null,
      { operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    /مستقبلي/
  );

  // Unlinked unit rejected
  assert.match(
    validateDailyTransactionPayload(
      { ...baseValid, unit: "unit_box" },
      SAMPLE_RELATIONS,
      null,
      null,
      { operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    /غير مرتبطة بهذا الصنف/
  );

  // Stock availability is NOT hard-checked client-side: the server replays
  // the chronological ledger authoritatively (a current-balance mirror
  // diverged for backdated/batch/legacy-negative cases), so an overdraw
  // passes client validation and is rejected at save time by the server
  const saleAccounts = [
    { id: "acc_sup", name: "مزارع النيل", account_set: "s_sup", is_active: true },
    { id: "acc_wh", name: "المخزن الرئيسي", account_set: "s_wh", is_active: true },
    { id: "acc_cust", name: "أسواق الخير", account_set: "s_cust", is_active: true },
  ];
  const approvedStockRecords = [
    { id: "seed1", status: "معتمد", from_account: "acc_sup", to_account: "acc_wh", item: "itm_milk", total_quantity: 20 },
  ];
  const salePayload = {
    ...baseValid,
    transaction_type: "بيع",
    from_account: "acc_wh",
    to_account: "acc_cust",
    unit: "unit_can",
    quantity: 21,
    price_list: "سعر جملة",
  };
  assert.equal(
    validateDailyTransactionPayload(salePayload, SAMPLE_RELATIONS, null, null, {
      accounts: saleAccounts,
      accountSets: SAMPLE_SETS,
      operationTypes: SAMPLE_OPERATION_TYPES,
      records: approvedStockRecords,
    }),
    null
  );
  assert.equal(
    validateDailyTransactionPayload({ ...salePayload, quantity: 20 }, SAMPLE_RELATIONS, null, null, {
      accounts: saleAccounts,
      accountSets: SAMPLE_SETS,
      operationTypes: SAMPLE_OPERATION_TYPES,
      records: approvedStockRecords,
    }),
    null
  );

  // A reversal of a reversal mirrors its (already swapped) target exactly,
  // so the swapped account-set test must not reject its direction
  const revOfRevRecords = [
    { id: "t_rev", status: "معتمد", transaction_type: "شراء", from_account: "acc_wh", to_account: "acc_sup", item: "itm_milk", unit: "unit_qist", quantity: 5, total_quantity: 20 },
  ];
  assert.equal(
    validateDailyTransactionPayload(
      {
        ...baseValid,
        from_account: "acc_sup",
        to_account: "acc_wh",
        quantity: 5,
        price_list: "يدوي",
        unit_price: 1100,
        reversed_transaction: "t_rev",
      },
      SAMPLE_RELATIONS,
      null,
      null,
      {
        accounts: saleAccounts,
        accountSets: SAMPLE_SETS,
        operationTypes: SAMPLE_OPERATION_TYPES,
        records: revOfRevRecords,
      }
    ),
    null
  );

  // Client validation no longer hard-blocks on stock availability (the
  // server replays the dated ledger with the frozen factor): a draft whose
  // relation factor was edited after entry (4 frozen vs 5 current) passes
  // client validation and the server makes the final decision at save
  const draftSaleExisting = {
    id: "tx_draft_sale",
    status: "مسودة",
    item: "itm_milk",
    unit: "unit_qist",
    conversion_factor: 4,
    price_list: "سعر جملة",
    unit_price: 1250,
  };
  const draftSalePayload = { ...salePayload, unit: "unit_qist", quantity: 10 };
  const relationsFactorEdited = SAMPLE_RELATIONS.map((r) =>
    r.unit === "unit_qist" ? { ...r, conversion_factor: 5 } : r
  );
  assert.equal(
    validateDailyTransactionPayload(draftSalePayload, relationsFactorEdited, "tx_draft_sale", draftSaleExisting, {
      accounts: saleAccounts,
      accountSets: SAMPLE_SETS,
      operationTypes: SAMPLE_OPERATION_TYPES,
      records: [{ id: "seed1", status: "معتمد", from_account: "acc_sup", to_account: "acc_wh", item: "itm_milk", total_quantity: 45 }],
    }),
    null
  );

  // ...and keeps its frozen indicative price even after the relation price
  // was cleared, as long as the price list itself is unchanged
  const relationsPriceCleared = SAMPLE_RELATIONS.map((r) =>
    r.unit === "unit_qist" ? { ...r, wholesale_price: 0 } : r
  );
  assert.equal(
    validateDailyTransactionPayload(draftSalePayload, relationsPriceCleared, "tx_draft_sale", draftSaleExisting, {
      accounts: saleAccounts,
      accountSets: SAMPLE_SETS,
      operationTypes: SAMPLE_OPERATION_TYPES,
      records: [{ id: "seed1", status: "معتمد", from_account: "acc_sup", to_account: "acc_wh", item: "itm_milk", total_quantity: 100 }],
    }),
    null
  );
  // Switching to another (missing) indicative list is not exempt
  assert.match(
    validateDailyTransactionPayload(
      { ...draftSalePayload, price_list: "سعر قطاعي" },
      relationsPriceCleared,
      "tx_draft_sale",
      draftSaleExisting,
      {
        accounts: saleAccounts,
        accountSets: SAMPLE_SETS,
        operationTypes: SAMPLE_OPERATION_TYPES,
        records: [{ id: "seed1", status: "معتمد", from_account: "acc_sup", to_account: "acc_wh", item: "itm_milk", total_quantity: 100 }],
      }
    ),
    /غير متاح/
  );
});

test("isUnchangedLockedTransactionRecord detects unchanged locked Excel rows", () => {
  // Excel round-trip: unchanged locked (approved/cancelled) rows are
  // detected so the importer can skip them instead of rejecting them
  const lockedExisting = {
    id: "t_locked",
    status: "معتمد",
    transaction_date: "2026-12-10",
    transaction_number: "OP-20261210-001",
    transaction_type: "شراء",
    from_account: "acc_sup",
    to_account: "acc_wh",
    item: "itm_milk",
    unit: "unit_qist",
    quantity: 10,
    price_list: "سعر شراء",
    unit_price: 1100,
    notes: "ملاحظة محفوظة",
    cancel_reason: "",
    reversed_transaction: "",
  };
  // Indicative unit price may be blank in the sheet (derived), dates may
  // arrive as DD/MM/YYYY -- both still count as unchanged
  assert.equal(
    isUnchangedLockedTransactionRecord({ ...lockedExisting, unit_price: "", transaction_date: "10/12/2026" }, lockedExisting),
    true
  );
  assert.equal(isUnchangedLockedTransactionRecord({ ...lockedExisting, quantity: 11 }, lockedExisting), false);
  assert.equal(isUnchangedLockedTransactionRecord({ ...lockedExisting, notes: "معدّلة" }, lockedExisting), false);
  assert.equal(
    isUnchangedLockedTransactionRecord(
      { ...lockedExisting, status: "مسودة" },
      { ...lockedExisting, status: "مسودة" }
    ),
    false
  );
  const cancelledExisting = { ...lockedExisting, status: "ملغى", cancel_reason: "سبب إلغاء موثّق" };
  assert.equal(isUnchangedLockedTransactionRecord({ ...cancelledExisting }, cancelledExisting), true);
  // A present-but-blank link that differs from the stored link counts as changed
  assert.equal(
    isUnchangedLockedTransactionRecord(
      { ...lockedExisting, reversed_transaction: "" },
      { ...lockedExisting, reversed_transaction: "t_rev" }
    ),
    false
  );
  // Manual prices are compared literally
  const manualExisting = { ...lockedExisting, price_list: "يدوي", unit_price: 1100 };
  assert.equal(isUnchangedLockedTransactionRecord({ ...manualExisting }, manualExisting), true);
  assert.equal(isUnchangedLockedTransactionRecord({ ...manualExisting, unit_price: 999 }, manualExisting), false);
  // Indicative prices: a supplied sheet price must match the saved one,
  // while a blank derived price is allowed to round-trip unchanged
  assert.equal(isUnchangedLockedTransactionRecord({ ...lockedExisting, unit_price: 1100 }, lockedExisting), true);
  assert.equal(isUnchangedLockedTransactionRecord({ ...lockedExisting, unit_price: "" }, lockedExisting), true);
  assert.equal(isUnchangedLockedTransactionRecord({ ...lockedExisting, unit_price: 999 }, lockedExisting), false);

  // A sheet row carries no reversed_transaction column at all: the absent
  // property means "not provided", so an approved reversal exported and
  // re-imported unchanged is still recognised as unchanged
  const sheetRowWithoutLink = { ...lockedExisting, reversed_transaction: "t_rev" };
  delete sheetRowWithoutLink.reversed_transaction;
  assert.equal(
    isUnchangedLockedTransactionRecord(sheetRowWithoutLink, { ...lockedExisting, reversed_transaction: "t_rev" }),
    true
  );

  // Manual-price comparison requires finite parsed values: a saved price
  // of 0 is valid and matches 0, but blank/non-numeric sheet values do not
  const zeroManualExisting = { ...lockedExisting, price_list: "يدوي", unit_price: 0 };
  assert.equal(isUnchangedLockedTransactionRecord({ ...zeroManualExisting, unit_price: 0 }, zeroManualExisting), true);
  assert.equal(isUnchangedLockedTransactionRecord({ ...zeroManualExisting, unit_price: "" }, zeroManualExisting), false);
  assert.equal(isUnchangedLockedTransactionRecord({ ...zeroManualExisting, unit_price: "abc" }, zeroManualExisting), false);
});

test("findMatchingTransactionRecords matches Excel rows by stable id or composite key", () => {
  const lockedExisting = {
    id: "t_locked",
    status: "معتمد",
    transaction_date: "2026-12-10",
    transaction_number: "OP-20261210-001",
    transaction_type: "شراء",
    from_account: "acc_sup",
    to_account: "acc_wh",
    item: "itm_milk",
    unit: "unit_qist",
    quantity: 10,
    price_list: "سعر شراء",
    unit_price: 1100,
    notes: "ملاحظة محفوظة",
    cancel_reason: "",
    reversed_transaction: "",
  };

  // Excel update-mode matching: the stable record id wins when the sheet
  // carries it, so edits to mutable fields (quantity/date) still match the
  // intended row and are rejected as locked edits instead of duplicated
  const sheetRow = { ...lockedExisting, transaction_date: "10/12/2026", unit_price: "" };
  assert.equal(findMatchingTransactionRecord(sheetRow, [lockedExisting]), lockedExisting);
  assert.equal(
    findMatchingTransactionRecord({ ...sheetRow, quantity: 99, transaction_date: "11/12/2026" }, [lockedExisting]),
    lockedExisting
  );
  assert.equal(findMatchingTransactionRecord({ ...sheetRow, id: "t_unknown" }, [lockedExisting]), null);

  // Without an id, the fallback composite key excludes mutable fields
  // (quantity/price/notes/status); number alone is still not enough
  const sheetRowNoId = { ...sheetRow };
  delete sheetRowNoId.id;
  assert.equal(findMatchingTransactionRecord(sheetRowNoId, [lockedExisting]), lockedExisting);
  assert.equal(findMatchingTransactionRecord({ ...sheetRowNoId, quantity: 11 }, [lockedExisting]), lockedExisting);
  assert.equal(findMatchingTransactionRecord({ ...sheetRowNoId, transaction_date: "11/12/2026" }, [lockedExisting]), null);
  assert.equal(findMatchingTransactionRecord({ ...sheetRowNoId, transaction_number: "" }, [lockedExisting]), null);
  assert.equal(
    findMatchingTransactionRecord(sheetRowNoId, [{ ...lockedExisting, id: "__pending_3" }]),
    null
  );
  // Ambiguous composite key: two stored records match, so the importer
  // must report the row instead of writing to an arbitrary one of them
  const ambiguousRecords = [lockedExisting, { ...lockedExisting, id: "t_locked_2" }];
  assert.equal(findMatchingTransactionRecords(sheetRowNoId, ambiguousRecords).length, 2);
});

test("createReversal rejects a future-dated reversal before any network call", async () => {
  await assert.rejects(
    dailyTransactionsService.createReversal(
      { id: "t_orig", status: "معتمد", transaction_number: "OP-1", transaction_date: "2026-01-01" },
      { records: [], transactionDate: "2099-01-01", reason: "سبب العكس" }
    ),
    /مستقبلي/
  );
});

test("computeWarehouseStockBalances counts approved transactions only and flags negative balances", () => {
  const balances = computeWarehouseStockBalances({
    accounts: [
      { id: "wh_1", name: "المخزن الرئيسي", account_set: "set_wh" },
      { id: "sup_1", name: "مورد", account_set: "set_sup" },
      { id: "cust_1", name: "عميل", account_set: "set_cust" },
    ],
    accountSets: [{ id: "set_wh", name: "مخزن" }],
    items: [{ id: "itm_milk", name: "لبن جاموسي" }],
    units: [{ id: "unit_can", name: "جركن" }],
    relations: SAMPLE_RELATIONS,
    reorderLevels: [
      { id: "rl_1", warehouse: "wh_1", item: "itm_milk", unit: "unit_can", reorder_point: 50, safety_stock: 10, current_stock: -12, is_active: true },
    ],
    records: [
      // Approved purchase: +20 base units
      { id: "t1", status: "معتمد", from_account: "sup_1", to_account: "wh_1", item: "itm_milk", total_quantity: 20 },
      // Draft purchase: ignored!
      { id: "t2", status: "مسودة", from_account: "sup_1", to_account: "wh_1", item: "itm_milk", total_quantity: 100 },
      // Cancelled purchase: ignored!
      { id: "t3", status: "ملغى", from_account: "sup_1", to_account: "wh_1", item: "itm_milk", total_quantity: 100 },
      // Approved sale: -32 base units -> net = -12 (negative error!)
      { id: "t4", status: "معتمد", from_account: "wh_1", to_account: "cust_1", item: "itm_milk", total_quantity: 32 },
    ],
  });

  assert.equal(balances.length, 1);
  assert.equal(balances[0].incoming_base, 20);
  assert.equal(balances[0].outgoing_base, 32);
  assert.equal(balances[0].net_balance_base, -12);
  assert.equal(balances[0].is_negative, true);
  assert.equal(balances[0].health, "negative_error");

  const alertStatus = computeStockAlertStatus({
    warehouse_type: "طلب شراء",
    reorder_point: 50,
    safety_stock: 10,
    current_stock: -12,
    is_active: true,
  });
  assert.equal(alertStatus.level, "critical");
  assert.equal(alertStatus.isNegative, true);
  assert.equal(alertStatus.shortLabel, "رصيد سالب");

  // Excel imported dates coerce DD/MM/YYYY, Date objects, and serial numbers cleanly
  assert.equal(coerceImportedValue("10/12/2026", { type: "date" }), "2026-12-10");
  assert.equal(coerceImportedValue(new Date(Date.UTC(2026, 11, 10)), { type: "date" }), "2026-12-10");
});

test("computeDailyTransactionKpis nets reversals by operation-type tone instead of adding them", () => {
  const opTypes = [
    { name: "شراء", tone: "purchase" },
    { name: "بيع", tone: "sale" },
    { name: "بيع جملة", tone: "sale" },
  ];
  const today = getTodayIsoDate();
  const records = [
    { id: "s1", status: "معتمد", transaction_type: "بيع", transaction_date: today, total_price: 1000 },
    { id: "s2", status: "معتمد", transaction_type: "بيع", transaction_date: today, total_price: 1000, reversed_transaction: "s1" },
    { id: "s3", status: "معتمد", transaction_type: "بيع جملة", transaction_date: "2020-01-01", total_price: 250 },
    { id: "p1", status: "معتمد", transaction_type: "شراء", transaction_date: today, total_price: 500 },
    { id: "p2", status: "معتمد", transaction_type: "شراء", transaction_date: today, total_price: 500, reversed_transaction: "p1" },
    { id: "p3", status: "معتمد", transaction_type: "شراء", transaction_date: today, total_price: 500, reversed_transaction: "p2" },
    { id: "d1", status: "مسودة", transaction_type: "بيع", transaction_date: today, total_price: 9999 },
  ];
  const kpis = computeDailyTransactionKpis({ records, operationTypes: opTypes, today });
  assert.equal(kpis.salesValue, 250); // 1000 - 1000 (reversal) + 250 (custom sale type)
  assert.equal(kpis.salesCount, 3);
  assert.equal(kpis.purchasesValue, 500); // +500 -500 +500 (reversal of reversal)
  assert.equal(kpis.todayValue, 500);
  assert.deepEqual(kpis.saleTypeNames, ["بيع", "بيع جملة"]);
  assert.deepEqual(kpis.purchaseTypeNames, ["شراء"]);

  // Literal-name fallback when no operation types are supplied: the
  // original sale alone must count, so a broken fallback fails here
  const legacy = computeDailyTransactionKpis({ records: [records[0]], operationTypes: [], today });
  assert.equal(legacy.salesValue, 1000);
  assert.deepEqual(legacy.saleTypeNames, ["بيع"]);

  // Blank-tone types named بيع/شراء are counted AND listed for the filters
  const blankTone = computeDailyTransactionKpis({
    records: [records[0], records[3]],
    operationTypes: [
      { name: "بيع", tone: "" },
      { name: "شراء", tone: "" },
    ],
    today,
  });
  assert.equal(blankTone.salesValue, 1000);
  assert.equal(blankTone.purchasesValue, 500);
  assert.deepEqual(blankTone.saleTypeNames, ["بيع"]);
  assert.deepEqual(blankTone.purchaseTypeNames, ["شراء"]);
});

test("computeWarehouseStockBalances classifies stock locations by the is_stock_holding flag", () => {
  const balances = computeWarehouseStockBalances({
    accounts: [
      { id: "out1", name: "منفذ وسط البلد", account_set: "s_out" },
      { id: "wh1", name: "مستودع باسم قديم", account_set: "s_wh2" },
      { id: "sup", name: "مورد", account_set: "s_sup" },
    ],
    accountSets: [
      { id: "s_out", name: "نقطة توزيع", is_stock_holding: true },
      { id: "s_wh2", name: "مخزن", is_stock_holding: false },
      { id: "s_sup", name: "مورد", is_stock_holding: false },
    ],
    items: [{ id: "itm_milk", name: "لبن" }],
    units: [{ id: "unit_can", name: "جركن" }],
    relations: SAMPLE_RELATIONS,
    reorderLevels: [],
    records: [
      { id: "t1", status: "معتمد", from_account: "sup", to_account: "out1", item: "itm_milk", total_quantity: 12 },
      { id: "t2", status: "معتمد", from_account: "sup", to_account: "wh1", item: "itm_milk", total_quantity: 99 },
    ],
  });
  // The outlet (flagged, arbitrarily renamed) counts; the set merely named
  // "مخزن" but flagged non-stock-holding does not.
  assert.equal(balances.length, 1);
  assert.equal(balances[0].warehouse, "out1");
  assert.equal(balances[0].net_balance_base, 12);
});

test("validateDailyTransactionPayload revalidates type, item, sets, and invoice header on approval", () => {
  const base = {
    transaction_date: getTodayIsoDate(),
    transaction_number: "OP-TEST-900",
    transaction_type: "شراء",
    from_account: "acc_sup",
    to_account: "acc_wh",
    item: "itm_milk",
    unit: "unit_qist",
    quantity: 10,
    price_list: "سعر شراء",
    unit_price: 1100,
    status: "معتمد",
  };
  const ctx = (over = {}) => ({
    operationTypes: SAMPLE_OPERATION_TYPES,
    accounts: [
      { id: "acc_sup", account_set: "s_sup", is_active: true },
      { id: "acc_wh", account_set: "s_wh", is_active: true },
    ],
    accountSets: SAMPLE_SETS,
    records: [],
    ...over,
  });
  const draftExisting = { ...base, id: "tx_draft", status: "مسودة" };

  // Approving a healthy draft passes
  assert.equal(validateDailyTransactionPayload(base, SAMPLE_RELATIONS, "tx_draft", draftExisting, ctx()), null);

  // Type deactivated after the draft was entered blocks its approval
  const disabledOps = SAMPLE_OPERATION_TYPES.map((o) => (o.name === "شراء" ? { ...o, is_active: false } : o));
  assert.match(
    validateDailyTransactionPayload(base, SAMPLE_RELATIONS, "tx_draft", draftExisting, ctx({ operationTypes: disabledOps })),
    /معطّل/
  );

  // Disabled item blocks approval when item context is supplied
  assert.match(
    validateDailyTransactionPayload(
      base,
      SAMPLE_RELATIONS,
      "tx_draft",
      draftExisting,
      ctx({ items: [{ id: "itm_milk", name: "لبن جاموسي خام", is_active: false }] })
    ),
    /معطّل/
  );

  // Disabled item category blocks approval too (via itemSets context and
  // via the expanded item_set on the item record)
  assert.match(
    validateDailyTransactionPayload(
      base,
      SAMPLE_RELATIONS,
      "tx_draft",
      draftExisting,
      ctx({
        items: [{ id: "itm_milk", name: "لبن", is_active: true, item_set: "iset1" }],
        itemSets: [{ id: "iset1", name: "ألبان", is_active: false }],
      })
    ),
    /فئة الصنف/
  );
  assert.match(
    validateDailyTransactionPayload(
      base,
      SAMPLE_RELATIONS,
      null,
      null,
      ctx({
        items: [
          {
            id: "itm_milk",
            name: "لبن",
            is_active: true,
            item_set: "iset1",
            expand: { item_set: { id: "iset1", name: "ألبان", is_active: false } },
          },
        ],
      })
    ),
    /فئة الصنف/
  );

  // Only an exact mirror is exempt from the disabled-item rule: a record
  // carrying a reversed_transaction link whose quantity differs from its
  // target is blocked, while the exact mirror passes
  const mirrorTarget = {
    id: "tx_orig",
    status: "معتمد",
    transaction_number: "OP-OTHER-1",
    transaction_date: base.transaction_date,
    transaction_type: "شراء",
    from_account: "acc_sup",
    to_account: "acc_wh",
    item: "itm_milk",
    unit: "unit_qist",
    quantity: 10,
  };
  const itemDisabledCtx = ctx({
    records: [mirrorTarget],
    items: [{ id: "itm_milk", name: "لبن", is_active: false }],
  });
  assert.match(
    validateDailyTransactionPayload(
      { ...base, from_account: "acc_wh", to_account: "acc_sup", quantity: 99, reversed_transaction: "tx_orig" },
      SAMPLE_RELATIONS,
      null,
      null,
      itemDisabledCtx
    ),
    /معطّل/
  );
  assert.equal(
    validateDailyTransactionPayload(
      { ...base, from_account: "acc_wh", to_account: "acc_sup", quantity: 10, reversed_transaction: "tx_orig" },
      SAMPLE_RELATIONS,
      null,
      null,
      itemDisabledCtx
    ),
    null
  );

  // A type with an empty allowed-set side cannot introduce a posting,
  // on either side, for new records or draft approvals
  const emptyOps = SAMPLE_OPERATION_TYPES.map((o) => (o.name === "شراء" ? { ...o, allowed_to_sets: [] } : o));
  const emptyFromOps = SAMPLE_OPERATION_TYPES.map((o) =>
    o.name === "شراء" ? { ...o, allowed_from_sets: [] } : o
  );
  assert.match(
    validateDailyTransactionPayload(base, SAMPLE_RELATIONS, null, null, ctx({ operationTypes: emptyOps })),
    /غير مهيأ/
  );
  assert.match(
    validateDailyTransactionPayload(base, SAMPLE_RELATIONS, null, null, ctx({ operationTypes: emptyFromOps })),
    /غير مهيأ/
  );
  assert.match(
    validateDailyTransactionPayload(base, SAMPLE_RELATIONS, "tx_draft", draftExisting, ctx({ operationTypes: emptyOps })),
    /غير مهيأ/
  );
  assert.match(
    validateDailyTransactionPayload(base, SAMPLE_RELATIONS, "tx_draft", draftExisting, ctx({ operationTypes: emptyFromOps })),
    /غير مهيأ/
  );

  // Disabled source/destination accounts block new postings and approvals
  const disabledAccCtx = ctx({
    accounts: [
      { id: "acc_sup", name: "مورد معطل", account_set: "s_sup", is_active: false },
      { id: "acc_wh", account_set: "s_wh", is_active: true },
    ],
  });
  assert.match(
    validateDailyTransactionPayload(base, SAMPLE_RELATIONS, null, null, disabledAccCtx),
    /معطّل/
  );
  assert.match(
    validateDailyTransactionPayload(base, SAMPLE_RELATIONS, "tx_draft", draftExisting, disabledAccCtx),
    /معطّل/
  );

  // Editing a draft (staying a draft) to a disabled account is rejected
  // before save, mirroring the server's changed-account condition...
  const whDisabledCtx = ctx({
    accounts: [
      { id: "acc_sup", account_set: "s_sup", is_active: true },
      { id: "acc_wh", name: "مخزن معطل", account_set: "s_wh", is_active: false },
    ],
  });
  assert.match(
    validateDailyTransactionPayload(
      { ...base, status: "مسودة", to_account: "acc_wh" },
      SAMPLE_RELATIONS,
      "tx_draft",
      { ...draftExisting, to_account: "acc_sup" },
      whDisabledCtx
    ),
    /معطّل/
  );
  // ...while the same disabled account left unchanged on a draft edit passes
  assert.equal(
    validateDailyTransactionPayload(
      { ...base, status: "مسودة", notes: "تعديل ملاحظة فقط" },
      SAMPLE_RELATIONS,
      "tx_draft",
      draftExisting,
      whDisabledCtx
    ),
    null
  );

  // A new line must share the existing invoice header (date/type/accounts);
  // each variant below mismatches exactly one header field
  const canonicalFor = (over = {}) => ({
    id: "tx_other",
    status: "معتمد",
    transaction_number: "OP-TEST-900",
    transaction_date: base.transaction_date,
    transaction_type: "شراء",
    from_account: "acc_sup",
    to_account: "acc_wh",
    created: "2020-01-01T00:00:00.000Z",
    ...over,
  });
  assert.match(
    validateDailyTransactionPayload(
      base,
      SAMPLE_RELATIONS,
      null,
      null,
      ctx({ records: [canonicalFor({ transaction_date: "2020-01-01" })] })
    ),
    /ترويسة/
  );
  const customOps = [
    ...SAMPLE_OPERATION_TYPES,
    {
      id: "op_cash",
      name: "شراء نقدي",
      tone: "purchase",
      allowed_from_sets: ["s_sup"],
      allowed_to_sets: ["s_wh"],
      is_active: true,
    },
  ];
  assert.match(
    validateDailyTransactionPayload(
      { ...base, transaction_type: "شراء نقدي" },
      SAMPLE_RELATIONS,
      null,
      null,
      ctx({ operationTypes: customOps, records: [canonicalFor()] })
    ),
    /ترويسة/
  );
  const accs2 = [
    ...ctx().accounts,
    { id: "acc_sup2", name: "مورد ثانٍ", account_set: "s_sup", is_active: true },
    { id: "acc_wh2", name: "مخزن ثانٍ", account_set: "s_wh", is_active: true },
  ];
  assert.match(
    validateDailyTransactionPayload(
      { ...base, from_account: "acc_sup2" },
      SAMPLE_RELATIONS,
      null,
      null,
      ctx({ accounts: accs2, records: [canonicalFor()] })
    ),
    /ترويسة/
  );
  assert.match(
    validateDailyTransactionPayload(
      { ...base, to_account: "acc_wh2" },
      SAMPLE_RELATIONS,
      null,
      null,
      ctx({ accounts: accs2, records: [canonicalFor()] })
    ),
    /ترويسة/
  );

  // The canonical (earliest) draft line: notes-only edits pass, but its
  // header cannot change alone while an approved sibling exists
  const canonicalDraft = { ...base, id: "tx_canon", status: "مسودة", created: "2020-01-01T00:00:00.000Z" };
  const approvedSibling = canonicalFor({ id: "tx_sib", created: "2020-01-02T00:00:00.000Z" });
  const canonCtx = ctx({ records: [approvedSibling] });
  assert.equal(
    validateDailyTransactionPayload({ ...base, notes: "ملاحظة فقط" }, SAMPLE_RELATIONS, "tx_canon", canonicalDraft, canonCtx),
    null
  );
  assert.match(
    validateDailyTransactionPayload(
      { ...base, transaction_date: "2020-01-03" },
      SAMPLE_RELATIONS,
      "tx_canon",
      canonicalDraft,
      canonCtx
    ),
    /بندها الأقدم/
  );
});

test("getRecentTransactionGroups excludes cancelled lines and takes the header from the earliest line", () => {
  const groups = getRecentTransactionGroups([
    { id: "g2", status: "معتمد", transaction_number: "INV-1", transaction_date: "2026-01-02", transaction_type: "شراء", from_account: "a2", to_account: "b2", total_price: 5, created: "2026-01-02T00:00:00.000Z" },
    { id: "g1", status: "معتمد", transaction_number: "INV-1", transaction_date: "2026-01-01", transaction_type: "شراء", from_account: "a1", to_account: "b1", total_price: 7, created: "2026-01-01T00:00:00.000Z" },
    // Cancelled line in the SAME invoice, earliest of all: it must neither
    // inflate the count/total nor become the group's canonical header
    { id: "g3", status: "ملغى", transaction_number: "INV-1", transaction_date: "2025-12-31", transaction_type: "شراء", from_account: "a0", to_account: "b0", total_price: 9, created: "2025-12-31T00:00:00.000Z" },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].transaction_number, "INV-1");
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].total_amount, 12);
  assert.equal(groups[0].from_account, "a1");
  assert.equal(groups[0].sampleRecord.id, "g1");
});

test("filterAccountsForTransaction and syncQuickEntryTransactionRow restrict from/to accounts per operationTypes", () => {
  const accountSets = SAMPLE_SETS;
  const accounts = [
    { id: "acc_sup", name: "مزارع النيل", account_set: "s_sup", is_active: true },
    { id: "acc_wh", name: "المخزن الرئيسي", account_set: "s_wh", is_active: true },
    { id: "acc_cust", name: "أسواق الخير", account_set: "s_cust", is_active: true },
  ];

  // No operationTypes provided -> empty result (no static rules)
  assert.deepEqual(
    filterAccountsForTransaction(accounts, accountSets, "شراء", "from", { operationTypes: [] }),
    []
  );

  // For شراء: from -> supplier, to -> warehouse
  assert.deepEqual(
    filterAccountsForTransaction(accounts, accountSets, "شراء", "from", {
      operationTypes: SAMPLE_OPERATION_TYPES,
    }).map((a) => a.id),
    ["acc_sup"]
  );
  assert.deepEqual(
    filterAccountsForTransaction(accounts, accountSets, "شراء", "to", {
      operationTypes: SAMPLE_OPERATION_TYPES,
    }).map((a) => a.id),
    ["acc_wh"]
  );

  // For بيع: from -> warehouse, to -> customer
  assert.deepEqual(
    filterAccountsForTransaction(accounts, accountSets, "بيع", "from", {
      operationTypes: SAMPLE_OPERATION_TYPES,
    }).map((a) => a.id),
    ["acc_wh"]
  );
  assert.deepEqual(
    filterAccountsForTransaction(accounts, accountSets, "بيع", "to", {
      operationTypes: SAMPLE_OPERATION_TYPES,
    }).map((a) => a.id),
    ["acc_cust"]
  );

  // Switching transaction_type in quick entry clears incompatible from/to accounts
  const row = {
    transaction_type: "بيع",
    from_account: "acc_sup",
    to_account: "acc_wh",
    item: "itm_milk",
    unit: "unit_can",
  };
  syncQuickEntryTransactionRow(row, "transaction_type", SAMPLE_RELATIONS, {
    accounts,
    accountSets,
    operationTypes: SAMPLE_OPERATION_TYPES,
  });
  assert.equal(row.from_account, "");
  assert.equal(row.to_account, "");

  // Payload validation rejects mismatched account category when accounts context is provided
  assert.match(
    validateDailyTransactionPayload(
      {
        transaction_date: "10/12/2026",
        transaction_number: "OP-20261210-001",
        transaction_type: "شراء",
        from_account: "acc_cust",
        to_account: "acc_wh",
        item: "itm_milk",
        unit: "unit_can",
        quantity: 5,
        price_list: "سعر شراء",
        unit_price: 280,
        status: "معتمد",
      },
      SAMPLE_RELATIONS,
      null,
      null,
      { accounts, accountSets, operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    /غير صالح لنوع العملية/
  );
});

test("bulk edit and bulk delete enforce identical rules as single edit (Audit Trail & per-row validation)", () => {
  const accountSets = SAMPLE_SETS;
  const accounts = [
    { id: "acc_sup", name: "مزارع النيل", account_set: "s_sup", is_active: true },
    { id: "acc_wh", name: "المخزن الرئيسي", account_set: "s_wh", is_active: true },
    { id: "acc_cust", name: "أسواق الخير", account_set: "s_cust", is_active: true },
  ];

  const draft1 = {
    id: "d1",
    transaction_date: "2026-12-10",
    transaction_number: "OP-20261210-001",
    transaction_type: "شراء",
    from_account: "acc_sup",
    to_account: "acc_wh",
    item: "itm_milk",
    unit: "unit_can",
    quantity: 5,
    price_list: "سعر شراء",
    unit_price: 280,
    status: "مسودة",
  };
  const draft2 = {
    ...draft1,
    id: "d2",
    transaction_number: "OP-20261210-002",
  };
  const approved1 = {
    ...draft1,
    id: "a1",
    status: "معتمد",
  };
  const cancelled1 = {
    ...draft1,
    id: "c1",
    status: "ملغى",
  };

  // Approved or cancelled rows must be blocked immediately before opening bulk edit or bulk delete
  assert.match(getDailyTransactionsBulkEditGuard([draft1, approved1]), /للمسودات فقط/);
  assert.match(getDailyTransactionsBulkEditGuard([cancelled1]), /للمسودات فقط/);
  assert.match(getDailyTransactionsBulkDeleteGuard([approved1]), /للمسودات فقط/);
  assert.equal(getDailyTransactionsBulkEditGuard([draft1, draft2]), null);
  assert.equal(getDailyTransactionsBulkDeleteGuard([draft1, draft2]), null);

  // Changing multiple drafts to invalid account or same from/to account is blocked per-row
  assert.match(
    validateDailyTransactionsBulkEdit(
      { from_account: "acc_wh" },
      [draft1, draft2],
      { relations: SAMPLE_RELATIONS, accounts, accountSets, operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    /نفس حساب الوجهة|غير صالح/
  );
  assert.match(
    validateDailyTransactionsBulkEdit(
      { transaction_type: "بيع" },
      [draft1, draft2],
      { relations: SAMPLE_RELATIONS, accounts, accountSets, operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    /غير صالح لنوع العملية/
  );

  // Valid bulk edit across multiple drafts succeeds
  assert.equal(
    validateDailyTransactionsBulkEdit(
      { notes: "ملاحظة موحدة", status: "معتمد" },
      [draft1, draft2],
      { relations: SAMPLE_RELATIONS, accounts, accountSets, operationTypes: SAMPLE_OPERATION_TYPES }
    ),
    null
  );
});
