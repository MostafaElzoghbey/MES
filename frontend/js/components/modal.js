import { clearChildren, el, syncOverlayLock } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { hideTooltipImmediate, setTooltip } from "./tooltip.js";

const modalRoot = () => document.getElementById("modal-root");
let modalSeq = 0;
const modalStack = [];
export const MODAL_BASE_Z_INDEX = 1000;
export const MODAL_Z_STEP = 20;
export const DEFAULT_MAX_MODAL_DEPTH = 4;

/**
 * دوال نقية لإدارة طبقات المكدّس (قابلة للاختبار مباشرةً بدون DOM).
 */
export function resolveModalLayerZIndex(depth = 0) {
  const safeDepth = Math.max(0, Number(depth) || 0);
  return MODAL_BASE_Z_INDEX + safeDepth * MODAL_Z_STEP;
}

export function canPushModalLayer({
  stackKeys = [],
  stackKey = null,
  depth = 0,
  maxDepth = DEFAULT_MAX_MODAL_DEPTH,
} = {}) {
  const limit = Math.max(1, Number(maxDepth) || DEFAULT_MAX_MODAL_DEPTH);
  if (depth >= limit) {
    return { allowed: false, reason: "max_depth" };
  }
  if (stackKey && Array.isArray(stackKeys) && stackKeys.includes(String(stackKey))) {
    return { allowed: false, reason: "duplicate_key" };
  }
  return { allowed: true, reason: null };
}

export function getModalStackDepth() {
  return modalStack.length;
}

export function hasModalStackKey(stackKey) {
  if (!stackKey) return false;
  const key = String(stackKey);
  return modalStack.some((layer) => layer.stackKey === key);
}

/**
 * يعيد أعلى z-index مناسب للقوائم المنسدلة العائمة (searchableSelect / multiSelect / actionMenu)
 * لضمان ظهورها دائماً فوق أعلى نافذة متداخلة دون أن تنزل خلفها.
 */
export function getTopOverlayZIndex() {
  if (modalStack.length === 0) return 1100;
  const topZ = modalStack[modalStack.length - 1].zIndex;
  return topZ + 10;
}

export function isElementInTopModal(targetEl) {
  if (!targetEl || modalStack.length === 0) return false;
  const top = modalStack[modalStack.length - 1];
  return Boolean(top?.backdrop && top.backdrop.contains(targetEl));
}

function getTopLayer() {
  return modalStack.length > 0 ? modalStack[modalStack.length - 1] : null;
}

function syncLayerInteractivity() {
  const lastIdx = modalStack.length - 1;
  modalStack.forEach((layer, idx) => {
    const isTop = idx === lastIdx;
    const depth = idx;
    layer.zIndex = resolveModalLayerZIndex(depth);
    if (layer.backdrop) {
      layer.backdrop.style.zIndex = String(layer.zIndex);
      layer.backdrop.dataset.modalDepth = String(depth);
      layer.backdrop.classList.toggle("is-covered", !isTop);
      if (isTop) {
        layer.backdrop.removeAttribute("aria-hidden");
        layer.backdrop.inert = false;
      } else {
        layer.backdrop.setAttribute("aria-hidden", "true");
        layer.backdrop.inert = true;
      }
    }
    if (layer.dialog) {
      layer.dialog.dataset.modalDepth = String(depth);
      layer.dialog.classList.toggle("modal-dialog--nested", depth > 0);
    }
  });
}

function syncBodyOverlayLock() {
  syncOverlayLock();
}

function removeLayerFromStack(layer) {
  const idx = modalStack.indexOf(layer);
  if (idx === -1) return false;
  modalStack.splice(idx, 1);
  if (typeof layer.teardown === "function") layer.teardown();
  if (layer.backdrop && layer.backdrop.parentNode) {
    layer.backdrop.parentNode.removeChild(layer.backdrop);
  }
  syncLayerInteractivity();
  syncBodyOverlayLock();
  return true;
}

/**
 * يغلق أعلى نافذة فقط في المكدّس دون المساس بالنوافذ المفتوحة تحتها.
 */
export function closeModal() {
  hideTooltipImmediate();
  const top = getTopLayer();
  if (!top) {
    syncBodyOverlayLock();
    return;
  }
  if (typeof top.handleClose === "function") {
    return top.handleClose();
  }
  removeLayerFromStack(top);
}

