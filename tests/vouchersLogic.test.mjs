import test from "node:test";
import assert from "node:assert/strict";
import {
  PENDING_RECOVERY_TTL_MS,
  buildExpectedUpdatedMap,
  buildVoucherPayloadLines,
  clearVoucherAutosave,
  clearVoucherAutosaveIfMatching,
  computeVoucherLiveStock,
  computeVoucherSummary,
  createEmptyVoucherLine,
  groupTransactionsIntoVouchers,
  readVoucherAutosave,
  syncVoucherLineFields,
  validateVoucherDraft,
  writeVoucherAutosave,
} from "../frontend/js/services/vouchersService.js";
import {
  computeDatedStockWarning,
} from "../frontend/js/services/dailyTransactionsService.js";
import { buildStockAvailabilityLookup } from "../frontend/js/services/productionService.js";
import { buildVoucherPrintHtml } from "../frontend/js/utils/voucherPrintHelper.js";

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const sampleUnits = [
  { id: "u_kg", name: "كيلوجرام" },
  { id: "u_ctn", name: "كرتونة" },
  { id: "u_pcs", name: "قطعة" },
];

const sampleItemSets = [
  { id: "is_raw", name: "خامات", is_active: true },
  { id: "is_off", name: "فئة معطلة", is_active: false },
];

const sampleItems = [
  { id: "it_milk", name: "لبن خام", item_set: "is_raw", is_active: true, item_code: "RM-01", barcode: "6221001" },
  { id: "it_cheese", name: "جبن أبيض", item_set: "is_raw", is_active: true, item_code: "FG-01" },
  { id: "it_disabled", name: "صنف معطل", item_set: "is_raw", is_active: false },
  { id: "it_offcat", name: "صنف فئته معطلة", item_set: "is_off", is_active: true },
];

const sampleRelations = [
  { id: "r1", item: "it_milk", unit: "u_kg", is_base: true, conversion_factor: 1, purchase_price: 25, wholesale_price: 30 },
  { id: "r2", item: "it_milk", unit: "u_ctn", is_base: false, conversion_factor: 10, purchase_price: 240, wholesale_price: 280 },
  { id: "r3", item: "it_cheese", unit: "u_pcs", is_base: true, conversion_factor: 1, retail_price: 50, wholesale_price: 45 },
];

const sampleAccountSets = [
  { id: "as_wh", name: "مخزن", is_stock_holding: true },
  { id: "as_sup", name: "مورد", is_stock_holding: false },
  { id: "as_cus", name: "عميل", is_stock_holding: false },
];

const sampleAccounts = [
  { id: "acc_wh", name: "المخزن الرئيسي", account_set: "as_wh", is_active: true },
  { id: "acc_sup", name: "مزارع النيل", account_set: "as_sup", is_active: true },
  { id: "acc_cus", name: "سوبر ماركت الأمل", account_set: "as_cus", is_active: true },
  { id: "acc_off", name: "مورد معطل", account_set: "as_sup", is_active: false },
];

const sampleOpTypes = [
  {
    id: "op_buy",
    name: "شراء",
    tone: "purchase",
    allowed_from_sets: ["as_sup"],
    allowed_to_sets: ["as_wh"],
    default_price_list: "سعر شراء",
    is_active: true,
  },
  {
    id: "op_sell",
    name: "بيع",
    tone: "sale",
    allowed_from_sets: ["as_wh"],
    allowed_to_sets: ["as_cus"],
    default_price_list: "سعر جملة",
    is_active: true,
  },
];

