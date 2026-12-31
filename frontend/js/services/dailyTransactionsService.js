import { pbClient } from "../api/pbClient.js";
import { isStockHoldingAccountSet } from "./accountsSetsService.js";
import {
  formatDateDmy,
  getTodayDmyDate,
  getTodayIsoDate,
  getTomorrowIsoDate,
  normalizeText,
  parseDateToIso,
  toWesternDigits,
} from "../utils/format.js";

/**
 * خدمة إدارة الحركات اليومية (Daily Transactions Ledger) وحساب الأرصدة المخزنية.
 */

export { formatDateDmy, getTodayDmyDate, getTodayIsoDate, getTomorrowIsoDate };

export function getAccountSetName(account, accountSets = []) {
  if (!account) return "";
  if (account.expand?.account_set?.name) {
    return normalizeText(account.expand.account_set.name);
  }
  const foundSet = accountSets.find((s) => s.id === account.account_set);
  return foundSet ? normalizeText(foundSet.name) : "";
}

export const TX_MRU_STORAGE_KEY = "mes_tx_mru_accounts";

export function findOperationTypeRecord(operationTypes = [], transactionType) {
  const target = normalizeText(transactionType);
  if (!target || !Array.isArray(operationTypes) || operationTypes.length === 0) return null;
  return operationTypes.find((op) => normalizeText(op?.name) === target) || null;
}

export function getTransactionTypeOptions(operationTypes = [], includeType = "") {
  const keepName = normalizeText(includeType);
  const sorted = Array.isArray(operationTypes)
    ? [...operationTypes].sort((a, b) =>
        String(a.name || "").localeCompare(String(b.name || ""), "ar")
      )
    : [];

  const list = sorted
    .filter((op) => op.is_active !== false || (keepName && normalizeText(op.name) === keepName))
    .map((op) => ({
      value: op.name,
      label: op.name,
      tone: op.tone || "adjustment",
      record: op,
    }));

  if (keepName && !list.some((opt) => normalizeText(opt.value) === keepName)) {
    list.push({ value: keepName, label: keepName, tone: "adjustment", record: null });
  }
  return list;
}

/**
 * إرجاع معرفات فئات الحسابات المسموحة من جدول operationTypes.
 */
export function getAllowedAccountSetIdsForTransaction(
  transactionType,
  side = "from",
  { operationTypes = [], isReversal = false } = {}
) {
  const op = findOperationTypeRecord(operationTypes, transactionType);
  if (!op) return null;
  const effectiveSide = isReversal ? (side === "from" ? "to" : "from") : side;
  const raw = effectiveSide === "from" ? op.allowed_from_sets : op.allowed_to_sets;
  return Array.isArray(raw) ? raw.filter(Boolean) : [];
}

/**
 * تصفية قائمة الحسابات لإظهار الحسابات الصالحة فقط لنوع العملية المختار وفق قواعد جدول operationTypes.
 */
export function filterAccountsForTransaction(
  accounts = [],
  _accountSets = [],
  transactionType,
  side = "from",
  { includeAccountId = "", isReversal = false, operationTypes = [] } = {}
) {
  const type = normalizeText(transactionType);
  if (!type) return [];
  const keepId = normalizeText(includeAccountId);

  const allowedSetIds = getAllowedAccountSetIdsForTransaction(type, side, {
    operationTypes,
    isReversal,
  });

  if (allowedSetIds === null) {
    return keepId ? accounts.filter((acc) => acc.id === keepId) : [];
  }

  return accounts.filter((acc) => {
    const isKeep = keepId && acc.id === keepId;
    if (acc.is_active === false && !isKeep) return false;
    // An operation type with no allowed sets on this side is not configured
    // yet: it must not silently accept every account. Only an account
    // already stored on the record being edited stays selectable.
    if (allowedSetIds.length === 0) return Boolean(isKeep);
    return allowedSetIds.includes(acc.account_set) || isKeep;
  });
}

export function readMruAccountsMap() {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(TX_MRU_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    return {};
  }
}

export function readMruAccountsForType(transactionType) {
  const key = normalizeText(transactionType);
  if (!key) return { from_account: "", to_account: "" };
  const map = readMruAccountsMap();
  const entry = map[key];
  return {
    from_account: normalizeText(entry?.from_account),
    to_account: normalizeText(entry?.to_account),
  };
}

export function saveMruAccountsForType(transactionType, { from_account = "", to_account = "" } = {}) {
  const key = normalizeText(transactionType);
  if (!key) return;
  try {
    if (typeof localStorage === "undefined") return;
    const map = readMruAccountsMap();
    map[key] = {
      from_account: normalizeText(from_account),
      to_account: normalizeText(to_account),
      updated_at: Date.now(),
    };
    localStorage.setItem(TX_MRU_STORAGE_KEY, JSON.stringify(map));
  } catch (_) {
    // تجاهل أخطاء سعة التخزين بصمت
  }
}

export function findReorderSourceWarehouse({ reorderLevels = [], toAccount = "", item = "" } = {}) {
  const destId = normalizeText(toAccount);
  const itemId = normalizeText(item);
  if (!destId || !itemId || !Array.isArray(reorderLevels) || reorderLevels.length === 0) return "";
  const match = reorderLevels.find(
    (rl) =>
      rl &&
      rl.warehouse === destId &&
      rl.item === itemId &&
      normalizeText(rl.warehouse_type) === "سحب من مخزن آخر" &&
      normalizeText(rl.source_warehouse)
  );
  return match ? normalizeText(match.source_warehouse) : "";
}

/**
 * اختيار الحسابات الافتراضية بذكاء لكل نوع عملية وفق الأولوية:
 * 1. قاعدة السحب من مخزن آخر في حد الطلب (عند النقل المخزني)
 * 2. الحساب الافتراضي المعرّف في جدول operationTypes
 * 3. الاختيار التلقائي إذا كان هناك حساب واحد فقط مطابق
 * 4. آخر حساب مستخدم (MRU) لنفس نوع العملية
 */
