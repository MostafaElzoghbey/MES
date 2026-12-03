import { el } from "../utils/dom.js";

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
      className: "btn btn-ghost btn-sm",
      style: "color:#cbd5e1;padding:0.15rem 0.45rem;",
      "aria-label": "إغلاق التنبيه",
      text: "✕",
      onClick: () => dismiss(),
    }),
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
