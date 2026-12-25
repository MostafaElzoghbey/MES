import { formatDateDmy, formatDateTime, formatNumber, toWesternDigits } from "./format.js";
import { formatFilterChipLabel, getColumnRawValue, isFilterSpecActive } from "./tableEngine.js";
import { resolveStorage } from "./storage.js";

/**
 * محرك طباعة التقارير القياسي (RTL Arabic Print Engine).
 * يولّد مستند HTML5 متكامل ومطابق لمعايير الطباعة (A4 Portrait / Landscape)،
 * مع تكرار رأس الجدول في كل صفحة، منع انقسام الصفوف، وحماية كاملة ضد XSS.
 */

export const PRINT_PREFS_STORAGE_KEY = "mes_print_prefs_v2";

export const PRINT_FONT_SIZE_MIN = 7;
export const PRINT_FONT_SIZE_MAX = 20;
export const PRINT_FONT_SIZE_STEP = 0.5;
export const PRINT_FONT_SIZE_DEFAULT = 11; // 11pt (14.67px) — الحجم الافتراضي للطباعة

const PT_TO_PX = 96 / 72;

export const DEFAULT_PRINT_PREFS = {
  density: "normal", // comfortable | normal | compact
  fontSizePt: PRINT_FONT_SIZE_DEFAULT,
  fontBold: false,
  showRowNumbers: true,
  showMeta: false,
  showDateTime: true,
  showSignatures: false,
};

const DENSITY_MAP = {
  comfortable: { fontSize: "12px", cellPadY: "8px", cellPadX: "9px", headSize: "11.5px" },
  normal: { fontSize: "10.5px", cellPadY: "5.5px", cellPadX: "7px", headSize: "10.5px" },
  compact: { fontSize: "9.2px", cellPadY: "3.5px", cellPadX: "5px", headSize: "9.2px" },
};

function parseRawPrintFontSize(value) {
  const str = toWesternDigits(String(value ?? ""))
    .trim()
    .replace(/[٫,]/g, ".");
  if (str === "") return null;
  if (!/^-?\d+(?:\.\d+)?$/.test(str)) return Number.NaN;
  return Number(str);
}

/**
 * يطبّع حجم خط الطباعة بالـ pt داخل النطاق العملي المسموح (7 إلى 16 pt) بخطوة 0.5.
 */
export function normalizePrintFontSize(value, fallback = PRINT_FONT_SIZE_DEFAULT) {
  const num = parseRawPrintFontSize(value);
  if (num === null || !Number.isFinite(num)) return fallback;
  const clamped = Math.min(PRINT_FONT_SIZE_MAX, Math.max(PRINT_FONT_SIZE_MIN, num));
  const stepped = Math.round(clamped / PRINT_FONT_SIZE_STEP) * PRINT_FONT_SIZE_STEP;
  return Math.min(PRINT_FONT_SIZE_MAX, Math.max(PRINT_FONT_SIZE_MIN, Number(stepped.toFixed(1))));
}

/**
 * يتحقق من صحة إدخال حجم خط الطباعة دون فرض التغيير أثناء الكتابة.
 */
export function validatePrintFontSizeInput(value) {
  const num = parseRawPrintFontSize(value);
  if (num === null) {
    return {
      valid: false,
      reason: "empty",
      message: `أدخل قيمة بين ${PRINT_FONT_SIZE_MIN} و ${PRINT_FONT_SIZE_MAX} pt`,
    };
  }
  if (!Number.isFinite(num)) {
    return {
      valid: false,
      reason: "nan",
      message: `يرجى إدخال رقم صحيح بين ${PRINT_FONT_SIZE_MIN} و ${PRINT_FONT_SIZE_MAX} pt`,
    };
  }
  if (num < PRINT_FONT_SIZE_MIN) {
    return {
      valid: false,
      reason: "low",
      message: `الحد الأدنى العملي للطباعة هو ${PRINT_FONT_SIZE_MIN} pt`,
    };
  }
  if (num > PRINT_FONT_SIZE_MAX) {
    return {
      valid: false,
      reason: "high",
      message: `الحد الأقصى العملي للطباعة هو ${PRINT_FONT_SIZE_MAX} pt`,
    };
  }
  return { valid: true, value: normalizePrintFontSize(num), message: "" };
}

export function escapePrintHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isObjectArray(val) {
  return Array.isArray(val) && val.some((item) => item && typeof item === "object");
}

/**
 * يستخرج النص القابل للطباعة لخلية واحدة بما يطابق ما يراه المستخدم على الشاشة.
 */
