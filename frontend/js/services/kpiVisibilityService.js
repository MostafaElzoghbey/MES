/**
 * خدمة إدارة إظهار وإخفاء مؤشرات الأداء (KPIs) وحفظ تفضيل المستخدم محلياً.
 * الوضع الافتراضي هو الإخفاء لعرض الجدول ومساحة العمل مباشرةً.
 */

import { resolveStorage } from "../utils/storage.js";

export const KPI_VISIBILITY_STORAGE_KEY = "mes_kpis_visible";
export const DEFAULT_KPIS_VISIBLE = false;
export const KPI_VISIBILITY_ATTR = "data-kpis-visible";

export function getStoredKpisVisible(storage = undefined) {
  try {
    const saved = resolveStorage(storage)?.getItem(KPI_VISIBILITY_STORAGE_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
    return DEFAULT_KPIS_VISIBLE;
  } catch (_) {
    return DEFAULT_KPIS_VISIBLE;
  }
}

export function applyKpisVisible(
  visible,
  {
    root = typeof document !== "undefined" ? document.documentElement : null,
    storage = undefined,
    persist = true,
  } = {}
) {
  const next = Boolean(visible);
  storage = resolveStorage(storage);

  if (root) {
    root.setAttribute(KPI_VISIBILITY_ATTR, next ? "true" : "false");
  }

  if (persist && storage) {
    try {
      storage.setItem(KPI_VISIBILITY_STORAGE_KEY, next ? "1" : "0");
    } catch (_) {
      // ignore storage write errors (e.g. private browsing restrictions)
    }
  }

  return next;
}

export function isKpisVisible({
  root = typeof document !== "undefined" ? document.documentElement : null,
  storage = undefined,
} = {}) {
  storage = resolveStorage(storage);
  const attr = root?.getAttribute?.(KPI_VISIBILITY_ATTR);
  if (attr === "true") return true;
  if (attr === "false") return false;
  return getStoredKpisVisible(storage);
}

export function toggleKpisVisible(options = {}) {
  return applyKpisVisible(!isKpisVisible(options), options);
}
