import { pbClient } from "../api/pbClient.js";
import {
  formatDateDmy,
  getTodayDmyDate,
  getTodayIsoDate,
  normalizeText,
  parseDateToIso,
  toWesternDigits,
} from "../utils/format.js";

/**
 * خدمة إدارة الحركات اليومية (Daily Transactions Ledger) وحساب الأرصدة المخزنية.
 */

export { formatDateDmy, getTodayDmyDate, getTodayIsoDate };

export const TRANSACTION_TYPES = [
  { value: "شراء", label: "شراء", tone: "purchase" },
  { value: "بيع", label: "بيع", tone: "sale" },
  { value: "إنتاج", label: "إنتاج", tone: "production" },
  { value: "صرف خامات للإنتاج", label: "صرف خامات للإنتاج", tone: "issue" },
  { value: "نقل مخزني", label: "نقل مخزني", tone: "transfer" },
  { value: "مرتجع شراء", label: "مرتجع شراء", tone: "return-purchase" },
  { value: "مرتجع بيع", label: "مرتجع بيع", tone: "return-sale" },
  { value: "تسوية جردية", label: "تسوية جردية", tone: "adjustment" },
  { value: "تالف / هالك", label: "تالف / هالك", tone: "scrap" },
  { value: "رصيد افتتاحي", label: "رصيد افتتاحي", tone: "opening" },
];

export const TRANSACTION_TYPE_ACCOUNT_RULES = {
  "شراء": {
    fromSets: ["مورد", "مورد لبن", "خزينة", "موظف"],
    toSets: ["مخزن", "منفذ بيع", "سيارة", "تصنيع", "خط", "مصاريف"],
  },
  "مرتجع شراء": {
    fromSets: ["مخزن", "منفذ بيع", "سيارة", "تصنيع", "خط"],
    toSets: ["مورد", "مورد لبن", "خزينة", "موظف"],
  },
  "بيع": {
    fromSets: ["مخزن", "منفذ بيع", "سيارة"],
    toSets: ["عميل", "منفذ بيع", "خزينة", "موظف"],
  },
  "مرتجع بيع": {
    fromSets: ["عميل", "منفذ بيع", "خزينة", "موظف"],
    toSets: ["مخزن", "منفذ بيع", "سيارة"],
  },
  "إنتاج": {
    fromSets: ["تصنيع", "خط", "مخزن"],
    toSets: ["مخزن"],
  },
  "صرف خامات للإنتاج": {
    fromSets: ["مخزن"],
    toSets: ["مخزن", "تصنيع", "خط"],
  },
  "نقل مخزني": {
    fromSets: ["مخزن", "منفذ بيع", "سيارة"],
    toSets: ["مخزن", "منفذ بيع", "سيارة"],
  },
  "تسوية جردية": {
    fromSets: ["تسوية", "مخزن", "منفذ بيع", "سيارة"],
    toSets: ["مخزن", "منفذ بيع", "سيارة", "تسوية"],
  },
  "تالف / هالك": {
    fromSets: ["مخزن", "منفذ بيع", "سيارة", "تصنيع", "خط"],
    toSets: ["مصاريف", "تسوية", "تصنيع"],
  },
  "رصيد افتتاحي": {
    fromSets: ["تسوية", "مورد", "مورد لبن", "خزينة"],
    toSets: ["مخزن", "منفذ بيع", "سيارة", "خزينة"],
  },
};

export function getAccountSetName(account, accountSets = []) {
  if (!account) return "";
  if (account.expand?.account_set?.name) {
    return normalizeText(account.expand.account_set.name);
  }
  const foundSet = accountSets.find((s) => s.id === account.account_set);
  return foundSet ? normalizeText(foundSet.name) : "";
}

/**
 * إرجاع أسماء فئات الحسابات المسموح بها لحساب المصدر أو الوجهة وفق نوع العملية.
 */
export function getAllowedAccountSetsForTransaction(transactionType, side = "from", { isReversal = false } = {}) {
  const rule = TRANSACTION_TYPE_ACCOUNT_RULES[normalizeText(transactionType)];
  if (!rule) return null;
  const effectiveSide = isReversal ? (side === "from" ? "to" : "from") : side;
  return effectiveSide === "from" ? rule.fromSets : rule.toSets;
}

