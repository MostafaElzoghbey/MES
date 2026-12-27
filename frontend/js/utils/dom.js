import { formatCurrencyParts } from "./format.js";

/**
 * أدوات مساعدة لبناء عناصر DOM بأمان (دون حقن HTML غير موثوق).
 */

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;

    if (key === "className") {
      node.className = String(value);
    } else if (key === "text") {
      node.textContent = String(value);
    } else if (key === "dataset" && typeof value === "object") {
      for (const [dKey, dVal] of Object.entries(value)) {
        if (dVal !== undefined && dVal !== null) {
          node.dataset[dKey] = String(dVal);
        }
      }
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      node.setAttribute(key, "");
    } else {
      node.setAttribute(key, String(value));
    }
  }

  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === "string" || typeof child === "number") {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }

  return node;
}

export function clearChildren(container) {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
}

export function createSwitchControl({
  checked = true,
  label = "حالة التفعيل",
  activeBadge = "نشطة",
  inactiveBadge = "معطلة",
  activeDescription = "متاحة للاستخدام",
  inactiveDescription = "موقوفة مؤقتاً عن الاستخدام الجديد",
  onChange = null,
} = {}) {
  const input = el("input", {
    type: "checkbox",
    role: "switch",
    className: "switch-input",
    checked: Boolean(checked),
  });

  const badgeEl = el("span", { className: "switch-status-badge" });
  const descEl = el("span", { className: "switch-desc" });
  const card = el("label", { className: "switch-card" }, [
    el("span", { className: "switch-content" }, [
      el("span", { className: "switch-title-row" }, [
        el("span", { className: "switch-title", text: label }),
        badgeEl,
      ]),
      descEl,
    ]),
    el("span", { className: "switch-control", "aria-hidden": "true" }, [
      input,
      el("span", { className: "switch-track" }, [
        el("span", { className: "switch-thumb" }),
      ]),
    ]),
  ]);

  function sync() {
    const isOn = Boolean(input.checked);
    card.classList.toggle("is-checked", isOn);
    badgeEl.className = `switch-status-badge ${isOn ? "badge-active" : "switch-status-badge--off"}`;
    badgeEl.textContent = isOn ? activeBadge : inactiveBadge;
    descEl.textContent = isOn ? activeDescription : inactiveDescription;
  }

  input.addEventListener("change", () => {
    sync();
    if (typeof onChange === "function") {
      onChange(input.checked);
    }
  });

  sync();
  return { element: card, input };
}

export function renderCurrency(
  value,
  { currencyLabel = "ج.م", className = "", strong = false } = {}
) {
  const { amount, currency } = formatCurrencyParts(value, currencyLabel);
  const tag = strong ? "strong" : "span";
  const classes = ["currency-value", className].filter(Boolean).join(" ");
  if (!currency) {
    return el(tag, { className: classes, text: amount });
  }
  return el(tag, { className: classes }, [
    el("span", { className: "ltr-num", text: amount }),
    " ",
    el("span", { className: "currency-unit", text: currency }),
  ]);
}

let overlayLocked = false;
let lockedPaddingSide = "";
let lockedPrevPadding = "";
let overlayResizeHandler = null;

function restoreOverlayPadding(body) {
  if (lockedPaddingSide) {
    body.style[lockedPaddingSide] = lockedPrevPadding;
    lockedPaddingSide = "";
    lockedPrevPadding = "";
  }
}

function applyOverlayScrollLock(html, body) {
  restoreOverlayPadding(body);
  html.classList.remove("has-overlay-open");
  body.classList.remove("has-overlay-open");

  const sbWidth = Math.max(0, window.innerWidth - html.clientWidth);
  const prevLeft = html.getBoundingClientRect?.().left ?? 0;
  html.classList.add("has-overlay-open");
  body.classList.add("has-overlay-open");

  if (sbWidth > 0) {
    const nextLeft = html.getBoundingClientRect?.().left ?? 0;
    const side = Math.abs(nextLeft - prevLeft) > 0.5 ? "paddingLeft" : "paddingRight";
    lockedPaddingSide = side;
    lockedPrevPadding = body.style[side] || "";
    const currentPx = parseFloat(window.getComputedStyle?.(body)?.[side]) || 0;
    body.style[side] = `${currentPx + sbWidth}px`;
  }
}

/**
 * قفل تمرير الصفحة بشكل موحّد عند فتح نافذة منبثقة أو قائمة جانبية على الجوال،
 * مع تعويض عرض شريط التمرير وإعادة حسابه عند تغيّر أبعاد النافذة لمنع اهتزاز الصفحة
 * أو بقاء هامش قديم بعد التبديل بين سطح المكتب والجوال.
 */
export function syncOverlayLock() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const html = document.documentElement;
  const body = document.body;
  if (!html || !body) return;

  const sidebarOpen = Boolean(document.getElementById("sidebar")?.classList.contains("is-open"));
  const modalOpen = Boolean(document.getElementById("modal-root")?.hasChildNodes());
  const themeSheetOpen = Boolean(
    window.innerWidth <= 640 && document.querySelector(".theme-popover-backdrop")
  );
  const shouldLock = Boolean(sidebarOpen || modalOpen || themeSheetOpen);

  if (shouldLock) {
    applyOverlayScrollLock(html, body);
    if (!overlayLocked) {
      overlayLocked = true;
      if (typeof window.addEventListener === "function" && !overlayResizeHandler) {
        overlayResizeHandler = () => syncOverlayLock();
        window.addEventListener("resize", overlayResizeHandler);
      }
    }
  } else if (overlayLocked) {
    html.classList.remove("has-overlay-open");
    body.classList.remove("has-overlay-open");
    restoreOverlayPadding(body);
    if (overlayResizeHandler && typeof window.removeEventListener === "function") {
      window.removeEventListener("resize", overlayResizeHandler);
    }
    overlayResizeHandler = null;
    overlayLocked = false;
  } else {
    html.classList.toggle("has-overlay-open", false);
    body.classList.toggle("has-overlay-open", false);
  }
}
