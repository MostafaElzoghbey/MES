import { APP_CONFIG } from "../config.js";
import { clearChildren, el } from "../utils/dom.js";

const NAV_SECTIONS = [
  {
    title: "البيانات التأسيسية",
    items: [
      { id: "units", label: "وحدات القياس", icon: "⚖️", status: "live" },
      { id: "items", label: "الأصناف والخامات", icon: "📦", status: "soon" },
      { id: "warehouses", label: "المخازن والجرد", icon: "🏭", status: "soon" },
    ],
  },
  {
    title: "التصنيع والتكلفة",
    items: [
      { id: "boms", label: "وصفات التصنيع (BOM)", icon: "🧾", status: "soon" },
      { id: "production", label: "أوامر الإنتاج والهالك", icon: "⚙️", status: "soon" },
      { id: "costing", label: "التكاليف والتسعير", icon: "🏷️", status: "soon" },
    ],
  },
  {
    title: "الربحية والقرارات",
    items: [
      { id: "profitability", label: "الأرباح والخسائر", icon: "📈", status: "soon" },
      { id: "theft-audit", label: "مراقبة الفقد والسرقة", icon: "🛡️", status: "soon" },
      { id: "recommendations", label: "التوصيات الذكية", icon: "💡", status: "soon" },
    ],
  },
];

const FOUR_PILLARS = [
  "١. قياس الربح والخسارة الفعلي",
  "٢. جرد المخازن وكشف السرقة",
  "٣. حساب التكلفة وسعر البيع",
  "٤. تقارير وتوصيات تحسين الأداء",
];

export function renderSidebar(container, { activeRoute = "units", onNavigate } = {}) {
  clearChildren(container);

  const brand = el("div", { className: "sidebar-brand" }, [
    el("div", { className: "brand-mark", text: "م" }),
    el("div", {}, [
      el("div", { className: "brand-title", text: APP_CONFIG.appName }),
      el("div", { className: "brand-subtitle", text: APP_CONFIG.appSubtitle }),
    ]),
  ]);

  const nav = el("nav", { className: "sidebar-nav" });

  for (const section of NAV_SECTIONS) {
    const list = el("ul", { className: "nav-list" });
    for (const item of section.items) {
      const isLive = item.status === "live";
      const isActive = item.id === activeRoute;

      const btn = el("button", {
        type: "button",
        className: `nav-item-btn ${isActive ? "is-active" : ""}`,
        disabled: !isLive,
        title: isLive ? item.label : "سيتم بناؤها في المرحلة القادمة",
        onClick: () => {
          if (isLive && typeof onNavigate === "function") {
            onNavigate(item.id);
          }
        },
      }, [
        el("span", { className: "nav-item-main" }, [
          el("span", { text: item.icon, "aria-hidden": "true" }),
          el("span", { text: item.label }),
        ]),
        el("span", {
          className: `nav-tag ${isLive ? "nav-tag--live" : ""}`,
          text: isLive ? "مفعّل" : "قريباً",
        }),
      ]);

      list.appendChild(el("li", {}, [btn]));
    }

    nav.appendChild(el("div", {}, [
      el("div", { className: "nav-section-title", text: section.title }),
      list,
    ]));
  }

  const pillarsBox = el("div", { className: "sidebar-pillars" }, [
    el("div", { className: "sidebar-pillars-title", text: "أهداف النظام الأربعة" }),
    el("ul", { className: "pillars-list" }, FOUR_PILLARS.map((p) => el("li", { text: p }))),
  ]);

  container.appendChild(brand);
  container.appendChild(nav);
  container.appendChild(pillarsBox);
}