/**
 * تصفية قائمة الحسابات لإظهار الحسابات الصالحة فقط لنوع العملية المختار (من حساب / إلى حساب).
 */
export function filterAccountsForTransaction(
  accounts = [],
  accountSets = [],
  transactionType,
  side = "from",
  { includeAccountId = "", isReversal = false } = {}
) {
  const type = normalizeText(transactionType);
  if (!type) return [];
  const allowedSets = getAllowedAccountSetsForTransaction(type, side, { isReversal });
  const keepId = normalizeText(includeAccountId);

  return accounts.filter((acc) => {
    const isKeep = keepId && acc.id === keepId;
    if (acc.is_active === false && !isKeep) return false;
    if (!allowedSets) return true;
    const setName = getAccountSetName(acc, accountSets);
    if (!setName) return true;
    return allowedSets.includes(setName) || isKeep;
  });
}

export const TRANSACTION_STATUSES = [
  { value: "مسودة", label: "مسودة", tone: "draft" },
  { value: "معتمد", label: "معتمد", tone: "approved" },
  { value: "ملغى", label: "ملغى", tone: "cancelled" },
];

export const PRICE_LIST_OPTIONS = [
  { value: "سعر شراء", label: "سعر شراء", fieldKey: "purchase_price", isManual: false },
  { value: "سعر جملة", label: "سعر جملة", fieldKey: "wholesale_price", isManual: false },
  { value: "سعر قطاعي", label: "سعر قطاعي", fieldKey: "retail_price", isManual: false },
  { value: "سعر خاص", label: "سعر خاص", fieldKey: "special_price", isManual: false },
  { value: "يدوي", label: "يدوي (إدخال حر)", fieldKey: null, isManual: true },
];

export const INDICATIVE_PRICE_FIELD_MAP = {
  "سعر شراء": "purchase_price",
  "سعر جملة": "wholesale_price",
  "سعر قطاعي": "retail_price",
  "سعر خاص": "special_price",
};

export function roundMetric(value, decimals = 6) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(num * factor) / factor;
}

export function toIsoDateString(value) {
  return parseDateToIso(value);
}

export function parseTransactionNumberValue(value) {
  if (value === null || value === undefined || value === "") return NaN;
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const cleaned = toWesternDigits(String(value)).replace(/,/g, "").trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

export function parseOptionalTransactionNumberValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && !value.trim()) return null;
  return parseTransactionNumberValue(value);
}

/**
 * إرجاع علاقات الوحدات المرتبطة بالصنف المحدد فقط من جدول علاقة الأصناف بالوحدات.
 */
export function getItemLinkedUnitRelations(relations = [], itemId, { includeUnitId = "" } = {}) {
  const targetItem = normalizeText(itemId);
  const keepUnit = normalizeText(includeUnitId);
  if (!targetItem) return [];

  return relations
    .filter((rel) => {
      if (normalizeText(rel.item) !== targetItem) return false;
      const unitId = normalizeText(rel.unit);
      if (!unitId) return false;
      return rel.is_active !== false || (keepUnit && unitId === keepUnit);
    })
    .sort((a, b) => {
      if (Boolean(a.is_base) !== Boolean(b.is_base)) {
        return a.is_base ? -1 : 1;
      }
      return (Number(a.conversion_factor) || 0) - (Number(b.conversion_factor) || 0);
    });
}

export function findItemUnitRelation(relations = [], itemId, unitId) {
  const targetItem = normalizeText(itemId);
  const targetUnit = normalizeText(unitId);
  if (!targetItem || !targetUnit) return null;
  return (
    relations.find(
      (rel) => normalizeText(rel.item) === targetItem && normalizeText(rel.unit) === targetUnit
    ) || null
  );
}

/**
 * استخراج اختيارات قائمة الأسعار المتاحة للوحدة المختارة:
 * الأسعار الاسترشادية الأربعة الموجودة (> 0) فقط، بالإضافة إلى الاختيار الدائم "يدوي".
 */
