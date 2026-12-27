import { formatDateDmy, normalizeSearchText, normalizeText, parseDateToIso, toWesternDigits } from "./format.js";

/**
 * محرك موحّد وقابل لإعادة الاستخدام للبحث والترتيب والتصفية (Sorting & Filtering)
 * على مستوى الأعمدة والبحث العام في كافة جداول النظام.
 */

export const FILTER_OPERATORS = {
  text: [
    { id: "contains", label: "يحتوي على", needsValue: true },
    { id: "notContains", label: "لا يحتوي على", needsValue: true },
    { id: "equals", label: "يطابق تماماً", needsValue: true },
    { id: "startsWith", label: "يبدأ بـ", needsValue: true },
    { id: "empty", label: "فارغ", needsValue: false },
    { id: "notEmpty", label: "غير فارغ", needsValue: false },
  ],
  number: [
    { id: "eq", label: "يساوي (=)", needsValue: true },
    { id: "neq", label: "لا يساوي (≠)", needsValue: true },
    { id: "gt", label: "أكبر من (>)", needsValue: true },
    { id: "gte", label: "أكبر أو يساوي (≥)", needsValue: true },
    { id: "lt", label: "أصغر من (<)", needsValue: true },
    { id: "lte", label: "أصغر أو يساوي (≤)", needsValue: true },
    { id: "between", label: "بين قيمتين", needsValue: true, needsRange: true },
    { id: "empty", label: "فارغ", needsValue: false },
    { id: "notEmpty", label: "غير فارغ", needsValue: false },
  ],
  date: [
    { id: "eq", label: "في تاريخ", needsValue: true },
    { id: "before", label: "قبل تاريخ", needsValue: true },
    { id: "after", label: "بعد تاريخ", needsValue: true },
    { id: "between", label: "بين تاريخين", needsValue: true, needsRange: true },
    { id: "empty", label: "فارغ", needsValue: false },
    { id: "notEmpty", label: "غير فارغ", needsValue: false },
  ],
  boolean: [
    { id: "in", label: "ضمن القيم المحددة", needsValues: true },
  ],
  enum: [
    { id: "in", label: "ضمن القيم المحددة", needsValues: true },
  ],
};

export function getDefaultOperator(type = "text") {
  if (type === "number" || type === "date") return "eq";
  if (type === "boolean" || type === "enum") return "in";
  return "contains";
}

export function getFilterOperatorsForType(type = "text") {
  return FILTER_OPERATORS[type] || FILTER_OPERATORS.text;
}

export function getColumnRawValue(row, col) {
  if (typeof col.accessor === "function") {
    return col.accessor(row);
  }
  if (typeof col.getValue === "function") {
    return col.getValue(row);
  }
  return row?.[col.key];
}

function getColumnFilterValue(row, col) {
  if (typeof col.filterValue === "function") {
    return col.filterValue(row);
  }
  return getColumnRawValue(row, col);
}

function getColumnSortValue(row, col) {
  if (typeof col.sortValue === "function") {
    return col.sortValue(row);
  }
  return getColumnRawValue(row, col);
}

function isEmptyValue(val) {
  if (val === null || val === undefined) return true;
  if (typeof val === "string") return normalizeText(val) === "";
  return false;
}

function toNormalizedString(val) {
  if (val === null || val === undefined) return "";
  return normalizeText(toWesternDigits(String(val))).toLowerCase();
}

function toSearchString(val) {
  if (val === null || val === undefined) return "";
  if (Array.isArray(val)) {
    return val
      .map((item) => toSearchString(item))
      .filter(Boolean)
      .join(" ");
  }
  if (typeof val === "object") return "";
  return normalizeSearchText(val);
}