export function formatPrintCellValue(row, col) {
  if (!row || !col) return "—";

  if (typeof col.printValue === "function") {
    const pv = col.printValue(row);
    return pv === null || pv === undefined || pv === "" ? "—" : String(pv);
  }

  // أجزاء مهيكلة (كمية + وحدة) لمنع انعكاس ترتيب القراءة في الطباعة؛
  // النص المجمع هنا لقياس العرض فقط، والبناء يستخدم الأجزاء مباشرة.
  if (typeof col.printQtyUnit === "function") {
    const parts = col.printQtyUnit(row);
    const quantity = parts?.quantity ?? "";
    const unit = parts?.unit ?? "";
    const text = `${quantity} ${unit}`.trim();
    return text === "" ? "—" : text;
  }

  let raw = getColumnRawValue(row, col);

  // If the underlying field holds nested objects (e.g. BOM recipe lines), prefer searchValue / exportValue
  if ((isObjectArray(raw) || (raw && typeof raw === "object" && !(raw instanceof Date))) && typeof col.searchValue === "function") {
    const sv = col.searchValue(row);
    return sv === null || sv === undefined || String(sv).trim() === "" ? "—" : String(sv);
  }

  if ((raw === null || raw === undefined || raw === "") && typeof col.exportValue === "function") {
    const ev = col.exportValue(row);
    return ev === null || ev === undefined || String(ev).trim() === "" ? "—" : String(ev);
  }

  if (raw === null || raw === undefined || raw === "") {
    return "—";
  }

  const colType = col.type || "text";

  if (colType === "boolean") {
    const boolVal = Boolean(raw);
    if (Array.isArray(col.filterOptions)) {
      const opt = col.filterOptions.find((o) => String(o.value) === String(boolVal));
      if (opt?.label) return String(opt.label);
    }
    if (boolVal && col.trueLabel) return String(col.trueLabel);
    if (!boolVal && col.falseLabel) return String(col.falseLabel);
    if (col.key === "is_active") return boolVal ? "نشطة" : "معطلة";
    return boolVal ? "نعم" : "لا";
  }

  if (colType === "date") {
    const str = String(raw);
    if ((col.key === "created" || col.key === "updated") && /[T\s]\d{2}:\d{2}/.test(str)) {
      return formatDateTime(raw);
    }
    return formatDateDmy(raw) || str;
  }

  if (colType === "number") {
    const num = Number(raw);
    if (!Number.isFinite(num)) return String(raw);
    return formatNumber(num, typeof col.printDecimals === "number" ? col.printDecimals : 4);
  }

  if (colType === "enum" && Array.isArray(col.filterOptions)) {
    const fv = typeof col.filterValue === "function" ? col.filterValue(row) : raw;
    const opt =
      col.filterOptions.find((o) => String(o.value) === String(raw)) ||
      col.filterOptions.find((o) => String(o.value) === String(fv));
    if (opt?.label && typeof col.accessor !== "function" && String(raw) === String(fv)) {
      return String(opt.label);
    }
  }

  if (Array.isArray(raw)) {
    const parts = raw
      .map((item) => (item && typeof item === "object" ? (item.name || item.label || "") : String(item ?? "")))
      .filter(Boolean);
    return parts.length > 0 ? parts.join("، ") : "—";
  }

  if (raw instanceof Date) {
    return formatDateDmy(raw) || "—";
  }

  if (typeof raw === "object") {
    return "—";
  }

  const text = String(raw).trim();
  return text === "" ? "—" : text;
}

export function getDefaultPrintOrientation(columns = []) {
  return columns.length >= 6 ? "landscape" : "portrait";
}

export function getPrintColumnAlignment(col) {
  const type = col?.type || "text";
  if (type === "number" || type === "date") return "num";
  return "text";
}

export function describePrintSort(columns = [], sort = null) {
  if (!sort?.key || !sort?.direction) return "الترتيب الافتراضي";
  const col = columns.find((c) => c.key === sort.key);
  const label = col?.label || sort.key;
  const dirLabel = sort.direction === "desc" ? "تنازلي" : "تصاعدي";
  return `${label} (${dirLabel})`;
}

export function describePrintFilters(columns = [], filters = {}, search = "") {
  const items = [];
  const trimmedSearch = String(search ?? "").trim();
  if (trimmedSearch) {
    items.push(`بحث: "${trimmedSearch}"`);
  }
  const colMap = new Map(columns.map((c) => [c.key, c]));
  for (const [key, spec] of Object.entries(filters || {})) {
    const col = colMap.get(key);
    if (col && isFilterSpecActive(col, spec)) {
      items.push(formatFilterChipLabel(col, spec));
    }
  }
  return items;
}

export function readStoredPrintPrefs(storage = undefined) {
  try {
    const raw = resolveStorage(storage)?.getItem(PRINT_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRINT_PREFS };
    const parsed = JSON.parse(raw);
    return {
      density: DENSITY_MAP[parsed?.density] ? parsed.density : DEFAULT_PRINT_PREFS.density,
      fontSizePt:
        parsed?.fontSizePt === undefined || parsed?.fontSizePt === null || parsed?.fontSizePt === ""
          ? DEFAULT_PRINT_PREFS.fontSizePt
          : normalizePrintFontSize(parsed.fontSizePt, DEFAULT_PRINT_PREFS.fontSizePt),
      fontBold: typeof parsed?.fontBold === "boolean" ? parsed.fontBold : DEFAULT_PRINT_PREFS.fontBold,
      showRowNumbers: typeof parsed?.showRowNumbers === "boolean" ? parsed.showRowNumbers : DEFAULT_PRINT_PREFS.showRowNumbers,
      showMeta: typeof parsed?.showMeta === "boolean" ? parsed.showMeta : DEFAULT_PRINT_PREFS.showMeta,
      showDateTime: typeof parsed?.showDateTime === "boolean" ? parsed.showDateTime : DEFAULT_PRINT_PREFS.showDateTime,
      showSignatures: typeof parsed?.showSignatures === "boolean" ? parsed.showSignatures : DEFAULT_PRINT_PREFS.showSignatures,
    };
  } catch (_) {
    return { ...DEFAULT_PRINT_PREFS };
  }
}

