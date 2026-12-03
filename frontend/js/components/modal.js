import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";

const modalRoot = () => document.getElementById("modal-root");

function syncBodyOverlayLock() {
  const sidebarOpen = document.getElementById("sidebar")?.classList.contains("is-open");
  const modalOpen = Boolean(modalRoot()?.hasChildNodes());
  document.body.classList.toggle("has-overlay-open", Boolean(sidebarOpen || modalOpen));
}

export function closeModal() {
  const root = modalRoot();
  if (root) clearChildren(root);
  syncBodyOverlayLock();
}

export function openModal({ title, body, footer, small = false, onClose = null }) {
  const root = modalRoot();
  if (!root) return () => {};

  clearChildren(root);

  const handleClose = () => {
    document.removeEventListener("keydown", onKeyDown);
    closeModal();
    if (typeof onClose === "function") onClose();
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      handleClose();
    }
  };

  const dialog = el("div", {
    className: `modal-dialog ${small ? "modal-dialog--sm" : ""}`,
    role: "dialog",
    "aria-modal": "true",
    onClick: (e) => e.stopPropagation(),
  }, [
    el("div", { className: "modal-header" }, [
      el("h2", { className: "modal-title", text: title }),
      el("button", {
        type: "button",
        className: "btn btn-ghost btn-icon",
        "aria-label": "إغلاق النافذة",
        onClick: handleClose,
      }, [createIcon("close", { size: 18 })]),
    ]),
    el("div", { className: "modal-body" }, body),
    footer ? el("div", { className: "modal-footer" }, footer) : null,
  ]);

  const backdrop = el("div", {
    className: "modal-backdrop",
    onClick: handleClose,
  }, [dialog]);

  root.appendChild(backdrop);
  syncBodyOverlayLock();
  document.addEventListener("keydown", onKeyDown);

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
