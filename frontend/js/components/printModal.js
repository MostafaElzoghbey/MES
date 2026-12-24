import { clearChildren, el } from "../utils/dom.js";
import { formatNumber } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import {
  buildPrintDocumentContent,
  buildPrintDocumentHtml,
  getDefaultPrintOrientation,
  openPrintWindow,
  printHtmlDocument,
  readStoredPrintPrefs,
  writeStoredPrintPrefs,
} from "../utils/printEngine.js";
import { openModal } from "./modal.js";
import { showToast } from "./toast.js";

function findLoadedArabicFontUrl() {
  if (typeof document === "undefined") return "";
  const link = document.querySelector('link[href*="fonts.googleapis.com"][href*="IBM+Plex+Sans+Arabic"]');
  return link?.getAttribute("href") || "";
}

/**
 * نافذة إعدادات ومعاينة الطباعة الاحترافية (RTL Print Preview Modal).
 * تدعم اختيار النطاق (المحدد / نتائج التصفية والترتيب / الصفحة الحالية)،
 * اختيار الأعمدة، الاتجاه (عمودي/أفقي)، الكثافة، التوقيعات، والمعاينة الحية
 * المطابقة تماماً لورقة الطباعة A4.
 */
export function openPrintPreviewModal({
  title = "تقرير البيانات",
  subtitle = "",
  systemName = "نظام إدارة التصنيع الذكي (MES)",
  columns = [],
  visibleColumnKeys = null,
  allColumns = null,
  selectedRows = [],
  filteredRows = [],
  pageRows = [],
  filters = {},
  search = "",
  sort = null,
  defaultOrientation = null,
  defaultShowSignatures = null,
} = {}) {
  const printableColumns = (Array.isArray(columns) ? columns : []).filter((c) => c && c.printable !== false);
  if (printableColumns.length === 0) {
    showToast("لا توجد أعمدة متاحة للطباعة.", "warning");
    return;
  }

  const stored = readStoredPrintPrefs();
  const hasSelected = Array.isArray(selectedRows) && selectedRows.length > 0;
  const visibleSet = visibleColumnKeys instanceof Set
    ? visibleColumnKeys
    : Array.isArray(visibleColumnKeys)
      ? new Set(visibleColumnKeys)
      : new Set(printableColumns.map((c) => c.key));

  // Default to ALL printable columns selected (user can click "الظاهرة فقط" anytime)
  const selectedColKeys = new Set(printableColumns.map((c) => c.key));

  const state = {
    scope: hasSelected ? "selected" : "filtered",
    title: String(title || "تقرير البيانات"),
    subtitle: String(subtitle || ""),
    orientation:
      defaultOrientation === "portrait" || defaultOrientation === "landscape"
        ? defaultOrientation
        : getDefaultPrintOrientation(printableColumns.filter((c) => selectedColKeys.has(c.key))),
    density: stored.density,
    showRowNumbers: stored.showRowNumbers,
    showMeta: stored.showMeta,
    showDateTime: stored.showDateTime,
    showSignatures: typeof defaultShowSignatures === "boolean" ? defaultShowSignatures : stored.showSignatures,
  };

  const fontStylesheetUrl = findLoadedArabicFontUrl();

  function getActiveRows() {
    if (state.scope === "selected" && hasSelected) return selectedRows;
    if (state.scope === "page") return pageRows;
    return filteredRows;
  }

  function getScopeLabel() {
    if (state.scope === "selected" && hasSelected) return "الصفوف المحددة";
    if (state.scope === "page") return "الصفحة الحالية";
    const hasFilterOrSearch = Boolean(String(search || "").trim()) || Object.keys(filters || {}).length > 0;
    return hasFilterOrSearch ? "نتائج التصفية والترتيب الحالي" : "كافة السجلات (بالترتيب الحالي)";
  }

  function getActiveColumns() {
    return printableColumns.filter((c) => selectedColKeys.has(c.key));
  }

  function generateHtml() {
    return buildPrintDocumentHtml({
      title: state.title.trim() || title || "تقرير البيانات",
      subtitle: state.subtitle.trim(),
      systemName,
      scopeLabel: getScopeLabel(),
      rows: getActiveRows(),
      columns: getActiveColumns(),
      allColumns: allColumns || columns,
      filters,
      search,
      sort,
      orientation: state.orientation,
      density: state.density,
      showRowNumbers: state.showRowNumbers,
      showMeta: state.showMeta,
      showDateTime: state.showDateTime,
      showSignatures: state.showSignatures,
      printedAt: new Date(),
      fontStylesheetUrl,
    });
  }

  function persistPrefs() {
    writeStoredPrintPrefs({
      density: state.density,
      showRowNumbers: state.showRowNumbers,
      showMeta: state.showMeta,
      showDateTime: state.showDateTime,
      showSignatures: state.showSignatures,
    });
  }

  // Use an isolated Shadow DOM host for the live preview so there is only ONE smooth scroll container
  // (no nested iframe double-scrollbar or mobile vertical scroll trap).
  const previewHost = el("div", { className: "print-preview-sheet" });
  const previewShadow = typeof previewHost.attachShadow === "function"
    ? previewHost.attachShadow({ mode: "open" })
    : null;
  const previewCapNote = el("div", { className: "print-preview-cap-note", hidden: true });

  const previewCountBadge = el("span", { className: "print-preview-badge", dir: "rtl" });
  const orientHintSwitchBtn = el("button", {
    type: "button",
    className: "print-orient-hint-btn",
    text: "تحويل إلى أفقي",
    onClick: () => {
      state.orientation = "landscape";
      orientBtns.forEach(({ id, el: b }) => {
        b.classList.toggle("is-active", id === "landscape");
        b.setAttribute("aria-pressed", String(id === "landscape"));
      });
      refreshPreview({ immediate: true });
    },
  });
  const orientHintBanner = el("div", { className: "print-orient-hint", hidden: true }, [
    el("span", { text: "تم تصغير الخط تلقائياً لاحتواء جميع الأعمدة داخل الورقة العمودية." }),
    orientHintSwitchBtn,
  ]);
  const previewWrap = el("div", { className: "print-preview-canvas" }, [previewHost]);

  // Smooth horizontal scrolling on desktop: Shift + MouseWheel and Shift + Mouse Drag-to-Pan
  let panState = null;

  const onPreviewWheel = (e) => {
    if (!e.shiftKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    if (previewWrap.scrollWidth <= previewWrap.clientWidth) return;
    e.preventDefault();
    previewWrap.scrollLeft += e.deltaY;
  };

  const onPreviewPointerDown = (e) => {
    if (e.button !== 0 || e.pointerType !== "mouse" || !e.shiftKey) return;
    if (previewWrap.scrollWidth <= previewWrap.clientWidth) return;
    e.preventDefault();
    panState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startScrollLeft: previewWrap.scrollLeft,
    };
    previewWrap.classList.add("is-panning");
    try {
      previewWrap.setPointerCapture(e.pointerId);
    } catch (_) {}
  };

  const onPreviewPointerMove = (e) => {
    if (!panState || e.pointerId !== panState.pointerId) return;
    const dx = e.clientX - panState.startX;
    previewWrap.scrollLeft = panState.startScrollLeft - dx;
  };

  const endPreviewPan = (e) => {
    if (!panState || (e.pointerId !== undefined && e.pointerId !== panState.pointerId)) return;
    try {
      if (previewWrap.hasPointerCapture(panState.pointerId)) {
        previewWrap.releasePointerCapture(panState.pointerId);
      }
    } catch (_) {}
    panState = null;
    previewWrap.classList.remove("is-panning");
  };

  const syncShiftPanCursor = (e) => {
    const canPan = previewWrap.scrollWidth > previewWrap.clientWidth;
    previewWrap.classList.toggle("is-shift-pan-ready", Boolean(e.shiftKey && canPan));
  };

  const clearShiftPanCursor = () => {
    previewWrap.classList.remove("is-shift-pan-ready");
  };

  previewWrap.addEventListener("wheel", onPreviewWheel, { passive: false });
  previewWrap.addEventListener("pointerdown", onPreviewPointerDown);
  previewWrap.addEventListener("pointermove", onPreviewPointerMove);
  previewWrap.addEventListener("pointerup", endPreviewPan);
  previewWrap.addEventListener("pointercancel", endPreviewPan);
  window.addEventListener("keydown", syncShiftPanCursor);
  window.addEventListener("keyup", syncShiftPanCursor);
  window.addEventListener("blur", clearShiftPanCursor);

  function getPreviewRowLimit() {
    if (typeof window !== "undefined" && window.innerWidth <= 960) return 20;
    return 100;
  }

  let previewTimer = null;
  function refreshPreview({ immediate = false } = {}) {
    clearTimeout(previewTimer);
    const run = () => {
      const rows = getActiveRows();
      const cols = getActiveColumns();
      const effectiveCols = cols.length + (state.showRowNumbers ? 1 : 0);
      orientHintBanner.hidden = !(state.orientation === "portrait" && effectiveCols > 6);
      clearChildren(previewCountBadge);
      previewCountBadge.append(
        el("span", { className: "ltr-num", text: formatNumber(rows.length, 0) }),
        document.createTextNode(" سجل • "),
        el("span", { className: "ltr-num", text: formatNumber(cols.length, 0) }),
        document.createTextNode(" عمود")
      );
      previewWrap.classList.toggle("is-landscape", state.orientation === "landscape");

      const previewLimit = getPreviewRowLimit();
      const previewRows = rows.length > previewLimit ? rows.slice(0, previewLimit) : rows;
      if (rows.length > previewLimit) {
        clearChildren(previewCapNote);
        previewCapNote.append(
          document.createTextNode("يُعرض أول "),
          el("span", { className: "ltr-num", text: formatNumber(previewLimit, 0) }),
          document.createTextNode(" سجل في المعاينة السريعة — سيتم طباعة جميع السجلات ("),
          el("span", { className: "ltr-num", text: formatNumber(rows.length, 0) }),
          document.createTextNode(").")
        );
        previewCapNote.hidden = false;
      } else {
        previewCapNote.hidden = true;
      }

      const content = buildPrintDocumentContent({
        title: state.title.trim() || title || "تقرير البيانات",
        subtitle: state.subtitle.trim(),
        systemName,
        scopeLabel: getScopeLabel(),
        rows: previewRows,
        columns: cols,
        allColumns: allColumns || columns,
        filters,
        search,
        sort,
        orientation: state.orientation,
        density: state.density,
        showRowNumbers: state.showRowNumbers,
        showMeta: state.showMeta,
        showDateTime: state.showDateTime,
        showSignatures: state.showSignatures,
        printedAt: new Date(),
        fontStylesheetUrl: "",
      });

      const sheetMarkup = `<style>${content.styles}</style>${content.bodyHtml}`;
      if (previewShadow) {
        previewShadow.innerHTML = sheetMarkup;
      } else {
        previewHost.innerHTML = sheetMarkup;
      }
    };
    if (immediate) run();
    else previewTimer = setTimeout(run, 100);
  }

  // Scope segmented buttons
  const scopeButtons = [];
  const scopeDefs = [
    { id: "selected", label: `المحدد (${formatNumber(selectedRows.length, 0)})`, disabled: !hasSelected },
    { id: "filtered", label: `النتائج (${formatNumber(filteredRows.length, 0)})`, disabled: false },
    { id: "page", label: `الصفحة (${formatNumber(pageRows.length, 0)})`, disabled: pageRows.length === 0 },
  ];

  const syncScopeButtons = () => {
    for (const { id, btn } of scopeButtons) {
      const active = state.scope === id;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  };

  const scopeGroup = el("div", { className: "print-seg-group", role: "group", "aria-label": "نطاق الطباعة" },
    scopeDefs.map((def) => {
      const btn = el("button", {
        type: "button",
        className: `print-seg-btn ${state.scope === def.id ? "is-active" : ""}`.trim(),
        disabled: def.disabled,
        "aria-pressed": String(state.scope === def.id),
        text: def.label,
        onClick: () => {
          state.scope = def.id;
          syncScopeButtons();
          refreshPreview({ immediate: true });
        },
      });
      scopeButtons.push({ id: def.id, btn });
      return btn;
    })
  );

  // Title & subtitle inputs
  const titleInput = el("input", {
    type: "text",
    className: "input",
    maxLength: 120,
    value: state.title,
    placeholder: "عنوان التقرير...",
    "aria-label": "عنوان التقرير",
  });
  titleInput.addEventListener("input", () => {
    state.title = titleInput.value;
    refreshPreview();
  });

  const subtitleInput = el("input", {
    type: "text",
    className: "input",
    maxLength: 200,
    value: state.subtitle,
    placeholder: "ملاحظة أو وصف اختياري أعلى الجدول...",
    "aria-label": "عنوان فرعي أو ملاحظة",
  });
  subtitleInput.addEventListener("input", () => {
    state.subtitle = subtitleInput.value;
    refreshPreview();
  });

  // Orientation segmented buttons
  const orientBtns = [];
  const orientGroup = el("div", { className: "print-seg-group", role: "group", "aria-label": "اتجاه الورقة" }, [
    { id: "portrait", label: "عمودي (A4)" },
    { id: "landscape", label: "أفقي (A4)" },
  ].map((opt) => {
    const btn = el("button", {
      type: "button",
      className: `print-seg-btn ${state.orientation === opt.id ? "is-active" : ""}`.trim(),
      "aria-pressed": String(state.orientation === opt.id),
      text: opt.label,
      onClick: () => {
        state.orientation = opt.id;
        orientBtns.forEach(({ id, el: b }) => {
          b.classList.toggle("is-active", id === opt.id);
          b.setAttribute("aria-pressed", String(id === opt.id));
        });
        refreshPreview({ immediate: true });
      },
    });
    orientBtns.push({ id: opt.id, el: btn });
    return btn;
  }));

  // Density segmented buttons
  const densityBtns = [];
  const densityGroup = el("div", { className: "print-seg-group", role: "group", "aria-label": "كثافة العرض" }, [
    { id: "comfortable", label: "مريح" },
    { id: "normal", label: "متوسط" },
    { id: "compact", label: "مضغوط" },
  ].map((opt) => {
    const btn = el("button", {
      type: "button",
      className: `print-seg-btn ${state.density === opt.id ? "is-active" : ""}`.trim(),
      "aria-pressed": String(state.density === opt.id),
      text: opt.label,
      onClick: () => {
        state.density = opt.id;
        densityBtns.forEach(({ id, el: b }) => {
          b.classList.toggle("is-active", id === opt.id);
          b.setAttribute("aria-pressed", String(id === opt.id));
        });
        persistPrefs();
        refreshPreview({ immediate: true });
      },
    });
    densityBtns.push({ id: opt.id, el: btn });
    return btn;
  }));

  // Option checkboxes
  function makeOptionCheck(label, initialChecked, onToggle) {
    const cb = el("input", {
      type: "checkbox",
      className: "table-checkbox",
      checked: Boolean(initialChecked),
    });
    cb.addEventListener("change", () => {
      onToggle(cb.checked);
      persistPrefs();
      refreshPreview({ immediate: true });
    });
    return el("label", { className: "print-check-item" }, [cb, el("span", { text: label })]);
  }

  const optionsGrid = el("div", { className: "print-checks-grid" }, [
    makeOptionCheck("ترقيم الصفوف (#)", state.showRowNumbers, (v) => { state.showRowNumbers = v; }),
    makeOptionCheck("شروط التصفية والترتيب", state.showMeta, (v) => { state.showMeta = v; }),
    makeOptionCheck("تاريخ ووقت الطباعة", state.showDateTime, (v) => { state.showDateTime = v; }),
    makeOptionCheck("خانات التوقيع أسفل التقرير", state.showSignatures, (v) => { state.showSignatures = v; }),
  ]);

  // Column selector
  const colCheckboxes = new Map();
  const colsListEl = el("div", { className: "print-cols-grid" }, printableColumns.map((col) => {
    const cb = el("input", {
      type: "checkbox",
      className: "table-checkbox",
      checked: selectedColKeys.has(col.key),
    });
    cb.addEventListener("change", () => {
      if (!cb.checked && selectedColKeys.size <= 1) {
        cb.checked = true;
        return;
      }
      if (cb.checked) selectedColKeys.add(col.key);
      else selectedColKeys.delete(col.key);
      refreshPreview({ immediate: true });
    });
    colCheckboxes.set(col.key, cb);
    return el("label", { className: "print-check-item" }, [cb, el("span", { text: col.label || col.key })]);
  }));

  const selectAllColsBtn = el("button", {
    type: "button",
    className: "btn btn-ghost btn-sm print-col-action",
    text: "تحديد الكل",
    onClick: () => {
      for (const col of printableColumns) {
        selectedColKeys.add(col.key);
        const cb = colCheckboxes.get(col.key);
        if (cb) cb.checked = true;
      }
      refreshPreview({ immediate: true });
    },
  });

  const resetVisibleColsBtn = el("button", {
    type: "button",
    className: "btn btn-ghost btn-sm print-col-action",
    text: "الظاهرة فقط",
    onClick: () => {
      selectedColKeys.clear();
      const target = printableColumns.filter((c) => visibleSet.has(c.key));
      const fallback = target.length > 0 ? target : printableColumns;
      for (const col of fallback) selectedColKeys.add(col.key);
      for (const [k, cb] of colCheckboxes.entries()) cb.checked = selectedColKeys.has(k);
      refreshPreview({ immediate: true });
    },
  });

  const settingsPane = el("div", { className: "print-settings-pane" }, [
    el("div", { className: "print-field" }, [
      el("span", { className: "print-field-label", text: "نطاق الطباعة" }),
      scopeGroup,
    ]),
    el("div", { className: "print-field" }, [
      el("label", { className: "print-field-label", text: "عنوان التقرير" }),
      titleInput,
    ]),
    el("div", { className: "print-field" }, [
      el("label", { className: "print-field-label", text: "ملاحظة / عنوان فرعي (اختياري)" }),
      subtitleInput,
    ]),
    el("div", { className: "print-field-row" }, [
      el("div", { className: "print-field" }, [
        el("span", { className: "print-field-label", text: "اتجاه الورقة" }),
        orientGroup,
      ]),
      el("div", { className: "print-field" }, [
        el("span", { className: "print-field-label", text: "حجم الخط والكثافة" }),
        densityGroup,
      ]),
    ]),
    el("div", { className: "print-field" }, [
      el("span", { className: "print-field-label", text: "خيارات التقرير" }),
      optionsGrid,
    ]),
    el("div", { className: "print-field" }, [
      el("div", { className: "print-cols-head" }, [
        el("span", { className: "print-field-label", text: "الأعمدة المطبوعة" }),
        el("div", { className: "print-cols-actions" }, [resetVisibleColsBtn, selectAllColsBtn]),
      ]),
      colsListEl,
    ]),
  ]);

  const previewPane = el("div", { className: "print-preview-pane" }, [
    el("div", { className: "print-preview-head" }, [
      el("span", { className: "print-preview-title", text: "معاينة مباشرة (A4)" }),
      previewCountBadge,
    ]),
    orientHintBanner,
    previewWrap,
    previewCapNote,
  ]);

  const layout = el("div", { className: "print-modal-layout" }, [
    settingsPane,
    previewPane,
  ]);

  function executePrint() {
    if (getActiveRows().length === 0) {
      showToast("لا توجد سجلات مطابقة للطباعة.", "warning");
      return;
    }
    clearTimeout(previewTimer);
    const html = generateHtml();
    const res = printHtmlDocument(html, {
      iframeTitle: state.title || "طباعة التقرير",
    });
    if (!res.ok) {
      showToast("تعذر فتح نافذة الطباعة.", "error");
    }
  }

  function executeOpenWindow() {
    if (getActiveRows().length === 0) {
      showToast("لا توجد سجلات مطابقة للطباعة.", "warning");
      return;
    }
    const opened = openPrintWindow(generateHtml());
    if (!opened) {
      showToast("قام المتصفح بحظر النافذة الجديدة — استخدم زر طباعة الآن.", "warning");
    }
  }

  const printNowBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    onClick: executePrint,
  }, [
    createIcon("printer", { size: 16 }),
    el("span", { text: "طباعة الآن" }),
  ]);

  const openWindowBtn = el("button", {
    type: "button",
    className: "btn btn-secondary",
    onClick: executeOpenWindow,
  }, [
    createIcon("fileText", { size: 15 }),
    el("span", { text: "فتح كصفحة مستقلة" }),
  ]);

  const close = openModal({
    title: "إعدادات ومعاينة الطباعة",
    wide: true,
    body: [layout],
    footer: [
      el("button", {
        type: "button",
        className: "btn btn-ghost",
        text: "إغلاق",
        onClick: () => close(),
      }),
      openWindowBtn,
      printNowBtn,
    ],
    onSubmitShortcut: executePrint,
    onClose: () => {
      clearTimeout(previewTimer);
      window.removeEventListener("keydown", syncShiftPanCursor);
      window.removeEventListener("keyup", syncShiftPanCursor);
      window.removeEventListener("blur", clearShiftPanCursor);
    },
  });

  refreshPreview({ immediate: true });
}