export function resolveSmartAccountDefaults({
  transactionType,
  accounts = [],
  accountSets = [],
  operationTypes = [],
  reorderLevels = [],
  mruOverride = null,
  toAccount = "",
  item = "",
  includeFromId = "",
  includeToId = "",
  isReversal = false,
} = {}) {
  const opType = findOperationTypeRecord(operationTypes, transactionType);
  const validFrom = filterAccountsForTransaction(accounts, accountSets, transactionType, "from", {
    includeAccountId: includeFromId,
    isReversal,
    operationTypes,
  });
  const validTo = filterAccountsForTransaction(accounts, accountSets, transactionType, "to", {
    includeAccountId: includeToId,
    isReversal,
    operationTypes,
  });

  const validFromIds = new Set(validFrom.map((a) => a.id));
  const validToIds = new Set(validTo.map((a) => a.id));
  const mru = mruOverride || readMruAccountsForType(transactionType);

  let suggestedTo = "";
  let toSource = "none";

  const opDefaultTo = isReversal
    ? normalizeText(opType?.default_from_account)
    : normalizeText(opType?.default_to_account);

  if (opDefaultTo && validToIds.has(opDefaultTo)) {
    suggestedTo = opDefaultTo;
    toSource = "op_default";
  } else if (validTo.length === 1) {
    suggestedTo = validTo[0].id;
    toSource = "single_option";
  } else if (mru.to_account && validToIds.has(mru.to_account)) {
    suggestedTo = mru.to_account;
    toSource = "mru";
  }

  let suggestedFrom = "";
  let fromSource = "none";

  const isTransferOp =
    normalizeText(transactionType) === "نقل مخزني" || opType?.tone === "transfer";
  const effectiveDest = normalizeText(toAccount) || suggestedTo;
  const reorderSource = isTransferOp
    ? findReorderSourceWarehouse({ reorderLevels, toAccount: effectiveDest, item })
    : "";

  const opDefaultFrom = isReversal
    ? normalizeText(opType?.default_to_account)
    : normalizeText(opType?.default_from_account);

  if (reorderSource && validFromIds.has(reorderSource) && reorderSource !== effectiveDest) {
    suggestedFrom = reorderSource;
    fromSource = "reorder_rule";
  } else if (opDefaultFrom && validFromIds.has(opDefaultFrom) && opDefaultFrom !== suggestedTo) {
    suggestedFrom = opDefaultFrom;
    fromSource = "op_default";
  } else if (validFrom.length === 1 && validFrom[0].id !== suggestedTo) {
    suggestedFrom = validFrom[0].id;
    fromSource = "single_option";
  } else if (mru.from_account && validFromIds.has(mru.from_account) && mru.from_account !== suggestedTo) {
    suggestedFrom = mru.from_account;
    fromSource = "mru";
  }

  return {
    from_account: suggestedFrom,
    to_account: suggestedTo,
    fromSource,
    toSource,
    validFrom,
    validTo,
    opType,
  };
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
      if (!normalizeText(rel.unit)) return false;
      return true;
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

export function suggestDefaultPriceList(
  transactionType,
  availableOptions = [],
  operationTypes = []
) {
  const type = normalizeText(transactionType);
  const availableSet = new Set(availableOptions.map((o) => o.value));

  const op = findOperationTypeRecord(operationTypes, type);
  const configuredDefault = normalizeText(op?.default_price_list);
  if (configuredDefault && (configuredDefault === "يدوي" || availableSet.has(configuredDefault))) {
    return configuredDefault;
  }

  if (op?.tone === "sale" || op?.tone === "return-sale") {
    for (const candidate of ["سعر جملة", "سعر قطاعي", "سعر خاص"]) {
      if (availableSet.has(candidate)) return candidate;
    }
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
export function syncQuickEntryTransactionRow(
  rowData,
  changedKey,
  relations = [],
  { accounts = [], accountSets = [], operationTypes = [], reorderLevels = [], applySmartDefaults = false } = {}
) {
  if (!rowData || typeof rowData !== "object") return rowData;

  if (changedKey === "transaction_type" && accounts.length > 0) {
    const validFrom = filterAccountsForTransaction(accounts, accountSets, rowData.transaction_type, "from", {
      operationTypes,
    });
    if (rowData.from_account && !validFrom.some((a) => a.id === rowData.from_account)) {
      rowData.from_account = "";
    }
    const validTo = filterAccountsForTransaction(accounts, accountSets, rowData.transaction_type, "to", {
      operationTypes,
    });
    if (rowData.to_account && !validTo.some((a) => a.id === rowData.to_account)) {
      rowData.to_account = "";
    }
  }

  if (applySmartDefaults && accounts.length > 0 && (changedKey === "transaction_type" || changedKey === "to_account" || changedKey === "item")) {
    const smart = resolveSmartAccountDefaults({
      transactionType: rowData.transaction_type,
      accounts,
      accountSets,
      operationTypes,
      reorderLevels,
      toAccount: rowData.to_account,
      item: rowData.item,
    });
    if (changedKey === "transaction_type") {
      if (!rowData.to_account && smart.to_account) rowData.to_account = smart.to_account;
      if (!rowData.from_account && smart.from_account && smart.from_account !== rowData.to_account) {
        rowData.from_account = smart.from_account;
      }
    } else if ((changedKey === "to_account" || changedKey === "item") && smart.fromSource === "reorder_rule" && !rowData.from_account) {
      rowData.from_account = smart.from_account;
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
        ? suggestDefaultPriceList(rowData.transaction_type, availablePrices, operationTypes)
        : "يدوي";
    } else if (changedKey === "transaction_type") {
      rowData.price_list = suggestDefaultPriceList(rowData.transaction_type, availablePrices, operationTypes);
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
 * تُستبعد البنود الملغاة: فاتورة ملغاة بالكامل لا يجوز إلحاق بنود جديدة بها،
 * وترويسة المجموعة (التاريخ/النوع/الحسابات) تُؤخذ من أقدم بند غير ملغى
 * لأنه هو مرجع الاتساق عند إضافة بنود جديدة.
 */
export function getRecentTransactionGroups(records = []) {
  const groups = new Map();
  const earliestCreatedByNumber = new Map();

  for (const rec of records) {
    const txNo = normalizeText(rec?.transaction_number);
    if (!txNo) continue;
    if (normalizeText(rec?.status) === "ملغى") continue;
    const totalPrice = Number(rec?.total_price) || 0;
    const createdTs = rec.created || "";
    const existing = groups.get(txNo);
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
      earliestCreatedByNumber.set(txNo, createdTs);
    } else {
      existing.count += 1;
      existing.total_amount = roundMetric(existing.total_amount + totalPrice);
      const ts = rec.updated || rec.created || "";
      if (ts > existing.latest_updated) {
        existing.latest_updated = ts;
      }
      const earliestCreated = earliestCreatedByNumber.get(txNo) || "";
      if (createdTs && (!earliestCreated || createdTs < earliestCreated)) {
        earliestCreatedByNumber.set(txNo, createdTs);
        existing.transaction_date = toIsoDateString(rec.transaction_date);
        existing.transaction_type = rec.transaction_type || "";
        existing.from_account = rec.from_account || "";
        existing.to_account = rec.to_account || "";
        existing.status = rec.status || "معتمد";
        existing.sampleRecord = rec;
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
 * فحص الرصيد السالب عبر دفتر الحركات المؤرَّخ انطلاقاً من تاريخ الحركة المحدد
 * شاملاً جميع الأيام اللاحقة، حتى لا يُخفي توريد مستقبلي عجزاً سابقاً.
 * يشارك نفس منطق `isStockHoldingAccountSet` و`roundMetric` مع `computeWarehouseStockBalances`
 * ويطابق خادم `stockWarningHelper.js`.
 */
export function computeDatedStockWarning({
  records = [],
  accounts = [],
  accountSets = [],
  fromAccountId = "",
  itemId = "",
  neededBase = 0,
  transactionDate = "",
  skipId = "",
  factor = 1,
} = {}) {
  const fromId = normalizeText(fromAccountId);
  const itmId = normalizeText(itemId);
  const needed = Number(neededBase);
  if (!fromId || !itmId || !Number.isFinite(needed) || needed <= 0) return null;

  const fromAcc = (accounts || []).find((a) => a.id === fromId);
  if (!fromAcc) return null;
  const fromSet = (accountSets || []).find((s) => s.id === fromAcc.account_set)
    || fromAcc.expand?.account_set
    || null;
  if (!isStockHoldingAccountSet(fromSet)) return null;

  const txDateIso = toIsoDateString(transactionDate) || getTodayIsoDate();
  let openingBase = 0;
  const dayDeltas = new Map();
  const addDayDelta = (day, delta) => {
    dayDeltas.set(day, roundMetric((dayDeltas.get(day) || 0) + delta, 6));
  };

  for (const tx of records || []) {
    if (!tx || normalizeText(tx.status) !== "معتمد") continue;
    if (skipId && tx.id === skipId) continue;
    if (normalizeText(tx.item) !== itmId) continue;
    const qty = Number(tx.total_quantity) || 0;
    if (!qty) continue;
    let delta = 0;
    if (normalizeText(tx.to_account) === fromId) delta += qty;
    if (normalizeText(tx.from_account) === fromId) delta -= qty;
    if (!delta) continue;
    const dIso = toIsoDateString(tx.transaction_date);
    if (!dIso || dIso < txDateIso) {
      openingBase = roundMetric(openingBase + delta, 6);
    } else {
      addDayDelta(dIso, delta);
    }
  }

  // Capture available balance on txDateIso before adding the prospective issue.
  const availableOnDateBase = roundMetric(openingBase + (dayDeltas.get(txDateIso) || 0), 6);

  // Include the prospective outgoing movement on txDateIso.
  addDayDelta(txDateIso, -needed);

  const sortedDays = [...dayDeltas.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  let running = openingBase;
  let firstNegativeDate = "";
  let firstNegativeBalance = 0;
  let lowestNegativeDate = "";
  let lowestNegativeBalance = 0;

  for (const [day, delta] of sortedDays) {
    running = roundMetric(running + delta, 6);
    if (running < -0.0000005) {
      if (!firstNegativeDate) {
        firstNegativeDate = day;
        firstNegativeBalance = running;
      }
      if (!lowestNegativeDate || running < lowestNegativeBalance) {
        lowestNegativeDate = day;
        lowestNegativeBalance = running;
      }
    }
  }

  if (!firstNegativeDate) return null;

  const safeFactor = Number.isFinite(Number(factor)) && Number(factor) > 0 ? Number(factor) : 1;
  return {
    accountId: fromId,
    accountName: fromAcc.name || fromId,
    date: firstNegativeDate,
    balanceBase: firstNegativeBalance,
    balanceInUnit: roundMetric(firstNegativeBalance / safeFactor, 4),
    availableBeforeBase: availableOnDateBase,
    availableBeforeInUnit: roundMetric(availableOnDateBase / safeFactor, 4),
    minDate: lowestNegativeDate,
    minBalanceBase: lowestNegativeBalance,
    closingBalanceBase: running,
  };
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
  // Stock-holding locations are classified by the stable `is_stock_holding`
  // flag on their account set (warehouse / sales outlet / vehicle), not by
  // the editable display name — a renamed warehouse set still holds stock,
  // and a renamed non-stock set must not suddenly count as a warehouse.
  const setById = new Map((accountSets || []).filter((s) => s?.id).map((s) => [s.id, s]));
  const warehouseAccountIds = new Set();
  for (const acc of accounts) {
    const accSet = setById.get(acc.account_set) || acc.expand?.account_set || null;
    if (isStockHoldingAccountSet(accSet)) {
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
    } else if (rl && reorderPointBase > 0 && netBase <= (safetyStockBase > 0 ? safetyStockBase : 0)) {
      health = "critical";
      healthLabel = netBase === 0 ? "نفاد المخزون" : "دون حد الأمان";
    } else if (rl && reorderPointBase > 0 && netBase <= reorderPointBase) {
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

/**
 * مؤشرات لوحة الحركات اليومية من الحركات المعتمدة فقط.
 * التصنيف بنوع العملية الديناميكي عبر `tone` (sale/purchase) لا بالاسمين
 * الحرفيين، مع رجوع للأسماء «بيع/شراء» عند غياب سجل النوع. الحركة العكسية
 * تحمل نوع أصلها نفسه فتُحسب بعلامة سالبة (وعكس العكسية بموجبة ثانية)
 * بحسب عمق سلسلة العكس، فتنقص المبيعات/المشتريات بدل أن تزيدها، وتُطبَّق
 * العلامة نفسها على قيمة «حركات اليوم». الأعداد إجمالية (شامل العكسيات).
 */
export function computeDailyTransactionKpis({
  records = [],
  operationTypes = [],
  today = getTodayIsoDate(),
} = {}) {
  const recordsById = new Map(
    (records || []).filter((r) => r?.id).map((r) => [normalizeText(r.id), r])
  );
  const toneByTypeName = new Map();
  const saleTypeNames = [];
  const purchaseTypeNames = [];
  for (const op of operationTypes || []) {
    const opName = normalizeText(op?.name);
    if (!opName) continue;
    const tone = normalizeText(op?.tone).toLowerCase();
    toneByTypeName.set(opName, tone);
    // Same predicate as the aggregation below: a blank-tone type named
    // بيع/شراء is counted, so it must also appear in the card filters.
    if (tone === "sale" || (!tone && opName === "بيع")) saleTypeNames.push(opName);
    if (tone === "purchase" || (!tone && opName === "شراء")) purchaseTypeNames.push(opName);
  }

  const reversalSign = (record) => {
    let depth = 0;
    const seen = new Set();
    let current = record;
    while (current) {
      const link = normalizeText(current.reversed_transaction);
      if (!link || seen.has(link)) break;
      seen.add(link);
      depth += 1;
      current = recordsById.get(link) || null;
    }
    return depth % 2 === 0 ? 1 : -1;
  };

  let approvedCount = 0;
  let todayCount = 0;
  let todayValue = 0;
  let salesCount = 0;
  let salesValue = 0;
  let purchasesCount = 0;
  let purchasesValue = 0;

  for (const rec of records || []) {
    if (!rec || normalizeText(rec.status) !== "معتمد") continue;
    approvedCount += 1;
    const signedValue = reversalSign(rec) * (Number(rec.total_price) || 0);
    if (toIsoDateString(rec.transaction_date) === today) {
      todayCount += 1;
      todayValue = roundMetric(todayValue + signedValue);
    }
    const typeName = normalizeText(rec.transaction_type);
    const tone = toneByTypeName.get(typeName) || "";
    if (tone === "sale" || (!tone && typeName === "بيع")) {
      salesCount += 1;
      salesValue = roundMetric(salesValue + signedValue);
    } else if (tone === "purchase" || (!tone && typeName === "شراء")) {
      purchasesCount += 1;
      purchasesValue = roundMetric(purchasesValue + signedValue);
    }
  }

  return {
    approvedCount,
    todayCount,
    todayValue,
    salesCount,
    salesValue,
    purchasesCount,
    purchasesValue,
    saleTypeNames: saleTypeNames.length > 0 ? saleTypeNames : ["بيع"],
    purchaseTypeNames: purchaseTypeNames.length > 0 ? purchaseTypeNames : ["شراء"],
  };
}

/**
 * وصف "صف مقفل غير متغيّر" عند إعادة استيراد Excel: سجل معتمد أو ملغى
 * جاءت قيم صفه في الورقة مطابقة لقيمه المحفوظة، فيُتجاوز (لا فحص ولا حفظ)
 * بدل رفضه كمحاولة تعديل. الصفوف المتغيرة تبقى مرفوضة. سعر الوحدة لقوائم
 * الأسعار الاسترشادية مشتق آلياً وقد يكون فارغاً في الورقة فيُسمح بفراغه،
 * لكن أي سعر مُدخَل في الصف يُقارن بالمحفوظ؛ والسعر اليدوي وحقل سبب
 * الإلغاء يُقارنان حرفياً. أما الارتباط العكسي
 * فغير موجود كعمود في الورقة أصلاً: غياب الخاصية من سجل الورقة يعني
 * «غير مُدخَل» فيُتجاهل، بينما وجودها (حتى فارغاً) يُقارن حرفياً.
 */
export function isUnchangedLockedTransactionRecord(record, existingRecord) {
  if (!record || !existingRecord) return false;
  const lockedStatus = normalizeText(existingRecord.status);
  if (lockedStatus !== "معتمد" && lockedStatus !== "ملغى") return false;

  const sameText = (a, b) => normalizeText(a) === normalizeText(b);
  const recordDate = toIsoDateString(record.transaction_date);
  const existingDate = toIsoDateString(existingRecord.transaction_date);
  if (!recordDate || recordDate !== existingDate) return false;

  if (
    !sameText(toWesternDigits(record.transaction_number), toWesternDigits(existingRecord.transaction_number)) ||
    !sameText(record.transaction_type, existingRecord.transaction_type) ||
    !sameText(record.from_account, existingRecord.from_account) ||
    !sameText(record.to_account, existingRecord.to_account) ||
    !sameText(record.item, existingRecord.item) ||
    !sameText(record.unit, existingRecord.unit) ||
    !sameText(record.price_list, existingRecord.price_list) ||
    !sameText(record.status, existingRecord.status) ||
    !sameText(record.notes, existingRecord.notes) ||
    !sameText(record.cancel_reason, existingRecord.cancel_reason)
  ) {
    return false;
  }

  // The sheet has no reversed_transaction column: an absent property means
  // "not provided" (ignore it — the skip path makes no API call, so nothing
  // can be cleared), while a present-but-different value means the row changed.
  if (
    Object.prototype.hasOwnProperty.call(record, "reversed_transaction") &&
    !sameText(record.reversed_transaction, existingRecord.reversed_transaction)
  ) {
    return false;
  }

  if (roundMetric(parseTransactionNumberValue(record.quantity)) !== roundMetric(parseTransactionNumberValue(existingRecord.quantity))) {
    return false;
  }

  if (normalizeText(record.price_list || existingRecord.price_list) === "يدوي") {
    // Both prices must parse to finite numbers before comparing: a blank or
    // non-numeric sheet value is not the same as a saved price of 0
    // (roundMetric alone would map NaN to 0 and falsely match).
    const recordPrice = parseTransactionNumberValue(record.unit_price);
    const existingPrice = parseTransactionNumberValue(existingRecord.unit_price);
    if (!Number.isFinite(recordPrice) || !Number.isFinite(existingPrice)) {
      return false;
    }
    if (roundMetric(recordPrice) !== roundMetric(existingPrice)) {
      return false;
    }
  } else if (normalizeText(record.unit_price) !== "") {
    // Indicative lists: the sheet may leave the derived price blank, but a
    // supplied price is exported data — if it differs from the saved one
    // the row changed and must be rejected, not silently skipped.
    const recordPrice = parseTransactionNumberValue(record.unit_price);
    const existingPrice = parseTransactionNumberValue(existingRecord.unit_price);
    if (!Number.isFinite(recordPrice) || !Number.isFinite(existingPrice)) {
      return false;
    }
    if (roundMetric(recordPrice) !== roundMetric(existingPrice)) {
      return false;
    }
  }

  return true;
}

/**
 * مطابقة صف ورقة Excel بسجل موجود عند الاستيراد بوضع «تحديث الموجود»:
 * أولاً بالمعرّف الثابت للسجل إن حمله الصف (التصدير يتضمن عمود المعرف)،
 * فتعديل الحقول القابلة للتغيير (الكمية/التاريخ/الملاحظات/السعر) لا يكسر
 * المطابقة فيُبلَغ الصف كتعديل مرفوض على سجل مقفل بدل إنشائه مكرراً.
 * المعرف المُدخَل حاسم: إن لم يطابق أي سجل فلا رجوع للمفتاح المركّب
 * (قد يطابق سجلاً آخر خطأً) — ترفضه الصفحة في مسار الإنشاء.
 * للأوراق بلا معرف: مفتاح مركّب احتياطي يستثني الحقول القابلة للتغيير
 * عمداً (الكمية والسعر والملاحظات والحالة) — رقم العملية + التاريخ +
 * النوع + الحسابان + الصنف + الوحدة (الحسابات والصنف والوحدة تصل
 * كمعرّفات بعد تحويل أسمائها عند الربط).
 * صفوف «قيد الإنشاء» في نفس الاستيراد (معرّفات __pending_) لا تُطابَق.
 * تُعاد كل المطابقات: أكثر من واحدة تعني صفاً غامضاً يجب ألا يُكتَب
 * (انظر فحص الغموض في صفحة الاستيراد).
 */
export function findMatchingTransactionRecords(record, records = []) {
  if (!record || !Array.isArray(records)) return [];

  const sameText = (a, b) => normalizeText(a) === normalizeText(b);

  const sheetId = normalizeText(record.id);
  if (sheetId && !sheetId.startsWith("__pending_")) {
    return records.filter((r) => r && normalizeText(r.id) === sheetId);
  }

  const transactionNumber = normalizeText(toWesternDigits(record.transaction_number));
  if (!transactionNumber) return [];

  const recordDate = toIsoDateString(record.transaction_date);
  if (!recordDate) return [];

  return records.filter(
    (r) =>
      r &&
      !String(r.id || "").startsWith("__pending_") &&
      normalizeText(toWesternDigits(r.transaction_number)) === transactionNumber &&
      toIsoDateString(r.transaction_date) === recordDate &&
      sameText(r.transaction_type, record.transaction_type) &&
      sameText(r.from_account, record.from_account) &&
      sameText(r.to_account, record.to_account) &&
      sameText(r.item, record.item) &&
      sameText(r.unit, record.unit)
  );
}

export function findMatchingTransactionRecord(record, records = []) {
  return findMatchingTransactionRecords(record, records)[0] || null;
}

export function validateDailyTransactionPayload(
  payload,
  relations = [],
  editingId = null,
  existingRecord = null,
  { accounts = [], accountSets = [], operationTypes = [], records = [], items = [], itemSets = [] } = {}
) {
  if (editingId && existingRecord) {
    const origStatus = normalizeText(existingRecord.status);
    if (origStatus === "ملغى") {
      return "لا يمكن تعديل حركة ملغاة للحفاظ على مسار المراجعة (Audit Trail).";
    }
    if (origStatus === "معتمد") {
      return "لا يمكن تعديل الحركة المعتمدة أو إلغاؤها مباشرة؛ إنشاء حركة عكسية هو السبيل الوحيد لتصحيحها.";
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

  if (dateStr > getTomorrowIsoDate()) {
    return "لا يمكن تسجيل حركة بتاريخ مستقبلي.";
  }

  if (!status || !TRANSACTION_STATUSES.some((s) => s.value === status)) {
    return "يرجى اختيار حالة حركة صالحة (مسودة / معتمد / ملغى).";
  }

  if (!editingId && status === "ملغى") {
    return "لا يمكن إنشاء حركة بحالة ملغاة مباشرة؛ أنشئها مسودة ثم ألغِها بسبب موثّق.";
  }

  if (status === "ملغى" && !cancelReason) {
    return "يجب إدخال سبب الإلغاء الموثق.";
  }

  const matchedOp = findOperationTypeRecord(operationTypes, transactionType);

  if (!transactionType) {
    return "يرجى اختيار نوع العملية.";
  }
  if (!matchedOp) {
    return "نوع العملية المختار غير معرّف في جدول أنواع العمليات.";
  }
  // Revalidate on approval too: a draft created while the type was active
  // must not be approvable after the type was deactivated (genuine
  // reversals are exempt — they only undo an already-posted movement).
  const isApprovingDraft = Boolean(
    editingId &&
    existingRecord &&
    normalizeText(existingRecord.status) === "مسودة" &&
    status === "معتمد"
  );
  const introducesPosting = !editingId || isApprovingDraft;
  if (
    introducesPosting &&
    !normalizeText(payload.reversed_transaction) &&
    matchedOp.is_active === false
  ) {
    return "نوع العملية المختار معطّل حالياً.";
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

  // An exact mirror of a posted target (including a reversal of a
  // reversal, whose direction matches the type definition again) is
  // exempt from the swapped-set, disabled-account, and disabled-item
  // tests -- mirroring is re-validated against the target itself by the
  // server. A record merely carrying a reversed_transaction link is NOT
  // exempt unless it actually mirrors that target.
  const reversedId = normalizeText(payload.reversed_transaction);
  const reversalTarget = reversedId
    ? (Array.isArray(records) ? records : []).find((r) => r && normalizeText(r.id) === reversedId)
    : null;
  const isExactMirror = Boolean(
    reversalTarget &&
    fromAccount === normalizeText(reversalTarget.to_account) &&
    toAccount === normalizeText(reversalTarget.from_account) &&
    item === normalizeText(reversalTarget.item) &&
    unit === normalizeText(reversalTarget.unit) &&
    parseTransactionNumberValue(payload.quantity) === Number(reversalTarget.quantity)
  );

  if (accounts.length > 0) {
    const isReversal = Boolean(normalizeText(payload.reversed_transaction));
    const fromAccObj = accounts.find((a) => a.id === fromAccount);
    const toAccObj = accounts.find((a) => a.id === toAccount);

    const allowedFromIds = getAllowedAccountSetIdsForTransaction(transactionType, "from", {
      operationTypes,
      isReversal,
    });
    const allowedToIds = getAllowedAccountSetIdsForTransaction(transactionType, "to", {
      operationTypes,
      isReversal,
    });

    // (isExactMirror is computed above this block and shared with the
    // disabled-account/item checks below.)
    // A type whose allowed sets were never configured must not silently
    // accept any account: block new postings/approvals until it is set up
    // (exact reversal mirrors are exempt — the server revalidates them
    // against their target).
    if (
      introducesPosting &&
      !isExactMirror &&
      ((Array.isArray(allowedFromIds) && allowedFromIds.length === 0) ||
        (Array.isArray(allowedToIds) && allowedToIds.length === 0))
    ) {
      return `نوع العملية "${transactionType}" غير مهيأ بعد: لم تُحدَّد فئات الحسابات المسموحة لجميع الجهات؛ أكمل إعداد النوع أولاً.`;
    }

    // Disabled accounts block when a posting is introduced (new record
    // or draft approval) and when an existing draft's account is changed
    // to a disabled one — the same changed-account condition the server
    // uses — while an unchanged account on a draft stays editable. Exact
    // reversal mirrors are exempt.
    const fromAccountChanged =
      introducesPosting ||
      Boolean(editingId && existingRecord && normalizeText(existingRecord.from_account) !== fromAccount);
    const toAccountChanged =
      introducesPosting ||
      Boolean(editingId && existingRecord && normalizeText(existingRecord.to_account) !== toAccount);
    if (!isExactMirror) {
      if (fromAccountChanged && fromAccObj && fromAccObj.is_active === false) {
        return `حساب المصدر "${fromAccObj.name}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`;
      }
      if (toAccountChanged && toAccObj && toAccObj.is_active === false) {
        return `حساب الوجهة "${toAccObj.name}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`;
      }
    }
    if (!isExactMirror && fromAccObj && Array.isArray(allowedFromIds) && allowedFromIds.length > 0) {
      if (!allowedFromIds.includes(fromAccObj.account_set)) {
        const fromSet = getAccountSetName(fromAccObj, accountSets);
        return `حساب المصدر "${fromAccObj.name}" (${fromSet}) غير صالح لنوع العملية "${transactionType}".`;
      }
    }
    if (!isExactMirror && toAccObj && Array.isArray(allowedToIds) && allowedToIds.length > 0) {
      if (!allowedToIds.includes(toAccObj.account_set)) {
        const toSet = getAccountSetName(toAccObj, accountSets);
        return `حساب الوجهة "${toAccObj.name}" (${toSet}) غير صالح لنوع العملية "${transactionType}".`;
      }
    }
  }

  if (!item) {
    return "يرجى اختيار الصنف.";
  }

  // A disabled item — or a disabled item category — cannot start a new
  // posting or be approved into one (exact reversal mirrors exempt, as
  // on the server); skipped when the caller supplied no items context.
  // The category comes from the optional itemSets context or the item's
  // expanded item_set (items are listed with expand=item_set).
  if (introducesPosting && !isExactMirror && (items || []).length > 0) {
    const itemObj = items.find((i) => i && normalizeText(i.id) === item);
    if (itemObj) {
      if (itemObj.is_active === false) {
        return `الصنف "${itemObj.name || item}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`;
      }
      const itemSetObj =
        (itemSets || []).find((s) => s && normalizeText(s.id) === normalizeText(itemObj.item_set)) ||
        itemObj.expand?.item_set ||
        null;
      if (itemSetObj && itemSetObj.is_active === false) {
        return `فئة الصنف "${itemSetObj.name || itemObj.item_set}" معطّلة حالياً؛ لا يمكن تسجيل حركة جديدة على أصنافها.`;
      }
    }
  }

  if (!unit) {
    return "يرجى اختيار الوحدة المرتبطة بالصنف.";
  }

  const relation = findItemUnitRelation(relations, item, unit);
  if (!relation) {
    return "الوحدة المختارة غير مرتبطة بهذا الصنف في جدول علاقة الأصناف بالوحدات.";
  }

  const relationFactor = Number(relation.conversion_factor);
  if (!Number.isFinite(relationFactor) || relationFactor <= 0) {
    return "معامل التحويل المسجل لهذه الوحدة غير صالح.";
  }

  // Snapshot precedence (mirrors the server hook): editing an existing
  // record whose item/unit are unchanged keeps the economics saved on that
  // record (see the indicative-price exemption below and the snapshot-aware
  // request body), even if the relation was edited after entry. Only
  // brand-new movements (or changed item/unit) use the current relation.
  const sameItemUnitAsExisting = Boolean(
    editingId &&
    existingRecord &&
    normalizeText(existingRecord.item) === item &&
    normalizeText(existingRecord.unit) === unit
  );
  const quantity = parseTransactionNumberValue(payload.quantity);
  if (Number.isNaN(quantity) || quantity <= 0) {
    return "يرجى إدخال كمية صالحة أكبر من 0.";
  }

  // Stock availability is intentionally NOT hard-checked here: the server
  // replays the full chronological ledger (with same-day netting and the
  // pre-existing-negativity attribution) and is the only authority. A
  // client mirror using the current balance diverged from that rule
  // (backdated approvals, bulk receipt+issue batches, legacy negative
  // days) and could block movements the server accepts. Save-time server
  // errors surface through the existing error banners/reports.

  if (!priceList || !PRICE_LIST_OPTIONS.some((p) => p.value === priceList)) {
    return "يرجى اختيار قائمة الأسعار.";
  }

  if (priceList === "يدوي") {
    const manualPrice = parseOptionalTransactionNumberValue(payload.unit_price);
    if (manualPrice === null || Number.isNaN(manualPrice) || manualPrice < 0) {
      return "عند اختيار السعر اليدوي، يرجى إدخال سعر وحدة صالح (أكبر من أو يساوي 0).";
    }
  } else {
    // A draft whose price list is unchanged keeps the indicative price
    // frozen on the record (server snapshot precedence), so a relation
    // price cleared afterwards must not block editing/approving it.
    const frozenIndicativePrice =
      sameItemUnitAsExisting && normalizeText(existingRecord?.price_list) === priceList
        ? Number(existingRecord?.unit_price)
        : NaN;
    if (!(Number.isFinite(frozenIndicativePrice) && frozenIndicativePrice > 0)) {
      const indicativePrice = resolvePriceFromRelation(relation, priceList);
      if (indicativePrice === null) {
        return `"${priceList}" غير متاح لهذه الوحدة في جدول علاقة الأصناف بالوحدات.`;
      }
    }
  }

  // Invoice header consistency: lines sharing one transaction number must
  // agree on date, type and both accounts with the group's canonical
  // (earliest-created, then id) line. The canonical line may not change
  // that header alone while approved siblings exist (their header is
  // frozen); notes-only edits and all-draft groups stay editable, and a
  // uniform change goes through bulk edit. Cancelled lines and
  // cancellations are exempt. The server enforces the same rules
  // authoritatively, including closure of fully-cancelled numbers.
  if (transactionNumber && status !== "ملغى" && Array.isArray(records) && records.length > 0) {
    const createdKey = (r) => normalizeText(r?.created) || "9999-12-31T23:59:59.000Z";
    const selfEntry = {
      id: editingId || "__new__",
      created: existingRecord?.created || "",
      transaction_date: dateStr,
      transaction_type: transactionType,
      from_account: fromAccount,
      to_account: toAccount,
    };
    const group = [
      selfEntry,
      ...records.filter(
        (r) =>
          r &&
          normalizeText(r.id) !== normalizeText(selfEntry.id) &&
          normalizeText(r.transaction_number) === transactionNumber &&
          normalizeText(r.status) !== "ملغى"
      ),
    ].sort((a, b) => {
      if (createdKey(a) !== createdKey(b)) return createdKey(a) < createdKey(b) ? -1 : 1;
      const idA = normalizeText(a.id);
      const idB = normalizeText(b.id);
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    });
    const canonical = group[0];
    if (canonical && normalizeText(canonical.id) === normalizeText(selfEntry.id)) {
      const headerChangedVsExisting = Boolean(
        existingRecord &&
        (dateStr !== toIsoDateString(existingRecord.transaction_date) ||
          transactionType !== normalizeText(existingRecord.transaction_type) ||
          fromAccount !== normalizeText(existingRecord.from_account) ||
          toAccount !== normalizeText(existingRecord.to_account))
      );
      const hasApprovedSibling = group.some(
        (r) => normalizeText(r.id) !== normalizeText(selfEntry.id) && normalizeText(r.status) === "معتمد"
      );
      if (headerChangedVsExisting && hasApprovedSibling) {
        return "لا يمكن تغيير ترويسة الفاتورة من بندها الأقدم وحده بينما توجد بنود معتمدة في نفس الفاتورة؛ غيّر الترويسة عبر التعديل الجماعي لكل بنود الفاتورة.";
      }
    } else if (canonical) {
      const headerMismatch =
        toIsoDateString(canonical.transaction_date) !== dateStr ||
        normalizeText(canonical.transaction_type) !== transactionType ||
        normalizeText(canonical.from_account) !== fromAccount ||
        normalizeText(canonical.to_account) !== toAccount;
      if (headerMismatch) {
        return "بنود نفس رقم العملية يجب أن تتفق في التاريخ ونوع العملية وحسابي المصدر والوجهة مع ترويسة الفاتورة القائمة.";
      }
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
  { relations = [], accounts = [], accountSets = [], operationTypes = [], records = [], items = [], itemSets = [] } = {}
) {
  const guard = getDailyTransactionsBulkEditGuard(selectedRows);
  if (guard) return guard;

  // Validate each row against the patched headers of the other selected
  // rows, so a uniform header change (date/type/accounts) for a whole
  // invoice is checked against the post-patch group, not the stale one.
  const selectedIds = new Set((selectedRows || []).map((r) => normalizeText(r?.id)));
  const effectiveRecords = (records || []).map((r) =>
    r && selectedIds.has(normalizeText(r.id)) ? { ...r, ...patch } : r
  );

  for (const row of selectedRows) {
    const err = validateDailyTransactionPayload(
      { ...row, ...patch },
      relations,
      row.id,
      row,
      { accounts, accountSets, operationTypes, records: effectiveRecords, items, itemSets }
    );
    if (err) return err;
  }
  return null;
}

function buildDailyTransactionBody(data, relations = [], existingRecord = null) {
  const dateStr = toIsoDateString(data.transaction_date) || getTodayIsoDate();
  const item = normalizeText(data.item);
  const unit = normalizeText(data.unit);
  const relation = findItemUnitRelation(relations, item, unit);
  // Snapshot precedence (mirrors the server hook): when updating a record
  // whose item/unit are unchanged, send its saved factor/indicative price
  // instead of the relation's current values. The server enforces the same
  // precedence authoritatively; this keeps the submitted body consistent
  // with what the user saw and approved in the form.
  const sameItemUnitAsExisting = Boolean(
    existingRecord && normalizeText(existingRecord.item) === item && normalizeText(existingRecord.unit) === unit
  );
  const frozenFactor = sameItemUnitAsExisting ? Number(existingRecord.conversion_factor) : NaN;
  const conversionFactor =
    Number.isFinite(frozenFactor) && frozenFactor > 0
      ? frozenFactor
      : relation
        ? Number(relation.conversion_factor)
        : parseTransactionNumberValue(data.conversion_factor);
  const quantity = parseTransactionNumberValue(data.quantity);
  const priceList = normalizeText(data.price_list);

  let unitPrice = 0;
  if (priceList === "يدوي") {
    const parsedManual = parseOptionalTransactionNumberValue(data.unit_price);
    unitPrice = parsedManual === null || Number.isNaN(parsedManual) ? 0 : parsedManual;
  } else {
    const frozenPrice =
      sameItemUnitAsExisting && normalizeText(existingRecord?.price_list) === priceList
        ? Number(existingRecord?.unit_price)
        : NaN;
    if (Number.isFinite(frozenPrice) && frozenPrice > 0) {
      unitPrice = frozenPrice;
    } else {
      const resolved = resolvePriceFromRelation(relation, priceList);
      unitPrice = resolved !== null ? resolved : 0;
    }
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

  async update(id, data, relations = [], existingRecord = null) {
    // When this update approves a draft, bind it to the version the caller
    // saw (existingRecord.updated) via a header the server can verify —
    // PocketBase sanitizes the autodate `updated` body field, so it
    // cannot carry the token.
    const approvesDraft =
      normalizeText(existingRecord?.status) === "مسودة" && normalizeText(data?.status) === "معتمد";
    const options =
      approvesDraft && existingRecord?.updated
        ? { headers: { "X-Expected-Updated": String(existingRecord.updated) } }
        : {};
    return pbClient.update("dailyTransactions", id, buildDailyTransactionBody(data, relations, existingRecord), options);
  },

  async approve(record) {
    return pbClient.update(
      "dailyTransactions",
      record.id,
      { status: "معتمد" },
      record?.updated ? { headers: { "X-Expected-Updated": String(record.updated) } } : {}
    );
  },

  async cancelDocumented(record, cancelReason) {
    const reason = normalizeText(cancelReason);
    if (!reason) {
      throw new Error("يجب إدخال سبب الإلغاء الموثق.");
    }
    const currentStatus = normalizeText(record?.status);
    if (currentStatus === "معتمد") {
      throw new Error("لا يمكن إلغاء حركة معتمدة؛ لتصحيحها أو إبطال أثرها أنشئ حركة عكسية موثّقة بدلاً من الإلغاء.");
    }
    if (currentStatus === "ملغى") {
      throw new Error("الحركة ملغاة بالفعل ولا يمكن إلغاؤها مرة أخرى.");
    }
    return pbClient.update("dailyTransactions", record.id, {
      status: "ملغى",
      cancel_reason: reason,
    });
  },

  async createReversal(
    originalRecord,
    { relations = [], records = [], transactionDate = getTodayIsoDate(), reason = "", status = "مسودة" } = {}
  ) {
    if (!originalRecord || normalizeText(originalRecord.status) !== "معتمد") {
      throw new Error("يمكن إنشاء حركة عكسية للحركات المعتمدة فقط.");
    }
    const cleanReason = normalizeText(reason);
    if (!cleanReason) {
      throw new Error("سبب إنشاء الحركة العكسية مطلوب.");
    }
    const isoDate = toIsoDateString(transactionDate);
    if (!isoDate) {
      throw new Error("يرجى إدخال تاريخ صالح للحركة العكسية.");
    }
    if (isoDate > getTomorrowIsoDate()) {
      throw new Error("لا يمكن تسجيل حركة بتاريخ مستقبلي.");
    }
    const originalDate = toIsoDateString(originalRecord.transaction_date);
    if (originalDate && isoDate < originalDate) {
      throw new Error("لا يمكن أن يسبق تاريخ الحركة العكسية تاريخ الحركة الأصلية.");
    }
    const hasActiveReversal = (Array.isArray(records) ? records : []).some(
      (r) => normalizeText(r?.reversed_transaction) === normalizeText(originalRecord.id) && normalizeText(r?.status) !== "ملغى"
    );
    if (hasActiveReversal) {
      throw new Error("تم إنشاء حركة عكسية لهذه الحركة مسبقاً.");
    }
    const targetStatus = normalizeText(status) === "معتمد" ? "معتمد" : "مسودة";
    const nextNumber = generateNextTransactionNumber(records, transactionDate);
    const reversalNote = `حركة عكسية للحركة ${originalRecord.transaction_number} — ${cleanReason}`;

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
          status: targetStatus,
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
