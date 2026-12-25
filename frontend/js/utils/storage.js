/**
 * وصول آمن إلى `localStorage`.
 *
 * ملحوظة مهمة: قراءة `localStorage` كقيمة افتراضية لمعامل الدالة تحدث
 * قبل دخول جسم الدالة، وبالتالي قبل أي بلوك `try`. في بعض المتصفحات
 * (مثل وضع التصفح الخاص مع حظر التخزين) رمي الـ getter نفسه فينهار
 * المستدعي بدل أن يقع في المسار الاحتياطي الموثّق.
 *
 * لذلك: المعامل الافتراضي في المستدعين هو `undefined` فقط (علامة
 * "لم يُمرَّر مخزن")، وتُستدعى هذه الدالة داخل الجسم/البلوك المحمي.
 * تمرير `null` صراحةً يعني "بلا تخزين" ويُحترم كما هو.
 */
export function resolveStorage(storage) {
  if (storage !== undefined) return storage ?? null;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch (_) {
    return null;
  }
}