export function getAvailablePriceOptionsForRelation(relation) {
  const options = [];
  for (const opt of PRICE_LIST_OPTIONS) {
    if (opt.isManual) continue;
    const rawPrice = relation ? Number(relation[opt.fieldKey]) : NaN;
    if (Number.isFinite(rawPrice) && rawPrice > 0) {
      options.push({
        value: opt.value,
        label: opt.label,
        fieldKey: opt.fieldKey,
        price: rawPrice,
        isManual: false,
      });
    }
  }
  options.push({
    value: "يدوي",
    label: "يدوي (إدخال حر)",
    fieldKey: null,
    price: null,
    isManual: true,
  });
  return options;
}

export function resolvePriceFromRelation(relation, priceList) {
  const normalizedList = normalizeText(priceList);
  if (!normalizedList || normalizedList === "يدوي") return null;
  const fieldKey = INDICATIVE_PRICE_FIELD_MAP[normalizedList];
  if (!fieldKey || !relation) return null;
  const price = Number(relation[fieldKey]);
  return Number.isFinite(price) && price > 0 ? price : null;
}

export function suggestDefaultPriceList(transactionType, availableOptions = []) {
  const type = normalizeText(transactionType);
  const availableSet = new Set(availableOptions.map((o) => o.value));

  let preferredOrder = [];
  if (type === "شراء" || type === "مرتجع شراء") {
    preferredOrder = ["سعر شراء"];
  } else if (type === "بيع" || type === "مرتجع بيع") {
    preferredOrder = ["سعر جملة", "سعر قطاعي", "سعر خاص"];
  } else if (
    type === "صرف خامات للإنتاج" ||
    type === "نقل مخزني" ||
    type === "تالف / هالك" ||
    type === "تسوية جردية" ||
    type === "رصيد افتتاحي"
  ) {
    preferredOrder = ["سعر شراء"];
  }

  for (const candidate of preferredOrder) {
    if (availableSet.has(candidate)) return candidate;
  }
  return "يدوي";
}

export function computeTransactionTotals({ quantity, conversionFactor, unitPrice }) {
  const q = parseTransactionNumberValue(quantity);
  const f = parseTransactionNumberValue(conversionFactor);
  const p = parseTransactionNumberValue(unitPrice);
  return {
    total_quantity: Number.isFinite(q) && Number.isFinite(f) ? roundMetric(q * f) : 0,
    total_price: Number.isFinite(q) && Number.isFinite(p) ? roundMetric(q * p) : 0,
  };
}

/**
 * مزامنة صف الإدخال السريع (الشريط أو الجدول متعدد الصفوف) بنفس منطق النموذج العادي تماماً:
 * - تصفية الوحدات المرتبطة بالصنف واختيار الافتراضية
 * - ملء معامل التحويل تلقائياً
 * - تصفية قائمة الأسعار المتاحة للوحدة وملء/قفل سعر الوحدة الاسترشادي أو تفريغه لليدوي
 * - حساب إجمالي الكمية وإجمالي السعر لحظياً
 */
