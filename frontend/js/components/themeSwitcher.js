import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { THEMES, applyTheme, getStoredThemeId, getThemeById } from "../services/themeService.js";
import { setTooltip } from "./tooltip.js";

/**
 * مكون اختيار الثيم في الشريط العلوي (قائمة منبثقة على سطح المكتب ولوحة سفلية على الجوال).
 * يُعرض داخل document.body كـ Portal لتجنب تأثير backdrop-filter في الشريط العلوي على position: fixed.
 */
export function mountThemeSwitcher(container, { onThemeChange = null, onOpenSettings = null } = {}) {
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
      return;
    }
    if (!popoverEl) return;
    const options = [...popoverEl.querySelectorAll(".theme-option")];
    if (options.length === 0) return;
    const idx = options.indexOf(document.activeElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      options[(idx + 1) % options.length].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      options[(idx <= 0 ? options.length : idx) - 1].focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      options[0].focus();
    } else if (e.key === "End") {
      e.preventDefault();
      options[options.length - 1].focus();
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

    const closeThemeBtn = el("button", {
          type: "button",
          className: "btn btn-ghost btn-icon",
          "aria-label": "إغلاق قائمة الثيمات",
          onClick: () => closePopover({ restoreFocus: true }),
        }, [createIcon("close", { size: 16 })]);
    setTooltip(closeThemeBtn, "إغلاق قائمة الثيمات", "Escape");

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
        closeThemeBtn,
      ]),
      optionsList,
      typeof onOpenSettings === "function"
        ? el("div", { className: "theme-popover-footer" }, [
            el("button", {
              type: "button",
              className: "theme-popover-settings-link",
              onClick: () => {
                closePopover();
                onOpenSettings();
              },
            }, [
              createIcon("settings", { size: 15 }),
              el("span", { text: "إعدادات النوافذ والمظهر ←" }),
            ]),
          ])
        : null,
    ]);

    document.body.appendChild(backdropEl);
    document.body.appendChild(popoverEl);
    positionPopover();
    syncMobileBodyLock();

    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", positionPopover);

    const activeOption = popoverEl.querySelector(".theme-option.is-active") || popoverEl.querySelector(".theme-option");
    activeOption?.focus({ preventScroll: true });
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
      "aria-label": `تغيير مظهر النظام (الحالي: ${activeTheme.name})`,
      onClick: openPopover,
    }, [
      el("span", { className: "theme-trigger-swatch", "aria-hidden": "true" }),
      createIcon("palette", { size: 16 }),
      el("span", { className: "theme-trigger-label", text: activeTheme.name }),
      el("span", { className: "theme-trigger-chevron" }, [createIcon("chevronDown", { size: 14 })]),
    ]);
    setTooltip(triggerBtn, `تغيير المظهر (الحالي: ${activeTheme.name})`, "T");

    wrapper.appendChild(triggerBtn);
    clearChildren(container);
    container.appendChild(wrapper);
  }

  renderTrigger();

  return {
    getCurrentTheme: () => getThemeById(currentThemeId),
    syncTheme: (themeId) => {
      const next = getThemeById(themeId);
      currentThemeId = next.id;
      renderTrigger();
      // إن كانت القائمة مفتوحة أعد بناءها حتى تعكس الثيم الجديد فورًا.
      if (isOpen) {
        closePopover();
        openPopover();
      }
    },
    toggle: openPopover,
    destroy: closePopover,
  };
}