test("groupTransactionsIntoVouchers computes status, canonical header, mixed units, and permissions", () => {
  const records = [
    {
      id: "t1",
      transaction_number: "OP-20261230-001",
      transaction_date: "2026-12-30 00:00:00.000Z",
      transaction_type: "شراء",
      from_account: "acc_sup",
      to_account: "acc_wh",
      item: "it_milk",
      unit: "u_kg",
      quantity: 10,
      total_quantity: 10,
      total_price: 250,
      status: "مسودة",
      notes: "توريد صباحي",
      created: "2026-12-30 08:00:00.000Z",
      updated: "2026-12-30 08:00:00.000Z",
    },
    {
      id: "t2",
      transaction_number: "OP-20261230-001",
      transaction_date: "2026-12-30 00:00:00.000Z",
      transaction_type: "شراء",
      from_account: "acc_sup",
      to_account: "acc_wh",
      item: "it_cheese",
      unit: "u_pcs",
      quantity: 5,
      total_quantity: 5,
      total_price: 200,
      status: "مسودة",
      created: "2026-12-30 08:01:00.000Z",
      updated: "2026-12-30 08:02:00.000Z",
    },
    {
      id: "t3",
      transaction_number: "OP-20261230-002",
      transaction_date: "2026-12-30 00:00:00.000Z",
      transaction_type: "بيع",
      from_account: "acc_wh",
      to_account: "acc_cus",
      item: "it_milk",
      unit: "u_kg",
      quantity: 2,
      total_quantity: 2,
      total_price: 60,
      status: "معتمد",
      created: "2026-12-30 09:00:00.000Z",
      updated: "2026-12-30 09:00:00.000Z",
    },
    {
      id: "t4",
      transaction_number: "OP-20261230-002",
      transaction_date: "2026-12-30 00:00:00.000Z",
      transaction_type: "بيع",
      from_account: "acc_wh",
      to_account: "acc_cus",
      item: "it_milk",
      unit: "u_kg",
      quantity: 1,
      total_quantity: 1,
      total_price: 30,
      status: "مسودة",
      created: "2026-12-30 09:05:00.000Z",
      updated: "2026-12-30 09:05:00.000Z",
    },
    {
      id: "t5",
      transaction_number: "OP-20261229-001",
      transaction_date: "2026-12-29 00:00:00.000Z",
      transaction_type: "شراء",
      from_account: "acc_sup",
      to_account: "acc_wh",
      item: "it_milk",
      unit: "u_kg",
      quantity: 4,
      total_quantity: 4,
      total_price: 100,
      status: "ملغى",
      cancel_reason: "خطأ إدخال",
      created: "2026-12-29 10:00:00.000Z",
    },
  ];

  const grouped = groupTransactionsIntoVouchers(records, {
    accounts: sampleAccounts,
    items: sampleItems,
    units: sampleUnits,
    relations: sampleRelations,
  });

  assert.equal(grouped.length, 3);
  const v2 = grouped.find((v) => v.transaction_number === "OP-20261230-002");
  assert.equal(v2.status, "مختلط");
  assert.equal(v2.total_amount, 90);
  assert.equal(v2.quantity_summary, "3 كيلوجرام");
  assert.equal(v2.can_edit_draft, false);
  assert.equal(v2.can_approve, true);
  assert.equal(v2.can_cancel_draft, false);
  assert.equal(v2.can_append, true);

  const v1 = grouped.find((v) => v.transaction_number === "OP-20261230-001");
  assert.equal(v1.status, "مسودة");
  assert.equal(v1.total_amount, 450);
  assert.equal(v1.quantity_summary, "وحدات متنوعة");
  assert.equal(v1.can_edit_draft, true);
  assert.equal(v1.can_cancel_draft, true);
  assert.match(v1.search_text, /RM-01/);
  assert.match(v1.search_text, /مزارع النيل/);

  const vOld = grouped.find((v) => v.transaction_number === "OP-20261229-001");
  assert.equal(vOld.status, "ملغى");
  assert.equal(vOld.total_amount, 0);
  assert.equal(vOld.can_append, false);
  assert.equal(vOld.cancel_reason, "خطأ إدخال");
});