export function syncQuickEntryTransactionRow(rowData, changedKey, relations = [], { accounts = [], accountSets = [] } = {}) {
  if (!rowData || typeof rowData !== "object") return rowData;

  if (changedKey === "transaction_type" && accounts.length > 0) {
    const validFrom = filterAccountsForTransaction(accounts, accountSets, rowData.transaction_type, "from");
    if (rowData.from_account && !validFrom.some((a) => a.id === rowData.from_account)) {
      rowData.from_account = "";
    }
    const validTo = filterAccountsForTransaction(accounts, accountSets, rowData.transaction_type, "to");
    if (rowData.to_account && !validTo.some((a) => a.id === rowData.to_account)) {
      rowData.to_account = "";
    }
  }

  if (changedKey === "item") {
    const linked = getItemLinkedUnitRelations(relations, rowData.item);
    const stillValid = linked.some((r) => normalizeText(r.unit) === normalizeText(rowData.unit));
    if (!stillValid) {
      const defRel = linked.find((r) => Boolean(r.is_base)) || linked[0] || null;
      rowData.unit = defRel ? defRel.unit : "";
    }
  }

  const rel = findItemUnitRelation(relations, rowData.item, rowData.unit);
  rowData.conversion_factor = rel && Number(rel.conversion_factor) > 0
    ? String(rel.conversion_factor)
    : "";

  const availablePrices = getAvailablePriceOptionsForRelation(rel);
  const currentPriceValid =
    rowData.price_list && availablePrices.some((p) => p.value === rowData.price_list);

  if (changedKey === "item" || changedKey === "unit" || changedKey === "transaction_type" || !currentPriceValid) {
    if (changedKey === "item" || changedKey === "unit" || !currentPriceValid) {
      rowData.price_list = rel
        ? suggestDefaultPriceList(rowData.transaction_type, availablePrices)
        : "يدوي";
    } else if (changedKey === "transaction_type") {
      rowData.price_list = suggestDefaultPriceList(rowData.transaction_type, availablePrices);
    }
  }

  if (rowData.price_list && rowData.price_list !== "يدوي") {
    const indicative = resolvePriceFromRelation(rel, rowData.price_list);
    rowData.unit_price = indicative !== null ? String(indicative) : "";
  } else if (changedKey === "price_list" && rowData.price_list === "يدوي") {
    rowData.unit_price = "";
  }

  const q = parseTransactionNumberValue(rowData.quantity);
  const f = rel ? Number(rel.conversion_factor) : NaN;
  const p = parseTransactionNumberValue(rowData.unit_price);

  rowData.total_quantity =
    Number.isFinite(q) && q > 0 && Number.isFinite(f) && f > 0
      ? String(roundMetric(q * f))
      : "";
  rowData.total_price =
    Number.isFinite(q) && q > 0 && Number.isFinite(p) && p >= 0
      ? String(roundMetric(q * p, 2))
      : "";

  return rowData;
}

/**
 * توليد رقم العملية التلقائي التالي بصيغة `OP-YYYYMMDD-NNN`.
 */
export function generateNextTransactionNumber(records = [], dateValue = getTodayIsoDate()) {
  const isoDate = toIsoDateString(dateValue) || getTodayIsoDate();
  const compact = isoDate.replace(/-/g, "");
  const prefix = `OP-${compact}-`;
  let maxSeq = 0;

  for (const rec of records) {
    const numStr = normalizeText(toWesternDigits(rec?.transaction_number));
    if (numStr.startsWith(prefix)) {
      const tail = numStr.slice(prefix.length);
      if (/^\d+$/.test(tail)) {
        const parsed = Number.parseInt(tail, 10);
        if (Number.isFinite(parsed) && parsed > maxSeq) {
          maxSeq = parsed;
        }
      }
    }
  }

  return `${prefix}${String(maxSeq + 1).padStart(3, "0")}`;
}

/**
 * تجميع العمليات السابقة حسب رقم العملية لتسهيل ربط بنود فاتورة واحدة.
 */
export function getRecentTransactionGroups(records = []) {
  const groups = new Map();

  for (const rec of records) {
    const txNo = normalizeText(rec?.transaction_number);
    if (!txNo) continue;
    const existing = groups.get(txNo);
    const totalPrice = Number(rec?.total_price) || 0;
    if (!existing) {
      groups.set(txNo, {
        transaction_number: txNo,
        transaction_date: toIsoDateString(rec.transaction_date),
        transaction_type: rec.transaction_type || "",
        from_account: rec.from_account || "",
        to_account: rec.to_account || "",
        status: rec.status || "معتمد",
        count: 1,
        total_amount: totalPrice,
        latest_updated: rec.updated || rec.created || "",
        sampleRecord: rec,
      });
    } else {
      existing.count += 1;
      existing.total_amount = roundMetric(existing.total_amount + totalPrice);
      const ts = rec.updated || rec.created || "";
      if (ts > existing.latest_updated) {
        existing.latest_updated = ts;
      }
    }
  }

  return [...groups.values()].sort((a, b) => {
    if (a.transaction_date !== b.transaction_date) {
      return a.transaction_date < b.transaction_date ? 1 : -1;
    }
    if (a.transaction_number !== b.transaction_number) {
      return a.transaction_number < b.transaction_number ? 1 : -1;
    }
    return 0;
  });
}

/**
 * حساب الأرصدة المخزنية آلياً لكل (مخزن، صنف) بالوحدة الأساسية من صافي الحركات المعتمدة فقط
 * (`الوارد إلى المخزن - المنصرف من المخزن`) مع رصد حالات الخطأ (الرصيد السالب) والربط بحدود الطلب.
 */
