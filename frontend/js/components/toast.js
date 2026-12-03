import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";

const toastRoot = () => document.getElementById("toast-root");

export function showToast(message, type = "info", durationMs = 4000) {
  const root = toastRoot();
  if (!root) return;

  const toast = el("div", {
    className: `toast toast--${type}`,
    role: "status",
  }, [
    el("span", { text: message }),
    el("button", {
      type: "button",
      className: "btn btn-ghost btn-icon toast-close-btn",
      "aria-label": "إغلاق التنبيه",
      onClick: () => dismiss(),
    }, [createIcon("close", { size: 15 })]),
  ]);

  let timerId = null;
  function dismiss() {
    if (timerId) clearTimeout(timerId);
    toast.remove();
  }

  root.appendChild(toast);
  if (durationMs > 0) {
    timerId = setTimeout(dismiss, durationMs);
  }
}