test("computeVoucherLiveStock tracks cumulative deductions across lines and unit conversions", () => {
  const existingLedger = [
    { status: "معتمد", item: "it_milk", from_account: "acc_sup", to_account: "acc_wh", total_quantity: 12 },
  ];

  const lines = [
    createEmptyVoucherLine({ item: "it_milk", unit: "u_ctn", conversion_factor: "10", quantity: "1" }), // 10 kg
    createEmptyVoucherLine({ item: "it_milk", unit: "u_kg", conversion_factor: "1", quantity: "5" }),   // 5 kg -> short by 3
  ];

  const res = computeVoucherLiveStock(lines, {
    fromAccountId: "acc_wh",
    toAccountId: "acc_cus",
    status: "معتمد",
    accounts: sampleAccounts,
    accountSets: sampleAccountSets,
    dailyTransactions: existingLedger,
    relations: sampleRelations,
  });

  assert.equal(res.showStockColumn, true);
  assert.equal(res.mode, "outflow");
  assert.equal(res.lineStock[0].available, 1.2); // 12 kg / 10 = 1.2 carton
  assert.equal(res.lineStock[0].remaining, 0.2);
  assert.equal(res.lineStock[0].isShort, false);
  assert.equal(res.lineStock[1].available, 2);   // 2 kg left after line 1
  assert.equal(res.lineStock[1].remaining, -3);
  assert.equal(res.lineStock[1].isShort, true);
  assert.equal(res.shortageCount, 1);

  // Draft status reports balances without flagging shortage error
  const draftRes = computeVoucherLiveStock(lines, {
    fromAccountId: "acc_wh",
    toAccountId: "acc_cus",
    status: "مسودة",
    accounts: sampleAccounts,
    accountSets: sampleAccountSets,
    dailyTransactions: existingLedger,
    relations: sampleRelations,
  });
  assert.equal(draftRes.shortageCount, 0);
});

test("syncVoucherLineFields & computeVoucherSummary handle indicative prices and mixed units", () => {
  const line = createEmptyVoucherLine({ item: "it_milk", quantity: "3" });
  syncVoucherLineFields(line, "item", {
    relations: sampleRelations,
    transactionType: "شراء",
    operationTypes: sampleOpTypes,
  });
  assert.equal(line.unit, "u_kg");
  assert.equal(line.price_list, "سعر شراء");
  assert.equal(line.unit_price, "25");
  assert.equal(line.total_price, 75);

  const summary = computeVoucherSummary([line, createEmptyVoucherLine()], {
    relations: sampleRelations,
    units: sampleUnits,
  });
  assert.equal(summary.validLineCount, 1);
  assert.equal(summary.totalAmount, 75);
  assert.equal(summary.quantitySummaryText, "3 كيلوجرام");

  // Duplicating a saved line with changedKey "unit_price" must refresh both
  // conversion factor and named-list pricing from current master data while
  // leaving the source line and manual prices unchanged.
  const savedSource = createEmptyVoucherLine({
    id: "tx_saved_1",
    item: "it_milk",
    unit: "u_ctn",
    quantity: "2",
    price_list: "سعر شراء",
    unit_price: "5",
    conversion_factor: "10",
    total_quantity: 20,
    total_price: 10,
    original_item: "it_milk",
    original_unit: "u_ctn",
    original_price_list: "سعر شراء",
    original_unit_price: 5,
    original_conversion_factor: 10,
  });
  const updatedRelations = sampleRelations.map((r) =>
    r.id === "r2" ? { ...r, conversion_factor: 12, purchase_price: 7 } : r
  );
  const dupNamed = createEmptyVoucherLine({
    item: savedSource.item,
    unit: savedSource.unit,
    quantity: savedSource.quantity,
    price_list: savedSource.price_list,
    unit_price: savedSource.unit_price,
    notes: savedSource.notes,
  });
  syncVoucherLineFields(dupNamed, "unit_price", {
    relations: updatedRelations,
    transactionType: "شراء",
    operationTypes: sampleOpTypes,
  });
  assert.equal(dupNamed.conversion_factor, "12");
  assert.equal(dupNamed.unit_price, "7");
  assert.equal(dupNamed.total_quantity, 24);
  assert.equal(dupNamed.total_price, 14);
  assert.equal(savedSource.conversion_factor, "10");
  assert.equal(savedSource.unit_price, "5");
  assert.equal(savedSource.total_quantity, 20);
  assert.equal(savedSource.total_price, 10);

  const dupManual = createEmptyVoucherLine({
    item: "it_milk",
    unit: "u_ctn",
    quantity: "2",
    price_list: "يدوي",
    unit_price: "99",
  });
  syncVoucherLineFields(dupManual, "unit_price", {
    relations: updatedRelations,
    transactionType: "شراء",
    operationTypes: sampleOpTypes,
  });
  assert.equal(dupManual.conversion_factor, "12");
  assert.equal(dupManual.unit_price, "99");
  assert.equal(dupManual.total_quantity, 24);
  assert.equal(dupManual.total_price, 198);

  const cheeseLine = createEmptyVoucherLine({
    item: "it_cheese",
    unit: "u_pcs",
    quantity: "2",
    price_list: "يدوي",
    unit_price: "12.5",
  });
  syncVoucherLineFields(cheeseLine, "unit_price", {
    relations: sampleRelations,
    transactionType: "شراء",
    operationTypes: sampleOpTypes,
  });
  const mixedSummary = computeVoucherSummary([line, cheeseLine], {
    relations: sampleRelations,
    units: sampleUnits,
  });
  assert.equal(mixedSummary.validLineCount, 2);
  assert.equal(mixedSummary.isSingleUnit, false);
  assert.equal(mixedSummary.quantitySummaryText, "وحدات متنوعة");
  assert.equal(mixedSummary.totalAmount, 100);
});

