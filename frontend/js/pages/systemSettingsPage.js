import { confirmDialog, openModal } from "../components/modal.js";
import { showToast } from "../components/toast.js";
import {
  DEFAULT_MODAL_STYLE_ID,
  MODAL_STYLES,
  MODAL_STYLE_ATTR,
  applyModalStyle,
} from "../services/modalStyleService.js";
import {
  DEFAULT_SYSTEM_SETTINGS,
  systemSettingsService,
} from "../services/systemSettingsService.js";
import { THEMES } from "../services/themeService.js";
import { clearChildren, createSwitchControl, el, renderCurrency } from "../utils/dom.js";
import { formatDateTime } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";

/**
 * شاشة إعدادات النظام (`#system-settings`):
 * - اختيار نمط النوافذ المعتمد لكل الشاشات (4 أنماط قابلة للمعاينة الحية)
 * - اختيار مظهر الألوان (الثيمات الـ 7)
 * - تفضيلات تجربة الاستخدام وسرعة الإدخال
 * - مزامنة فورية مع PocketBase + كاش محلي فوري
 */
export function createSystemSettingsPage(container, { onSettingsApplied = null } = {}) {
  let currentSettings = systemSettingsService.getLocalSettings();
  let isSynced = false;
  let lastError = null;
  let destroyed = false;
  let updateSeq = 0;
  let settingsVersion = 0;
  let activePreviewClose = null;

  const pageEl = el("div", { className: "settings-page" });

  function renderWireframe(styleId) {
    if (styleId === "side-drawer") {
      return el("div", { className: "settings-wire", "aria-hidden": "true" }, [
        el("div", { style: "flex:1;display:flex;flex-direction:column;gap:5px;opacity:0.5;" }, [
          el("div", { className: "sw-block", style: "height:12px;width:45%;" }),
          el("div", { className: "sw-block", style: "height:14px;" }),
          el("div", { className: "sw-block sw-accent", style: "height:14px;" }),
          el("div", { className: "sw-block", style: "height:14px;" }),
        ]),
        el("div", { className: "sw-block sw-accent", style: "width:38%;padding:5px;display:flex;flex-direction:column;gap:4px;" }, [
          el("div", { className: "sw-block", style: "height:10px;width:72%;" }),
          el("div", { className: "sw-block", style: "height:18px;" }),
          el("div", { className: "sw-block", style: "flex:1;" }),
        ]),
      ]);
    }
    if (styleId === "split-receipt") {
      return el("div", { className: "settings-wire", "aria-hidden": "true", style: "justify-content:center;" }, [
        el("div", { className: "sw-block", style: "width:78%;height:100%;padding:5px;display:flex;gap:5px;" }, [
          el("div", { style: "flex:1.55;display:flex;flex-direction:column;gap:4px;" }, [
            el("div", { className: "sw-block", style: "height:12px;width:58%;" }),
            el("div", { className: "sw-block", style: "flex:1;" }),
          ]),
          el("div", { className: "sw-block sw-accent", style: "flex:0.9;padding:4px;display:flex;flex-direction:column;gap:4px;" }, [
            el("div", { className: "sw-block", style: "height:18px;" }),
            el("div", { className: "sw-block", style: "flex:1;" }),
          ]),
        ]),
      ]);
    }
    if (styleId === "compact-workbench") {
      return el("div", { className: "settings-wire", "aria-hidden": "true", style: "align-items:center;justify-content:center;" }, [
        el("div", {
          className: "sw-block",
          style: "width:84%;height:88%;padding:5px;display:flex;flex-direction:column;gap:4px;border-top:3px solid var(--color-primary);",
        }, [
          el("div", { style: "display:flex;gap:3px;" }, [
            el("div", { className: "sw-block sw-accent", style: "height:9px;width:18%;" }),
            el("div", { className: "sw-block", style: "height:9px;width:18%;" }),
            el("div", { className: "sw-block", style: "height:9px;width:18%;" }),
          ]),
          el("div", { style: "display:grid;grid-template-columns:repeat(4,1fr);gap:3px;flex:1;" }, [
            el("div", { className: "sw-block" }),
            el("div", { className: "sw-block" }),
            el("div", { className: "sw-block" }),
            el("div", { className: "sw-block" }),
          ]),
          el("div", { className: "sw-block sw-accent", style: "height:11px;" }),
        ]),
      ]);
    }
    // executive-dialog (default)
    return el("div", { className: "settings-wire", "aria-hidden": "true", style: "justify-content:center;" }, [
      el("div", { className: "sw-block sw-accent", style: "width:68%;height:100%;padding:6px;display:flex;flex-direction:column;gap:4px;" }, [
        el("div", { className: "sw-block", style: "height:11px;width:54%;" }),
        el("div", { className: "sw-block", style: "height:16px;" }),
        el("div", { style: "display:grid;grid-template-columns:repeat(4,1fr);gap:3px;flex:1;" }, [
          el("div", { className: "sw-block" }),
          el("div", { className: "sw-block" }),
          el("div", { className: "sw-block" }),
          el("div", { className: "sw-block sw-accent" }),
        ]),
      ]),
    ]);
  }

  function openLiveStylePreview(styleObj, mode = "details", restoreStyle = null) {
    const originalStyle = restoreStyle || document.documentElement.getAttribute(MODAL_STYLE_ATTR) || currentSettings.modal_style;
    let keepingChosen = false;
    let switchingTab = false;

    applyModalStyle(styleObj.id, { persist: false });

    const detailsTabBtn = el("button", {
      type: "button",
      role: "tab",
      "aria-selected": String(mode === "details"),
      className: `modal-tab-btn${mode === "details" ? " is-active" : ""}`,
      text: "معاينة تفاصيل صف",
      onClick: () => {
        switchingTab = true;
        openLiveStylePreview(styleObj, "details", originalStyle);
      },
    });
    const formTabBtn = el("button", {
      type: "button",
      role: "tab",
      "aria-selected": String(mode === "form"),
      className: `modal-tab-btn${mode === "form" ? " is-active" : ""}`,
      text: "معاينة نموذج إدخال",
      onClick: () => {
        switchingTab = true;
        openLiveStylePreview(styleObj, "form", originalStyle);
      },
    });

    const isDetails = mode === "details";

    const summaryEl = isDetails
      ? el("div", { className: "detail-hero" }, [
          el("div", { className: "detail-hero-main" }, [
            el("span", { className: "detail-hero-label", text: "إجمالي قيمة الحركة" }),
            el("div", { className: "detail-hero-value" }, [
              renderCurrency(10880),
            ]),
            el("span", { className: "detail-hero-sub", text: "8 كرتونة × 1,360.00 ج.م (سعر جملة)" }),
          ]),
          el("div", { className: "detail-hero-aside" }, [
            el("span", { className: "detail-hero-label", text: "الكمية الأساسية" }),
            el("div", { className: "detail-hero-aside-val", text: "192 قطعة" }),
            el("span", { className: "detail-hero-sub", text: "المعامل: ×24" }),
          ]),
        ])
      : el("div", { className: "tx-live-summary" }, [
          el("div", { className: "tx-live-summary__head" }, [
            el("span", { text: "ملخص الحركة المباشر" }),
            el("span", { className: "tx-status-pill tx-status-pill--approved", text: "معتمد" }),
          ]),
          el("div", { className: "tx-live-summary__metrics" }, [
            el("div", { className: "tx-live-metric" }, [
              el("span", { className: "tx-live-metric__label", text: "معامل التحويل" }),
              el("strong", { className: "tx-live-metric__value ltr-num", text: "×24" }),
            ]),
            el("div", { className: "tx-live-metric" }, [
              el("span", { className: "tx-live-metric__label", text: "الكمية الأساسية" }),
              el("strong", { className: "tx-live-metric__value", text: "192 قطعة" }),
            ]),
            el("div", { className: "tx-live-metric tx-live-metric--total" }, [
              el("span", { className: "tx-live-metric__label", text: "إجمالي السعر" }),
              renderCurrency(10880, { strong: true, className: "tx-live-metric__value" }),
            ]),
          ]),
          el("div", { className: "tx-live-summary__receipt-rows" }, [
            el("div", { className: "tx-live-receipt-row" }, [
              el("span", { text: "المصدر" }),
              el("strong", { text: "ثلاجة التبريد" }),
            ]),
            el("div", { className: "tx-live-receipt-row" }, [
              el("span", { text: "الوجهة" }),
              el("strong", { text: "أسواق الخير" }),
            ]),
          ]),
        ]);

    const bodyNode = isDetails
      ? el("div", { className: "detail-stack" }, [
          el("section", { className: "detail-section" }, [
            el("div", { className: "detail-section-title" }, [
              el("span", { className: "form-section-num", text: "1" }),
              el("span", { text: "مسار الحركة" }),
            ]),
            el("div", { className: "detail-route-box" }, [
              el("div", { className: "detail-route-node" }, [
                el("span", { className: "detail-route-label", text: "من حساب (المصدر)" }),
                el("strong", { className: "detail-route-name", text: "مخزن المنتج التام - ثلاجة التبريد" }),
              ]),
              el("div", { className: "detail-route-arrow", text: "←" }),
              el("div", { className: "detail-route-node detail-route-node--end" }, [
                el("span", { className: "detail-route-label", text: "إلى حساب (الوجهة)" }),
                el("strong", { className: "detail-route-name", text: "أسواق الخير للمواد الغذائية" }),
              ]),
            ]),
          ]),
          el("section", { className: "detail-section" }, [
            el("div", { className: "detail-section-title" }, [
              el("span", { className: "form-section-num", text: "2" }),
              el("span", { text: "البيانات والتسعير" }),
            ]),
            el("div", { className: "detail-grid" }, [
              el("div", { className: "detail-item" }, [
                el("span", { className: "detail-item-label", text: "الصنف" }),
                el("div", { className: "detail-item-value", text: "جبن أبيض طازج 500 جم" }),
              ]),
              el("div", { className: "detail-item" }, [
                el("span", { className: "detail-item-label", text: "الوحدة" }),
                el("div", { className: "detail-item-value", text: "كرتونة (×24)" }),
              ]),
              el("div", { className: "detail-item" }, [
                el("span", { className: "detail-item-label", text: "قائمة الأسعار" }),
                el("div", { className: "detail-item-value", text: "سعر جملة" }),
              ]),
              el("div", { className: "detail-item" }, [
                el("span", { className: "detail-item-label", text: "سعر الوحدة" }),
                el("div", { className: "detail-item-value" }, [renderCurrency(1360)]),
              ]),
            ]),
          ]),
          el("div", { className: "detail-notes-box", text: "بيانات تجريبية للمعاينة فقط — اضغط «اعتماد هذا النمط» لتطبيقه فوراً على كل شاشات النظام." }),
        ])
      : el("form", {
          className: "form-stack",
          onSubmit: (e) => {
            e.preventDefault();
          },
        }, [
          el("section", { className: "form-section" }, [
            el("div", { className: "form-section-title" }, [
              el("span", { className: "form-section-num", text: "1" }),
              el("span", { text: "البيانات الأساسية (جرّب الضغط على Enter للتنقل السريع)" }),
            ]),
            el("div", { className: "form-row-2" }, [
              el("div", { className: "form-field" }, [
                el("label", { className: "form-label", for: "settings-live-preview-date", text: "التاريخ" }),
                el("input", { className: "input ltr-num", type: "text", id: "settings-live-preview-date", value: "21/12/2026" }),
              ]),
              el("div", { className: "form-field" }, [
                el("label", { className: "form-label", for: "settings-live-preview-type", text: "نوع العملية" }),
                el("select", { className: "select", id: "settings-live-preview-type" }, [
                  el("option", { text: "بيع" }),
                  el("option", { text: "شراء" }),
                  el("option", { text: "صرف إنتاج" }),
                ]),
              ]),
            ]),
          ]),
          el("section", { className: "form-section" }, [
            el("div", { className: "form-section-title" }, [
              el("span", { className: "form-section-num", text: "2" }),
              el("span", { text: "الصنف والكمية والتسعير" }),
            ]),
            el("div", { className: "form-row-3" }, [
              el("div", { className: "form-field" }, [
                el("label", { className: "form-label", for: "settings-live-preview-qty", text: "الكمية" }),
                el("input", { className: "input ltr-num", type: "number", id: "settings-live-preview-qty", value: "8" }),
              ]),
              el("div", { className: "form-field" }, [
                el("label", { className: "form-label", for: "settings-live-preview-price", text: "سعر الوحدة" }),
                el("input", { className: "input ltr-num", type: "number", id: "settings-live-preview-price", value: "1360" }),
              ]),
              el("div", { className: "form-field" }, [
                el("label", { className: "form-label", for: "settings-live-preview-notes", text: "ملاحظات" }),
                el("input", { className: "input", type: "text", id: "settings-live-preview-notes", placeholder: "اضغط Enter للانتقال..." }),
              ]),
            ]),
          ]),
        ]);

    let previewClose = () => {};
    previewClose = openModal({
      title: `معاينة حية: ${styleObj.name}`,
      variant: isDetails ? "details" : "form",
      replace: true,
      eyebrow: `بيانات تجريبية • ${styleObj.englishName}`,
      badges: [
        el("span", { className: "tx-type-pill tx-type-pill--sale", text: "بيع" }),
        el("span", { className: "tx-status-pill tx-status-pill--approved", text: "معتمد" }),
      ],
      tabs: [detailsTabBtn, formTabBtn],
      summary: summaryEl,
      overflowActions: isDetails
        ? [
            { id: "copy", label: "نسخ كمسودة جديدة", icon: "copy", onSelect: () => {} },
            { id: "reverse", label: "إنشاء حركة عكسية", icon: "swap", onSelect: () => {} },
            { id: "delete", label: "إلغاء موثق / حذف", icon: "trash", danger: true, dividerBefore: true, onSelect: () => {} },
          ]
        : null,
      body: [bodyNode],
      footerEnd: [
        el("button", {
          type: "button",
          className: "btn btn-primary",
          onClick: async () => {
            keepingChosen = true;
            previewClose();
            await updateSetting({ modal_style: styleObj.id }, `تم اعتماد نمط "${styleObj.name}"`);
          },
        }, [createIcon("check", { size: 15 }), el("span", { text: "اعتماد هذا النمط" })]),
      ],
      onClose: () => {
        if (activePreviewClose === previewClose) activePreviewClose = null;
        if (!keepingChosen && !switchingTab && document.documentElement.getAttribute(MODAL_STYLE_ATTR) !== currentSettings.modal_style) {
          applyModalStyle(originalStyle, { persist: false });
        }
      },
    });
    activePreviewClose = previewClose;
  }

  let refs = null;

  function syncSettingsUi() {
    if (!refs || destroyed) return;

    // 1. Status bar
    refs.syncPill.className = `settings-sync-pill${isSynced ? "" : " is-local"}`;
    refs.syncText.textContent = isSynced ? "متزامن مع قاعدة البيانات" : "محفوظ محلياً (لم يتصل بالخادم بعد)";
    if (currentSettings.updated) {
      refs.updatedText.textContent = `آخر تحديث: ${formatDateTime(currentSettings.updated)}`;
      refs.updatedText.hidden = false;
    } else {
      refs.updatedText.hidden = true;
    }
    refs.errorText.hidden = !lastError;

    // 2. Modal style cards (in-place update — zero DOM teardown, zero scroll jump)
    for (const [styleId, entry] of refs.styleCards.entries()) {
      const selected = currentSettings.modal_style === styleId;
      entry.card.classList.toggle("is-selected", selected);
      entry.activeBadge.hidden = !selected;
      entry.selectBtn.className = `btn btn-sm ${selected ? "btn-secondary" : "btn-primary"}`;
      entry.selectBtn.disabled = selected;
      clearChildren(entry.selectBtn);
      if (selected) entry.selectBtn.appendChild(createIcon("check", { size: 14 }));
      entry.selectBtn.appendChild(el("span", { text: selected ? "النمط الحالي" : "اختيار النمط" }));
    }

    // 3. Theme cards
    for (const [themeId, entry] of refs.themeCards.entries()) {
      const selected = currentSettings.theme_id === themeId;
      entry.card.classList.toggle("is-selected", selected);
      entry.card.setAttribute("aria-pressed", String(selected));
      entry.modeTag.textContent = selected ? "مفعّل" : entry.modeLabel;
    }

    // 4. Switches (sync checkbox & label card state without replacing nodes)
    const setSwitchValue = (sw, value) => {
      const next = Boolean(value);
      if (sw.input.checked !== next) {
        sw.input.checked = next;
        sw.input.dispatchEvent(new Event("change", { bubbles: false }));
      }
    };
    refs.suppressSwitchEmit = true;
    try {
      setSwitchValue(refs.kpiSwitch, currentSettings.kpis_visible_default);
      setSwitchValue(refs.shortcutSwitch, currentSettings.show_shortcut_hints);
      setSwitchValue(refs.rowNavSwitch, currentSettings.enable_row_navigation);
    } finally {
      refs.suppressSwitchEmit = false;
    }
  }

  async function updateSetting(patch, successMessage = "تم حفظ الإعداد بنجاح.") {
    const seq = ++updateSeq;
    settingsVersion += 1;
    const savedY = window.scrollY;
    const result = await systemSettingsService.saveSettings(patch);
    // الصفحة دُمرت أثناء الطلب: أكمل الحفظ في الخلفية لكن لا تلمس الواجهة.
    if (destroyed) return;
    // رد أقدم من طلب لاحق: تجاهله حتى لا يطغى على الاختيار الأحدث.
    if (seq !== updateSeq) return;
    currentSettings = result.settings;
    isSynced = result.synced;
    lastError = result.error || null;

    if (typeof onSettingsApplied === "function") {
      onSettingsApplied(currentSettings);
    }

    if (!destroyed) syncSettingsUi();
    if (Math.abs(window.scrollY - savedY) > 2) {
      window.scrollTo({ top: savedY, behavior: "instant" });
    }

    if (result.synced) {
      showToast(successMessage, "success", 2400);
    } else {
      showToast("حُفظ هذا التغيير محلياً فقط ولم يصل إلى الخادم — أعد حفظه عند توفر الاتصال.", "warning", 3800);
    }
  }

  async function handleResetDefaults() {
    const confirmed = await confirmDialog({
      title: "إعادة الضبط للافتراضي",
      message: "هل تريد إعادة نمط النوافذ والمظهر وتفضيلات تجربة الاستخدام إلى الإعدادات الافتراضية؟",
      confirmText: "نعم، أعد الضبط",
      cancelText: "إلغاء",
    });
    if (!confirmed) return;
    await updateSetting({ ...DEFAULT_SYSTEM_SETTINGS }, "تمت إعادة جميع الإعدادات إلى القيم الافتراضية.");
  }

  function buildPage() {
    clearChildren(pageEl);

    const syncText = el("span");
    const syncPill = el("span", { className: "settings-sync-pill" }, [
      el("span", { className: "settings-sync-dot", "aria-hidden": "true" }),
      syncText,
    ]);
    const updatedText = el("span", { className: "settings-meta-text", hidden: true });
    const errorText = el("span", {
      className: "settings-meta-text",
      style: "color:var(--color-warning);",
      text: "التغيير محفوظ محلياً فقط — أعد حفظه عند توفر الاتصال.",
      hidden: true,
    });

    const statusBar = el("div", { className: "settings-status-bar" }, [
      el("div", { style: "display:flex;align-items:center;gap:0.75rem;flex-wrap:wrap;" }, [
        syncPill,
        updatedText,
        errorText,
      ]),
      el("button", {
        type: "button",
        className: "btn btn-secondary btn-sm",
        onClick: handleResetDefaults,
      }, [
        createIcon("rotateCcw", { size: 14 }),
        el("span", { text: "إعادة الضبط للافتراضي" }),
      ]),
    ]);

    const styleCards = new Map();
    const stylesGrid = el("div", { className: "settings-style-grid" }, MODAL_STYLES.map((styleObj) => {
      const activeBadge = el("span", {
        className: "badge",
        style: "background:var(--color-primary);color:var(--color-on-primary);",
        text: "مفعّل",
        hidden: true,
      });
      const selectBtn = el("button", {
        type: "button",
        className: "btn btn-sm btn-primary",
        onClick: (e) => {
          e.currentTarget.blur();
          updateSetting({ modal_style: styleObj.id }, `تم تفعيل نمط "${styleObj.name}"`);
        },
      });
      const card = el("article", {
        className: "settings-style-card",
        dataset: { modalStyleCard: styleObj.id },
      }, [
        el("div", { className: "settings-style-top" }, [
          el("strong", { className: "settings-style-name", text: styleObj.name }),
          el("div", { className: "settings-style-badges" }, [
            styleObj.id === DEFAULT_MODAL_STYLE_ID
              ? el("span", { className: "badge badge-active", text: "الافتراضي" })
              : el("span", { className: "badge badge-inactive", text: styleObj.badge }),
            activeBadge,
          ]),
        ]),
        renderWireframe(styleObj.id),
        el("p", { className: "settings-style-desc", text: styleObj.description }),
        el("ul", { className: "settings-style-highlights" }, styleObj.highlights.map((h) => el("li", { text: h }))),
        el("div", { className: "settings-style-actions" }, [
          selectBtn,
          el("button", {
            type: "button",
            className: "btn btn-secondary btn-sm",
            onClick: () => openLiveStylePreview(styleObj, "details"),
          }, [
            createIcon("eye", { size: 14 }),
            el("span", { text: "معاينة حيّة" }),
          ]),
        ]),
      ]);
      styleCards.set(styleObj.id, { card, activeBadge, selectBtn });
      return card;
    }));

    const mobileStylesNote = el("div", { className: "bulk-info-banner settings-mobile-note" }, [
      el("span", {
        text: "على شاشات الهواتف الصغيرة (≤ 760px): تتوحّد الأنماط الأربعة تلقائياً في لوحة سفلية مريحة للمس (Bottom Sheet) مع الإبقاء على الكثافة الأعلى في وضع «مساحة العمل المضغوطة».",
      }),
    ]);

    const modalSection = el("section", { className: "settings-section" }, [
      el("div", { className: "settings-section-head" }, [
        el("div", { className: "settings-section-title-group" }, [
          el("div", { className: "settings-section-icon" }, [createIcon("layout", { size: 19 })]),
          el("div", {}, [
            el("h2", { className: "settings-section-title", text: "نمط نوافذ التفاصيل والإضافة والتعديل" }),
            el("p", { className: "settings-section-sub", text: "يُطبَّق فوراً على جميع شاشات النظام الحالية والقادمة مع بقاء التبديل بضغطة واحدة." }),
          ]),
        ]),
      ]),
      el("div", { className: "settings-section-body" }, [stylesGrid, mobileStylesNote]),
    ]);

    const themeCards = new Map();
    const themesGrid = el("div", { className: "settings-theme-grid" }, THEMES.map((theme) => {
      const modeTag = el("span", { className: "theme-mode-tag", text: theme.modeLabel });
      const card = el("button", {
        type: "button",
        className: "settings-theme-card",
        "aria-pressed": "false",
        dataset: { themeCard: theme.id },
        onClick: (e) => {
          e.currentTarget.blur();
          if (currentSettings.theme_id === theme.id) return;
          updateSetting({ theme_id: theme.id }, `تم تفعيل ثيم "${theme.name}"`);
        },
      }, [
        el("div", { className: "settings-theme-preview", "aria-hidden": "true" }, [
          el("div", { className: "settings-theme-preview-side", style: `background:${theme.preview.sidebar};` }),
          el("div", { className: "settings-theme-preview-canvas", style: `background:${theme.preview.bg};` }, [
            el("div", { className: "settings-theme-preview-bar", style: `background:${theme.preview.primary};` }),
            el("div", { className: "settings-theme-preview-box", style: `background:${theme.preview.card};` }),
          ]),
        ]),
        el("div", { className: "settings-style-top" }, [
          el("strong", { style: "font-size:0.9rem;color:var(--color-text);", text: theme.name }),
          modeTag,
        ]),
        el("span", { style: "font-size:0.78rem;color:var(--color-text-muted);", text: theme.description }),
      ]);
      themeCards.set(theme.id, { card, modeTag, modeLabel: theme.modeLabel });
      return card;
    }));

    const themeSection = el("section", { className: "settings-section" }, [
      el("div", { className: "settings-section-head" }, [
        el("div", { className: "settings-section-title-group" }, [
          el("div", { className: "settings-section-icon" }, [createIcon("palette", { size: 19 })]),
          el("div", {}, [
            el("h2", { className: "settings-section-title", text: "مظهر الألوان (الثيمات)" }),
            el("p", { className: "settings-section-sub", text: "متزامن تلقائياً مع مبدّل الثيم السريع في الشريط العلوي — 7 ثيمات فاتحة وداكنة." }),
          ]),
        ]),
      ]),
      el("div", { className: "settings-section-body" }, [themesGrid]),
    ]);

    const kpiSwitch = createSwitchControl({
      checked: currentSettings.kpis_visible_default,
      label: "إظهار مؤشرات الأداء (KPIs) افتراضياً",
      activeBadge: "مُفعّل",
      inactiveBadge: "مخفي",
      activeDescription: "تظهر بطاقات المؤشرات أعلى كل شاشة تلقائياً عند فتحها.",
      inactiveDescription: "تُخفى بطاقات المؤشرات افتراضياً لإبراز مساحة الجدول مباشرةً.",
      onChange: (next) => {
        if (refs?.suppressSwitchEmit) return;
        updateSetting({ kpis_visible_default: next }, next ? "تم تفعيل إظهار المؤشرات افتراضياً." : "تم إخفاء المؤشرات افتراضياً.");
      },
    });

    const shortcutSwitch = createSwitchControl({
      checked: currentSettings.show_shortcut_hints,
      label: "إظهار تلميحات اختصارات لوحة المفاتيح داخل النوافذ",
      activeBadge: "ظاهر",
      inactiveBadge: "مخفي",
      activeDescription: "تظهر شارات مثل Esc و Ctrl+↵ داخل أزرار النوافذ لتسريع الإدخال.",
      inactiveDescription: "تُخفى شارات الاختصارات لمظهر أهدأ وأبسط.",
      onChange: (next) => {
        if (refs?.suppressSwitchEmit) return;
        updateSetting({ show_shortcut_hints: next }, next ? "تم إظهار تلميحات الاختصارات." : "تم إخفاء تلميحات الاختصارات.");
      },
    });

    const rowNavSwitch = createSwitchControl({
      checked: currentSettings.enable_row_navigation,
      label: "التنقل السريع بين الصفوف (▲/▼) داخل نافذة التفاصيل",
      activeBadge: "مُفعّل",
      inactiveBadge: "متوقف",
      activeDescription: "يسمح بتصفح السجلات المتتالية دون إغلاق نافذة التفاصيل (أو عبر Alt+↑ / Alt+↓).",
      inactiveDescription: "يُخفي أزرار السابق/التالي داخل رأس نافذة التفاصيل.",
      onChange: (next) => {
        if (refs?.suppressSwitchEmit) return;
        updateSetting({ enable_row_navigation: next }, next ? "تم تفعيل التنقل بين الصفوف." : "تم تعطيل التنقل بين الصفوف.");
      },
    });

    const enterInfoBanner = el("div", { className: "bulk-info-banner" }, [
      el("span", {
        text: "التنقل الاحترافي بزر Enter مفعّل تلقائياً في كل أنماط النوافذ الـ 4: اضغط Enter للانتقال للحقل التالي، Shift+Enter للحقل السابق، و Ctrl+Enter للحفظ الفوري.",
      }),
    ]);

    const prefsSection = el("section", { className: "settings-section" }, [
      el("div", { className: "settings-section-head" }, [
        el("div", { className: "settings-section-title-group" }, [
          el("div", { className: "settings-section-icon" }, [createIcon("keyboard", { size: 19 })]),
          el("div", {}, [
            el("h2", { className: "settings-section-title", text: "تفضيلات تجربة الاستخدام وسرعة الإدخال" }),
            el("p", { className: "settings-section-sub", text: "خيارات مرتبطة مباشرةً بسلوك النظام اليومي لزيادة سرعة وسلاسة العمل." }),
          ]),
        ]),
      ]),
      el("div", { className: "settings-section-body" }, [
        el("div", { className: "settings-pref-list" }, [
          kpiSwitch.element,
          shortcutSwitch.element,
          rowNavSwitch.element,
          enterInfoBanner,
        ]),
      ]),
    ]);

    pageEl.appendChild(statusBar);
    pageEl.appendChild(modalSection);
    pageEl.appendChild(themeSection);
    pageEl.appendChild(prefsSection);

    refs = {
      syncPill,
      syncText,
      updatedText,
      errorText,
      styleCards,
      themeCards,
      kpiSwitch,
      shortcutSwitch,
      rowNavSwitch,
      suppressSwitchEmit: false,
    };

    syncSettingsUi();
  }

  function onExternalSettingsChange(e) {
    if (destroyed || !e?.detail) return;
    currentSettings = e.detail;
    syncSettingsUi();
  }

  async function mount() {
    container.appendChild(pageEl);
    buildPage();
    window.addEventListener("mes:settings-changed", onExternalSettingsChange);

    const versionAtStart = settingsVersion;
    const res = await systemSettingsService.getSettings({ syncDom: true });
    if (destroyed) return;
    // حدث حفظ أثناء الجلب: القيم المحلية الأحدث هي المعتمدة، لا تستبدلها برد أقدم.
    if (versionAtStart !== settingsVersion) return;
    currentSettings = res.settings;
    isSynced = res.synced;
    lastError = res.error || null;
    if (typeof onSettingsApplied === "function") {
      onSettingsApplied(currentSettings);
    }
    syncSettingsUi();
  }

  return {
    mount,
    destroy() {
      destroyed = true;
      window.removeEventListener("mes:settings-changed", onExternalSettingsChange);
      // أغلق أي معاينة حية مفتوحة (تستعيد نمط النافذة الأصلي عبر onClose)
      // حتى لا تغطي شاشة الإعدادات الصفحة التالية.
      try {
        activePreviewClose?.();
      } catch (_) {
        // ignore preview teardown errors during route changes
      }
      activePreviewClose = null;
    },
  };
}
