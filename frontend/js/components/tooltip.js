import { clearChildren, el } from "../utils/dom.js";
import { formatShortcutTokens, shortcutManager } from "../utils/shortcuts.js";

/**
 * نظام التلميحات الذكي (Accessible & Theme-Aware Tooltip System)
 * - يعرض اسم الإجراء + شارة اختصار لوحة المفاتيح (<kbd>) عند الوقوف بالماوس أو التركيز بالكيبورد.
 * - يعمل تلقائياً عبر Event Delegation لأي عنصر يحمل data-tooltip أو title.
 */

let initialized = false;
let tooltipEl = null;
let activeTarget = null;
let showTimer = null;
let hideTimer = null;
let tooltipSeq = 0;
let lastPointerType = "";

function ensureTooltipNode() {
  if (tooltipEl && document.body.contains(tooltipEl)) return tooltipEl;
  tooltipEl = el("div", {
    id: `mes-tooltip-${++tooltipSeq}`,
    className: "mes-tooltip",
    role: "tooltip",
    hidden: true,
  });
  document.body.appendChild(tooltipEl);
  return tooltipEl;
}

function resolveShortcutCombo(shortcutRef) {
  if (!shortcutRef) return "";
  const registered = shortcutManager.get(shortcutRef);
  if (registered?.keys) return registered.keys;
  return String(shortcutRef);
}

/**
 * إرفاق تلميح واختصار كيبورد بأي عنصر DOM بشكل برمجي.
 */
export function setTooltip(element, text, shortcutRef = null, { position = "top" } = {}) {
  if (!element) return element;
  if (text) {
    element.dataset.tooltip = text;
  } else {
    delete element.dataset.tooltip;
  }
  if (shortcutRef) {
    element.dataset.shortcut = shortcutRef;
  } else {
    delete element.dataset.shortcut;
  }
  if (position && position !== "top") {
    element.dataset.tooltipPos = position;
  }
  if (element.hasAttribute("title")) {
    element.removeAttribute("title");
  }
  return element;
}

function findTooltipTarget(node) {
  if (!(node instanceof Element)) return null;
  const target = node.closest("[data-tooltip], [title]");
  if (!target) return null;
  // Convert native title to custom data-tooltip on the fly to avoid ugly OS popups
  if (!target.dataset.tooltip && target.hasAttribute("title")) {
    const titleText = target.getAttribute("title");
    if (titleText && titleText.trim()) {
      target.dataset.tooltip = titleText.trim();
      target.removeAttribute("title");
    }
  }
  if (!target.dataset.tooltip) return null;
  return target;
}

function positionTooltip(target, tip) {
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    hideTooltipImmediate();
    return;
  }

  tip.style.left = "0px";
  tip.style.top = "0px";
  const tipRect = tip.getBoundingClientRect();
  const gap = 8;
  const margin = 10;

  const preferredPos = target.dataset.tooltipPos || "top";
  let placeBelow = preferredPos === "bottom";

  if (!placeBelow && rect.top - tipRect.height - gap < margin) {
    placeBelow = true;
  } else if (placeBelow && rect.bottom + tipRect.height + gap > window.innerHeight - margin) {
    if (rect.top - tipRect.height - gap >= margin) {
      placeBelow = false;
    }
  }

  let top = placeBelow ? rect.bottom + gap : rect.top - tipRect.height - gap;
  top = Math.max(margin, Math.min(top, window.innerHeight - tipRect.height - margin));

  let left = rect.left + (rect.width - tipRect.width) / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));

  tip.dataset.placement = placeBelow ? "bottom" : "top";
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function showTooltipFor(target) {
  if (!target || !document.contains(target)) return;
  const text = target.dataset.tooltip;
  if (!text) return;

  const tip = ensureTooltipNode();
  clearChildren(tip);

  tip.appendChild(el("span", { className: "mes-tooltip-text", text }));

  const combo = resolveShortcutCombo(target.dataset.shortcut);
  const tokens = formatShortcutTokens(combo);
  if (tokens.length > 0) {
    const kbdWrap = el("span", { className: "mes-tooltip-kbd", dir: "ltr" });
    tokens.forEach((tok, idx) => {
      if (idx > 0) kbdWrap.appendChild(el("span", { className: "mes-tooltip-kbd-sep", text: "+" }));
      kbdWrap.appendChild(el("kbd", { className: "mes-tooltip-key", text: tok }));
    });
    tip.appendChild(kbdWrap);
  }

  tip.hidden = false;
  tip.classList.add("is-visible");
  activeTarget = target;
  target.setAttribute("aria-describedby", tip.id);
  positionTooltip(target, tip);
}

export function hideTooltipImmediate() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  showTimer = null;
  hideTimer = null;
  if (activeTarget && tooltipEl) {
    if (activeTarget.getAttribute("aria-describedby") === tooltipEl.id) {
      activeTarget.removeAttribute("aria-describedby");
    }
  }
  activeTarget = null;
  if (tooltipEl) {
    tooltipEl.classList.remove("is-visible");
    tooltipEl.hidden = true;
  }
}

function scheduleShow(target, delay = 200) {
  clearTimeout(hideTimer);
  if (activeTarget === target && tooltipEl && !tooltipEl.hidden) {
    showTooltipFor(target);
    return;
  }
  clearTimeout(showTimer);
  showTimer = setTimeout(() => {
    showTooltipFor(target);
  }, delay);
}

function scheduleHide(delay = 60) {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    hideTooltipImmediate();
  }, delay);
}

export function initTooltips() {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const target = findTooltipTarget(e.target);
    if (!target) {
      if (activeTarget) scheduleHide();
      return;
    }
    if (target === activeTarget) {
      clearTimeout(hideTimer);
      return;
    }
    scheduleShow(target, 200);
  });

  document.addEventListener("pointerout", (e) => {
    if (!activeTarget && !showTimer) return;
    const next = findTooltipTarget(e.relatedTarget);
    if (next && next === activeTarget) return;
    scheduleHide(60);
  });

  document.addEventListener("focusin", (e) => {
    if (lastPointerType === "touch") return;
    const target = findTooltipTarget(e.target);
    if (!target) return;
    // Show on keyboard focus-visible (or any focus on buttons/controls)
    const isFocusVisible = typeof target.matches === "function" && target.matches(":focus-visible");
    if (isFocusVisible) {
      scheduleShow(target, 90);
    }
  });

  document.addEventListener("focusout", () => {
    hideTooltipImmediate();
  });

  document.addEventListener("pointerdown", (e) => {
    lastPointerType = e.pointerType || "";
    hideTooltipImmediate();
  }, true);

  document.addEventListener("keydown", (e) => {
    lastPointerType = "";
    if (e.key === "Escape") {
      hideTooltipImmediate();
    }
  }, true);

  window.addEventListener("scroll", hideTooltipImmediate, true);
  window.addEventListener("resize", hideTooltipImmediate);
}
