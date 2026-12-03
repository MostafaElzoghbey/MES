import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { THEMES, applyTheme, getStoredThemeId, getThemeById } from "../services/themeService.js";

/**
 * مكون اختيار الثيم في الشريط العلوي (قائمة منبثقة على سطح المكتب ولوحة سفلية على الجوال).
 * يُعرض داخل document.body كـ Portal لتجنب تأثير backdrop-filter في الشريط العلوي على position: fixed.
 */
export function mountThemeSwitcher(container, { onThemeChange = null } = {}) {
  if (!container) return { destroy() {} };

  let currentThemeId = getStoredThemeId();
  applyTheme(currentThemeId, { persist: false });

  let isOpen = false;
  let triggerBtn = null;
  let popoverEl = null;
  let backdropEl = null;

  function renderMiniPreview(theme) {
    return el("span", { className: "theme-preview-mini", "aria-hidden": "true" }, [
      el("span", {
        className: "theme-preview-mini-sidebar",
        style: `background:${theme.preview.sidebar};`,
      }),
      el("span", {
        className: "theme-preview-mini-canvas",
        style: `background:${theme.preview.bg};`,
      }, [
        el("span", {
          className: "theme-preview-mini-bar",
          style: `background:${theme.preview.primary};`,
        }),
        el("span", {
          className: "theme-preview-mini-card",
          style: `background:${theme.preview.card};`,
        }),
      ]),
    ]);
  }

  function positionPopover() {
    if (!popoverEl || !triggerBtn) return;
    if (window.innerWidth <= 640) {
      popoverEl.style.top = "";
      popoverEl.style.left = "";
      return;
    }
    const rect = triggerBtn.getBoundingClientRect();
    const popoverWidth = Math.min(340, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - popoverWidth - 12));
    const top = Math.min(rect.bottom + 8, window.innerHeight - 120);
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  }

  function syncMobileBodyLock() {
    const isMobileSheet = isOpen && window.innerWidth <= 640;
    const sidebarOpen = document.getElementById("sidebar")?.classList.contains("is-open");
    const modalOpen = Boolean(document.getElementById("modal-root")?.hasChildNodes());
    document.body.classList.toggle("has-overlay-open", Boolean(isMobileSheet || sidebarOpen || modalOpen));
  }

  function closePopover({ restoreFocus = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("resize", positionPopover);
    popoverEl?.remove();
    backdropEl?.remove();
    popoverEl = null;
    backdropEl = null;
    triggerBtn?.setAttribute("aria-expanded", "false");
    syncMobileBodyLock();
    if (restoreFocus) {
      triggerBtn?.focus();
    }
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      closePopover({ restoreFocus: true });
    }
  }

  function selectTheme(themeId) {
    const applied = applyTheme(themeId, { persist: true });
    currentThemeId = applied.id;
    renderTrigger();
    closePopover();
    if (typeof onThemeChange === "function") {
      onThemeChange(applied);
    }
  }

  function openPopover() {
    if (isOpen) {
      closePopover();
      return;
    }
    isOpen = true;
    triggerBtn?.setAttribute("aria-expanded", "true");

    backdropEl = el("div", {
      className: "theme-popover-backdrop",
      onClick: () => closePopover(),
    });

    const optionsList = el("div", { className: "theme-list", role: "listbox", "aria-label": "اختر مظهر النظام" },
      THEMES.map((theme) => {
        const active = theme.id === currentThemeId;
        return el("button", {
          type: "button",
          role: "option",
          "aria-selected": String(active),
          className: `theme-option ${active ? "is-active" : ""}`,
          onClick: () => selectTheme(theme.id),
        }, [
          el("span", { className: "theme-option-main" }, [
            renderMiniPreview(theme),
            el("span", { className: "theme-option-info" }, [
              el("span", { className: "theme-option-title-row" }, [
                el("span", { className: "theme-option-name", text: theme.name }),
                el("span", { className: "theme-mode-tag", text: theme.modeLabel }),
              ]),
              el("span", { className: "theme-option-desc", text: theme.description }),
            ]),
          ]),
          el("span", { className: "theme-option-check", "aria-hidden": "true" }, [
            active ? createIcon("check", { size: 13 }) : null,
          ]),
        ]);
      })
    );

    popoverEl = el("div", {
      className: "theme-popover",
      role: "dialog",
      "aria-label": "اختيار ثيم الواجهة",
      onClick: (e) => e.stopPropagation(),
    }, [
      el("div", { className: "theme-popover-header" }, [
        el("div", {}, [
          el("div", { className: "theme-popover-title", text: "مظهر النظام (الثيمات)" }),
          el("div", { className: "theme-popover-sub", text: "اختر المظهر المناسب لبيئة العمل" }),
        ]),
        el("button", {
          type: "button",
          className: "btn btn-ghost btn-icon",
          "aria-label": "إغلاق قائمة الثيمات",
          onClick: () => closePopover({ restoreFocus: true }),
        }, [createIcon("close", { size: 16 })]),
      ]),
      optionsList,
    ]);

    document.body.appendChild(backdropEl);
    document.body.appendChild(popoverEl);
    positionPopover();
    syncMobileBodyLock();

    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", positionPopover);
  }

  function renderTrigger() {
    const activeTheme = getThemeById(currentThemeId);
    const wrapper = el("div", { className: "theme-switcher" });

    triggerBtn = el("button", {
      type: "button",
      id: "theme-switcher-btn",
      className: "theme-trigger",
      "aria-haspopup": "dialog",
      "aria-expanded": String(isOpen),
      title: `المظهر الحالي: ${activeTheme.name}`,
      "aria-label": `تغيير مظهر النظام (الحالي: ${activeTheme.name})`,
      onClick: openPopover,
    }, [
      el("span", { className: "theme-trigger-swatch", "aria-hidden": "true" }),
      createIcon("palette", { size: 16 }),
      el("span", { className: "theme-trigger-label", text: activeTheme.name }),
      el("span", { className: "theme-trigger-chevron" }, [createIcon("chevronDown", { size: 14 })]),
    ]);

    wrapper.appendChild(triggerBtn);
    clearChildren(container);
    container.appendChild(wrapper);
  }

  renderTrigger();

  return {
    getCurrentTheme: () => getThemeById(currentThemeId),
    destroy: closePopover,
  };
}