test("voucher totals preserve 6-decimal precision and dated warning catches earlier shortages", () => {
  const fracLine = createEmptyVoucherLine({
    item: "it_milk",
    unit: "u_kg",
    quantity: "1.111",
    price_list: "يدوي",
    unit_price: "0.005",
  });
  syncVoucherLineFields(fracLine, "unit_price", {
    relations: sampleRelations,
    transactionType: "شراء",
    operationTypes: sampleOpTypes,
  });
  assert.equal(fracLine.total_price, 0.005555);

  const summary = computeVoucherSummary([fracLine, { ...fracLine, id: "l2" }], {
    relations: sampleRelations,
    units: sampleUnits,
  });
  assert.equal(summary.totalAmount, 0.01111);

  const grouped = groupTransactionsIntoVouchers(
    [
      {
        id: "p1",
        transaction_number: "OP-20261231-001",
        transaction_date: "2026-12-31 00:00:00.000Z",
        transaction_type: "شراء",
        from_account: "acc_sup",
        to_account: "acc_wh",
        item: "it_milk",
        unit: "u_kg",
        quantity: 1.111,
        total_quantity: 1.111,
        total_price: 0.005555,
        status: "معتمد",
      },
      {
        id: "p2",
        transaction_number: "OP-20261231-001",
        transaction_date: "2026-12-31 00:00:00.000Z",
        transaction_type: "شراء",
        from_account: "acc_sup",
        to_account: "acc_wh",
        item: "it_milk",
        unit: "u_kg",
        quantity: 1.111,
        total_quantity: 1.111,
        total_price: 0.005555,
        status: "معتمد",
      },
    ],
    { accounts: sampleAccounts, items: sampleItems, units: sampleUnits, relations: sampleRelations }
  );
  assert.equal(grouped[0].total_amount, 0.01111);

  // Backdated sale creates shortage on Dec 10 even though Dec 20 receipt brings closing balance positive
  const datedWarn = computeDatedStockWarning({
    records: [
      { id: "r1", status: "معتمد", item: "it_milk", from_account: "acc_sup", to_account: "acc_wh", total_quantity: 5, transaction_date: "2026-12-01" },
      { id: "r2", status: "معتمد", item: "it_milk", from_account: "acc_sup", to_account: "acc_wh", total_quantity: 20, transaction_date: "2026-12-20" },
    ],
    accounts: sampleAccounts,
    accountSets: sampleAccountSets,
    fromAccountId: "acc_wh",
    itemId: "it_milk",
    neededBase: 8,
    transactionDate: "2026-12-10",
    factor: 1,
  });
  assert.ok(datedWarn);
  assert.equal(datedWarn.date, "2026-12-10");
  assert.equal(datedWarn.balanceBase, -3);
  assert.equal(datedWarn.availableBeforeBase, 5);
  assert.equal(datedWarn.closingBalanceBase, 17);
});