export function computeWarehouseStockBalances({
  records = [],
  accounts = [],
  accountSets = [],
  items = [],
  units = [],
  relations = [],
  reorderLevels = [],
} = {}) {
  const warehouseSet = accountSets.find((s) => normalizeText(s.name) === "مخزن");
  const warehouseAccountIds = new Set();
  for (const acc of accounts) {
    if (
      (warehouseSet && acc.account_set === warehouseSet.id) ||
      normalizeText(acc.expand?.account_set?.name) === "مخزن"
    ) {
      warehouseAccountIds.add(acc.id);
    }
  }
  for (const rl of reorderLevels) {
    if (rl.warehouse) warehouseAccountIds.add(rl.warehouse);
  }

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const itemById = new Map(items.map((i) => [i.id, i]));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const reorderByKey = new Map();
  for (const rl of reorderLevels) {
    if (rl.warehouse && rl.item) {
      reorderByKey.set(`${rl.warehouse}::${rl.item}`, rl);
    }
  }

  const ledgerMap = new Map();
  const ensureEntry = (warehouseId, itemId) => {
    const key = `${warehouseId}::${itemId}`;
    let entry = ledgerMap.get(key);
    if (!entry) {
      entry = {
        key,
        warehouse: warehouseId,
        item: itemId,
        incoming_base: 0,
        outgoing_base: 0,
        approved_tx_count: 0,
      };
      ledgerMap.set(key, entry);
    }
    return entry;
  };

  for (const tx of records) {
    if (normalizeText(tx.status) !== "معتمد") continue;
    const qtyBase = Number(tx.total_quantity) || 0;
    const itemId = normalizeText(tx.item);
    if (!itemId) continue;

    if (tx.to_account && warehouseAccountIds.has(tx.to_account)) {
      const e = ensureEntry(tx.to_account, itemId);
      e.incoming_base = roundMetric(e.incoming_base + qtyBase);
      e.approved_tx_count += 1;
    }
    if (tx.from_account && warehouseAccountIds.has(tx.from_account)) {
      const e = ensureEntry(tx.from_account, itemId);
      e.outgoing_base = roundMetric(e.outgoing_base + qtyBase);
      e.approved_tx_count += 1;
    }
  }

  for (const rl of reorderLevels) {
    if (rl.warehouse && rl.item) {
      ensureEntry(rl.warehouse, rl.item);
    }
  }

  const balances = [];
  for (const entry of ledgerMap.values()) {
    const wh = accountById.get(entry.warehouse);
    const itm = itemById.get(entry.item);
    const rl = reorderByKey.get(entry.key) || null;
    const baseRel = relations.find(
      (r) => normalizeText(r.item) === entry.item && Boolean(r.is_base) && normalizeText(r.unit)
    );
    const baseUnitObj = baseRel ? unitById.get(baseRel.unit) : null;
    const baseUnitName = baseUnitObj?.name || (rl ? unitById.get(rl.unit)?.name : "") || "وحدة أساسية";

    const netBase = roundMetric(entry.incoming_base - entry.outgoing_base);
    const isNegative = netBase < 0;

    let reorderPointBase = null;
    let safetyStockBase = null;
    if (rl) {
      const rlRel = findItemUnitRelation(relations, entry.item, rl.unit);
      const rlFactor = rlRel && Number(rlRel.conversion_factor) > 0 ? Number(rlRel.conversion_factor) : 1;
      reorderPointBase = roundMetric((Number(rl.reorder_point) || 0) * rlFactor);
      safetyStockBase = roundMetric((Number(rl.safety_stock) || 0) * rlFactor);
    }

    let health = "ok";
    let healthLabel = "رصيد سليم";
    if (isNegative) {
      health = "negative_error";
      healthLabel = "خطأ: رصيد سالب";
    } else if (rl && rl.is_active !== false && reorderPointBase > 0 && netBase <= (safetyStockBase > 0 ? safetyStockBase : 0)) {
      health = "critical";
      healthLabel = netBase === 0 ? "نفاد المخزون" : "دون حد الأمان";
    } else if (rl && rl.is_active !== false && reorderPointBase > 0 && netBase <= reorderPointBase) {
      health = "warning";
      healthLabel = "تحت حد الطلب";
    }

    balances.push({
      id: entry.key,
      warehouse: entry.warehouse,
      warehouse_name: wh?.name || "—",
      item: entry.item,
      item_name: itm?.name || "—",
      base_unit_name: baseUnitName,
      incoming_base: entry.incoming_base,
      outgoing_base: entry.outgoing_base,
      net_balance_base: netBase,
      approved_tx_count: entry.approved_tx_count,
      reorder_level: rl,
      reorder_point_base: reorderPointBase,
      safety_stock_base: safetyStockBase,
      synced_current_stock: rl ? Number(rl.current_stock ?? 0) : null,
      is_negative: isNegative,
      health,
      health_label: healthLabel,
    });
  }

  const order = { negative_error: 0, critical: 1, warning: 2, ok: 3 };
  return balances.sort((a, b) => {
    const diff = (order[a.health] ?? 9) - (order[b.health] ?? 9);
    if (diff !== 0) return diff;
    return a.warehouse_name.localeCompare(b.warehouse_name, "ar");
  });
}

