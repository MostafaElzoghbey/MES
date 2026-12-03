/**
 * أدوات تنسيق الأرقام والنصوص باللغة العربية.
 */

export function normalizeText(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ");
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

export function formatCurrency(value, currencyLabel = "ج.م") {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  return `${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(num)} ${currencyLabel}`;
}
