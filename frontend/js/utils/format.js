/**
 * أدوات تنسيق الأرقام والنصوص باللغة العربية.
 */

export function normalizeText(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ");
}

/**
 * تطبيع النص لأغراض البحث العربي واللاتيني:
 * يوحّد الأرقام والهمزات والألف المقصورة والتاء المربوطة ويزيل التشكيل والتطويل.
 */
export function normalizeSearchText(value) {
  return normalizeText(toWesternDigits(String(value ?? "")))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ء/g, "")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}

/**
 * تحويل الأرقام العربية/الفارسية إلى أرقام قياسية لتسهيل الحسابات عند الإدخال.
 */
export function toWesternDigits(value) {
  return String(value ?? "")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
}

export function formatNumber(value, maxDecimals = 4) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.max(0, Math.min(6, maxDecimals)),
  }).format(num);
}

export function formatCurrencyParts(value, currencyLabel = "ج.م") {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return { amount: "—", currency: "", text: "—" };
  }
  const amount = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(num);
  return {
    amount,
    currency: currencyLabel,
    text: `${amount} ${currencyLabel}`,
  };
}

export function formatCurrency(value, currencyLabel = "ج.م") {
  return formatCurrencyParts(value, currencyLabel).text;
}

export function getTodayIsoDate(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getTomorrowIsoDate(now = new Date()) {
  const tomorrow = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) + 86400000);
  const y = tomorrow.getUTCFullYear();
  const m = String(tomorrow.getUTCMonth() + 1).padStart(2, "0");
  const d = String(tomorrow.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * يحوّل التاريخ من صيغ ISO (YYYY-MM-DD) أو (DD/MM/YYYY) أو (DD-MM-YYYY)
 * إلى صيغة ISO قياسية (YYYY-MM-DD)، مع دعم الأرقام العربية.
 */
export function parseDateToIso(value) {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return getTodayIsoDate(value);
  }
  const str = normalizeText(toWesternDigits(String(value)));
  if (!str) return "";

  let year;
  let month;
  let day;

  const isoMatch = /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/.exec(str);
  const dmyMatch = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(str);

  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else if (dmyMatch) {
    day = Number(dmyMatch[1]);
    month = Number(dmyMatch[2]);
    year = Number(dmyMatch[3]);
  } else {
    return "";
  }

  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return "";
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return "";
  }

  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * تنسيق التاريخ للعرض والإدخال بصيغة DD/MM/YYYY بحيث يقع الشهر في المنتصف بين اليوم والسنة.
 */
export function formatDateDmy(value) {
  const iso = parseDateToIso(value);
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

export function getTodayDmyDate(now = new Date()) {
  return formatDateDmy(getTodayIsoDate(now));
}

export function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("ar-EG", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d);
}
