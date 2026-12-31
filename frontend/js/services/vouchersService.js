import { pbClient } from "../api/pbClient.js";
import { isStockHoldingAccountSet } from "./accountsSetsService.js";
import {
  PRICE_LIST_OPTIONS,
  computeTransactionTotals,
  findItemUnitRelation,
  findOperationTypeRecord,
  getAllowedAccountSetIdsForTransaction,
  getAvailablePriceOptionsForRelation,
  getItemLinkedUnitRelations,
  getTodayIsoDate,
  getTomorrowIsoDate,
  parseOptionalTransactionNumberValue,
  parseTransactionNumberValue,
  resolvePriceFromRelation,
  roundMetric,
  suggestDefaultPriceList,
  toIsoDateString,
} from "./dailyTransactionsService.js";
import { formatNumber, normalizeText, toWesternDigits } from "../utils/format.js";
import { resolveStorage } from "../utils/storage.js";

/**
 * خدمة الفواتير والمستندات الموحّدة (Unified Vouchers Service).
 *
 * كل فاتورة تُحفظ وتُجمّع فوق `dailyTransactions` كمصدر حقيقة وحيد
 * باستخدام نفس `transaction_number` دون أي جدول فواتير موازٍ.
 */

export const VOUCHER_AUTOSAVE_STORAGE_KEY = "mes_voucher_autosave";
// Strictly shorter than backend RECEIPT_TTL_MS (30 days) so stale client retries
// require manual reconciliation instead of replaying after server receipt cleanup.
export const PENDING_RECOVERY_TTL_MS = 25 * 24 * 60 * 60 * 1000;
export const PENDING_VOUCHER_ACTION_KEY = "mes_pending_voucher_action";
export const PENDING_TX_FILTER_KEY = "mes_pending_tx_filter";

export const VOUCHER_STATUS_META = {
  "معتمد": { value: "معتمد", label: "معتمد", tone: "approved" },
  "مسودة": { value: "مسودة", label: "مسودة", tone: "draft" },
  "مختلط": { value: "مختلط", label: "مختلط", tone: "mixed" },
  "ملغى": { value: "ملغى", label: "ملغى", tone: "cancelled" },
};

let lineUidSeq = 0;

export function createEmptyVoucherLine(overrides = {}) {
  lineUidSeq += 1;
  return {
    uid: overrides.uid || `vl_${Date.now().toString(36)}_${lineUidSeq}`,
    id: normalizeText(overrides.id),
    item: normalizeText(overrides.item),
    unit: normalizeText(overrides.unit),
    quantity: overrides.quantity === undefined || overrides.quantity === null ? "" : String(overrides.quantity),
    price_list: normalizeText(overrides.price_list) || "يدوي",
    unit_price: overrides.unit_price === undefined || overrides.unit_price === null ? "" : String(overrides.unit_price),
    conversion_factor: overrides.conversion_factor === undefined || overrides.conversion_factor === null ? "" : String(overrides.conversion_factor),
    total_quantity: Number(overrides.total_quantity) || 0,
    total_price: Number(overrides.total_price) || 0,
    notes: String(overrides.notes ?? ""),
    updated: normalizeText(overrides.updated),
    created: normalizeText(overrides.created),
    original_item: normalizeText(overrides.original_item || overrides.item),
    original_unit: normalizeText(overrides.original_unit || overrides.unit),
    original_price_list: normalizeText(overrides.original_price_list || overrides.price_list),
    original_unit_price: overrides.original_unit_price ?? null,
    original_conversion_factor: overrides.original_conversion_factor ?? null,
  };
}