export function writeStoredPrintPrefs(prefs = {}, storage = undefined) {
  try {
    storage = resolveStorage(storage);
    storage?.setItem(
      PRINT_PREFS_STORAGE_KEY,
      JSON.stringify({
        density: DENSITY_MAP[prefs.density] ? prefs.density : DEFAULT_PRINT_PREFS.density,
        fontSizePt: normalizePrintFontSize(prefs.fontSizePt, DEFAULT_PRINT_PREFS.fontSizePt),
        fontBold: Boolean(prefs.fontBold),
        showRowNumbers: Boolean(prefs.showRowNumbers),
        showMeta: Boolean(prefs.showMeta),
        showDateTime: Boolean(prefs.showDateTime),
        showSignatures: Boolean(prefs.showSignatures),
      })
    );
  } catch (_) {
    // ignore storage write errors
  }
}

const MAX_COL_SAMPLE_ROWS = 120;
const MAX_WORD_LEN_FOR_FIT = 20;
const WORD_CHAR_WIDTH_FACTOR = 0.56;
const HEAD_WORD_CHAR_WIDTH_FACTOR = 0.6;
const DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/g;

function cleanWordLength(text) {
  return String(text ?? "").replace(DIACRITICS_RE, "").trim().length;
}

function measureLongestWord(text) {
  const parts = String(text ?? "").trim().split(/\s+/).filter(Boolean);
  let maxLen = 0;
  for (const part of parts) {
    const len = cleanWordLength(part);
    if (len > maxLen) maxLen = len;
  }
  return maxLen;
}

function sampleRowsEvenly(rows, maxSamples = MAX_COL_SAMPLE_ROWS) {
  if (!Array.isArray(rows) || rows.length <= maxSamples) return Array.isArray(rows) ? rows : [];
  const step = rows.length / maxSamples;
  const out = [];
  for (let i = 0; i < maxSamples; i += 1) {
    out.push(rows[Math.min(rows.length - 1, Math.floor(i * step))]);
  }
  return out;
}

function getColumnSizingStats(columns = [], rows = []) {
  const sample = sampleRowsEvenly(rows);
  return columns.map((col) => {
    const label = col?.label || col?.key || "";
    const headWordLen = Math.min(MAX_WORD_LEN_FOR_FIT, Math.max(2, measureLongestWord(label)));
    const headTotalLen = Math.max(3, Math.min(36, cleanWordLength(label)));
    const colType = col?.type || "text";

    let bodyWordLen = 0;
    const lengths = [];
    for (const row of sample) {
      const val = formatPrintCellValue(row, col);
      if (!val || val === "—") continue;
      // Dates and numbers render with nowrap so reserve width for the full token (e.g. DD/MM/YYYY HH:mm)
      const wl =
        colType === "date" || colType === "number"
          ? cleanWordLength(val)
          : measureLongestWord(val);
      if (wl > bodyWordLen) bodyWordLen = wl;
      lengths.push(cleanWordLength(val));
    }

    if (colType === "date") {
      bodyWordLen = Math.max(bodyWordLen, 10);
    } else if (colType === "boolean") {
      bodyWordLen = Math.max(bodyWordLen, 4);
    } else if (colType === "number") {
      bodyWordLen = Math.max(bodyWordLen, 5);
    }

    const cappedBodyWordLen = Math.min(MAX_WORD_LEN_FOR_FIT, bodyWordLen);
    lengths.sort((a, b) => a - b);
    const p85 = lengths.length > 0 ? lengths[Math.min(lengths.length - 1, Math.floor(lengths.length * 0.85))] : headTotalLen;
    const avgLen = lengths.length > 0 ? lengths.reduce((a, b) => a + b, 0) / lengths.length : headTotalLen;
    const typicalLen = Math.min(
      colType === "text" ? 42 : 18,
      Math.max(headWordLen, Math.min(headTotalLen, 16), Math.round(Math.max(avgLen, p85 * 0.85)))
    );

    return {
      colType,
      headWordLen,
      bodyWordLen: cappedBodyWordLen,
      typicalLen,
    };
  });
}

function getPrintableWidthPx(orientation, useTightMargins) {
  const isPortrait = orientation !== "landscape";
  if (isPortrait) return useTightMargins ? 741 : 718; // A4 210mm - (14mm | 20mm) at 96dpi
  return useTightMargins ? 1062 : 1047; // A4 297mm - (16mm | 20mm) at 96dpi
}

/**
 * يحسب نسب عرض الأعمدة بذكاء لمنع كسر الكلمات العربية من منتصفها،
 * مع إعطاء الأعمدة ذات النصوص الطويلة مساحة أكبر تلقائياً.
 */