function getColumnSearchCandidates(row, col) {
  if (typeof col.searchValue === "function") {
    const sv = toSearchString(col.searchValue(row));
    return sv ? [sv] : [];
  }

  const rawValues = [];
  const displayVal = getColumnRawValue(row, col);
  if (!isEmptyValue(displayVal)) {
    rawValues.push(displayVal);
  }

  const hasDisplayFn = typeof col.accessor === "function" || typeof col.getValue === "function";
  const filterVal = typeof col.filterValue === "function" ? col.filterValue(row) : undefined;
  const colType = col.type || "text";

  if (colType === "date") {
    for (const v of [displayVal, filterVal]) {
      if (isEmptyValue(v)) continue;
      const dmy = formatDateDmy(v);
      const iso = parseDateToIso(v);
      if (dmy) rawValues.push(dmy);
      if (iso) rawValues.push(iso);
    }
  }

  if (Array.isArray(col.filterOptions) && col.filterOptions.length > 0) {
    for (const v of [displayVal, filterVal]) {
      if (isEmptyValue(v)) continue;
      const opt = col.filterOptions.find((o) => String(o.value) === String(v));
      if (opt?.label) rawValues.push(opt.label);
    }
  }

  // Only include filterValue as searchable text when there is no display accessor/getValue
  // and the column is not an ID-backed enum/boolean (avoids matching random PocketBase IDs).
  if (
    !hasDisplayFn &&
    typeof col.filterValue === "function" &&
    !isEmptyValue(filterVal) &&
    colType !== "enum" &&
    colType !== "boolean"
  ) {
    rawValues.push(filterVal);
  }

  const seen = new Set();
  const out = [];
  for (const val of rawValues) {
    const s = toSearchString(val);
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function parseNumeric(val) {
  if (val === null || val === undefined || val === "") return NaN;
  if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
  const cleaned = toWesternDigits(String(val)).replace(/,/g, "").trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

function parseDateDayMs(val) {
  if (val === null || val === undefined || val === "") return NaN;
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return NaN;
    return Date.UTC(val.getFullYear(), val.getMonth(), val.getDate());
  }
  const iso = parseDateToIso(val);
  if (iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }
  const str = toWesternDigits(String(val)).trim();
  if (!str) return NaN;
  const ts = Date.parse(str);
  if (Number.isNaN(ts)) return NaN;
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * يتحقق مما إذا كانت تصفية العمود تحتوي على شرط فعّال.
 */
export function isFilterSpecActive(col, spec) {
  if (!spec) return false;
  const op = spec.operator || getDefaultOperator(col?.type);

  if (op === "empty" || op === "notEmpty") return true;

  if (op === "in") {
    return Array.isArray(spec.values) && spec.values.length > 0;
  }

  if (op === "between") {
    return !isEmptyValue(spec.value) || !isEmptyValue(spec.valueTo);
  }

  return !isEmptyValue(spec.value);
}

/**
 * يطابق صفاً واحداً مع فلتر عمود محدد.
 */
export function matchesColumnFilter(row, col, spec) {
  if (!isFilterSpecActive(col, spec)) return true;

  const type = col.type || "text";
  const op = spec.operator || getDefaultOperator(type);
  const raw = getColumnFilterValue(row, col);

  if (op === "empty") return isEmptyValue(raw);
  if (op === "notEmpty") return !isEmptyValue(raw);

  if (type === "boolean" || type === "enum" || op === "in") {
    const selected = Array.isArray(spec.values)
      ? spec.values
      : !isEmptyValue(spec.value)
        ? [spec.value]
        : [];
    if (selected.length === 0) return true;
    return selected.some((candidate) => {
      if (typeof raw === "boolean" || typeof candidate === "boolean") {
        return String(raw) === String(candidate);
      }
      return toNormalizedString(raw) === toNormalizedString(candidate);
    });
  }

  if (type === "number") {
    const num = parseNumeric(raw);
    if (Number.isNaN(num)) return false;

    const target = parseNumeric(spec.value);
    const targetTo = parseNumeric(spec.valueTo);

    switch (op) {
      case "eq":
        return !Number.isNaN(target) && num === target;
      case "neq":
        return !Number.isNaN(target) && num !== target;
      case "gt":
        return !Number.isNaN(target) && num > target;
      case "gte":
        return !Number.isNaN(target) && num >= target;
      case "lt":
        return !Number.isNaN(target) && num < target;
      case "lte":
        return !Number.isNaN(target) && num <= target;
      case "between": {
        const minOk = Number.isNaN(target) || num >= target;
        const maxOk = Number.isNaN(targetTo) || num <= targetTo;
        return minOk && maxOk;
      }
      default:
        return true;
    }
  }

  if (type === "date") {
    const dayMs = parseDateDayMs(raw);
    if (Number.isNaN(dayMs)) return false;

    const target = parseDateDayMs(spec.value);
    const targetTo = parseDateDayMs(spec.valueTo);

    switch (op) {
      case "eq":
        return !Number.isNaN(target) && dayMs === target;
      case "before":
        return !Number.isNaN(target) && dayMs < target;
      case "after":
        return !Number.isNaN(target) && dayMs > target;
      case "between": {
        const minOk = Number.isNaN(target) || dayMs >= target;
        const maxOk = Number.isNaN(targetTo) || dayMs <= targetTo;
        return minOk && maxOk;
      }
      default:
        return true;
    }
  }

  // Text comparison (default) — Arabic-normalized for consistent matching
  const hay = normalizeSearchText(raw);
  const needle = normalizeSearchText(spec.value);
  if (!needle) return true;

  switch (op) {
    case "contains":
      return hay.includes(needle);
    case "notContains":
      return !hay.includes(needle);
    case "equals":
      return hay === needle;
    case "startsWith":
      return hay.startsWith(needle);
    default:
      return hay.includes(needle);
  }
}

/**
 * يطابق صفاً واحداً مع البحث العام السريع عبر كل الأعمدة القابلة للبحث.
 * يدعم:
 * - تطبيع النصوص العربية والأرقام الهندية/العربية
 * - searchValue / accessor / getValue / تسميات filterOptions (enum & boolean)
 * - البحث بالتاريخ بصيغتي DD/MM/YYYY و YYYY-MM-DD
 * - البحث بعدة كلمات عبر أكثر من عمود معاً دون مطابقة مُعرّفات قاعدة البيانات العشوائية
 */
export function matchesGlobalSearch(row, columns, query) {
  const needle = normalizeSearchText(query);
  if (!needle) return true;

  const allCandidates = [];
  for (const col of columns) {
    if (col.searchable === false) continue;
    const candidates = getColumnSearchCandidates(row, col);
    for (const c of candidates) {
      if (c.includes(needle)) return true;
      allCandidates.push(c);
    }
  }

  const tokens = needle.split(" ").filter(Boolean);
  if (tokens.length > 1 && allCandidates.length > 0) {
    return tokens.every((tok) => allCandidates.some((c) => c.includes(tok)));
  }

  return false;
}

/**
 * مقارنة صفين حسب عمود محدد واتجاه الترتيب.
 * القيم الفارغة توضع دائماً في نهاية الترتيب لوضوح القراءة.
 */
export function compareRows(a, b, col, direction = "asc") {
  const rawA = getColumnSortValue(a, col);
  const rawB = getColumnSortValue(b, col);

  const emptyA = isEmptyValue(rawA);
  const emptyB = isEmptyValue(rawB);
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1;
  if (emptyB) return -1;

  const factor = direction === "desc" ? -1 : 1;
  const type = col.type || "text";

  if (type === "number") {
    const numA = parseNumeric(rawA);
    const numB = parseNumeric(rawB);
    if (Number.isNaN(numA) && Number.isNaN(numB)) return 0;
    if (Number.isNaN(numA)) return 1;
    if (Number.isNaN(numB)) return -1;
    return (numA - numB) * factor;
  }

  if (type === "date") {
    const tsA = Date.parse(String(rawA));
    const tsB = Date.parse(String(rawB));
    if (Number.isNaN(tsA) && Number.isNaN(tsB)) return 0;
    if (Number.isNaN(tsA)) return 1;
    if (Number.isNaN(tsB)) return -1;
    return (tsA - tsB) * factor;
  }

  if (type === "boolean") {
    const boolA = rawA ? 1 : 0;
    const boolB = rawB ? 1 : 0;
    return (boolA - boolB) * factor;
  }

  const strA = normalizeText(toWesternDigits(String(rawA)));
  const strB = normalizeText(toWesternDigits(String(rawB)));
  return strA.localeCompare(strB, "ar", { numeric: true, sensitivity: "base" }) * factor;
}

/**
 * يستخرج القيم الفريدة لعمود معين لاستخدامها في قوائم الاختيار السريع.
 */
export function getDistinctColumnValues(rows, col) {
  if (Array.isArray(col.filterOptions) && col.filterOptions.length > 0) {
    return col.filterOptions.map((opt) => ({
      value: opt.value,
      label: opt.label,
    }));
  }

  const seen = new Map();
  for (const row of rows) {
    const raw = getColumnFilterValue(row, col);
    if (isEmptyValue(raw)) continue;
    const key = typeof raw === "boolean" ? String(raw) : toNormalizedString(raw);
    if (!seen.has(key)) {
      seen.set(key, {
        value: raw,
        label: String(raw),
      });
    }
  }

  return [...seen.values()].sort((a, b) =>
    a.label.localeCompare(b.label, "ar", { numeric: true, sensitivity: "base" })
  );
}

/**
 * يطبّق البحث العام وفلاتر الأعمدة والترتيب على مجموعة صفوف.
 */
export function processTableData(rows = [], { columns = [], search = "", filters = {}, sort = null } = {}) {
  const columnMap = new Map(columns.map((c) => [c.key, c]));

  const activeFilters = Object.entries(filters || {}).filter(([key, spec]) => {
    const col = columnMap.get(key);
    return col && isFilterSpecActive(col, spec);
  });

  const filtered = rows.filter((row) => {
    if (!matchesGlobalSearch(row, columns, search)) return false;
    for (const [key, spec] of activeFilters) {
      const col = columnMap.get(key);
      if (col && !matchesColumnFilter(row, col, spec)) {
        return false;
      }
    }
    return true;
  });

  let sorted = filtered;
  if (sort?.key && sort?.direction) {
    const sortCol = columnMap.get(sort.key);
    if (sortCol && sortCol.sortable !== false) {
      sorted = [...filtered].sort((a, b) => compareRows(a, b, sortCol, sort.direction));
    }
  }

  return {
    items: sorted,
    totalCount: rows.length,
    filteredCount: sorted.length,
    activeFilterCount: activeFilters.length,
  };
}

/**
 * ينشئ نصاً وصفياً مختصراً لشريحة الفلتر النشط.
 */
export function formatFilterChipLabel(col, spec) {
  if (!col || !spec) return "";
  const type = col.type || "text";
  const op = spec.operator || getDefaultOperator(type);
  const ops = getFilterOperatorsForType(type);
  const opMeta = ops.find((o) => o.id === op);

  if (op === "empty" || op === "notEmpty") {
    return `${col.label}: ${opMeta?.label || op}`;
  }

  if (op === "in" && Array.isArray(spec.values)) {
    const labels = spec.values.map((val) => {
      if (Array.isArray(col.filterOptions)) {
        const opt = col.filterOptions.find((o) => String(o.value) === String(val));
        if (opt) return opt.label;
      }
      return String(val);
    });
    return `${col.label}: ${labels.join("، ")}`;
  }

  const fmtVal = (v) => (type === "date" ? (formatDateDmy(v) || v) : v);

  if (op === "between") {
    const from = !isEmptyValue(spec.value) ? fmtVal(spec.value) : "…";
    const to = !isEmptyValue(spec.valueTo) ? fmtVal(spec.valueTo) : "…";
    return `${col.label}: من ${from} إلى ${to}`;
  }

  const opShort = opMeta?.label || "";
  return `${col.label} (${opShort}): "${fmtVal(spec.value)}"`;
}

/**
 * يحسب الحقول المتطابقة القيم بين العناصر المحددة لدعم التعديل الجماعي الآمن.
 * الحقول ذات القيم المتطابقة فقط تكون قابلة للتعديل، بينما تُقفل الحقول المختلفة أو الفريدة.
 */
export function getBulkMatchingFields(selectedRows = [], fieldDefs = []) {
  if (!Array.isArray(selectedRows) || selectedRows.length === 0) {
    return [];
  }

  const normalizeCompareVal = (val, type) => {
    if (val === null || val === undefined || val === "") return "";
    if (Array.isArray(val) || type === "multi-enum") {
      const list = Array.isArray(val) ? val : [val];
      return [...new Set(list.map((v) => normalizeText(String(v ?? ""))).filter(Boolean))]
        .sort()
        .join("\u0001");
    }
    if (type === "boolean") return Boolean(val);
    if (type === "number") {
      const n = Number(val);
      return Number.isFinite(n) ? n : "";
    }
    return normalizeText(String(val));
  };

  return fieldDefs.map((field) => {
    const type = field.type || "text";
    const getVal = (row) => (typeof field.accessor === "function" ? field.accessor(row) : row?.[field.key]);

    if (selectedRows.length > 1 && field.unique) {
      return {
        ...field,
        editable: false,
        sharedValue: null,
        reason: "حقل فريد يختلف بين السجلات",
      };
    }

    const firstRaw = getVal(selectedRows[0]);
    const firstNorm = normalizeCompareVal(firstRaw, type);
    const allMatch = selectedRows.every((row) => normalizeCompareVal(getVal(row), type) === firstNorm);

    if (!allMatch) {
      return {
        ...field,
        editable: false,
        sharedValue: null,
        reason: "قيم غير متطابقة بين العناصر المحددة",
      };
    }

    let sharedValue;
    if (firstRaw === undefined || firstRaw === null) {
      sharedValue = type === "boolean" ? true : type === "multi-enum" ? [] : "";
    } else {
      sharedValue = Array.isArray(firstRaw) ? [...firstRaw] : firstRaw;
    }

    return {
      ...field,
      editable: true,
      sharedValue,
      reason: null,
    };
  });
}

/**
 * تقسيم النتائج إلى صفحات (Pagination) مع ضبط الحدود تلقائياً.
 */
export function paginateItems(items = [], { page = 1, pageSize = 10 } = {}) {
  const totalItems = items.length;
  const safeSize = Math.max(1, Number(pageSize) || 10);
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const safePage = Math.max(1, Math.min(Number(page) || 1, totalPages));
  const startIndex = totalItems === 0 ? 0 : (safePage - 1) * safeSize;
  const endIndex = Math.min(totalItems, startIndex + safeSize);

  return {
    pageItems: items.slice(startIndex, endIndex),
    page: safePage,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex,
  };
}

/**
 * ينتج مصفوفة أرقام الصفحات مع علامات الحذف "..." للعرض الاحترافي.
 */
export function getPaginationRange(currentPage, totalPages, siblingCount = 1) {
  if (totalPages <= 1) return [1];
  const totalNumbers = siblingCount * 2 + 5;
  if (totalPages <= totalNumbers) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const leftSibling = Math.max(currentPage - siblingCount, 2);
  const rightSibling = Math.min(currentPage + siblingCount, totalPages - 1);
  const showLeftEllipsis = leftSibling > 2;
  const showRightEllipsis = rightSibling < totalPages - 1;

  const range = [1];
  if (showLeftEllipsis) {
    range.push("...");
  } else {
    for (let i = 2; i < leftSibling; i++) range.push(i);
  }

  for (let i = leftSibling; i <= rightSibling; i++) {
    range.push(i);
  }

  if (showRightEllipsis) {
    range.push("...");
  } else {
    for (let i = rightSibling + 1; i < totalPages; i++) range.push(i);
  }

  range.push(totalPages);
  return range;
}

/**
 * ينشئ مسودة لنسخ صف موجود مع تفادي تكرار الحقول الفريدة (unique: true).
 * الحقول الفريدة تُفرّغ مع حفظ قيمتها الأصلية لعرضها كإرشاد للمستخدم،
 * بينما تُنسخ الحقول غير الفريدة تلقائياً.
 */
export function buildDuplicateDraft(sourceRow = {}, columns = []) {
  const draft = {};
  const skippedUnique = [];
  const copiedKeys = [];

  for (const col of columns) {
    if (!col?.key) continue;
    const rawVal = sourceRow?.[col.key];
    if (col.unique) {
      skippedUnique.push({
        key: col.key,
        label: col.label || col.key,
        originalValue: rawVal ?? "",
      });
      draft[col.key] = col.defaultValue !== undefined && typeof col.defaultValue === "boolean"
        ? col.defaultValue
        : "";
      continue;
    }

    if (rawVal !== undefined) {
      draft[col.key] = rawVal;
      copiedKeys.push(col.key);
    } else if (col.defaultValue !== undefined) {
      draft[col.key] = col.defaultValue;
      copiedKeys.push(col.key);
    }
  }

  return {
    draft,
    skippedUnique,
    copiedKeys,
  };
}