export function generateVoucherIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `vb_${crypto.randomUUID()}`;
  }
  return `vb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function buildExpectedUpdatedMap(lines = [], { onlyStatus = null } = {}) {
  const map = {};
  const wantedStatus = onlyStatus ? normalizeText(onlyStatus) : "";
  for (const line of Array.isArray(lines) ? lines : []) {
    if (!line?.id) continue;
    if (wantedStatus && normalizeText(line.status) !== wantedStatus) continue;
    map[String(line.id)] = String(line.updated || "");
  }
  return map;
}

function createdSortKey(rec) {
  const created = normalizeText(rec?.created) || "9999-12-31T23:59:59.000Z";
  return `${created}|${normalizeText(rec?.id)}`;
}

function getBaseUnitName(itemId, relations, unitById) {
  const target = normalizeText(itemId);
  if (!target) return "";
  const baseRel = (relations || []).find(
    (r) => normalizeText(r.item) === target && Boolean(r.is_base) && normalizeText(r.unit)
  );
  if (!baseRel) return "";
  return unitById.get(baseRel.unit)?.name || baseRel.expand?.unit?.name || "";
}

/**
 * تجميع صفوف `dailyTransactions` في قائمة فواتير موحّدة حسب `transaction_number`.
 * الترويسة تُستخرج من أقدم بند غير ملغى (أو أقدم بند إن أُلغيت جميع البنود) مطابقةً
 * لقاعدة الاتساق `8b` في `dailyTransactions.pb.js`.
 */
export function groupTransactionsIntoVouchers(
  records = [],
  { accounts = [], items = [], units = [], relations = [] } = {}
) {
  const accountById = new Map((accounts || []).map((a) => [a.id, a]));
  const itemById = new Map((items || []).map((i) => [i.id, i]));
  const unitById = new Map((units || []).map((u) => [u.id, u]));

  const buckets = new Map();
  for (const rec of Array.isArray(records) ? records : []) {
    const txNo = normalizeText(toWesternDigits(rec?.transaction_number));
    if (!txNo) continue;
    let bucket = buckets.get(txNo);
    if (!bucket) {
      bucket = [];
      buckets.set(txNo, bucket);
    }
    bucket.push(rec);
  }

  const vouchers = [];
  for (const [txNo, rows] of buckets.entries()) {
    rows.sort((a, b) => {
      const ka = createdSortKey(a);
      const kb = createdSortKey(b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

    const liveRows = rows.filter((r) => normalizeText(r.status) !== "ملغى");
    const canonical = liveRows[0] || rows[0];

    let approvedCount = 0;
    let draftCount = 0;
    let cancelledCount = 0;
    let totalAmount = 0;
    let latestUpdated = "";
    let hasReversal = false;
    const baseUnitKeys = new Set();
    let totalBaseQty = 0;
    let singleBaseUnitLabel = "";
    const notesSet = new Set();
    const searchParts = [txNo];

    const fromAccName =
      canonical.expand?.from_account?.name || accountById.get(canonical.from_account)?.name || "";
    const toAccName =
      canonical.expand?.to_account?.name || accountById.get(canonical.to_account)?.name || "";
    if (fromAccName) searchParts.push(fromAccName);
    if (toAccName) searchParts.push(toAccName);

    for (const r of rows) {
      const st = normalizeText(r.status) || "معتمد";
      if (st === "معتمد") approvedCount += 1;
      else if (st === "مسودة") draftCount += 1;
      else if (st === "ملغى") cancelledCount += 1;

      if (st !== "ملغى") {
        totalAmount = roundMetric(totalAmount + (Number(r.total_price) || 0), 6);
      }
      if (normalizeText(r.reversed_transaction)) hasReversal = true;

      const uTs = normalizeText(r.updated || r.created);
      if (uTs > latestUpdated) latestUpdated = uTs;

      const itemObj = itemById.get(r.item) || r.expand?.item;
      if (itemObj?.name) searchParts.push(itemObj.name);
      if (itemObj?.item_code) searchParts.push(itemObj.item_code);
      if (itemObj?.barcode) searchParts.push(itemObj.barcode);

      const note = normalizeText(r.notes);
      if (note) {
        notesSet.add(note);
        searchParts.push(note);
      }

      if (st !== "ملغى") {
        const bName = getBaseUnitName(r.item, relations, unitById) || unitById.get(r.unit)?.name || "";
        const unitKey = `${normalizeText(r.item)}::${bName}`;
        baseUnitKeys.add(bName || unitKey);
        singleBaseUnitLabel = bName;
        totalBaseQty = roundMetric(totalBaseQty + (Number(r.total_quantity) || 0), 6);
      }
    }

    let status = "معتمد";
    if (draftCount > 0 && approvedCount === 0 && cancelledCount === 0) {
      status = "مسودة";
    } else if (approvedCount > 0 && draftCount === 0 && cancelledCount === 0) {
      status = "معتمد";
    } else if (cancelledCount === rows.length) {
      status = "ملغى";
    } else {
      status = "مختلط";
    }

    const activeLineCount = liveRows.length;
    const isSingleBaseUnit = baseUnitKeys.size === 1 && Boolean(singleBaseUnitLabel) && activeLineCount > 0;
    const quantitySummary =
      activeLineCount === 0
        ? "—"
        : isSingleBaseUnit
          ? `${formatNumber(totalBaseQty, 4)} ${singleBaseUnitLabel}`
          : "وحدات متنوعة";

    const uniqueNotes = [...notesSet];
    const headerNote = uniqueNotes.length === 1 ? uniqueNotes[0] : uniqueNotes.slice(0, 2).join(" • ");

    vouchers.push({
      id: txNo,
      transaction_number: txNo,
      transaction_date: toIsoDateString(canonical.transaction_date),
      transaction_type: normalizeText(canonical.transaction_type),
      from_account: normalizeText(canonical.from_account),
      from_account_name: fromAccName || "—",
      to_account: normalizeText(canonical.to_account),
      to_account_name: toAccName || "—",
      status,
      line_count: rows.length,
      active_line_count: activeLineCount,
      approved_count: approvedCount,
      draft_count: draftCount,
      cancelled_count: cancelledCount,
      total_amount: totalAmount,
      total_base_qty: isSingleBaseUnit ? totalBaseQty : null,
      single_base_unit_label: isSingleBaseUnit ? singleBaseUnitLabel : "",
      quantity_summary: quantitySummary,
      notes: headerNote,
      cancel_reason: normalizeText(rows.find((r) => normalizeText(r.cancel_reason))?.cancel_reason),
      has_reversal: hasReversal,
      created: normalizeText(canonical.created),
      updated: latestUpdated,
      latest_updated: latestUpdated,
      can_edit_draft: draftCount === rows.length && rows.length > 0,
      can_append: liveRows.length > 0,
      can_approve: draftCount > 0,
      can_cancel_draft: approvedCount === 0 && draftCount > 0,
      lines: rows,
      search_text: searchParts.join(" "),
    });
  }

  return vouchers.sort((a, b) => {
    if (a.transaction_date !== b.transaction_date) {
      return a.transaction_date < b.transaction_date ? 1 : -1;
    }
    if (a.transaction_number !== b.transaction_number) {
      return a.transaction_number < b.transaction_number ? 1 : -1;
    }
    return 0;
  });
}

export function isVoucherLineEmpty(line) {
  if (!line) return true;
  return (
    !normalizeText(line.item)
    && !normalizeText(line.quantity)
    && !normalizeText(line.notes)
  );
}

/**
 * مزامنة الحقول المشتقة لسطر واحد في شبكة الفواتير:
 * الوحدة الافتراضية، معامل التحويل، قائمة السعر، سعر الوحدة الاسترشادي، الإجماليات.
 */
export function syncVoucherLineFields(
  line,
  changedKey,
  { relations = [], transactionType = "", operationTypes = [] } = {}
) {
  if (!line) return line;

  if (changedKey === "item") {
    const linked = getItemLinkedUnitRelations(relations, line.item);
    const stillValid = linked.some((r) => normalizeText(r.unit) === normalizeText(line.unit));
    if (!stillValid) {
      const defRel = linked.find((r) => Boolean(r.is_base)) || linked[0] || null;
      line.unit = defRel ? defRel.unit : "";
    }
  }

  const rel = findItemUnitRelation(relations, line.item, line.unit);
  const sameAsOriginal = Boolean(
    line.id
    && normalizeText(line.original_item) === normalizeText(line.item)
    && normalizeText(line.original_unit) === normalizeText(line.unit)
  );
  const frozenFactor = sameAsOriginal ? Number(line.original_conversion_factor) : NaN;
  const effectiveFactor =
    Number.isFinite(frozenFactor) && frozenFactor > 0
      ? frozenFactor
      : rel && Number(rel.conversion_factor) > 0
        ? Number(rel.conversion_factor)
        : NaN;

  line.conversion_factor = Number.isFinite(effectiveFactor) && effectiveFactor > 0
    ? String(effectiveFactor)
    : "";

  const availablePrices = getAvailablePriceOptionsForRelation(rel);
  const samePriceListAsOriginal =
    sameAsOriginal && normalizeText(line.original_price_list) === normalizeText(line.price_list);
  const frozenPrice = samePriceListAsOriginal ? Number(line.original_unit_price) : NaN;
  const currentPriceValid =
    line.price_list
    && (availablePrices.some((p) => p.value === line.price_list)
      || (Number.isFinite(frozenPrice) && frozenPrice > 0));

  if (changedKey === "item" || changedKey === "unit" || !currentPriceValid) {
    line.price_list = rel
      ? suggestDefaultPriceList(transactionType, availablePrices, operationTypes)
      : "يدوي";
  } else if (changedKey === "transaction_type" && !line.id) {
    line.price_list = suggestDefaultPriceList(transactionType, availablePrices, operationTypes);
  }

  if (line.price_list && line.price_list !== "يدوي") {
    if (
      sameAsOriginal
      && normalizeText(line.original_price_list) === normalizeText(line.price_list)
      && Number.isFinite(frozenPrice)
      && frozenPrice > 0
    ) {
      line.unit_price = String(frozenPrice);
    } else {
      const indicative = resolvePriceFromRelation(rel, line.price_list);
      line.unit_price = indicative !== null ? String(indicative) : "";
    }
  } else if (changedKey === "price_list" && line.price_list === "يدوي") {
    line.unit_price = "";
  }

  const q = parseTransactionNumberValue(line.quantity);
  const p = parseOptionalTransactionNumberValue(line.unit_price);
  const totals = computeTransactionTotals({
    quantity: Number.isFinite(q) && q > 0 ? q : 0,
    conversionFactor: Number.isFinite(effectiveFactor) && effectiveFactor > 0 ? effectiveFactor : 0,
    unitPrice: p !== null && Number.isFinite(p) && p >= 0 ? p : 0,
  });
  line.total_quantity = totals.total_quantity;
  line.total_price = roundMetric(totals.total_price, 6);

  return line;
}

export function computeVoucherSummary(lines = [], { relations = [], units = [] } = {}) {
  const unitById = new Map((units || []).map((u) => [u.id, u]));
  let validLineCount = 0;
  let totalAmount = 0;
  let totalBaseQty = 0;
  const baseUnitsSeen = new Set();
  let singleUnitName = "";

  for (const line of Array.isArray(lines) ? lines : []) {
    if (isVoucherLineEmpty(line)) continue;
    validLineCount += 1;
    totalAmount = roundMetric(totalAmount + (Number(line.total_price) || 0), 6);
    if (line.item) {
      const baseName = getBaseUnitName(line.item, relations, unitById) || unitById.get(line.unit)?.name || "";
      if (baseName) {
        baseUnitsSeen.add(baseName);
        singleUnitName = baseName;
      } else {
        baseUnitsSeen.add(`item:${line.item}`);
      }
      totalBaseQty = roundMetric(totalBaseQty + (Number(line.total_quantity) || 0), 6);
    }
  }

  const isSingleUnit = baseUnitsSeen.size === 1 && Boolean(singleUnitName) && validLineCount > 0;
  return {
    totalLineCount: Array.isArray(lines) ? lines.length : 0,
    validLineCount,
    totalAmount,
    isSingleUnit,
    totalQuantity: isSingleUnit ? totalBaseQty : null,
    singleUnitName: isSingleUnit ? singleUnitName : "",
    quantitySummaryText:
      validLineCount === 0
        ? "0"
        : isSingleUnit
          ? `${formatNumber(totalBaseQty, 4)} ${singleUnitName}`
          : "وحدات متنوعة",
  };
}

/**
 * بناء خريطة رصيد حيّ لكل سطر في الفاتورة مع خصم تراكمي من السطور السابقة لنفس الصنف:
 * - إن كان `fromAccountId` مخزنياً: يعرض المتاح قبل السطر والمتبقي بعده بوحدة السطر ويشير للعجز.
 * - إن كان `fromAccountId` غير مخزني و`toAccountId` مخزنياً: يعرض رصيد الوجهة للمعلومة فقط.
 */
export function computeVoucherLiveStock(
  lines = [],
  {
    fromAccountId = "",
    toAccountId = "",
    status = "معتمد",
    accounts = [],
    accountSets = [],
    dailyTransactions = [],
    relations = [],
    editingTxNumber = "",
  } = {}
) {
  const setById = new Map((accountSets || []).filter((s) => s?.id).map((s) => [s.id, s]));
  const accById = new Map((accounts || []).filter((a) => a?.id).map((a) => [a.id, a]));
  const isStockHoldingAccount = (accId) => {
    const acc = accById.get(normalizeText(accId));
    if (!acc) return false;
    const accSet = setById.get(acc.account_set) || acc.expand?.account_set || null;
    return isStockHoldingAccountSet(accSet);
  };

  const fromId = normalizeText(fromAccountId);
  const toId = normalizeText(toAccountId);
  const checkFrom = Boolean(fromId) && isStockHoldingAccount(fromId);
  const checkTo = !checkFrom && Boolean(toId) && isStockHoldingAccount(toId);
  const showColumn = checkFrom || checkTo;

  const lineStock = (Array.isArray(lines) ? lines : []).map(() => ({
    show: showColumn,
    mode: checkFrom ? "outflow" : checkTo ? "inflow_info" : "none",
    available: null,
    remaining: null,
    isShort: false,
  }));

  if (!showColumn) {
    return { showStockColumn: false, mode: "none", lineStock, shortageCount: 0 };
  }

  const targetAccId = checkFrom ? fromId : toId;
  const skipTxNo = normalizeText(toWesternDigits(editingTxNumber));
  const baseBalances = new Map();

  for (const tx of Array.isArray(dailyTransactions) ? dailyTransactions : []) {
    if (normalizeText(tx?.status) !== "معتمد") continue;
    if (skipTxNo && normalizeText(toWesternDigits(tx?.transaction_number)) === skipTxNo) continue;
    const itemId = normalizeText(tx?.item);
    const qty = Number(tx?.total_quantity) || 0;
    if (!itemId || !qty) continue;
    if (normalizeText(tx.to_account) === targetAccId) {
      baseBalances.set(itemId, roundMetric((baseBalances.get(itemId) || 0) + qty, 6));
    }
    if (normalizeText(tx.from_account) === targetAccId) {
      baseBalances.set(itemId, roundMetric((baseBalances.get(itemId) || 0) - qty, 6));
    }
  }

  const running = new Map(baseBalances);
  const checkShortage = normalizeText(status) === "معتمد";
  let shortageCount = 0;

  for (let i = 0; i < lineStock.length; i++) {
    const line = lines[i];
    const itemId = normalizeText(line?.item);
    if (!itemId) continue;

    const rel = findItemUnitRelation(relations, itemId, line?.unit);
    const factorRaw = Number(line?.conversion_factor) || (rel ? Number(rel.conversion_factor) : 1);
    const factor = Number.isFinite(factorRaw) && factorRaw > 0 ? factorRaw : 1;

    const baseBefore = running.get(itemId) || 0;
    const q = parseTransactionNumberValue(line?.quantity);
    const lineBaseQty = Number.isFinite(q) && q > 0 ? roundMetric(q * factor, 6) : 0;

    if (checkFrom) {
      const baseAfter = roundMetric(baseBefore - lineBaseQty, 6);
      running.set(itemId, baseAfter);
      const availUnit = roundMetric(baseBefore / factor, 4);
      const remUnit = roundMetric(baseAfter / factor, 4);
      const isShort = checkShortage && lineBaseQty > 0 && baseAfter < -0.0000005;
      if (isShort) shortageCount += 1;
      lineStock[i] = {
        show: true,
        mode: "outflow",
        available: availUnit,
        remaining: remUnit,
        isShort,
      };
    } else if (checkTo) {
      const baseAfter = roundMetric(baseBefore + lineBaseQty, 6);
      running.set(itemId, baseAfter);
      lineStock[i] = {
        show: true,
        mode: "inflow_info",
        available: roundMetric(baseBefore / factor, 4),
        remaining: roundMetric(baseAfter / factor, 4),
        isShort: false,
      };
    }
  }

  return {
    showStockColumn: true,
    mode: checkFrom ? "outflow" : "inflow_info",
    lineStock,
    shortageCount,
  };
}

/**
 * التحقق الشامل من ترويسة وبنود الفاتورة قبل الإرسال للخادم.
 */
export function validateVoucherDraft({
  header = {},
  lines = [],
  mode = "create",
  editingTxNumber = "",
  relations = [],
  accounts = [],
  accountSets = [],
  operationTypes = [],
  items = [],
  itemSets = [],
  targetStatus = null,
} = {}) {
  const effectiveStatus = normalizeText(targetStatus || header.status || "معتمد");
  const dateIso = toIsoDateString(header.transaction_date);
  const txType = normalizeText(header.transaction_type);
  const fromAccId = normalizeText(header.from_account);
  const toAccId = normalizeText(header.to_account);
  const headerNotes = normalizeText(header.notes);

  if (!dateIso) {
    return { ok: false, headerError: "يرجى تحديد تاريخ فاتورة صالح (DD/MM/YYYY).", headerField: "transaction_date", lineErrors: [] };
  }
  if (dateIso > getTomorrowIsoDate()) {
    return { ok: false, headerError: "لا يمكن تسجيل فاتورة بتاريخ مستقبلي.", headerField: "transaction_date", lineErrors: [] };
  }
  if (!txType) {
    return { ok: false, headerError: "يرجى اختيار نوع العملية.", headerField: "transaction_type", lineErrors: [] };
  }
  const op = findOperationTypeRecord(operationTypes, txType);
  if (operationTypes.length > 0 && !op) {
    return { ok: false, headerError: `نوع العملية "${txType}" غير معرّف.`, headerField: "transaction_type", lineErrors: [] };
  }
  if (op && op.is_active === false) {
    return { ok: false, headerError: `نوع العملية "${txType}" معطّل حالياً.`, headerField: "transaction_type", lineErrors: [] };
  }
  if (!fromAccId) {
    return { ok: false, headerError: "يرجى اختيار حساب المصدر (من حساب).", headerField: "from_account", lineErrors: [] };
  }
  if (!toAccId) {
    return { ok: false, headerError: "يرجى اختيار حساب الوجهة (إلى حساب).", headerField: "to_account", lineErrors: [] };
  }
  if (fromAccId === toAccId) {
    return { ok: false, headerError: "لا يمكن أن يكون حساب المصدر هو نفس حساب الوجهة.", headerField: "to_account", lineErrors: [] };
  }
  if (mode === "append" && !normalizeText(editingTxNumber || header.transaction_number)) {
    return { ok: false, headerError: "رقم الفاتورة مطلوب عند الإلحاق.", headerField: "transaction_number", lineErrors: [] };
  }

  if (accounts.length > 0) {
    const fromAcc = accounts.find((a) => a.id === fromAccId);
    const toAcc = accounts.find((a) => a.id === toAccId);
    if (fromAcc && fromAcc.is_active === false) {
      return { ok: false, headerError: `حساب المصدر "${fromAcc.name}" معطّل حالياً.`, headerField: "from_account", lineErrors: [] };
    }
    if (toAcc && toAcc.is_active === false) {
      return { ok: false, headerError: `حساب الوجهة "${toAcc.name}" معطّل حالياً.`, headerField: "to_account", lineErrors: [] };
    }
    const allowedFrom = getAllowedAccountSetIdsForTransaction(txType, "from", { operationTypes });
    const allowedTo = getAllowedAccountSetIdsForTransaction(txType, "to", { operationTypes });
    if (Array.isArray(allowedFrom) && allowedFrom.length === 0) {
      return { ok: false, headerError: `نوع العملية "${txType}" غير مهيأ بعد (فئات المصدر فارغة).`, headerField: "transaction_type", lineErrors: [] };
    }
    if (Array.isArray(allowedTo) && allowedTo.length === 0) {
      return { ok: false, headerError: `نوع العملية "${txType}" غير مهيأ بعد (فئات الوجهة فارغة).`, headerField: "transaction_type", lineErrors: [] };
    }
    if (fromAcc && Array.isArray(allowedFrom) && allowedFrom.length > 0 && !allowedFrom.includes(fromAcc.account_set)) {
      return { ok: false, headerError: `حساب المصدر "${fromAcc.name}" غير صالح لنوع العملية "${txType}".`, headerField: "from_account", lineErrors: [] };
    }
    if (toAcc && Array.isArray(allowedTo) && allowedTo.length > 0 && !allowedTo.includes(toAcc.account_set)) {
      return { ok: false, headerError: `حساب الوجهة "${toAcc.name}" غير صالح لنوع العملية "${txType}".`, headerField: "to_account", lineErrors: [] };
    }
  }

  if (headerNotes.length > 500) {
    return { ok: false, headerError: "الملاحظات العامة يجب ألا تتجاوز 500 حرف.", headerField: "notes", lineErrors: [] };
  }

  const nonEmptyEntries = [];
  for (let i = 0; i < (lines || []).length; i++) {
    if (!isVoucherLineEmpty(lines[i])) {
      nonEmptyEntries.push({ index: i, line: lines[i] });
    }
  }

  if (nonEmptyEntries.length === 0) {
    return {
      ok: false,
      headerError: "أضف بنداً واحداً على الأقل في الفاتورة قبل الحفظ.",
      headerField: "",
      lineErrors: [],
    };
  }

  const itemById = new Map((items || []).map((i) => [i.id, i]));
  const setById = new Map((itemSets || []).map((s) => [s.id, s]));
  const lineErrors = [];

  for (const { index, line } of nonEmptyEntries) {
    const lineNumber = index + 1;
    const itemId = normalizeText(line.item);
    const unitId = normalizeText(line.unit);
    if (!itemId) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "item", message: `السطر ${lineNumber}: يرجى اختيار الصنف.` });
      continue;
    }
    const itemObj = itemById.get(itemId);
    if (items.length > 0 && !itemObj) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "item", message: `السطر ${lineNumber}: الصنف غير موجود.` });
      continue;
    }
    if (itemObj?.is_active === false) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "item", message: `السطر ${lineNumber}: الصنف "${itemObj.name}" معطّل حالياً.` });
      continue;
    }
    const itemSetObj = itemObj ? (setById.get(itemObj.item_set) || itemObj.expand?.item_set) : null;
    if (itemSetObj?.is_active === false) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "item", message: `السطر ${lineNumber}: فئة الصنف معطّلة حالياً.` });
      continue;
    }
    if (!unitId) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "unit", message: `السطر ${lineNumber}: يرجى اختيار الوحدة للصنف.` });
      continue;
    }
    const rel = findItemUnitRelation(relations, itemId, unitId);
    if (!rel) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "unit", message: `السطر ${lineNumber}: الوحدة غير مرتبطة بهذا الصنف.` });
      continue;
    }
    const qty = parseTransactionNumberValue(line.quantity);
    if (Number.isNaN(qty) || qty <= 0) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "quantity", message: `السطر ${lineNumber}: يرجى إدخال كمية موجبة أكبر من الصفر.` });
      continue;
    }
    const priceList = normalizeText(line.price_list);
    if (!priceList || !PRICE_LIST_OPTIONS.some((o) => o.value === priceList)) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "price_list", message: `السطر ${lineNumber}: قائمة الأسعار غير صالحة.` });
      continue;
    }
    if (priceList === "يدوي") {
      const manualPrice = parseOptionalTransactionNumberValue(line.unit_price);
      if (manualPrice === null || Number.isNaN(manualPrice) || manualPrice < 0) {
        lineErrors.push({ lineIndex: index, lineNumber, field: "unit_price", message: `السطر ${lineNumber}: يرجى إدخال سعر وحدة صالح (0 أو أكبر).` });
        continue;
      }
    } else {
      const sameFrozen =
        line.id
        && normalizeText(line.original_item) === itemId
        && normalizeText(line.original_unit) === unitId
        && normalizeText(line.original_price_list) === priceList
        && Number(line.original_unit_price) > 0;
      if (!sameFrozen && resolvePriceFromRelation(rel, priceList) === null) {
        lineErrors.push({ lineIndex: index, lineNumber, field: "price_list", message: `السطر ${lineNumber}: "${priceList}" غير محدد لهذه الوحدة.` });
        continue;
      }
    }
    if (normalizeText(line.notes).length > 500) {
      lineErrors.push({ lineIndex: index, lineNumber, field: "notes", message: `السطر ${lineNumber}: الملاحظة تتجاوز 500 حرف.` });
    }
  }

  return {
    ok: lineErrors.length === 0,
    headerError: "",
    headerField: "",
    lineErrors,
    effectiveStatus,
    validEntries: nonEmptyEntries,
  };
}

export function buildVoucherPayloadLines(validEntries = [], header = {}, statusOverride = null) {
  const dateIso = toIsoDateString(header.transaction_date) || getTodayIsoDate();
  const status = normalizeText(statusOverride || header.status || "معتمد");
  const generalNotes = normalizeText(header.notes);
  return validEntries.map(({ line }) => {
    const qty = parseTransactionNumberValue(line.quantity);
    const priceList = normalizeText(line.price_list) || "يدوي";
    const parsedPrice = parseOptionalTransactionNumberValue(line.unit_price);
    return {
      ...(line.id ? { id: line.id } : {}),
      transaction_date: dateIso,
      transaction_type: normalizeText(header.transaction_type),
      from_account: normalizeText(header.from_account),
      to_account: normalizeText(header.to_account),
      item: normalizeText(line.item),
      unit: normalizeText(line.unit),
      quantity: qty,
      price_list: priceList,
      unit_price: parsedPrice === null || Number.isNaN(parsedPrice) ? 0 : parsedPrice,
      status,
      notes: normalizeText(line.notes) || generalNotes,
    };
  });
}

/* ========================= Local Autosave Draft ========================= */

export function readVoucherAutosave(storage = undefined, { now = Date.now() } = {}) {
  try {
    const store = resolveStorage(storage);
    const raw = store?.getItem(VOUCHER_AUTOSAVE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.lines)) return null;
    const nonEmptyCount = parsed.lines.filter((l) => !isVoucherLineEmpty(l)).length;
    const rawPending =
      parsed.pendingSubmission
      && typeof parsed.pendingSubmission === "object"
      && normalizeText(parsed.pendingSubmission.idempotencyKey)
      && Array.isArray(parsed.pendingSubmission.lines)
      && parsed.pendingSubmission.lines.length > 0
        ? parsed.pendingSubmission
        : null;
    let pendingSubmission = rawPending;
    let pendingSubmissionExpired = false;
    if (rawPending) {
      const stamp = Number(rawPending.createdAt ?? parsed.savedAt ?? 0);
      if (!Number.isFinite(stamp) || stamp <= 0 || now - stamp > PENDING_RECOVERY_TTL_MS) {
        pendingSubmission = null;
        pendingSubmissionExpired = true;
      } else {
        // Carry the resolved original timestamp forward so retries never extend the deadline.
        pendingSubmission = { ...rawPending, createdAt: stamp };
      }
    }
    if (
      nonEmptyCount === 0
      && !normalizeText(parsed.header?.notes)
      && !pendingSubmission
      && !pendingSubmissionExpired
    ) {
      return null;
    }
    return { ...parsed, pendingSubmission, pendingSubmissionExpired, nonEmptyCount };
  } catch (_) {
    return null;
  }
}

export function writeVoucherAutosave(snapshot, storage = undefined) {
  try {
    const store = resolveStorage(storage);
    if (!store || !snapshot) return false;
    const savedAt = Number.isFinite(Number(snapshot.savedAt)) && Number(snapshot.savedAt) > 0
      ? Number(snapshot.savedAt)
      : Date.now();
    const pendingSubmission =
      snapshot.pendingSubmission && typeof snapshot.pendingSubmission === "object"
        ? {
            ...snapshot.pendingSubmission,
            createdAt:
              Number.isFinite(Number(snapshot.pendingSubmission.createdAt))
              && Number(snapshot.pendingSubmission.createdAt) > 0
                ? Number(snapshot.pendingSubmission.createdAt)
                : savedAt,
          }
        : null;
    store.setItem(
      VOUCHER_AUTOSAVE_STORAGE_KEY,
      JSON.stringify({
        mode: snapshot.mode || "create",
        editingTxNumber: normalizeText(snapshot.editingTxNumber),
        originalVoucherLines: Array.isArray(snapshot.originalVoucherLines)
          ? snapshot.originalVoucherLines
          : [],
        idempotencyKey: normalizeText(snapshot.idempotencyKey),
        pendingSubmission,
        header: snapshot.header || {},
        lines: Array.isArray(snapshot.lines) ? snapshot.lines : [],
        savedAt,
      })
    );
    return true;
  } catch (_) {
    return false;
  }
}

export function clearVoucherAutosave(storage = undefined) {
  try {
    resolveStorage(storage)?.removeItem(VOUCHER_AUTOSAVE_STORAGE_KEY);
  } catch (_) {
    // ignore storage errors
  }
}

/**
 * يمسح لقطة الحفظ التلقائي فقط إن كانت تعود لنفس محاولة الإرسال أو نفس المسودة
 * حتى لا يمسح إكمال طلب متأخر لقطة أحدث حفظتها نسخة صفحة جديدة أو تبويب آخر.
 */
export function clearVoucherAutosaveIfMatching(
  { idempotencyKey = "", mode = "", editingTxNumber = "" } = {},
  storage = undefined
) {
  try {
    const store = resolveStorage(storage);
    if (!store) return false;
    const raw = store.getItem(VOUCHER_AUTOSAVE_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      store.removeItem(VOUCHER_AUTOSAVE_STORAGE_KEY);
      return true;
    }
    const cleanKey = normalizeText(idempotencyKey);
    const storedPendingKey = normalizeText(parsed.pendingSubmission?.idempotencyKey);
    const storedKey = normalizeText(parsed.idempotencyKey);
    const keyMatches = Boolean(cleanKey && (storedPendingKey === cleanKey || storedKey === cleanKey));
    const editMatches = Boolean(
      mode === "edit"
      && !storedPendingKey
      && parsed.mode === "edit"
      && normalizeText(parsed.editingTxNumber) === normalizeText(editingTxNumber)
    );
    if (keyMatches || editMatches) {
      store.removeItem(VOUCHER_AUTOSAVE_STORAGE_KEY);
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

export const vouchersService = {
  async createBatch({ header, lines, transactionNumber = "", idempotencyKey = "" } = {}) {
    return pbClient.postTransactionBatch({
      mode: "create",
      transactionNumber,
      header,
      lines,
      idempotencyKey,
    });
  },

  async appendBatch({ transactionNumber, header, lines, idempotencyKey = "" } = {}) {
    return pbClient.postTransactionBatch({
      mode: "append",
      transactionNumber,
      header,
      lines,
      idempotencyKey,
    });
  },

  async updateDraftBatch({ transactionNumber, header, lines, expectedUpdatedMap = null, targetStatus = "مسودة" } = {}) {
    return pbClient.putTransactionBatch(transactionNumber, {
      header,
      lines,
      targetStatus,
      expectedUpdatedMap,
    });
  },

  async approveBatch({ transactionNumber, expectedUpdatedMap = null } = {}) {
    return pbClient.approveTransactionBatch(transactionNumber, { expectedUpdatedMap });
  },

  async cancelDraftBatch({ transactionNumber, cancelReason, expectedUpdatedMap = null } = {}) {
    return pbClient.cancelDraftTransactionBatch(transactionNumber, { cancelReason, expectedUpdatedMap });
  },
};