export function computePrintColumnWidths({
  stats = [],
  fontSizePx = 14.67,
  headSizePx = 14.67,
  cellPadXPx = 7,
  rowNumWidthPx = 30,
  showRowNumbers = true,
  printableWidthPx = 741,
} = {}) {
  if (!Array.isArray(stats) || stats.length === 0) {
    return { rowNumPct: null, colPcts: [] };
  }

  const padTotal = cellPadXPx * 2 + 4;
  const rowNumPct = showRowNumbers
    ? Number(Math.min(9, Math.max(3.2, (rowNumWidthPx / printableWidthPx) * 100)).toFixed(2))
    : 0;
  const remainingPct = 100 - rowNumPct;
  const availablePx = Math.max(120, printableWidthPx - (showRowNumbers ? rowNumWidthPx : 0));

  const minPxList = stats.map((s) =>
    Math.max(
      28,
      Math.max(
        s.headWordLen * headSizePx * HEAD_WORD_CHAR_WIDTH_FACTOR,
        s.bodyWordLen * fontSizePx * WORD_CHAR_WIDTH_FACTOR
      ) + padTotal
    )
  );
  const desiredPxList = stats.map((s, idx) => {
    const contentPx = s.typicalLen * fontSizePx * 0.5 + padTotal;
    return Math.max(minPxList[idx], contentPx);
  });

  const sumMin = minPxList.reduce((a, b) => a + b, 0);
  let weights;
  if (sumMin >= availablePx) {
    weights = minPxList;
  } else {
    const extra = availablePx - sumMin;
    const surplus = desiredPxList.map((d, i) => Math.max(0, d - minPxList[i]));
    const sumSurplus = surplus.reduce((a, b) => a + b, 0);
    weights =
      sumSurplus > 0
        ? minPxList.map((m, i) => m + extra * (surplus[i] / sumSurplus))
        : minPxList.map((m) => m + extra / stats.length);
  }

  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  const rawPcts = weights.map((w) => Number(((w / totalWeight) * remainingPct).toFixed(2)));

  // Absorb floating-point rounding difference into the widest column so total equals 100%
  const roundedSum = rawPcts.reduce((a, b) => a + b, 0);
  const diff = Number((remainingPct - roundedSum).toFixed(2));
  if (diff !== 0 && rawPcts.length > 0) {
    let widestIdx = 0;
    for (let i = 1; i < rawPcts.length; i += 1) {
      if (rawPcts[i] > rawPcts[widestIdx]) widestIdx = i;
    }
    rawPcts[widestIdx] = Number(Math.max(0.5, rawPcts[widestIdx] + diff).toFixed(2));
  }

  return {
    rowNumPct: showRowNumbers ? rowNumPct : null,
    colPcts: rawPcts,
  };
}

