import { el } from "../utils/dom.js";
import { formatNumber } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";

/**
 * شبكة بطاقات المؤشرات التنفيذية (Executive KPI Grid).
 * تدعم عرض القيمة، الأيقونة، التلميح، وشريط النسبة المئوية الاختياري.
 */
export function renderKpiGrid(items, { ariaLabel = "ملخص المؤشرات" } = {}) {
  return el(
    "section",
    { className: "kpi-grid", "aria-label": ariaLabel },
    items.map((item) => {
      const hasPercent = typeof item.percent === "number" && Number.isFinite(item.percent);
      const clampedPercent = hasPercent ? Math.max(0, Math.min(100, Math.round(item.percent))) : 0;
      const isClickable = typeof item.onClick === "function";

      const cardProps = {
        className: `kpi-card kpi-card--${item.tone || "teal"} ${isClickable ? "kpi-card--clickable" : ""}`.trim(),
      };
      if (item.title) cardProps.title = item.title;
      if (isClickable) {
        cardProps.role = "button";
        cardProps.tabIndex = 0;
        cardProps.onClick = () => item.onClick();
        cardProps.onKeydown = (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            item.onClick();
          }
        };
      }

      return el("article", cardProps, [
        el("div", { className: "kpi-header" }, [
          el("span", { className: "kpi-label", text: item.label }),
          el("span", { className: `kpi-icon-badge kpi-icon-badge--${item.tone || "teal"}` }, [
            createIcon(item.icon, { size: 18 }),
          ]),
        ]),
        el("div", { className: "kpi-value-row" }, [
          item.value instanceof Node
            ? el("div", { className: "kpi-value" }, [item.value])
            : el("div", { className: "kpi-value ltr-num", text: item.value }),
          hasPercent
            ? el("span", {
                className: `kpi-ratio-pill kpi-ratio-pill--${item.tone || "teal"} ltr-num`,
                text: `${formatNumber(clampedPercent, 0)}%`,
              })
            : null,
        ]),
        el("div", { className: "kpi-hint", text: item.hint }),
        hasPercent
          ? el("div", { className: "kpi-progress-track", "aria-hidden": "true" }, [
              el("div", {
                className: `kpi-progress-fill kpi-progress-fill--${item.tone || "teal"}`,
                style: `width: ${clampedPercent}%;`,
              }),
            ])
          : null,
      ]);
    })
  );
}
