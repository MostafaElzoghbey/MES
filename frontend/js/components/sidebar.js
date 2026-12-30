import { APP_CONFIG } from "../config.js";
import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { setTooltip } from "./tooltip.js";

export const DEFAULT_ROUTE = "daily-transactions";

export const NAV_SECTIONS = [
  {
    title: "العمليات اليومية والمخازن",
    items: [
      { id: "daily-transactions", label: "الحركات اليومية", icon: "swap", status: "live" },
      { id: "vouchers", label: "الفواتير والمستندات", icon: "receipt", status: "live" },
      { id: "warehouses", label: "المخازن والجرد", icon: "warehouse", status: "soon" },
      { id: "reorder-levels", label: "حدود الطلب للمخازن", icon: "alert", status: "live" },
      { id: "treasury", label: "المقبوضات والمدفوعات", icon: "wallet", status: "soon" },
      { id: "account-statements", label: "كشوف الحسابات والذمم", icon: "fileText", status: "soon" },
    ],
  },
  {
    title: "التصنيع والإنتاج",
    items: [
      { id: "production", label: "الإنتاج", icon: "factory", status: "live" },
      { id: "boms", label: "وصفات التصنيع", icon: "layers", status: "live" },
      { id: "quality-control", label: "جودة الخامات والإنتاج", icon: "checkCircle", status: "soon" },
      { id: "production-lines", label: "خطوط الإنتاج", icon: "cog", status: "live" },
    ],
  },
  {
    title: "الأصناف والوحدات",
    items: [
      { id: "items", label: "الأصناف والخامات", icon: "clipboardList", status: "live" },
      { id: "item-units-relations", label: "وحدات الأصناف", icon: "link", status: "live" },
      { id: "item-sets", label: "فئات الأصناف", icon: "box", status: "live" },
      { id: "item-families", label: "عائلات الأصناف", icon: "tag", status: "live" },
      { id: "units", label: "وحدات القياس", icon: "scale", status: "live" },
    ],
  },
  {
    title: "الحسابات وقواعد التشغيل",
    items: [
      { id: "accounts", label: "دليل الحسابات", icon: "cards", status: "live" },
      { id: "account-sets", label: "فئات الحسابات", icon: "grid", status: "live" },
      { id: "operation-types", label: "أنواع العمليات", icon: "slidersHorizontal", status: "live" },
    ],
  },
  {
    title: "التكاليف والربحية والقرارات",
    items: [
      { id: "costing", label: "التكاليف والتسعير", icon: "calculator", status: "soon" },
      { id: "profitability", label: "الأرباح والخسائر", icon: "trendingUp", status: "soon" },
      { id: "theft-audit", label: "مراقبة الفقد والسرقة", icon: "shield", status: "soon" },
      { id: "recommendations", label: "التوصيات الذكية", icon: "spark", status: "soon" },
    ],
  },
  {
    title: "الإدارة والنظام",
    items: [
      { id: "users-permissions", label: "المستخدمون والصلاحيات", icon: "users", status: "soon" },
      { id: "audit-log", label: "سجل التدقيق والاعتماد", icon: "history", status: "soon" },
      { id: "system-settings", label: "إعدادات النظام", icon: "settings", status: "live" },
    ],
  },
];

/**
 * Returns all live (active) navigation items in sidebar order.
 * Numeric (Shift+1..9) navigation shortcuts are intentionally disabled:
 * positional numbering silently reassigns shortcuts whenever a screen is
 * inserted, which broke users' muscle memory. `shortcutKey` is kept as
 * null for API compatibility with renderers that read it.
 */
export function getLiveNavItems() {
  const live = [];
  for (const section of NAV_SECTIONS) {
    for (const item of section.items) {
      if (item.status === "live") {
        live.push({ ...item, shortcutKey: null });
      }
    }
  }
  return live;
}

export function renderSidebar(container, { activeRoute = DEFAULT_ROUTE, backendOnline = true, onNavigate, onClose } = {}) {
  clearChildren(container);

  const shortcutByRoute = new Map(
    getLiveNavItems().map((item) => [item.id, item.shortcutKey])
  );

  const closeBtn = el("button", {
    type: "button",
    className: "btn btn-icon sidebar-close-btn",
    "aria-label": "إغلاق القائمة الجانبية",
    onClick: () => {
      if (typeof onClose === "function") onClose();
    },
  }, [createIcon("close", { size: 17 })]);
  setTooltip(closeBtn, "إخفاء القائمة الجانبية", "B");

  const brand = el("div", { className: "sidebar-brand" }, [
    el("div", { className: "sidebar-brand-main" }, [
      el("div", { className: "brand-mark" }, [createIcon("cog", { size: 22 })]),
      el("div", {}, [
        el("div", { className: "brand-title", text: APP_CONFIG.appName }),
        el("div", { className: "brand-subtitle", text: APP_CONFIG.appSubtitle }),
      ]),
    ]),
    closeBtn,
  ]);

  const nav = el("nav", { className: "sidebar-nav" });

  for (const section of NAV_SECTIONS) {
    const list = el("ul", { className: "nav-list" });
    for (const item of section.items) {
      const isLive = item.status === "live";
      const isActive = isLive && item.id === activeRoute;
      const shortcutKey = shortcutByRoute.get(item.id) || null;

      const btn = el("button", {
        type: "button",
        className: `nav-item-btn ${isActive ? "is-active" : ""}`,
        disabled: !isLive,
        "aria-disabled": !isLive ? "true" : null,
        "aria-current": isActive ? "page" : null,
        "data-route": item.id,
        onClick: () => {
          if (isLive && typeof onNavigate === "function") {
            onNavigate(item.id);
          }
        },
      }, [
        el("span", { className: "nav-item-main" }, [
          el("span", { className: "nav-item-icon" }, [createIcon(item.icon, { size: 17 })]),
          el("span", { text: item.label }),
        ]),
      ]);

      setTooltip(
        btn,
        isLive ? `الانتقال إلى ${item.label}` : `${item.label} (غير مفعّلة حالياً)`,
        isLive ? shortcutKey : null
      );

      list.appendChild(el("li", {}, [btn]));
    }

    nav.appendChild(el("div", { className: "nav-section" }, [
      el("div", { className: "nav-section-title", text: section.title }),
      list,
    ]));
  }

  const footer = el("div", { className: "sidebar-footer" }, [
    el("span", { className: "sidebar-status-wrap" }, [
      el("span", {
        className: `sidebar-status-dot ${backendOnline ? "is-online" : "is-offline"}`,
        "aria-hidden": "true",
      }),
      el("span", { text: backendOnline ? "متصل بالخادم المحلي" : "الخادم غير متاح" }),
    ]),
    el("span", { className: "sidebar-version", text: "v1.0" }),
  ]);

  container.appendChild(brand);
  container.appendChild(nav);
  container.appendChild(footer);
}