export function validateDailyTransactionPayload(
  payload,
  relations = [],
  editingId = null,
  existingRecord = null,
  { accounts = [], accountSets = [] } = {}
) {
  if (editingId && existingRecord) {
    const origStatus = normalizeText(existingRecord.status);
    if (origStatus === "ملغى") {
      return "لا يمكن تعديل حركة ملغاة للحفاظ على مسار المراجعة (Audit Trail).";
    }
    if (origStatus === "معتمد") {
      return "لا يمكن تعديل الحركة المعتمدة مباشرة؛ استخدم الإلغاء الموثق أو إنشاء حركة عكسية.";
    }
  }

  const dateStr = toIsoDateString(payload.transaction_date);
  const transactionNumber = normalizeText(toWesternDigits(payload.transaction_number));
  const transactionType = normalizeText(payload.transaction_type);
  const status = normalizeText(payload.status || "معتمد");
  const fromAccount = normalizeText(payload.from_account);
  const toAccount = normalizeText(payload.to_account);
  const item = normalizeText(payload.item);
  const unit = normalizeText(payload.unit);
  const priceList = normalizeText(payload.price_list);
  const cancelReason = normalizeText(payload.cancel_reason);
  const notes = normalizeText(payload.notes);

  if (!dateStr) {
    return "يرجى تحديد تاريخ حركة صالح (DD/MM/YYYY).";
  }

  if (!status || !TRANSACTION_STATUSES.some((s) => s.value === status)) {
    return "يرجى اختيار حالة حركة صالحة (مسودة / معتمد / ملغى).";
  }

  if (status === "ملغى" && !cancelReason) {
    return "يجب إدخال سبب الإلغاء الموثق.";
  }

  if (!transactionType || !TRANSACTION_TYPES.some((t) => t.value === transactionType)) {
    return "يرجى اختيار نوع العملية.";
  }

  if (!fromAccount) {
    return "يرجى اختيار حساب المصدر (من حساب).";
  }

  if (!toAccount) {
    return "يرجى اختيار حساب الوجهة (إلى حساب).";
  }

  if (fromAccount === toAccount) {
    return "لا يمكن أن يكون حساب المصدر (من حساب) هو نفس حساب الوجهة (إلى حساب).";
  }

  if (accounts.length > 0) {
    const isReversal = Boolean(normalizeText(payload.reversed_transaction));
    const fromAccObj = accounts.find((a) => a.id === fromAccount);
    const toAccObj = accounts.find((a) => a.id === toAccount);
    const allowedFromSets = getAllowedAccountSetsForTransaction(transactionType, "from", { isReversal });
    const allowedToSets = getAllowedAccountSetsForTransaction(transactionType, "to", { isReversal });

    if (fromAccObj && allowedFromSets) {
      const fromSet = getAccountSetName(fromAccObj, accountSets);
      if (fromSet && !allowedFromSets.includes(fromSet)) {
        return `حساب المصدر "${fromAccObj.name}" (${fromSet}) غير صالح لنوع العملية "${transactionType}".`;
      }
    }
    if (toAccObj && allowedToSets) {
      const toSet = getAccountSetName(toAccObj, accountSets);
      if (toSet && !allowedToSets.includes(toSet)) {
        return `حساب الوجهة "${toAccObj.name}" (${toSet}) غير صالح لنوع العملية "${transactionType}".`;
      }
    }
  }

  if (!item) {
    return "يرجى اختيار الصنف.";
  }

  if (!unit) {
    return "يرجى اختيار الوحدة المرتبطة بالصنف.";
  }

  const relation = findItemUnitRelation(relations, item, unit);
  if (!relation) {
    return "الوحدة المختارة غير مرتبطة بهذا الصنف في جدول علاقة الأصناف بالوحدات.";
  }

  if (!editingId && relation.is_active === false) {
    return "علاقة الوحدة المختارة لهذا الصنف معطلة حالياً.";
  }

  const factor = Number(relation.conversion_factor);
  if (!Number.isFinite(factor) || factor <= 0) {
    return "معامل التحويل المسجل لهذه الوحدة غير صالح.";
  }

  const quantity = parseTransactionNumberValue(payload.quantity);
  if (Number.isNaN(quantity) || quantity <= 0) {
    return "يرجى إدخال كمية صالحة أكبر من 0.";
  }

  if (!priceList || !PRICE_LIST_OPTIONS.some((p) => p.value === priceList)) {
    return "يرجى اختيار قائمة الأسعار.";
  }

  if (priceList === "يدوي") {
    const manualPrice = parseOptionalTransactionNumberValue(payload.unit_price);
    if (manualPrice === null || Number.isNaN(manualPrice) || manualPrice < 0) {
      return "عند اختيار السعر اليدوي، يرجى إدخال سعر وحدة صالح (أكبر من أو يساوي 0).";
    }
  } else {
    const indicativePrice = resolvePriceFromRelation(relation, priceList);
    if (indicativePrice === null) {
      return `"${priceList}" غير متاح لهذه الوحدة في جدول علاقة الأصناف بالوحدات.`;
    }
  }

  if (transactionNumber.length > 60) {
    return "رقم العملية يجب ألا يتجاوز 60 حرفاً.";
  }

  if (cancelReason.length > 500) {
    return "سبب الإلغاء يجب ألا يتجاوز 500 حرف.";
  }

  if (notes.length > 500) {
    return "الملاحظات يجب ألا تتجاوز 500 حرف.";
  }

  return null;
}