test("validateVoucherDraft enforces header rules, line rules, disabled entities, and builds payload", () => {
  const baseHeader = {
    transaction_date: "2026-12-30",
    transaction_type: "شراء",
    from_account: "acc_sup",
    to_account: "acc_wh",
    status: "معتمد",
    notes: "ملاحظة عامة",
  };

  // Empty lines rejected
  const emptyRes = validateVoucherDraft({
    header: baseHeader,
    lines: [createEmptyVoucherLine()],
    relations: sampleRelations,
    accounts: sampleAccounts,
    operationTypes: sampleOpTypes,
    items: sampleItems,
    itemSets: sampleItemSets,
  });
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.headerError, /بنداً واحداً/);

  // Wrong account set rejected
  const wrongAccRes = validateVoucherDraft({
    header: { ...baseHeader, from_account: "acc_cus" },
    lines: [createEmptyVoucherLine({ item: "it_milk", unit: "u_kg", quantity: "1", price_list: "يدوي", unit_price: "10" })],
    relations: sampleRelations,
    accounts: sampleAccounts,
    operationTypes: sampleOpTypes,
    items: sampleItems,
    itemSets: sampleItemSets,
  });
  assert.equal(wrongAccRes.ok, false);
  assert.equal(wrongAccRes.headerField, "from_account");

  // Disabled item & category rejected
  const disabledLineRes = validateVoucherDraft({
    header: baseHeader,
    lines: [
      createEmptyVoucherLine({ item: "it_disabled", unit: "u_kg", quantity: "1", price_list: "يدوي", unit_price: "5" }),
      createEmptyVoucherLine({ item: "it_offcat", unit: "u_kg", quantity: "1", price_list: "يدوي", unit_price: "5" }),
    ],
    relations: sampleRelations,
    accounts: sampleAccounts,
    operationTypes: sampleOpTypes,
    items: sampleItems,
    itemSets: sampleItemSets,
  });
  assert.equal(disabledLineRes.ok, false);
  assert.equal(disabledLineRes.lineErrors.length, 2);

  // Valid payload skips empty trailing rows and inherits header notes
  const validLine = createEmptyVoucherLine({
    item: "it_milk",
    unit: "u_kg",
    quantity: "4",
    price_list: "سعر شراء",
    unit_price: "25",
  });
  const okRes = validateVoucherDraft({
    header: baseHeader,
    lines: [validLine, createEmptyVoucherLine()],
    relations: sampleRelations,
    accounts: sampleAccounts,
    operationTypes: sampleOpTypes,
    items: sampleItems,
    itemSets: sampleItemSets,
  });
  assert.equal(okRes.ok, true);
  const payloadLines = buildVoucherPayloadLines(okRes.validEntries, baseHeader, "مسودة");
  assert.equal(payloadLines.length, 1);
  assert.equal(payloadLines[0].status, "مسودة");
  assert.equal(payloadLines[0].notes, "ملاحظة عامة");

  const expectedMap = buildExpectedUpdatedMap([
    { id: "a", updated: "t1", status: "مسودة" },
    { id: "b", updated: "t2", status: "معتمد" },
  ], { onlyStatus: "مسودة" });
  assert.deepEqual(expectedMap, { a: "t1" });
});