/**
 * يغلق جميع النوافذ المفتوحة من الأعلى إلى الأسفل (للحالات الاستثنائية كالتنقل الإجباري).
 */
export function closeAllModals({ invokeOnClose = true } = {}) {
  hideTooltipImmediate();
  while (modalStack.length > 0) {
    const layer = modalStack.pop();
    if (typeof layer.teardown === "function") layer.teardown();
    if (layer.backdrop && layer.backdrop.parentNode) {
      layer.backdrop.parentNode.removeChild(layer.backdrop);
    }
    if (invokeOnClose && typeof layer.onClose === "function") {
      try {
        layer.onClose();
      } catch (_) {
        // continue tearing down remaining layers
      }
    }
  }
  syncBodyOverlayLock();
}

function isElementVisible(node) {
  if (!node || !node.isConnected) return false;
  if (node.closest?.("[hidden]")) return false;
  if (node.offsetParent !== null) return true;
  if (node === document.activeElement) return true;
  const style = window.getComputedStyle?.(node);
  return Boolean(style && style.display !== "none" && style.visibility !== "hidden" && style.position === "fixed");
}

function getFocusableElements(container) {
  if (!container) return [];
  return [...container.querySelectorAll(
    'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
  )].filter(isElementVisible);
}

function getFormNavigableFields(formEl) {
  if (!formEl) return [];
  return [...formEl.querySelectorAll(
    'input:not(:disabled):not([type="hidden"]):not([readonly]), select:not(:disabled), textarea:not(:disabled):not([readonly]), button.searchable-select__trigger:not(:disabled), button.multi-select__trigger:not(:disabled)'
  )].filter((node) => {
    if (node.getAttribute("tabindex") === "-1") return false;
    if (node.classList.contains("modal-skip-enter")) return false;
    if (node.classList.contains("date-native-picker")) return false;
    return isElementVisible(node);
  });
}

/**
 * المنطق النقي لقرار التنقل بين الحقول (Enter / Shift+Enter / field-commit):
 * - "focus": انتقل إلى الحقل صاحب الرقم index
 * - "primary": انتهت الحقول — ركّز زر الحفظ الرئيسي في الفوتر
 * - "none": لا انتقال
 */
export function resolveFieldAdvanceTarget({ currentIndex = -1, fieldCount = 0, direction = 1 } = {}) {
  const count = Number(fieldCount);
  const current = Number(currentIndex);
  if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(current) || current < 0 || current >= count) {
    return { action: "none" };
  }
  const target = current + (direction < 0 ? -1 : 1);
  if (target >= count) return direction < 0 ? { action: "none" } : { action: "primary" };
  if (target < 0) return { action: "none" };
  return { action: "focus", index: target };
}

/**
 * المنطق النقي لمصيدة Tab داخل النافذة:
 * يعيد رقم العنصر المستهدف عند الالتفاف، أو null لترك السلوك الافتراضي.
 */
export function resolveTabTrapTarget({ activeIndex = -1, count = 0, shiftKey = false, inside = true } = {}) {
  const total = Number(count);
  if (!Number.isFinite(total) || total <= 0) return null;
  const current = Number(activeIndex);
  if (!inside || !Number.isFinite(current) || current < 0 || current >= total) {
    return shiftKey ? total - 1 : 0;
  }
  if (shiftKey && current === 0) return total - 1;
  if (!shiftKey && current === total - 1) return 0;
  return null;
}

/** المنطق النقي لمفاتيح قائمة «المزيد من الإجراءات» داخل النافذة. */
export function getOverflowMenuKeyAction(key) {
  switch (key) {
    case "Escape":
      return "close-restore";
    case "Tab":
      return "close";
    case "ArrowDown":
      return "next";
    case "ArrowUp":
      return "prev";
    default:
      return null;
  }
}

function focusControlFast(target) {
  if (!target) return;
  target.focus({ preventScroll: false });
  target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  if (target.tagName === "INPUT" && (target.type === "text" || target.type === "number" || target.type === "search")) {
    try {
      if (target.value) target.select();
    } catch (_) {
      // ignore non-selectable inputs
    }
  }
}

