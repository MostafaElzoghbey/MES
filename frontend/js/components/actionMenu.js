import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { getTopOverlayZIndex } from "./modal.js";

/**
 * مكون قائمة الإجراءات العائمة (Action Menu) للصفوف والكروت.
 * يُعرض داخل document.body لتجنب القص داخل حاويات الجدول أو التمرير الأفقي.
 */

let activeMenuCleanup = null;

export function closeActiveActionMenu() {
  if (typeof activeMenuCleanup === "function") {
    activeMenuCleanup({ restoreFocus: false });
  }
}

export function createActionMenuTrigger({
  items = [],
  ariaLabel = "خيارات الإجراءات",
  title = "المزيد من الإجراءات",
  buttonClass = "btn btn-ghost btn-icon row-menu-trigger",
} = {}) {
  let isOpen = false;
  let popoverEl = null;
  let backdropEl = null;

  const triggerBtn = el("button", {
    type: "button",
    className: buttonClass,
    "aria-haspopup": "menu",
    "aria-expanded": "false",
    "aria-label": ariaLabel,
    title,
  }, [createIcon("moreHorizontal", { size: 17 })]);

  function positionMenu() {
    if (!popoverEl) return;
    const rect = triggerBtn.getBoundingClientRect();
    const menuRect = popoverEl.getBoundingClientRect();
    const menuW = menuRect.width || 184;
    const menuH = menuRect.height || 150;

    // في الواجهة العربية (RTL)، زر الإجراءات يكون غالباً في أقصى اليسار،
    // لذا محاذاة الحافة اليسرى للقائمة مع الحافة اليسرى للزر يبقيها داخل الإطار بسلاسة.
    let left = rect.left;
    if (left + menuW > window.innerWidth - 10) {
      left = rect.right - menuW;
    }
    left = Math.max(10, Math.min(left, window.innerWidth - menuW - 10));

    let top = rect.bottom + 6;
    if (top + menuH > window.innerHeight - 10 && rect.top - menuH - 6 >= 10) {
      top = rect.top - menuH - 6;
    } else {
      top = Math.max(10, Math.min(top, window.innerHeight - menuH - 10));
    }

    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  }

  function close({ restoreFocus = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onViewportChange);
    window.removeEventListener("scroll", onViewportChange, true);
    popoverEl?.remove();
    backdropEl?.remove();
    popoverEl = null;
    backdropEl = null;
    triggerBtn.setAttribute("aria-expanded", "false");
    triggerBtn.classList.remove("is-open");
    if (activeMenuCleanup === close) {
      activeMenuCleanup = null;
    }
    if (restoreFocus) {
      triggerBtn.focus({ preventScroll: true });
    }
  }

  function onViewportChange() {
    close({ restoreFocus: false });
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close({ restoreFocus: true });
      return;
    }

    if (!popoverEl) return;
    const focusables = [...popoverEl.querySelectorAll(".action-menu-item:not(:disabled)")];
    if (focusables.length === 0) return;

    const currentIdx = focusables.indexOf(document.activeElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % focusables.length;
      focusables[nextIdx].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const prevIdx = currentIdx <= 0 ? focusables.length - 1 : currentIdx - 1;
      focusables[prevIdx].focus();
    }
  }

  function open() {
    if (isOpen) {
      close({ restoreFocus: false });
      return;
    }

    closeActiveActionMenu();
    window.dispatchEvent(new CustomEvent("mes:close-popovers"));

    isOpen = true;
    activeMenuCleanup = close;
    triggerBtn.setAttribute("aria-expanded", "true");
    triggerBtn.classList.add("is-open");

    backdropEl = el("div", {
      className: "popover-transparent-backdrop",
      onClick: (e) => {
        e.stopPropagation();
        close({ restoreFocus: false });
      },
    });
    const overlayZ = getTopOverlayZIndex();
    backdropEl.style.zIndex = String(overlayZ - 1);

    const menuNodes = [];
    for (const item of items) {
      if (!item) continue;
      if (item.dividerBefore && menuNodes.length > 0) {
        menuNodes.push(el("div", { className: "action-menu-divider", role: "separator" }));
      }
      menuNodes.push(
        el("button", {
          type: "button",
          role: "menuitem",
          disabled: Boolean(item.disabled),
          className: `action-menu-item ${item.danger ? "action-menu-item--danger" : ""}`,
          onClick: (e) => {
            e.stopPropagation();
            close({ restoreFocus: false });
            if (typeof item.onSelect === "function") {
              item.onSelect();
            }
          },
        }, [
          item.icon ? el("span", { className: "action-menu-item-icon" }, [createIcon(item.icon, { size: 15 })]) : null,
          el("span", { className: "action-menu-item-label", text: item.label }),
        ])
      );
    }

    popoverEl = el("div", {
      className: "action-menu-popover",
      role: "menu",
      "aria-label": ariaLabel,
      onClick: (e) => e.stopPropagation(),
    }, menuNodes);
    popoverEl.style.zIndex = String(overlayZ);

    document.body.appendChild(backdropEl);
    document.body.appendChild(popoverEl);
    positionMenu();

    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
  }

  triggerBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    open();
  });

  return triggerBtn;
}