test("local autosave round-trips cleanly and resists corrupted JSON", () => {
  const store = createMemoryStorage();
  assert.equal(readVoucherAutosave(store), null);

  writeVoucherAutosave(
    {
      mode: "edit",
      editingTxNumber: "OP-20261230-001",
      originalVoucherLines: [{ id: "t1", updated: "2026-12-30 10:00:00.000Z" }],
      idempotencyKey: "key-keep-123",
      pendingSubmission: {
        mode: "create",
        idempotencyKey: "key-keep-123",
        header: { status: "معتمد" },
        lines: [{ item: "it_milk", unit: "u_kg", quantity: 2 }],
      },
      header: { transaction_type: "شراء" },
      lines: [createEmptyVoucherLine({ item: "it_milk", quantity: "2" })],
    },
    store
  );
  const loaded = readVoucherAutosave(store);
  assert.equal(loaded.nonEmptyCount, 1);
  assert.equal(loaded.mode, "edit");
  assert.equal(loaded.editingTxNumber, "OP-20261230-001");
  assert.deepEqual(loaded.originalVoucherLines, [{ id: "t1", updated: "2026-12-30 10:00:00.000Z" }]);
  assert.equal(loaded.idempotencyKey, "key-keep-123");
  assert.equal(loaded.pendingSubmission.idempotencyKey, "key-keep-123");
  assert.equal(loaded.header.transaction_type, "شراء");

  clearVoucherAutosave(store);
  assert.equal(readVoucherAutosave(store), null);

  store.setItem("mes_voucher_autosave", "{bad-json");
  assert.equal(readVoucherAutosave(store), null);

  // Empty visible lines + empty notes MUST still restore a valid pendingSubmission with its retry key
  writeVoucherAutosave(
    {
      mode: "create",
      idempotencyKey: "retry-empty-editor-001",
      pendingSubmission: {
        mode: "create",
        editingTxNumber: "",
        idempotencyKey: "retry-empty-editor-001",
        header: { transaction_type: "شراء", status: "معتمد" },
        lines: [{ item: "it_milk", unit: "u_kg", quantity: 3, unit_price: 20 }],
      },
      header: { transaction_type: "", notes: "" },
      lines: [createEmptyVoucherLine()],
    },
    store
  );
  const restoredPending = readVoucherAutosave(store);
  assert.ok(restoredPending, "empty editor with valid pendingSubmission must be restored");
  assert.equal(restoredPending.nonEmptyCount, 0);
  assert.equal(restoredPending.idempotencyKey, "retry-empty-editor-001");
  assert.equal(restoredPending.pendingSubmission.idempotencyKey, "retry-empty-editor-001");
  assert.equal(restoredPending.pendingSubmission.lines.length, 1);

  // Empty snapshot without a valid pendingSubmission must still return null
  writeVoucherAutosave(
    {
      mode: "create",
      pendingSubmission: { idempotencyKey: "", lines: [] },
      header: { notes: "" },
      lines: [createEmptyVoucherLine()],
    },
    store
  );
  assert.equal(readVoucherAutosave(store), null);

  // Stale pendingSubmission older than PENDING_RECOVERY_TTL_MS must expire
  // so clients require reconciliation instead of auto-replaying after server cleanup.
  const oldTs = Date.now() - PENDING_RECOVERY_TTL_MS - 1000;
  writeVoucherAutosave(
    {
      mode: "create",
      savedAt: oldTs,
      idempotencyKey: "stale-key-999",
      pendingSubmission: {
        mode: "create",
        idempotencyKey: "stale-key-999",
        createdAt: oldTs,
        header: { transaction_type: "شراء" },
        lines: [{ item: "it_milk", unit: "u_kg", quantity: 1 }],
      },
      header: { notes: "" },
      lines: [createEmptyVoucherLine()],
    },
    store
  );
  const expiredRes = readVoucherAutosave(store);
  assert.ok(expiredRes);
  assert.equal(expiredRes.pendingSubmission, null);
  assert.equal(expiredRes.pendingSubmissionExpired, true);

  // clearVoucherAutosaveIfMatching must NOT delete a newer page instance's snapshot
  writeVoucherAutosave(
    {
      mode: "create",
      idempotencyKey: "newer-key-2",
      pendingSubmission: {
        mode: "create",
        idempotencyKey: "newer-key-2",
        header: { transaction_type: "شراء" },
        lines: [{ item: "it_milk", unit: "u_kg", quantity: 2 }],
      },
      header: {},
      lines: [createEmptyVoucherLine({ item: "it_milk", quantity: "2" })],
    },
    store
  );
  assert.equal(clearVoucherAutosaveIfMatching({ idempotencyKey: "older-key-1" }, store), false);
  assert.ok(readVoucherAutosave(store), "newer snapshot must remain intact");
  assert.equal(clearVoucherAutosaveIfMatching({ idempotencyKey: "newer-key-2" }, store), true);
  assert.equal(readVoucherAutosave(store), null);
});