/**
 * التحقق من صلاحية التعديل الجماعي للحركات اليومية بنفس قيود التعديل الفردي:
 * - منع أي تعديل جماعي إذا تضمّن التحديد حركة معتمدة أو ملغاة
 * - تطبيق قواعد التعديل الفردي كاملة على كل صف محدد
 */
export function getDailyTransactionsBulkEditGuard(selectedRows = []) {
  if (!Array.isArray(selectedRows) || selectedRows.length === 0) {
    return "لم يتم تحديد أي حركات.";
  }
  const hasLocked = selectedRows.some((r) => normalizeText(r?.status) !== "مسودة");
  if (hasLocked) {
    return "التعديل الجماعي متاح للمسودات فقط؛ الحركات المعتمدة والملغاة محمية للحفاظ على مسار المراجعة.";
  }
  return null;
}

export function getDailyTransactionsBulkDeleteGuard(selectedRows = []) {
  if (!Array.isArray(selectedRows) || selectedRows.length === 0) {
    return "لم يتم تحديد أي حركات.";
  }
  const hasLocked = selectedRows.some((r) => normalizeText(r?.status) !== "مسودة");
  if (hasLocked) {
    return "الحذف الجماعي متاح للمسودات فقط؛ الحركات المعتمدة والملغاة لا يمكن حذفها مباشرة.";
  }
  return null;
}

export function validateDailyTransactionsBulkEdit(
  patch = {},
  selectedRows = [],
  { relations = [], accounts = [], accountSets = [] } = {}
) {
  const guard = getDailyTransactionsBulkEditGuard(selectedRows);
  if (guard) return guard;

  for (const row of selectedRows) {
    const err = validateDailyTransactionPayload(
      { ...row, ...patch },
      relations,
      row.id,
      row,
      { accounts, accountSets }
    );
    if (err) return err;
  }
  return null;
}

