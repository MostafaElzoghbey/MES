import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { hideTooltipImmediate, setTooltip } from "./tooltip.js";

const modalRoot = () => document.getElementById("modal-root");
let modalSeq = 0;
let activeModalId = 0;
let activeModalTeardown = null;

function syncBodyOverlayLock() {
  const sidebarOpen = document.getElementById("sidebar")?.classList.contains("is-open");
  const modalOpen = Boolean(modalRoot()?.hasChildNodes());
  document.body.classList.toggle("has-overlay-open", Boolean(sidebarOpen || modalOpen));
}

export function closeModal() {
  hideTooltipImmediate();
  const teardown = activeModalTeardown;
  activeModalTeardown = null;
  activeModalId = 0;
  if (typeof teardown === "function") teardown();
  const root = modalRoot();
  if (root) clearChildren(root);
  syncBodyOverlayLock();
}

function getFocusableElements(container) {
  if (!container) return [];
  return [...container.querySelectorAll(
    'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
  )].filter((node) => node.offsetParent !== null || node === document.activeElement);
}

export function openModal({ title, body, footer, small = false, wide = false, onClose = null, onBeforeClose = null, onSubmitShortcut = null }) {
  const root = modalRoot();
  if (!root) return () => {};

  hideTooltipImmediate();
  const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (typeof activeModalTeardown === "function") {
    activeModalTeardown();
    activeModalTeardown = null;
  }
  clearChildren(root);

  const instanceId = ++modalSeq;
  activeModalId = instanceId;
  const titleId = `modal-title-${instanceId}`;
  let closed = false;

  let closeGuardInFlight = false;
  const handleClose = async () => {
    if (closed || closeGuardInFlight || activeModalId !== instanceId) return;
    if (typeof onBeforeClose === "function") {
      closeGuardInFlight = true;
      let allowed = false;
      try {
        allowed = await onBeforeClose();
      } catch (_) {
        allowed = false;
      }
      closeGuardInFlight = false;
      if (!allowed || closed || activeModalId !== instanceId) return;
    }
    closed = true;
    activeModalTeardown = null;
    activeModalId = 0;
    document.removeEventListener("keydown", onKeyDown);
    closeModal();
    if (previouslyFocused && document.contains(previouslyFocused)) {
      previouslyFocused.focus({ preventScroll: true });
    }
    if (typeof onClose === "function") onClose();
  };

  const teardownInstance = () => {
    closed = true;
    document.removeEventListener("keydown", onKeyDown);
  };
  activeModalTeardown = teardownInstance;

  const closeIconBtn = el("button", {
    type: "button",
    className: "btn btn-ghost btn-icon",
    "aria-label": "إغلاق النافذة",
    onClick: handleClose,
  }, [createIcon("close", { size: 18 })]);
  setTooltip(closeIconBtn, "إغلاق النافذة", "Escape");

  const dialog = el("div", {
    className: `modal-dialog ${small ? "modal-dialog--sm" : ""} ${wide ? "modal-dialog--wide" : ""}`.trim(),
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": titleId,
    onClick: (e) => e.stopPropagation(),
  }, [
    el("div", { className: "modal-header" }, [
      el("h2", { id: titleId, className: "modal-title", text: title }),
      closeIconBtn,
    ]),
    el("div", { className: "modal-body" }, body),
    footer ? el("div", { className: "modal-footer" }, footer) : null,
  ]);

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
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
    if (e.key === "Tab") {
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const backdrop = el("div", {
    className: "modal-backdrop",
    onClick: handleClose,
  }, [dialog]);

  root.appendChild(backdrop);
  syncBodyOverlayLock();
  document.addEventListener("keydown", onKeyDown);

  requestAnimationFrame(() => {
    if (closed || dialog.contains(document.activeElement)) return;
    const focusables = getFocusableElements(dialog);
    const preferred = dialog.querySelector("input:not(:disabled), select:not(:disabled), textarea:not(:disabled)") || focusables[0];
    preferred?.focus({ preventScroll: true });
  });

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
