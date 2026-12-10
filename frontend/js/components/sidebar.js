import { APP_CONFIG } from "../config.js";
import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { setTooltip } from "./tooltip.js";

const NAV_SECTIONS = [
  {
    title: "البيانات التأسيسية",
    items: [
      { id: "units", label: "وحدات القياس", icon: "scale", status: "live" },
      { id: "item-sets", label: "فئات الأصناف", icon: "box", status: "live" },
      { id: "item-families", label: "عائلات الأصناف", icon: "tag", status: "live" },
      { id: "account-sets", label: "فئات الحسابات", icon: "cards", status: "live" },
      { id: "accounts", label: "دليل الحسابات", icon: "cards", status: "live" },
      { id: "production-lines", label: "خطوط الإنتاج", icon: "cog", status: "live" },
      { id: "items", label: "الأصناف والخامات", icon: "clipboardList", status: "live" },
      { id: "item-units-relations", label: "وحدات الأصناف", icon: "scale", status: "live" },
      { id: "reorder-levels", label: "حدود الطلب للمخازن", icon: "alert", status: "live" },
      { id: "daily-transactions", label: "الحركات اليومية", icon: "swap", status: "live" },
      { id: "warehouses", label: "المخازن والجرد", icon: "warehouse", status: "soon" },
    ],
  },
  {
    title: "التصنيع والتكلفة",
    items: [
      { id: "boms", label: "وصفات التصنيع", icon: "layers", status: "soon" },
      { id: "production", label: "أوامر الإنتاج والهالك", icon: "cog", status: "soon" },
      { id: "costing", label: "التكاليف والتسعير", icon: "tag", status: "soon" },
    ],
  },
  {
    title: "الربحية والقرارات",
    items: [
      { id: "profitability", label: "الأرباح والخسائر", icon: "trendingUp", status: "soon" },
      { id: "theft-audit", label: "مراقبة الفقد والسرقة", icon: "shield", status: "soon" },
      { id: "recommendations", label: "التوصيات الذكية", icon: "spark", status: "soon" },
    ],
  },
];

export function renderSidebar(container, { activeRoute = "units", backendOnline = true, onNavigate, onClose } = {}) {
  clearChildren(container);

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

  let navIdx = 0;
  for (const section of NAV_SECTIONS) {
    const list = el("ul", { className: "nav-list" });
    for (const item of section.items) {
      navIdx += 1;
      const isLive = item.status === "live";
      const isActive = item.id === activeRoute;

      const btn = el("button", {
        type: "button",
        className: `nav-item-btn ${isActive ? "is-active" : ""}`,
        disabled: !isLive,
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
        el("span", {
          className: `nav-tag ${isLive ? "nav-tag--live" : ""}`,
          text: isLive ? "مفعّل" : "قريباً",
        }),
      ]);
      setTooltip(
        btn,
        isLive ? `الانتقال إلى ${item.label}` : `${item.label} (سيتم بناؤها في المرحلة القادمة)`,
        isLive && navIdx <= 9 ? `Alt+${navIdx}` : null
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
