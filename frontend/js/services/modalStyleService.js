/**
 * خدمة إدارة أنماط النوافذ وتفضيلات تجربة الاستخدام السريعة (حفظ فوري محلياً + مزامنة مع الإعدادات).
 */

export const MODAL_STYLE_STORAGE_KEY = "mes_modal_style";
export const DEFAULT_MODAL_STYLE_ID = "executive-dialog";
export const MODAL_STYLE_ATTR = "data-modal-style";

export const SHORTCUT_HINTS_STORAGE_KEY = "mes_show_shortcut_hints";
export const DEFAULT_SHORTCUT_HINTS = true;
export const SHORTCUT_HINTS_ATTR = "data-shortcut-hints";

export const ROW_NAVIGATION_STORAGE_KEY = "mes_enable_row_navigation";
export const DEFAULT_ROW_NAVIGATION = true;

export const MODAL_STYLES = [
  {
    id: "executive-dialog",
    name: "النافذة القيادية المركّزة",
    englishName: "Executive Dialog",
    badge: "الافتراضي",
    isDefault: true,
    description: "نافذة متوازنة ببطاقات أقسام مرقّمة، شريط KPI واضح للإجماليات، وقائمة خيارات ثانوية منظّمة.",
    highlights: ["أفضل توازن بصري وإداري", "بطاقات أقسام مرقّمة", "قائمة ⋮ للإجراءات الزائدة والحساسة"],
  },
  {
    id: "side-drawer",
    name: "اللوحة الجانبية العصرية",
    englishName: "Slide-Over Drawer",
    badge: "للمراجعة السريعة",
    isDefault: false,
    description: "تفتح على يسار الشاشة مع بقاء الجدول ظاهراً في الخلفية وتمييز الصف المفتوح لعدم فقدان السياق.",
    highlights: ["بقاء الجدول مرئياً بالخلفية", "شريط حسابات حي مثبّت أسفل", "سلاسة في التصفح المتتابع للصفوف"],
  },
  {
    id: "split-receipt",
    name: "التصميم المنقسم + السند الحي",
    englishName: "Split Receipt",
    badge: "للوضوح المالي",
    isDefault: false,
    description: "النموذج أو البيانات في عمود رئيسي، مع لوحة سند جانبية حيّة تعرض الإجماليات والأثر المتوقع والإجراءات.",
    highlights: ["معاينة سند مالي مباشر أثناء الكتابة", "فصل كامل للمخرجات المحسوبة", "وضوح فائق للأرصدة والكميات"],
  },
  {
    id: "compact-workbench",
    name: "مساحة العمل المضغوطة",
    englishName: "Compact Workbench",
    badge: "الأسرع للإدخال",
    isDefault: false,
    description: "كثافة عالية بدون تمرير، أزرار اختيار بنقرة واحدة (Pills) للخيارات المتكررة، وسند محاسبي رسمي.",
    highlights: ["أقل عدد نقرات لإدخال مئات السطور", "أزرار سريعة لنوع العملية والحالة والسعر", "جدول سند محاسبي لعرض التفاصيل"],
  },
];

export function isValidModalStyleId(styleId) {
  return MODAL_STYLES.some((s) => s.id === styleId);
}

export function getModalStyleById(styleId) {
  return MODAL_STYLES.find((s) => s.id === styleId) || MODAL_STYLES.find((s) => s.id === DEFAULT_MODAL_STYLE_ID) || MODAL_STYLES[0];
}

export function getStoredModalStyleId(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    const saved = storage?.getItem(MODAL_STYLE_STORAGE_KEY);
    return isValidModalStyleId(saved) ? saved : DEFAULT_MODAL_STYLE_ID;
  } catch (_) {
    return DEFAULT_MODAL_STYLE_ID;
  }
}

export function applyModalStyle(
  styleId,
  {
    root = typeof document !== "undefined" ? document.documentElement : null,
    storage = typeof localStorage !== "undefined" ? localStorage : null,
    persist = true,
  } = {}
) {
  const style = getModalStyleById(styleId);

  if (root) {
    root.setAttribute(MODAL_STYLE_ATTR, style.id);
  }

  if (persist && storage) {
    try {
      storage.setItem(MODAL_STYLE_STORAGE_KEY, style.id);
    } catch (_) {
      // ignore storage write errors
    }
  }

  return style;
}

export function getStoredShortcutHints(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    const saved = storage?.getItem(SHORTCUT_HINTS_STORAGE_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
    return DEFAULT_SHORTCUT_HINTS;
  } catch (_) {
    return DEFAULT_SHORTCUT_HINTS;
  }
}

export function applyShortcutHints(
  enabled,
  {
    root = typeof document !== "undefined" ? document.documentElement : null,
    storage = typeof localStorage !== "undefined" ? localStorage : null,
    persist = true,
  } = {}
) {
  const next = Boolean(enabled);
  if (root) {
    root.setAttribute(SHORTCUT_HINTS_ATTR, next ? "true" : "false");
  }
  if (persist && storage) {
    try {
      storage.setItem(SHORTCUT_HINTS_STORAGE_KEY, next ? "1" : "0");
    } catch (_) {
      // ignore storage write errors
    }
  }
  return next;
}

export function isShortcutHintsEnabled({
  root = typeof document !== "undefined" ? document.documentElement : null,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
} = {}) {
  const attr = root?.getAttribute?.(SHORTCUT_HINTS_ATTR);
  if (attr === "true") return true;
  if (attr === "false") return false;
  return getStoredShortcutHints(storage);
}

export function getStoredRowNavigation(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  try {
    const saved = storage?.getItem(ROW_NAVIGATION_STORAGE_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
    return DEFAULT_ROW_NAVIGATION;
  } catch (_) {
    return DEFAULT_ROW_NAVIGATION;
  }
}

export function applyRowNavigation(
  enabled,
  {
    storage = typeof localStorage !== "undefined" ? localStorage : null,
    persist = true,
  } = {}
) {
  const next = Boolean(enabled);
  if (persist && storage) {
    try {
      storage.setItem(ROW_NAVIGATION_STORAGE_KEY, next ? "1" : "0");
    } catch (_) {
      // ignore storage write errors
    }
  }
  return next;
}