function createOverflowMenuControl(actions = [], onActionInvoke = null) {
  const validActions = (actions || []).filter(Boolean);
  if (validActions.length === 0) return null;

  let menuEl = null;
  let open = false;

  const triggerBtn = el("button", {
    type: "button",
    className: "modal-overflow-trigger",
    "aria-label": "المزيد من الإجراءات",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
  }, [createIcon("moreVertical", { size: 17 })]);
  setTooltip(triggerBtn, "المزيد من الإجراءات");

  function positionMenu() {
    if (!menuEl || !open) return;
    const rect = triggerBtn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    menuEl.style.top = "0px";
    menuEl.style.left = "0px";
    const menuW = Math.min(260, Math.max(210, menuEl.offsetWidth || 220));
    const menuH = menuEl.offsetHeight || 160;
    let left = rect.left;
    if (left + menuW > vw - 12) left = Math.max(12, rect.right - menuW);
    if (left < 12) left = 12;
    let top = rect.bottom + 6;
    if (top + menuH > vh - 12) top = Math.max(12, rect.top - menuH - 6);
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
  }

  function closeMenu({ restoreFocus = false } = {}) {
    if (!open) return;
    open = false;
    triggerBtn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutside, true);
    document.removeEventListener("keydown", onMenuKey, true);
    window.removeEventListener("resize", positionMenu);
    window.removeEventListener("scroll", positionMenu, true);
    menuEl?.remove();
    menuEl = null;
    if (restoreFocus && triggerBtn.isConnected) {
      triggerBtn.focus({ preventScroll: true });
    }
  }

  function onOutside(e) {
    if (!open) return;
    if (triggerBtn.contains(e.target) || menuEl?.contains(e.target)) return;
    closeMenu();
  }

  function onMenuKey(e) {
    if (!open || !menuEl) return;
    const action = getOverflowMenuKeyAction(e.key);
    if (action === "close-restore") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu({ restoreFocus: true });
      return;
    }
    if (action === "close") {
      // Tab: أغلق القائمة قبل أن تعالج مصيدة تركيز النافذة الحدث،
      // ولا تمنع الافتراضي حتى ينتقل التركيز بصورة طبيعية.
      closeMenu();
      return;
    }
    const items = [...menuEl.querySelectorAll(".modal-overflow-item:not(:disabled)")];
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement);
    if (action === "next") {
      e.preventDefault();
      items[(idx + 1) % items.length].focus();
    } else if (action === "prev") {
      e.preventDefault();
      items[(idx <= 0 ? items.length : idx) - 1].focus();
    }
  }

  function openMenu() {
    if (open) {
      closeMenu();
      return;
    }
    open = true;
    triggerBtn.setAttribute("aria-expanded", "true");

    const nodes = [];
    validActions.forEach((action, idx) => {
      if (action.dividerBefore && idx > 0) {
        nodes.push(el("div", { className: "modal-overflow-divider", role: "separator" }));
      }
      nodes.push(
        el("button", {
          type: "button",
          role: "menuitem",
          className: `modal-overflow-item${action.danger ? " is-danger" : ""}`,
          disabled: Boolean(action.disabled),
          onClick: (e) => {
            e.stopPropagation();
            closeMenu();
            if (typeof onActionInvoke === "function") {
              onActionInvoke(action);
            } else if (typeof action.onSelect === "function") {
              action.onSelect();
            }
          },
        }, [
          action.icon ? createIcon(action.icon, { size: 15 }) : null,
          el("span", { text: action.label }),
        ])
      );
    });

    menuEl = el("div", {
      className: "modal-overflow-menu",
      role: "menu",
      dir: "rtl",
      onClick: (e) => e.stopPropagation(),
    }, nodes);
    menuEl.style.zIndex = String(getTopOverlayZIndex());

    document.body.appendChild(menuEl);
    positionMenu();
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onMenuKey, true);
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);

    const first = menuEl.querySelector(".modal-overflow-item:not(:disabled)");
    first?.focus({ preventScroll: true });
  }

  triggerBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu();
  });

  const wrap = el("div", { className: "modal-overflow-wrap" }, [triggerBtn]);
  return { element: wrap, close: closeMenu };
}

function toNodeList(value) {
  if (!value) return [];
  return Array.isArray(value) ? value.filter(Boolean) : [value];
}