test("batchPayloadHelper measures UTF-8 bytes for multibyte Arabic text and bounds warnings safely", async () => {
  const fs = await import("node:fs");
  const vm = await import("node:vm");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const src = fs.readFileSync(path.join(root, "backend/pb_hooks/batchPayloadHelper.js"), "utf8");
  const mod = { exports: {} };
  vm.runInNewContext(src, { module: mod, exports: mod.exports });
  const { MAX_SNAPSHOT_BYTES, utf8ByteLength, boundWarnings } = mod.exports;

  // Multibyte Arabic string has UTF-8 byte length > JS UTF-16 .length
  const arabicNotes = "ملاحظة ".repeat(1_000_000);
  const sampleJson = JSON.stringify([{ notes: arabicNotes }]);
  const actualUtf8Bytes = Buffer.byteLength(sampleJson, "utf8");
  assert.equal(utf8ByteLength(sampleJson), actualUtf8Bytes);
  assert.ok(sampleJson.length < MAX_SNAPSHOT_BYTES, "UTF-16 length should fit below cap");
  assert.ok(actualUtf8Bytes > MAX_SNAPSHOT_BYTES, "UTF-8 byte length must exceed cap so snapshot becomes []");

  const warnings = Array.from({ length: 80 }, (_, idx) => ({
    code: "NEGATIVE_STOCK",
    itemId: `it_${idx}`,
    message: `تنبيه رصيد سالب للصنف رقم ${idx} مع نص عربي طويل للاختبار`,
  }));
  const cap = 1600;
  const bounded = boundWarnings(warnings, cap);
  assert.ok(utf8ByteLength(JSON.stringify(bounded)) <= cap);
  const last = bounded[bounded.length - 1];
  assert.equal(last.code, "WARNINGS_TRUNCATED");
  assert.equal(last.totalCount, 80);
  assert.equal(last.omittedCount, 80 - (bounded.length - 1));
});

test("buildStockAvailabilityLookup.clone isolates simulation mutations from baseline", () => {
  const baseline = buildStockAvailabilityLookup({
    accounts: sampleAccounts,
    accountSets: sampleAccountSets,
    dailyTransactions: [
      { id: "d1", status: "معتمد", item: "it_milk", unit: "u_kg", from_account: "acc_sup", to_account: "acc_wh", quantity: 10, total_quantity: 10 },
    ],
    itemUnitsRelations: sampleRelations,
  });
  const sim = baseline.clone();
  sim.consumeSimulated("acc_wh", "it_milk", "u_kg", 6);
  assert.equal(sim.getBaseBalance("acc_wh", "it_milk"), 4);
  assert.equal(baseline.getBaseBalance("acc_wh", "it_milk"), 10);
});

