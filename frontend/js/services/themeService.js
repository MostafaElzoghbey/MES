/**
 * خدمة إدارة الثيمات الاحترافية وحفظ تفضيل العميل محلياً.
 */

import { resolveStorage } from "../utils/storage.js";

export const THEME_STORAGE_KEY = "mes_theme";
export const DEFAULT_THEME_ID = "industrial-teal";

export const THEMES = [
  {
    id: "industrial-teal",
    name: "التيل الصناعي",
    description: "متوازن وعصري للعمل اليومي بالمصنع",
    mode: "light",
    modeLabel: "فاتح",
    themeColor: "#f4f7fb",
    preview: {
      sidebar: "#0f172a",
      bg: "#f4f7fb",
      card: "#ffffff",
      primary: "#0f766e",
    },
  },
  {
    id: "executive-royal",
    name: "الأزرق التنفيذي",
    description: "طابع إداري رسمي للتقارير والمتابعة",
    mode: "light",
    modeLabel: "فاتح",
    themeColor: "#f3f6fc",
    preview: {
      sidebar: "#172554",
      bg: "#f3f6fc",
      card: "#ffffff",
      primary: "#2563eb",
    },
  },
  {
    id: "emerald-slate",
    name: "الزمردي الهندسي",
    description: "تباين واضح وحيوية هندسية للإنتاج",
    mode: "light",
    modeLabel: "فاتح",
    themeColor: "#f3f7f5",
    preview: {
      sidebar: "#13251f",
      bg: "#f3f7f5",
      card: "#ffffff",
      primary: "#047857",
    },
  },
  {
    id: "warm-sand",
    name: "الرملي الدافئ",
    description: "إضاءة دافئة مريحة للعين لفترات العمل الطويلة",
    mode: "light",
    modeLabel: "دافئ",
    themeColor: "#f8f5f0",
    preview: {
      sidebar: "#292524",
      bg: "#f8f5f0",
      card: "#fffefb",
      primary: "#b45309",
    },
  },
  {
    id: "crystal-indigo",
    name: "الكريستالي النيلي",
    description: "قائمة جانبية مضيئة وتباين نيلي عصري فائق الوضوح",
    mode: "light",
    modeLabel: "مشرق",
    themeColor: "#f5f7fc",
    preview: {
      sidebar: "#ffffff",
      bg: "#f5f7fc",
      card: "#ffffff",
      primary: "#4f46e5",
    },
  },
  {
    id: "midnight-dark",
    name: "الليلي الداكن",
    description: "وضع داكن أنيق قليل التوهج",
    mode: "dark",
    modeLabel: "داكن",
    themeColor: "#090d16",
    preview: {
      sidebar: "#060911",
      bg: "#090d16",
      card: "#111827",
      primary: "#14b8a6",
    },
  },
  {
    id: "obsidian-amber",
    name: "الأوبسيديان الذهبي",
    description: "مخصص لغرف التحكم والورديات الليلية",
    mode: "dark",
    modeLabel: "داكن",
    themeColor: "#0c0b0e",
    preview: {
      sidebar: "#09080b",
      bg: "#0c0b0e",
      card: "#151419",
      primary: "#f59e0b",
    },
  },
];

export function isValidThemeId(themeId) {
  return THEMES.some((t) => t.id === themeId);
}

export function getThemeById(themeId) {
  return THEMES.find((t) => t.id === themeId) || THEMES[0];
}

export function getStoredThemeId(storage = undefined) {
  try {
    const saved = resolveStorage(storage)?.getItem(THEME_STORAGE_KEY);
    return isValidThemeId(saved) ? saved : DEFAULT_THEME_ID;
  } catch (_) {
    return DEFAULT_THEME_ID;
  }
}

export function applyTheme(
  themeId,
  {
    root = typeof document !== "undefined" ? document.documentElement : null,
    storage = undefined,
    persist = true,
  } = {}
) {
  const theme = getThemeById(themeId);
  storage = resolveStorage(storage);

  if (root) {
    root.setAttribute("data-theme", theme.id);
    const doc = root.ownerDocument || root;
    const metaTheme = doc.querySelector?.('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute("content", theme.themeColor);
    }
  }

  if (persist && storage) {
    try {
      storage.setItem(THEME_STORAGE_KEY, theme.id);
    } catch (_) {
      // ignore storage write errors (e.g. private browsing restrictions)
    }
  }

  return theme;
}