export function openModal({
  title,
  body,
  footer,
  footerStart = null,
  footerEnd = null,
  small = false,
  wide = false,
  variant = null,
  eyebrow = null,
  badges = null,
  banner = null,
  bannerTone = "info",
  headerActions = null,
  overflowActions = null,
  overflowActionHandler = null,
  tabs = null,
  toolbarActions = null,
  summary = null,
  accentTone = "default",
  rowNav = null,
  restoreFocus = true,
  initialRestoreFocus = null,
  skipAutoFocus = false,
  replace = false,
  stackKey = null,
  maxDepth = DEFAULT_MAX_MODAL_DEPTH,
  onClose = null,
  onBeforeClose = null,
  onSubmitShortcut = null,
}) {
  const root = modalRoot();
  if (!root) return () => {};

  hideTooltipImmediate();
  const previouslyFocused =
    initialRestoreFocus instanceof HTMLElement
      ? initialRestoreFocus
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

  if (replace) {
    const currentTop = getTopLayer();
    if (currentTop) {
      if (typeof currentTop.handleClose === "function") {
        // Close only the current top layer through its guard (onBeforeClose / onClose).
        // If onBeforeClose returns a Promise, wait before pushing the replacement.
        const guardResult = currentTop.handleClose({ shouldRestoreFocus: false });
        if (guardResult && typeof guardResult.then === "function") {
          let cancelled = false;
          let innerClose = null;
          guardResult.then((didClose) => {
            if (cancelled || didClose === false) return;
            innerClose = openModal({
              title,
              body,
              footer,
              footerStart,
              footerEnd,
              small,
              wide,
              variant,
              eyebrow,
              badges,
              banner,
              bannerTone,
              headerActions,
              overflowActions,
              overflowActionHandler,
              tabs,
              toolbarActions,
              summary,
              accentTone,
              rowNav,
              restoreFocus,
              initialRestoreFocus,
              skipAutoFocus,
              replace: false,
              stackKey,
              maxDepth,
              onClose,
              onBeforeClose,
              onSubmitShortcut,
            });
          });
          return (...args) => {
            if (typeof innerClose === "function") {
              return innerClose(...args);
            }
            cancelled = true;
            return true;
          };
        }
        if (guardResult === false) return () => {};
      } else {
        removeLayerFromStack(currentTop);
      }
    }
  } else {
    const pushCheck = canPushModalLayer({
      stackKeys: modalStack.map((l) => l.stackKey).filter(Boolean),
      stackKey,
      depth: modalStack.length,
      maxDepth,
    });
    if (!pushCheck.allowed) {
      return () => {};
    }
  }

  const instanceId = ++modalSeq;
  const titleId = `modal-title-${instanceId}`;
  let closed = false;

  const resolvedVariant = variant || (small ? "confirm" : "form");
  const isStylable = resolvedVariant === "form" || resolvedVariant === "details";
  const summaryNodes = toNodeList(summary);
  const hasSummary = summaryNodes.length > 0;

  let overflowCtrl = null;
  let closeGuardInFlight = false;
  let layerRecord = null;

  const isTopLayer = () => getTopLayer() === layerRecord;

  const handleClose = ({ invokeOnClose = true, shouldRestoreFocus = restoreFocus } = {}) => {
    if (closed || closeGuardInFlight || !layerRecord) return false;
    overflowCtrl?.close?.();
    const finalize = () => {
      if (closed) return false;
      closed = true;
      removeLayerFromStack(layerRecord);
      if (shouldRestoreFocus && previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
      if (invokeOnClose && typeof onClose === "function") onClose();
      return true;
    };
    if (typeof onBeforeClose === "function") {
      let guardRes;
      try {
        guardRes = onBeforeClose();
      } catch (_) {
        return false;
      }
      if (guardRes && typeof guardRes.then === "function") {
        closeGuardInFlight = true;
        return guardRes
          .then((allowed) => {
            closeGuardInFlight = false;
            if (!allowed || closed) return false;
            return finalize();
          })
          .catch(() => {
            closeGuardInFlight = false;
            return false;
          });
      }
      if (!guardRes) return false;
    }
    return finalize();
  };

  const teardownInstance = () => {
    closed = true;
    overflowCtrl?.close?.();
    document.removeEventListener("keydown", onKeyDown);
    dialog.removeEventListener("mes:field-commit", onFieldCommit);
  };

  // Header right/start: eyebrow, title, badges, banner
  const eyebrowNodes = toNodeList(eyebrow);
  const badgeNodes = toNodeList(badges);
  const bannerNodes = toNodeList(banner);
  const headerMain = el("div", { className: "modal-header-main" }, [
    eyebrowNodes.length > 0 ? el("div", { className: "modal-eyebrow" }, eyebrowNodes) : null,
    el("div", { className: "modal-title-row" }, [
      el("h2", { id: titleId, className: "modal-title", text: title }),
      badgeNodes.length > 0 ? el("div", { className: "modal-badges" }, badgeNodes) : null,
    ]),
    bannerNodes.length > 0
      ? el(
          "div",
          {
            className: `modal-banner${bannerTone === "warning" ? " modal-banner--warning" : bannerTone === "danger" ? " modal-banner--danger" : ""}`,
          },
          bannerNodes
        )
      : null,
  ]);

  // Row Navigation Pager (▲/▼)
  // الحالة حية: قد تتغير الصفوف أثناء فتح النافذة (تحديث جدول خارجي)،
  // لذا تُحسب من rowNav.getState() عند توفرها وتُحدَّث الأزرار والعداد في مكانها.
  let rowNavState = rowNav ? { ...rowNav } : null;
  let rowNavEl = null;
  let rowNavPrevBtn = null;
  let rowNavNextBtn = null;
  let rowNavCounterEl = null;

  function refreshRowNavState(nextState = null) {
    if (!rowNav) return true;
    const state = nextState || (typeof rowNav.getState === "function" ? rowNav.getState() : rowNavState);
    if (!state) return true;
    rowNavState = { ...rowNav, ...state };
    if (state.exists === false) return false;
    if (rowNavPrevBtn) rowNavPrevBtn.disabled = !rowNavState.canPrev;
    if (rowNavNextBtn) rowNavNextBtn.disabled = !rowNavState.canNext;
    if (rowNavCounterEl) {
      rowNavCounterEl.textContent = `${(rowNavState.currentIndex ?? -1) + 1}/${rowNavState.total ?? 0}`;
    }
    if (rowNavEl) rowNavEl.hidden = !(rowNavState.total > 1);
    return true;
  }

  if (rowNav && rowNav.total > 1) {
    rowNavPrevBtn = el("button", {
      type: "button",
      className: "modal-row-nav__btn",
      "aria-label": "السجل السابق",
      disabled: !rowNav.canPrev,
      onClick: () => {
        if (refreshRowNavState() && rowNavState?.canPrev && typeof rowNav.onPrev === "function") rowNav.onPrev();
      },
    }, [createIcon("chevronUp", { size: 14 })]);
    setTooltip(rowNavPrevBtn, "السجل السابق", "Alt+↑");

    rowNavNextBtn = el("button", {
      type: "button",
      className: "modal-row-nav__btn",
      "aria-label": "السجل التالي",
      disabled: !rowNav.canNext,
      onClick: () => {
        if (refreshRowNavState() && rowNavState?.canNext && typeof rowNav.onNext === "function") rowNav.onNext();
      },
    }, [createIcon("chevronDown", { size: 14 })]);
    setTooltip(rowNavNextBtn, "السجل التالي", "Alt+↓");

    rowNavCounterEl = el("span", {
      className: "modal-row-nav__counter",
      text: `${rowNav.currentIndex + 1}/${rowNav.total}`,
    });

    rowNavEl = el("div", { className: "modal-row-nav", role: "group", "aria-label": "التنقل بين السجلات" }, [
      rowNavPrevBtn,
      rowNavCounterEl,
      rowNavNextBtn,
    ]);
  }

  overflowCtrl = createOverflowMenuControl(overflowActions, overflowActionHandler);

  const closeIconBtn = el("button", {
    type: "button",
    className: "modal-close-btn",
    "aria-label": "إغلاق النافذة",
    onClick: () => handleClose(),
  }, [createIcon("close", { size: 17 })]);
  setTooltip(closeIconBtn, "إغلاق النافذة", "Escape");

  const extraHeaderNodes = toNodeList(headerActions);
  const headerControls = el("div", { className: "modal-header-actions" }, [
    extraHeaderNodes.length > 0 ? el("div", { className: "modal-header-actions-extra" }, extraHeaderNodes) : null,
    rowNavEl,
    overflowCtrl?.element || null,
    closeIconBtn,
  ]);

  // Optional tabs & toolbar
  const tabsNodes = toNodeList(tabs);
  const tabsEl = tabsNodes.length > 0 ? el("div", { className: "modal-tabs", role: "tablist" }, tabsNodes) : null;

  const toolbarNodes = toNodeList(toolbarActions);
  const toolbarEl = toolbarNodes.length > 0 ? el("div", { className: "modal-toolbar" }, toolbarNodes) : null;

  // Body & Summary slot
  const bodyEl = el("div", { className: "modal-body" }, toNodeList(body));
  const summaryEl = hasSummary ? el("div", { className: "modal-summary-slot" }, summaryNodes) : null;

  // Footer
  let footerEl = null;
  const startNodes = toNodeList(footerStart);
  const endNodes = toNodeList(footerEnd);
  const flatFooter = toNodeList(footer);

  if (startNodes.length > 0 || endNodes.length > 0) {
    footerEl = el("div", { className: "modal-footer" }, [
      startNodes.length > 0 ? el("div", { className: "modal-footer-start" }, startNodes) : null,
      endNodes.length > 0 ? el("div", { className: "modal-footer-end" }, endNodes) : null,
    ]);
  } else if (flatFooter.length > 0) {
    footerEl = el("div", { className: "modal-footer" }, flatFooter);
  }

  const dialogClasses = [
    "modal-dialog",
    small ? "modal-dialog--sm" : "",
    wide ? "modal-dialog--wide" : "",
    isStylable ? "modal-dialog--stylable" : "",
    `modal-dialog--variant-${resolvedVariant}`,
    `modal-dialog--tone-${accentTone}`,
    hasSummary ? "modal-dialog--has-summary" : "",
  ].filter(Boolean).join(" ");

  const dialog = el("div", {
    className: dialogClasses,
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": titleId,
    onClick: (e) => e.stopPropagation(),
  }, [
    el("div", { className: "modal-accent-bar", "aria-hidden": "true" }),
    el("div", { className: "modal-header" }, [headerMain, headerControls]),
    tabsEl,
    toolbarEl,
    bodyEl,
    summaryEl,
    footerEl,
  ]);

  function advanceFromControl(currentControl, direction = 1) {
    const formEl = currentControl?.closest?.("form") || dialog.querySelector("form");
    if (!formEl) return false;
    const fields = getFormNavigableFields(formEl);
    if (fields.length === 0) return false;
    const idx = fields.indexOf(currentControl);
    if (idx === -1) return false;

    const decision = resolveFieldAdvanceTarget({ currentIndex: idx, fieldCount: fields.length, direction });
    if (decision.action === "primary") {
      const primaryBtn = dialog.querySelector('.modal-footer .btn-primary:not(:disabled)');
      if (primaryBtn) {
        primaryBtn.focus({ preventScroll: false });
        return true;
      }
      return false;
    }
    if (decision.action !== "focus") return false;
    focusControlFast(fields[decision.index]);
    return true;
  }

  function onFieldCommit(e) {
    if (!isTopLayer()) return;
    const source = e.target;
    if (!source || !dialog.contains(source)) return;
    requestAnimationFrame(() => {
      if (closed || !isTopLayer() || !source.isConnected) return;
      const ae = document.activeElement;
      if (ae && ae !== source && ae !== document.body && dialog.contains(ae)) return;
      advanceFromControl(source, 1);
    });
  }

  const onKeyDown = (e) => {
    if (!isTopLayer() || closed) return;
    if (e.key === "Escape") {
      if (e.defaultPrevented) return;
      e.preventDefault();
      handleClose();
      return;
    }

    if (matchesShortcutEvent(e, "Ctrl+Enter") || matchesShortcutEvent(e, "Ctrl+S")) {
      if (typeof onSubmitShortcut === "function") {
        e.preventDefault();
        onSubmitShortcut(e);
        return;
      }
      const formEl = dialog.querySelector("form");
      if (formEl) {
        e.preventDefault();
        formEl.requestSubmit();
        return;
      }
    }

    if (rowNav && e.altKey && !e.ctrlKey && !e.metaKey && !e.defaultPrevented) {
      // حدّث الحالة الحية أولًا حتى لا تعتمد الحركة على لقطة فتح النافذة.
      if (refreshRowNavState() === false) return;
      if (e.key === "ArrowUp" && rowNavState?.canPrev && typeof rowNav.onPrev === "function") {
        e.preventDefault();
        rowNav.onPrev();
        return;
      }
      if (e.key === "ArrowDown" && rowNavState?.canNext && typeof rowNav.onNext === "function") {
        e.preventDefault();
        rowNav.onNext();
        return;
      }
    }

    // World-class Enter / Shift+Enter field-to-field navigation across all forms & modal styles
    if (
      resolvedVariant === "form" &&
      e.key === "Enter" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.isComposing &&
      !e.defaultPrevented
    ) {
      const target = e.target;
      if (target instanceof HTMLElement && dialog.contains(target)) {
        const inOpenDropdown = Boolean(
          target.closest(".searchable-select--open, .searchable-select__popover, .multi-select--open, .multi-select__popover")
        );
        const isButtonLike =
          (target.tagName === "BUTTON" && !target.classList.contains("searchable-select__trigger") && !target.classList.contains("multi-select__trigger")) ||
          target.tagName === "A" ||
          target.getAttribute("role") === "option" ||
          target.getAttribute("role") === "menuitem";

        if (!inOpenDropdown && !isButtonLike) {
          const isTextarea = target.tagName === "TEXTAREA";
          const textareaRows = isTextarea ? Number(target.getAttribute("rows") || 2) : 0;
          const allowTextareaAdvance =
            isTextarea && !e.shiftKey && (target.dataset.enterAdvance === "true" || textareaRows <= 2);

          if (!isTextarea || allowTextareaAdvance) {
            const moved = advanceFromControl(target, e.shiftKey ? -1 : 1);
            if (moved) {
              e.preventDefault();
              return;
            }
          }
        }
      }
    }

    if (e.key === "Tab") {
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) return;
      const targetIndex = resolveTabTrapTarget({
        activeIndex: focusables.indexOf(document.activeElement),
        count: focusables.length,
        shiftKey: e.shiftKey,
        inside: dialog.contains(document.activeElement),
      });
      if (targetIndex !== null) {
        e.preventDefault();
        focusables[targetIndex].focus();
      }
    }
  };

  const backdrop = el("div", {
    className: "modal-backdrop",
    onClick: () => {
      if (isTopLayer()) handleClose();
    },
  }, [dialog]);

  layerRecord = {
    id: instanceId,
    stackKey: stackKey ? String(stackKey) : null,
    zIndex: resolveModalLayerZIndex(modalStack.length),
    backdrop,
    dialog,
    teardown: teardownInstance,
    onClose,
    handleClose,
  };
  modalStack.push(layerRecord);
  root.appendChild(backdrop);
  syncLayerInteractivity();
  syncBodyOverlayLock();
  document.addEventListener("keydown", onKeyDown);
  dialog.addEventListener("mes:field-commit", onFieldCommit);

  if (!skipAutoFocus) {
    requestAnimationFrame(() => {
      if (closed || dialog.contains(document.activeElement)) return;
      const focusables = getFocusableElements(dialog);
      const preferred =
        [...dialog.querySelectorAll(
          "form input:not(:disabled):not([readonly]):not([type='hidden']), form select:not(:disabled), form textarea:not(:disabled), form button.searchable-select__trigger:not(:disabled)"
        )].find(isElementVisible) || focusables[0];
      preferred?.focus({ preventScroll: true });
    });
  }

  // على المستدعي تحديث حالة التنقل عند تغيّر الصفوف؛ القيمة false تعني أن الصف الحالي اختفى.
  handleClose.refreshRowNavState = refreshRowNavState;
  return handleClose;
}

export function confirmDialog({
  title,
  message,
  confirmText = "تأكيد",
  cancelText = "إلغاء",
  danger = false,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      close();
      resolve(result);
    };

    const close = openModal({
      title,
      small: true,
      variant: "confirm",
      accentTone: danger ? "danger" : "default",
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
      body: [el("p", { text: message, style: "color: var(--color-text-secondary);" })],
      footer: [
        el("button", {
          type: "button",
          className: "btn btn-secondary",
          text: cancelText,
          onClick: () => finish(false),
        }),
        el("button", {
          type: "button",
          className: `btn ${danger ? "btn-danger" : "btn-primary"}`,
          text: confirmText,
          onClick: () => finish(true),
        }),
      ],
    });
  });
}