export function resolvePrintTableMetrics({
  density = "normal",
  fontSizePt = null,
  fontBold = false,
  orientation = "portrait",
  columnCount = 1,
  columns = null,
  rows = null,
  showRowNumbers = true,
} = {}) {
  const base = DENSITY_MAP[density] || DENSITY_MAP.normal;
  const parsePx = (v) => Number.parseFloat(String(v)) || 10;
  const hasExplicitFontSize = fontSizePt !== null && fontSizePt !== undefined && fontSizePt !== "";
  const resolvedFontPt = hasExplicitFontSize
    ? normalizePrintFontSize(fontSizePt, PRINT_FONT_SIZE_DEFAULT)
    : null;
  const baseFont = resolvedFontPt !== null ? resolvedFontPt * PT_TO_PX : parsePx(base.fontSize);
  const baseHead = resolvedFontPt !== null ? baseFont : parsePx(base.headSize);
  const fontPadFactor =
    resolvedFontPt !== null
      ? Math.max(0.82, Math.min(1.28, resolvedFontPt / PRINT_FONT_SIZE_DEFAULT))
      : 1;
  const basePadY = parsePx(base.cellPadY) * fontPadFactor;
  const basePadX = parsePx(base.cellPadX) * fontPadFactor;

  const safeCols = Array.isArray(columns) ? columns.filter(Boolean) : null;
  const resolvedColCount = safeCols ? Math.max(1, safeCols.length) : Math.max(1, Number(columnCount) || 1);
  const totalCols = resolvedColCount + (showRowNumbers ? 1 : 0);
  const isPortrait = orientation !== "landscape";
  const comfortLimit = isPortrait ? 6 : 10;
  let useFixedLayout = totalCols >= comfortLimit;

  const colStats = safeCols && Array.isArray(rows) ? getColumnSizingStats(safeCols, rows) : null;
  let scale = 1;

  if (colStats) {
    // Word-aware fit: only shrink font size when intact Arabic words + padding genuinely exceed A4 width
    const tryPrintableWidth = getPrintableWidthPx(orientation, true);
    const estRowNumPx = showRowNumbers ? Math.max(isPortrait && totalCols >= 7 ? 24 : 30, baseFont * 2.1) : 0;
    const availPx = Math.max(120, tryPrintableWidth - estRowNumPx);
    const padPerCol = basePadX * 2 + 4;
    const totalWordPx = colStats.reduce(
      (sum, s) =>
        sum +
        Math.max(
          s.headWordLen * baseHead * HEAD_WORD_CHAR_WIDTH_FACTOR,
          s.bodyWordLen * baseFont * WORD_CHAR_WIDTH_FACTOR
        ),
      0
    );
    const totalPadPx = colStats.length * padPerCol;
    const neededPx = totalWordPx + totalPadPx;

    if (neededPx > availPx) {
      useFixedLayout = true;
      // Solve scaled font & padding proportionally to fit all unbroken words cleanly inside A4 width
      const minScale = isPortrait ? 0.5 : 0.58;
      scale = Math.max(minScale, Math.min(1, availPx / neededPx));
    }
  } else if (totalCols > comfortLimit) {
    // Fallback heuristic when caller provides only columnCount without column/row data
    scale = Math.max(isPortrait ? 0.62 : 0.72, comfortLimit / totalCols);
  }

  const fmtPx = (n, minVal) => `${Math.max(minVal, Number(n.toFixed(2)))}px`;
  const effectiveFontPx = Math.max(6.8, Number((baseFont * scale).toFixed(2)));
  const effectiveHeadPx = Math.max(6.6, Number((baseHead * scale).toFixed(2)));
  const effectivePadXPx = Math.max(2.5, Number((basePadX * scale).toFixed(2)));
  const requestedFontPt =
    resolvedFontPt !== null
      ? resolvedFontPt
      : Number((baseFont / PT_TO_PX).toFixed(1));
  const effectiveFontPt = Number((effectiveFontPx / PT_TO_PX).toFixed(1));
  const baseRowNumPx = isPortrait && totalCols >= 7 ? 24 : 30;
  const rowNumWidthPx = Math.max(baseRowNumPx, Number((effectiveFontPx * 2.2).toFixed(2)));
  const rowNumWidth = `${rowNumWidthPx}px`;
  const isBold = Boolean(fontBold);

  const pageMargin = useFixedLayout
    ? (isPortrait ? "10mm 7mm 12mm 7mm" : "10mm 8mm 12mm 8mm")
    : "12mm 10mm 14mm 10mm";

  const printableWidthPx = getPrintableWidthPx(orientation, useFixedLayout);
  const columnWidths =
    useFixedLayout && colStats
      ? computePrintColumnWidths({
          stats: colStats,
          fontSizePx: effectiveFontPx,
          headSizePx: effectiveHeadPx,
          cellPadXPx: effectivePadXPx,
          rowNumWidthPx,
          showRowNumbers,
          printableWidthPx,
        })
      : { rowNumPct: null, colPcts: [] };

  return {
    totalCols,
    useFixedLayout,
    scale: Number(scale.toFixed(2)),
    fontSizePt: requestedFontPt,
    effectiveFontPt,
    fontBold: isBold,
    fontWeight: isBold ? 700 : 400,
    fontSize: `${effectiveFontPx}px`,
    headSize: `${effectiveHeadPx}px`,
    cellPadY: fmtPx(basePadY * Math.max(0.75, scale), 2.5),
    cellPadX: `${effectivePadXPx}px`,
    rowNumWidth,
    pageMargin,
    columnWidths,
  };
}

/**
 * يبني أجزاء التقرير (الأنماط + المحتوى) لاستخدامها في كلٍّ من المعاينة
 * المعزولة (Shadow DOM) ومستند الطباعة الكامل دون أي تكرار.
 */