function buildDailyTransactionBody(data, relations = []) {
  const dateStr = toIsoDateString(data.transaction_date) || getTodayIsoDate();
  const item = normalizeText(data.item);
  const unit = normalizeText(data.unit);
  const relation = findItemUnitRelation(relations, item, unit);
  const conversionFactor = relation
    ? Number(relation.conversion_factor)
    : parseTransactionNumberValue(data.conversion_factor);
  const quantity = parseTransactionNumberValue(data.quantity);
  const priceList = normalizeText(data.price_list);

  let unitPrice = 0;
  if (priceList === "يدوي") {
    const parsedManual = parseOptionalTransactionNumberValue(data.unit_price);
    unitPrice = parsedManual === null || Number.isNaN(parsedManual) ? 0 : parsedManual;
  } else {
    const resolved = resolvePriceFromRelation(relation, priceList);
    unitPrice = resolved !== null ? resolved : 0;
  }

  const { total_quantity, total_price } = computeTransactionTotals({
    quantity,
    conversionFactor,
    unitPrice,
  });

  const rawTxNumber = normalizeText(toWesternDigits(data.transaction_number));

  return {
    transaction_date: dateStr,
    transaction_number: rawTxNumber || "AUTO",
    transaction_type: normalizeText(data.transaction_type),
    from_account: normalizeText(data.from_account),
    to_account: normalizeText(data.to_account),
    item,
    unit,
    quantity,
    conversion_factor: conversionFactor,
    total_quantity,
    price_list: priceList,
    unit_price: unitPrice,
    total_price,
    status: normalizeText(data.status) || "معتمد",
    cancel_reason: normalizeText(data.cancel_reason),
    reversed_transaction: normalizeText(data.reversed_transaction),
    notes: normalizeText(data.notes),
  };
}

export const dailyTransactionsService = {
  async list() {
    return pbClient.listAll("dailyTransactions", {
      sort: "-transaction_date,-created",
      expand: "from_account,to_account,item,unit",
    });
  },

  async create(data, relations = []) {
    return pbClient.create("dailyTransactions", buildDailyTransactionBody(data, relations));
  },

  async update(id, data, relations = []) {
    return pbClient.update("dailyTransactions", id, buildDailyTransactionBody(data, relations));
  },

  async approve(record) {
    return pbClient.update("dailyTransactions", record.id, {
      status: "معتمد",
    });
  },

  async cancelDocumented(record, cancelReason) {
    const reason = normalizeText(cancelReason);
    if (!reason) {
      throw new Error("يجب إدخال سبب الإلغاء الموثق.");
    }
    return pbClient.update("dailyTransactions", record.id, {
      status: "ملغى",
      cancel_reason: reason,
    });
  },

  async createReversal(originalRecord, { relations = [], records = [], transactionDate = getTodayIsoDate(), reason = "" } = {}) {
    if (!originalRecord || normalizeText(originalRecord.status) !== "معتمد") {
      throw new Error("يمكن إنشاء حركة عكسية للحركات المعتمدة فقط.");
    }
    const cleanReason = normalizeText(reason);
    const nextNumber = generateNextTransactionNumber(records, transactionDate);
    const reversalNote = cleanReason
      ? `حركة عكسية للحركة ${originalRecord.transaction_number} — ${cleanReason}`
      : `حركة عكسية للحركة ${originalRecord.transaction_number}`;

    return pbClient.create(
      "dailyTransactions",
      buildDailyTransactionBody(
        {
          transaction_date: transactionDate,
          transaction_number: nextNumber,
          transaction_type: originalRecord.transaction_type,
          from_account: originalRecord.to_account,
          to_account: originalRecord.from_account,
          item: originalRecord.item,
          unit: originalRecord.unit,
          quantity: originalRecord.quantity,
          price_list: "يدوي",
          unit_price: originalRecord.unit_price,
          status: "معتمد",
          reversed_transaction: originalRecord.id,
          notes: reversalNote.slice(0, 500),
        },
        relations
      )
    );
  },

  async remove(id) {
    return pbClient.remove("dailyTransactions", id);
  },
};