test("buildVoucherPrintHtml escapes XSS payloads and renders official RTL A4 layout", () => {
  const html = buildVoucherPrintHtml({
    voucher: {
      transaction_number: "OP-20261230-099",
      transaction_date: "2026-12-30",
      transaction_type: "شراء",
      from_account_name: "مورد <script>alert(1)</script>",
      to_account_name: "المخزن الرئيسي",
      status: "معتمد",
      notes: "ملاحظة <b>آمنة</b>",
      lines: [
        {
          item: "it_milk",
          unit: "u_kg",
          quantity: 5,
          unit_price: 20,
          total_price: 100,
          status: "معتمد",
          notes: "<img src=x onerror=alert(1)>",
        },
      ],
    },
    accounts: sampleAccounts,
    items: sampleItems,
    units: sampleUnits,
  });

  assert.match(html, /dir="rtl"/);
  assert.match(html, /OP-20261230-099/);
  assert.match(html, /qty-with-unit/);
  assert.match(html, /الإجمالي الكلي للمستند/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test("Phase 3 UI polish: no global X clear button, clean voucher controls, and shortcut-hint compliance", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

  const ss = read("frontend/js/components/searchableSelect.js");
  assert.doesNotMatch(ss, /searchable-select__clear/);
  const compCss = read("frontend/css/components.css");
  assert.doesNotMatch(compCss, /\.searchable-select__clear/);
  const modalsCss = read("frontend/css/modals.css");
  assert.doesNotMatch(modalsCss, /\.searchable-select__clear/);

  const vp = read("frontend/js/pages/vouchersPage.js");
  assert.doesNotMatch(vp, /ملاحظات عامة للفاتورة/);
  assert.doesNotMatch(vp, /صنف جديد \(F2\)/);
  assert.doesNotMatch(vp, /تخطي الوحدة المفردة/);
  assert.doesNotMatch(vp, /تكرار السطر \(Ctrl\+D\)/);
  assert.doesNotMatch(vp, /btn btn-ghost btn-sm[\s\S]{0,180}اعتماد وطباعة/);
  assert.doesNotMatch(vp, /اعتماد وجديدة/);
  assert.doesNotMatch(vp, /approveNewBtn/);
  assert.doesNotMatch(vp, /Ctrl\+Shift\+Enter/);
  assert.doesNotMatch(vp, /\bonAddClick\s*:/);
  assert.match(vp, /\bprimaryAction\s*:\s*\{/);
  assert.match(vp, /confirmReplaceDraft/);
  assert.match(vp, /isReplayLocked/);
  assert.match(vp, /clearVoucherAutosaveIfMatching/);
  assert.match(vp, /\{\s*key:\s*"can_approve",[^}]*\bfilterable:\s*true\b[^}]*\}/);
  assert.match(vp, /resetDraft\(\{\s*force:\s*true,\s*clearStorage:\s*false\s*\}\)/);
  assert.match(vp, /const attemptCreatedAt =/);
  assert.match(vp, /إضافة ملاحظات/);
  assert.match(vp, /voucher-grid-add-bar__hints shortcut-hint/);
  assert.match(vp, /modal-kbd/);
  assert.match(vp, /تنبيه رصيد سالب/);

  const vg = read("frontend/js/components/voucherGrid.js");
  assert.match(vg, /handleRowShortcutKeydown/);
  assert.match(vg, /onSearchKeydown/);
  assert.match(vg, /syncVoucherLineFields\(nextLine/);
  assert.doesNotMatch(vg, /skipSingleUnit/);
  assert.doesNotMatch(vg, /setSkipSingleUnit/);
  assert.match(vg, /shortcut-hint/);
  assert.match(vg, /سيصبح سالباً/);

  const vcss = read("frontend/css/vouchers.css");
  assert.doesNotMatch(vcss, /nth-child\(4n \+ 3\)/);
  assert.match(vcss, /td\.vg-cell\.is-editing \.searchable-select__trigger/);
  assert.match(vcss, /\.voucher-footer-actions \.btn/);
  assert.match(vcss, /\.voucher-detail-lines-table tbody tr:last-child td/);

  // Ensure table cells never carry inline-block .ltr-num directly (breaks borders & column alignment)
  assert.doesNotMatch(vg, /el\("td",\s*\{[^}]*ltr-num/);
  assert.doesNotMatch(vp, /el\("td",\s*\{[^}]*ltr-num/);
  assert.match(vg, /handleOutsidePointerDown/);
  // Ensure activateCell redirect guards run before adding `is-editing` / clearing cell
  const unitGuardIdx = vg.indexOf('if (colKey === "unit" && !line.item)');
  const priceGuardIdx = vg.indexOf('if (colKey === "unit_price" && isPriceLocked(line))');
  const addEditingIdx = vg.indexOf('td.classList.add("is-editing");');
  assert.ok(unitGuardIdx > 0 && unitGuardIdx < addEditingIdx, "unit redirect guard must precede is-editing");
  assert.ok(priceGuardIdx > 0 && priceGuardIdx < addEditingIdx, "unit_price redirect guard must precede is-editing");

  const baseCss = read("frontend/css/base.css");
  assert.match(baseCss, /td\.ltr-num,\s*th\.ltr-num/);
});