export function buildPrintDocumentContent({
  title = "تقرير البيانات",
  subtitle = "",
  systemName = "نظام إدارة التصنيع الذكي (MES)",
  scopeLabel = "",
  rows = [],
  columns = [],
  allColumns = null,
  filters = {},
  search = "",
  sort = null,
  orientation = null,
  density = "normal",
  fontSizePt = DEFAULT_PRINT_PREFS.fontSizePt,
  fontBold = DEFAULT_PRINT_PREFS.fontBold,
  showRowNumbers = DEFAULT_PRINT_PREFS.showRowNumbers,
  showMeta = DEFAULT_PRINT_PREFS.showMeta,
  showDateTime = DEFAULT_PRINT_PREFS.showDateTime,
  showSignatures = DEFAULT_PRINT_PREFS.showSignatures,
  printedAt = new Date(),
  fontStylesheetUrl = "",
} = {}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeCols = (Array.isArray(columns) ? columns : []).filter(Boolean);
  const metaCols = Array.isArray(allColumns) && allColumns.length > 0 ? allColumns : safeCols;
  const resolvedOrientation = orientation === "portrait" || orientation === "landscape"
    ? orientation
    : getDefaultPrintOrientation(safeCols);
  const metrics = resolvePrintTableMetrics({
    density,
    fontSizePt,
    fontBold,
    orientation: resolvedOrientation,
    columnCount: safeCols.length,
    columns: safeCols,
    rows: safeRows,
    showRowNumbers,
  });
  const filterLabels = describePrintFilters(metaCols, filters, search);
  const sortLabel = describePrintSort(metaCols, sort);
  const dateStr = formatDateTime(printedAt);
  const hasOptInTotals = safeCols.some((c) => c.printTotal === true);

  const fontLinkTag = fontStylesheetUrl
    ? `<link rel="stylesheet" href="${escapePrintHtml(fontStylesheetUrl)}" media="print" onload="this.media='all'" />`
    : "";

  const metaBadges = [];
  if (showMeta) {
    metaBadges.push(`<span class="meta-pill">الترتيب: <strong>${escapePrintHtml(sortLabel)}</strong></span>`);
  }

  const metaRowHtml = metaBadges.length > 0
    ? `<div class="meta-row">${metaBadges.join("")}</div>`
    : "";

  const filterMetaHtml = showMeta && filterLabels.length > 0
    ? `<div class="filters-strip">
         <span class="filters-strip-label">معايير التصفية:</span>
         ${filterLabels.map((lbl) => `<span class="filter-tag">${escapePrintHtml(lbl)}</span>`).join("")}
       </div>`
    : "";

  const colgroupHtml =
    metrics.useFixedLayout && Array.isArray(metrics.columnWidths?.colPcts) && metrics.columnWidths.colPcts.length === safeCols.length
      ? `<colgroup>${[
          showRowNumbers ? `<col style="width:${metrics.columnWidths.rowNumPct}%;" />` : "",
          ...metrics.columnWidths.colPcts.map((pct) => `<col style="width:${pct}%;" />`),
        ].join("")}</colgroup>`
      : "";

  const theadCells = [
    showRowNumbers ? `<th class="col-num">#</th>` : "",
    ...safeCols.map((col) => {
      const align = getPrintColumnAlignment(col);
      return `<th class="${align === "num" ? "col-align-num" : "col-align-text"}">${escapePrintHtml(col.label || col.key)}</th>`;
    }),
  ].join("");

  const tbodyRows = safeRows.length > 0
    ? safeRows
        .map((row, idx) => {
          const cells = [
            showRowNumbers ? `<td class="col-num ltr-num">${idx + 1}</td>` : "",
            ...safeCols.map((col) => {
              const align = getPrintColumnAlignment(col);
              const text = formatPrintCellValue(row, col);
              const isNumericLike = align === "num" && text !== "—";
              const cls = [
                align === "num" ? "col-align-num" : "col-align-text",
                isNumericLike ? "ltr-num" : "",
              ].filter(Boolean).join(" ");
              // أجزاء مهيكلة أولًا: تصلح حتى لو احتوت الوحدة على أرقام (مثل "شيكارة25ك").
              if (typeof col.printQtyUnit === "function") {
                const parts = col.printQtyUnit(row);
                const quantityText = String(parts?.quantity ?? "");
                const unitText = String(parts?.unit ?? "");
                if (quantityText.trim() !== "" && unitText.trim() !== "") {
                  return `<td class="col-align-num"><span class="qty-with-unit"><span class="ltr-num">${escapePrintHtml(quantityText)}</span><span class="qty-unit-name">${escapePrintHtml(unitText)}</span></span></td>`;
                }
              }
              // قيمة رقمية بلا وحدة تُطبع كما هي؛ أما "رقم + وحدة" (من printValue)
              // فتُفصل لعنصرين حتى يظهر الرقم أولًا في ترتيب القراءة العربي.
              // الوحدة يجب أن تبدأ بحرف (لا برقم) حتى لا تُفصل قيم مثل تاريخين.
              const qtyUnitMatch = isNumericLike ? text.match(/^(-?[\d,]+(?:\.\d+)?)\s+(\p{L}.*)$/u) : null;
              if (qtyUnitMatch) {
                const qtyCls = align === "num" ? "col-align-num" : "col-align-text";
                return `<td class="${qtyCls}"><span class="qty-with-unit"><span class="ltr-num">${escapePrintHtml(qtyUnitMatch[1])}</span><span class="qty-unit-name">${escapePrintHtml(qtyUnitMatch[2])}</span></span></td>`;
              }
              return `<td class="${cls}">${escapePrintHtml(text)}</td>`;
            }),
          ].join("");
          return `<tr>${cells}</tr>`;
        })
        .join("")
    : `<tr><td class="empty-cell" colspan="${safeCols.length + (showRowNumbers ? 1 : 0)}">لا توجد بيانات مطابقة للطباعة.</td></tr>`;

  let tfootHtml = "";
  if (hasOptInTotals && safeRows.length > 0) {
    const firstTotalIdx = safeCols.findIndex((c) => c.printTotal === true);
    const footCells = [
      showRowNumbers ? `<td class="col-num">Σ</td>` : "",
      ...safeCols.map((col, idx) => {
        if (col.printTotal === true) {
          const sum = safeRows.reduce((acc, r) => {
            const raw = getColumnRawValue(r, col);
            const n = Number(raw);
            return Number.isFinite(n) ? acc + n : acc;
          }, 0);
          return `<td class="col-align-num ltr-num"><strong>${escapePrintHtml(formatNumber(sum, col.printDecimals ?? 4))}</strong></td>`;
        }
        if (idx === 0 || (firstTotalIdx > 0 && idx === 0)) {
          return `<td class="col-align-text"><strong>الإجمالي</strong></td>`;
        }
        return `<td></td>`;
      }),
    ].join("");
    tfootHtml = `<tfoot><tr class="totals-row">${footCells}</tr></tfoot>`;
  }

  const signaturesHtml = showSignatures
    ? `<section class="signatures" aria-label="التوقيعات">
         <div class="sig-box"><div class="sig-title">إعداد</div><div class="sig-line"></div></div>
         <div class="sig-box"><div class="sig-title">مراجعة</div><div class="sig-line"></div></div>
         <div class="sig-box"><div class="sig-title">اعتماد</div><div class="sig-line"></div></div>
       </section>`
    : "";

  const previewMinWidth = resolvedOrientation === "landscape" ? "1000px" : "700px";

  const styles = `
    @page {
      size: A4 ${resolvedOrientation};
      margin: ${metrics.pageMargin};
    }

    :host {
      display: block;
      width: 100%;
      color: #0f172a;
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      background: #ffffff;
      color: #0f172a;
      font-family: "IBM Plex Sans Arabic", "Cairo", "Tajawal", "Noto Sans Arabic", "Segoe UI", Tahoma, sans-serif;
      direction: rtl;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .report-shell {
      width: 100%;
      max-width: 100%;
      background: #ffffff;
      color: #0f172a;
      font-family: "IBM Plex Sans Arabic", "Cairo", "Tajawal", "Noto Sans Arabic", "Segoe UI", Tahoma, sans-serif;
      direction: rtl;
      padding: 12px 14px;
    }

    .report-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 10px;
      margin-bottom: 10px;
      border-bottom: 2px solid #0f766e;
    }

    .report-brand {
      font-size: 10px;
      font-weight: 700;
      color: #0f766e;
      letter-spacing: 0.01em;
      margin-bottom: 3px;
    }

    .report-title {
      margin: 0;
      font-size: 17px;
      font-weight: 800;
      color: #0f172a;
      line-height: 1.3;
    }

    .report-subtitle {
      margin: 3px 0 0;
      font-size: 11px;
      color: #475569;
    }

    .report-timestamp {
      text-align: left;
      font-size: 9.5px;
      color: #475569;
      white-space: nowrap;
      line-height: 1.6;
    }

    .meta-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-bottom: 8px;
    }

    .meta-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2.5px 8px;
      border-radius: 999px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      font-size: 9.5px;
      color: #334155;
    }

    .meta-pill--accent {
      border-color: #99f6e4;
      background: #f0fdfa;
      color: #0f766e;
      font-weight: 700;
    }

    .filters-strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
      margin-bottom: 10px;
      padding: 5px 8px;
      border-radius: 6px;
      border: 1px solid #e2e8f0;
      background: #f8fafc;
      font-size: 9.2px;
      color: #334155;
    }

    .filters-strip-label {
      font-weight: 700;
      color: #0f172a;
      margin-inline-end: 2px;
    }

    .filter-tag {
      padding: 1.5px 6px;
      border-radius: 4px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #1e293b;
    }

    table.print-table {
      width: 100%;
      max-width: 100%;
      border-collapse: collapse;
      table-layout: ${metrics.useFixedLayout ? "fixed" : "auto"};
      font-size: ${metrics.fontSize};
      font-weight: ${metrics.fontWeight};
      line-height: 1.4;
    }

    .print-table thead {
      display: table-header-group;
    }

    .print-table tfoot {
      display: table-row-group;
    }

    .print-table th {
      background: #f1f5f9;
      color: #0f172a;
      font-weight: 700;
      font-size: ${metrics.headSize};
      padding: ${metrics.cellPadY} ${metrics.cellPadX};
      border: 1px solid #cbd5e1;
      border-bottom: 2px solid #94a3b8;
      text-align: right;
      white-space: normal;
      overflow-wrap: normal;
      word-break: normal;
      hyphens: none;
      line-height: 1.3;
    }

    .print-table td {
      padding: ${metrics.cellPadY} ${metrics.cellPadX};
      border: 1px solid #e2e8f0;
      vertical-align: top;
      color: #1e293b;
      font-weight: ${metrics.fontWeight};
      white-space: normal;
      overflow-wrap: normal;
      word-break: normal;
      hyphens: none;
    }

    .print-table tbody tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .print-table tbody tr:nth-child(even) td {
      background: #f8fafc;
    }

    .print-table th.col-num,
    .print-table td.col-num {
      ${colgroupHtml ? "" : `width: ${metrics.rowNumWidth};`}
      text-align: center;
      color: #64748b;
      font-weight: ${metrics.fontBold ? 700 : 600};
      white-space: nowrap;
      padding-inline: 2px;
    }

    .print-table th.col-align-num,
    .print-table td.col-align-num {
      text-align: center;
      white-space: normal;
    }

    .print-table td.col-align-num.ltr-num {
      white-space: nowrap;
    }

    .print-table .totals-row td {
      background: #f0fdfa;
      border-top: 2px solid #0f766e;
      font-weight: 700;
      color: #0f172a;
    }

    .ltr-num {
      direction: ltr;
      unicode-bidi: isolate;
      font-variant-numeric: tabular-nums;
    }

    /* نفس نمط الشاشة في base.css: الرقم أولًا (يمين في RTL) ثم الوحدة،
       حتى لا تُقرأ الوحدة قبل الرقم مثل "كيلو 4". */
    .qty-with-unit {
      display: inline-flex;
      align-items: baseline;
      gap: 0.28em;
      flex-wrap: wrap;
    }

    .qty-with-unit .qty-unit-name {
      direction: rtl;
      unicode-bidi: normal;
    }

    .empty-cell {
      text-align: center;
      padding: 20px;
      color: #64748b;
    }

    .signatures {
      margin-top: 24px;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 24px;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .sig-box {
      text-align: center;
    }

    .sig-title {
      font-size: 10.5px;
      font-weight: 700;
      color: #334155;
      margin-bottom: 26px;
    }

    .sig-line {
      border-top: 1px dashed #94a3b8;
      width: 80%;
      margin: 0 auto;
    }

    @media screen {
      html, body {
        overflow: auto;
        -webkit-overflow-scrolling: touch;
        touch-action: pan-x pan-y;
      }

      .report-shell {
        min-width: ${previewMinWidth};
        padding: 14px 16px;
      }
    }

    @media print {
      html, body {
        overflow: visible;
      }

      .report-shell {
        min-width: 0;
        width: 100%;
        padding: 0;
      }
    }
  `;

  const bodyHtml = `<main class="report-shell">
    <header class="report-header">
      <div>
        <div class="report-brand">${escapePrintHtml(systemName)}</div>
        <h1 class="report-title">${escapePrintHtml(title)}</h1>
        ${subtitle ? `<p class="report-subtitle">${escapePrintHtml(subtitle)}</p>` : ""}
      </div>
      ${showDateTime ? `<div class="report-timestamp"><div>تاريخ الطباعة</div><div class="ltr-num">${escapePrintHtml(dateStr)}</div></div>` : ""}
    </header>

    ${metaRowHtml}
    ${filterMetaHtml}

    <table class="print-table">
      ${colgroupHtml}
      <thead><tr>${theadCells}</tr></thead>
      <tbody>${tbodyRows}</tbody>
      ${tfootHtml}
    </table>

    ${signaturesHtml}
  </main>`;

  return {
    title,
    fontLinkTag,
    styles,
    bodyHtml,
    resolvedOrientation,
    previewMinWidth,
    metrics,
  };
}

