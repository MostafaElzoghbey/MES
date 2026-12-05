import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";

const toastRoot = () => document.getElementById("toast-root");

const TOAST_ICONS = {
  success: "checkCircle",
  error: "alert",
  warning: "alert",
  info: "spark",
};

export function showToast(message, type = "info", durationMs = 4000) {
  const root = toastRoot();
  if (!root) return;

  let dismissed = false;
  let timerId = null;

  const toast = el("div", {
    className: `toast toast--${type}`,
    role: "status",
  }, [
    el("span", { className: "toast-main" }, [
      el("span", { className: "toast-icon", "aria-hidden": "true" }, [
        createIcon(TOAST_ICONS[type] || "spark", { size: 17 }),
      ]),
      el("span", { text: message }),
    ]),
    el("button", {
      type: "button",
      className: "btn btn-ghost btn-icon toast-close-btn",
      "aria-label": "إغلاق التنبيه",
      onClick: () => dismiss(),
    }, [createIcon("close", { size: 15 })]),
  ]);

  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    if (timerId) clearTimeout(timerId);
    toast.classList.add("is-leaving");
    setTimeout(() => toast.remove(), 160);
  }

  root.appendChild(toast);
  if (durationMs > 0) {
    timerId = setTimeout(dismiss, durationMs);
  }
}