/**
 * يولّد HTML كامل ومستقل جاهز للطباعة أو الفتح في صفحة مستقلة.
 */
export function buildPrintDocumentHtml(options = {}) {
  const { title, fontLinkTag, styles, bodyHtml } = buildPrintDocumentContent(options);
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapePrintHtml(title)}</title>
  ${fontLinkTag}
  <style>${styles}</style>
</head>
<body>
  ${bodyHtml}
</body>
</html>`;
}

/**
 * يطبع مستند HTML فوراً عبر نافذة iframe بدون انتظار تحميل خطوط خارجية
 * أو حظر النوافذ المنبثقة.
 */
export function printHtmlDocument(html, { iframeTitle = "طباعة التقرير", existingIframe = null } = {}) {
  if (typeof document === "undefined") {
    return { ok: false, reason: "no-document" };
  }

  // Fast path: print synchronously from an already-loaded preview iframe (preserves user gesture & zero delay)
  if (existingIframe?.contentWindow) {
    try {
      const win = existingIframe.contentWindow;
      win.focus();
      win.print();
      return { ok: true, printedVia: "preview-iframe" };
    } catch (_) {
      // fall through to dedicated iframe below
    }
  }

  // Remove any stale hidden print iframe from previous print attempts
  const oldFrame = document.getElementById("mes-hidden-print-frame");
  if (oldFrame) oldFrame.remove();

  // Strip external stylesheet links inside hidden iframe so slow/offline networks never stall print()
  const localHtml = String(html || "").replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi,
    ""
  );

  const iframe = document.createElement("iframe");
  iframe.id = "mes-hidden-print-frame";
  iframe.setAttribute("title", iframeTitle);
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "100%";
  iframe.style.bottom = "100%";
  iframe.style.width = "1px";
  iframe.style.height = "1px";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";

  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = win?.document;
  if (!win || !doc) {
    iframe.remove();
    return { ok: false, reason: "no-frame-window" };
  }

  doc.open();
  doc.write(localHtml);
  doc.close();

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    setTimeout(() => {
      if (iframe.parentNode) iframe.remove();
    }, 300);
  };

  try {
    win.addEventListener("afterprint", cleanup, { once: true });
    win.focus();
    win.print();
  } catch (_) {
    cleanup();
    return { ok: false, reason: "print-failed" };
  }

  setTimeout(cleanup, 60000);
  return { ok: true, printedVia: "iframe" };
}

/**
 * يفتح التقرير في تبويب/نافذة مستقلة جاهزة للطباعة (بديل مريح للهواتف أو الحفظ السريع).
 */
export function openPrintWindow(html) {
  if (typeof window === "undefined") return false;
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    // رابط مؤقت مع عزل opener: على عكس window.open(... "noopener")
    // لا تكون القيمة المرجعة الفارغة مقياسًا خاطئًا لحظر النافذة،
    // ولا نحذف رابط التقرير فورًا من تحت النافذة المفتوحة بنجاح.
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.style.display = "none";
    (document.body || document.documentElement).appendChild(link);
    link.click();
    link.remove();
  } catch (_) {
    // يُجدول إلغاء الرابط في الأسفل على أي حال.
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}
