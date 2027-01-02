import { clearChildren, createSwitchControl, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateDmy, formatNumber, normalizeSearchText, parseDateToIso } from "../utils/format.js";
import { applyFieldLabels } from "../utils/formLabels.js";
import {
  buildQuickEntryDefaults,
  coerceQuickEntryValue,
  deriveQuickEntryFields,
  getQuickEntryFieldOptions,
  isQuickEntryFieldReadOnly,
} from "../utils/quickEntryEngine.js";
import { shortcutManager } from "../utils/shortcuts.js";
import {
  formatFilterChipLabel,
  getBulkMatchingFields,
  getDefaultOperator,
  getDistinctColumnValues,
  getFilterOperatorsForType,
  getPaginationRange,
  isFilterSpecActive,
  paginateItems,
  processTableData,
} from "../utils/tableEngine.js";
import { buildCsvText, buildXlsxBytes, triggerFileDownload } from "../utils/excelEngine.js";
import { closeActiveActionMenu, createActionMenuTrigger } from "./actionMenu.js";
import { createDateInput } from "./dateInput.js";
import { openExcelImportModal } from "./excelModal.js";
import { confirmDialog, openModal } from "./modal.js";
import { createMultiSelect } from "./multiSelect.js";
import { createSearchableSelect } from "./searchableSelect.js";
import { openPrintPreviewModal } from "./printModal.js";
import { openQuickEntryGridModal } from "./quickEntryGridModal.js";
import { getStoredRowNavigation } from "../services/modalStyleService.js";
import { setTooltip } from "./tooltip.js";
import { showToast } from "./toast.js";

/**
 * مكون الجدول الذكي العام (Reusable DataTable Component)
 * يدعم:
 * - الترتيب والفلترة الاحترافية على كل الأعمدة (مع قائمة ترتيب متوافقة مع كافة الثيمات)
 * - التحديد والتحديد الكلي (Select & Select All) مع الحذف الجماعي والتعديل الجماعي الذكي للحقول المتطابقة فقط
 * - ترقيم صفحات احترافي (Pagination) مع اختيار عدد العناصر لكل صفحة
 * - التبديل بين وضع الجدول ووضع الكروت في كل من الموبايل والكمبيوتر
 * - الضغط على الصف أو الكارت لعرض التفاصيل والإجراءات
 * - استيراد وتصدير Excel/CSV القياسي
 */

const VIEW_STORAGE_PREFIX = "mes_table_view_";
const PAGESIZE_STORAGE_PREFIX = "mes_table_pagesize_";
const CARDS_COLS_STORAGE_PREFIX = "mes_table_cards_cols_";
const COLUMNS_STORAGE_PREFIX = "mes_table_columns_";

function readStoredViewMode(tableId) {
  if (!tableId) return null;
  try {
    const val = localStorage.getItem(`${VIEW_STORAGE_PREFIX}${tableId}`);
    return val === "table" || val === "cards" ? val : null;
  } catch (_) {
    return null;
  }
}

function writeStoredViewMode(tableId, mode) {
  if (!tableId) return;
  try {
    localStorage.setItem(`${VIEW_STORAGE_PREFIX}${tableId}`, mode);
  } catch (_) {
    // ignore storage errors
  }
}

function readStoredCardsCols(tableId) {
  if (!tableId) return "auto";
  try {
    const val = localStorage.getItem(`${CARDS_COLS_STORAGE_PREFIX}${tableId}`);
    if (val === "auto") return "auto";
    const num = Number(val);
    return Number.isInteger(num) && num >= 1 && num <= 8 ? String(num) : "auto";
  } catch (_) {
    return "auto";
  }
}

function writeStoredCardsCols(tableId, cols) {
  if (!tableId) return;
  try {
    localStorage.setItem(`${CARDS_COLS_STORAGE_PREFIX}${tableId}`, String(cols));
  } catch (_) {
    // ignore storage errors
  }
}

function readStoredPageSize(tableId, fallbackSize = 10) {
  if (!tableId) return fallbackSize;
  try {
    const raw = Number(localStorage.getItem(`${PAGESIZE_STORAGE_PREFIX}${tableId}`));
    return Number.isFinite(raw) && raw > 0 ? raw : fallbackSize;
  } catch (_) {
    return fallbackSize;
  }
}

function writeStoredPageSize(tableId, size) {
  if (!tableId) return;
  try {
    localStorage.setItem(`${PAGESIZE_STORAGE_PREFIX}${tableId}`, String(size));
  } catch (_) {
    // ignore storage errors
  }
}

function readStoredHiddenColumns(tableId) {
  if (!tableId) return null;
  try {
    const raw = localStorage.getItem(`${COLUMNS_STORAGE_PREFIX}${tableId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((key) => typeof key === "string") : null;
  } catch (_) {
    return null;
  }
}

function writeStoredHiddenColumns(tableId, hiddenKeys) {
  if (!tableId) return;
  try {
    localStorage.setItem(`${COLUMNS_STORAGE_PREFIX}${tableId}`, JSON.stringify([...hiddenKeys]));
  } catch (_) {
    // ignore storage errors
  }
}

export function isDetailNoteField(field) {
  return /(?:^|\s)(?:الملاحظات|ملاحظات|سبب الإلغاء|الوصف)(?:\s|$|:)/.test(
    String(field?.label || "").trim()
  );
}

/**
 * الحالة الحية لتنقل تفاصيل الصف: تُحسب من الصفوف الحالية في كل مرة
 * (لا من لقطة فتح النافذة) حتى تبقى الأزرار والعداد صحيحة بعد أي تحديث.
 */
export function resolveDetailRowNavState(items = [], currentRowId = null, getRowIdFn = (row) => row?.id) {
  const list = Array.isArray(items) ? items : [];
  const idx =
    currentRowId === null || currentRowId === undefined || currentRowId === ""
      ? -1
      : list.findIndex((r) => getRowIdFn(r) === currentRowId);
  if (idx < 0) {
    return { exists: false, currentIndex: -1, total: list.length, canPrev: false, canNext: false };
  }
  return {
    exists: true,
    currentIndex: idx,
    total: list.length,
    canPrev: idx > 0,
    canNext: idx < list.length - 1,
  };
}

export function createDataTable(config) {
  const {
    id = "default",
    title = "",
    icon = "table",
    itemLabel = "عنصر",
    columns = [],
    getRowId = (row) => row?.id,
    isRowInactive = null,
    getRowClassName = null,
    getRowActions = null,
    renderCard = null,
    onRowClick = null,
    enableRowDetails = true,
    detailTitle = null,
    detailFields = null,
    detailMeta = null,
    detailBadges = null,
    detailHero = null,
    detailSections = null,
    detailAccentTone = null,
    detailShowStatusBadge = true,
    selectable = false,
    bulkEdit = null,
    onBulkDelete = null,
    canBulkDelete = null,
    pagination = { enabled: true, pageSize: 10, pageSizeOptions: [10, 25, 50, 100] },
    excel = null,
    print = null,
    quickEntry = null,
    primaryAction = null,
    onRefresh = null,
    toolbarActions = [],
    searchPlaceholder = "بحث... (اضغط /)",
    searchInputId = null,
    defaultSort = null,
    emptyTitle = "لا توجد بيانات مسجلة حتى الآن.",
    emptyFilteredTitle = "لا توجد نتائج مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel = "إضافة جديد",
    onCreateEmpty = null,
    onRetry = null,
  } = config;

  const paginationEnabled = pagination !== false && pagination?.enabled !== false;
  const pageSizeOptions = Array.isArray(pagination?.pageSizeOptions) && pagination.pageSizeOptions.length > 0
    ? pagination.pageSizeOptions
    : [10, 25, 50, 100];
  const initialPageSize = readStoredPageSize(id, pagination?.pageSize || pageSizeOptions[0]);

  const initialStoredView = readStoredViewMode(id);
  const initialViewMode = initialStoredView || (typeof window !== "undefined" && window.innerWidth <= 768 ? "cards" : "table");
  const initialCardsCols = readStoredCardsCols(id);
  const storedHiddenColumns = readStoredHiddenColumns(id);
  const storedHiddenSet = new Set(storedHiddenColumns || []);
  const storedHidesEveryColumn =
    storedHiddenColumns &&
    columns.some((c) => !c.hideInTable) &&
    columns.filter((c) => !c.hideInTable).every((c) => storedHiddenSet.has(c.key));
  const initialHiddenColumns =
    storedHiddenColumns && !storedHidesEveryColumn
      ? storedHiddenSet
      : new Set(columns.filter((c) => c.hideByDefault).map((c) => c.key));

  const selectionEnabled = Boolean(selectable || bulkEdit || typeof onBulkDelete === "function");

  const state = {
    rows: [],
    loading: true,
    error: null,
    search: "",
    filters: {},
    sort: defaultSort ? { ...defaultSort } : null,
    viewMode: initialViewMode,
    cardsPerRow: initialCardsCols,
    page: 1,
    pageSize: initialPageSize,
    selectedIds: new Set(),
    hiddenColumns: initialHiddenColumns,
    focusedRowId: null,
    inspectingRowId: null,
    toolbarOpen: false,
    quickEntryOpen: false,
    quickEntryCarryOver: false,
    quickEntryAddedCount: 0,
    quickEntryLastRecord: null,
  };

  const quickEntryFields = quickEntry && typeof quickEntry.onCreateRow === "function"
    ? deriveQuickEntryFields(columns, quickEntry.fields)
    : [];
  const quickEntryEnabled = quickEntryFields.length > 0;
  // The quick-entry default must not invent fields the collection does not have.
  const quickEntrySupportsActiveField = (columns || []).some((c) => c.key === "is_active");

  function visibleTableColumns() {
    return columns.filter((c) => !c.hideInTable && !state.hiddenColumns.has(c.key));
  }
  function allDataColumns() {
    return columns.filter((c) => !c.hideInTable);
  }
  const filterableColumns = columns.filter((c) => c.filterable !== false);
  const sortableColumns = columns.filter((c) => c.sortable !== false);
  const quickFilterColumns = columns.filter((c) => c.quickFilter === true && c.filterable !== false);

  let rootEl = null;
  let toolbarEl = null;
  let countSubtitleEl = null;
  let searchInputEl = null;
  let searchClearBtn = null;
  let sortTriggerBtn = null;
  let sortTriggerLabel = null;
  let sortDirBtn = null;
  let filterBtnEl = null;
  let filterToggleBtnEl = null;
  let filterToggleDotEl = null;
  let clearFiltersBtnEl = null;
  let columnsBtnEl = null;
  let filterBadgeEl = null;
  let cardsSelectAllWrap = null;
  let cardsSelectAllCheckbox = null;
  let cardsColsSelect = null;
  let viewToggleBtnEl = null;
  let activeFiltersSlot = null;
  let bulkBarSlot = null;
  let quickEntrySlot = null;
  let bodySlot = null;
  let paginationSlot = null;
  let quickEntryGridBtnEl = null;
  let quickEntryBtnEl = null;
  let refreshBtnEl = null;
  const quickSelectMap = new Map();
  const shortcutCleanups = [];

  let activeDetailClose = null;
  let activeDetailRowId = null;

  let activeFilterPopoverCleanup = null;

  function closeQuickFilterPopovers() {
    for (const entry of quickSelectMap.values()) {
      entry.control?.close?.();
    }
  }

  function closeFilterPopover({ restoreFocus = false } = {}) {
    if (typeof activeFilterPopoverCleanup === "function") {
      activeFilterPopoverCleanup({ restoreFocus });
    }
  }

  let activeColumnsPopoverCleanup = null;

  function closeColumnsPopover({ restoreFocus = false } = {}) {
    if (typeof activeColumnsPopoverCleanup === "function") {
      activeColumnsPopoverCleanup({ restoreFocus });
    }
  }

  function onExternalPopoverClose() {
    closeQuickFilterPopovers();
    closeFilterPopover({ restoreFocus: false });
    closeColumnsPopover({ restoreFocus: false });
  }

  if (typeof window !== "undefined") {
    window.addEventListener("mes:close-popovers", onExternalPopoverClose);
  }

  function getProcessed() {
    return processTableData(state.rows, {
      columns,
      search: state.search,
      filters: state.filters,
      sort: state.sort,
    });
  }

  function getPagedData() {
    const processed = getProcessed();
    if (!paginationEnabled) {
      return {
        processed,
        pageInfo: {
          pageItems: processed.items,
          page: 1,
          pageSize: processed.items.length || 1,
          totalItems: processed.items.length,
          totalPages: 1,
          startIndex: 0,
          endIndex: processed.items.length,
        },
      };
    }
    const pageInfo = paginateItems(processed.items, {
      page: state.page,
      pageSize: state.pageSize,
    });
    state.page = pageInfo.page;
    return { processed, pageInfo };
  }

  function pruneSelection() {
    const validIds = new Set(state.rows.map((r) => getRowId(r)));
    for (const idVal of state.selectedIds) {
      if (!validIds.has(idVal)) {
        state.selectedIds.delete(idVal);
      }
    }
  }

  function getSelectedRows() {
    return state.rows.filter((r) => state.selectedIds.has(getRowId(r)));
  }

  function toggleRowSelection(rowId) {
    if (state.selectedIds.has(rowId)) {
      state.selectedIds.delete(rowId);
    } else {
      state.selectedIds.add(rowId);
    }
    syncToolbarControls();
    renderDataViews();
  }

  function togglePageSelection(pageItems, selectAll) {
    for (const row of pageItems) {
      const rId = getRowId(row);
      if (selectAll) state.selectedIds.add(rId);
      else state.selectedIds.delete(rId);
    }
    syncToolbarControls();
    renderDataViews();
  }

  function selectAllFiltered(items) {
    for (const row of items) {
      state.selectedIds.add(getRowId(row));
    }
    syncToolbarControls();
    renderDataViews();
  }

  function clearSelection() {
    state.selectedIds.clear();
    syncToolbarControls();
    renderDataViews();
  }

  function toggleSort(colKey) {
    if (state.sort?.key === colKey) {
      if (state.sort.direction === "asc") {
        state.sort = { key: colKey, direction: "desc" };
      } else {
        state.sort = null;
      }
    } else {
      state.sort = { key: colKey, direction: "asc" };
    }
    state.page = 1;
    syncToolbarControls();
    renderDataViews();
  }

  function setSort(key, direction) {
    if (!key || !direction) {
      state.sort = null;
    } else {
      state.sort = { key, direction };
    }
    state.page = 1;
    syncToolbarControls();
    renderDataViews();
  }

  function setToolbarOpen(next, { focusSearch = false } = {}) {
    const isOpen = Boolean(next);
    state.toolbarOpen = isOpen;
    if (!isOpen) {
      closeQuickFilterPopovers();
      closeFilterPopover();
      closeColumnsPopover();
    }
    if (toolbarEl) {
      toolbarEl.hidden = !isOpen;
    }
    if (filterToggleBtnEl) {
      filterToggleBtnEl.classList.toggle("is-active", isOpen);
      filterToggleBtnEl.setAttribute("aria-expanded", String(isOpen));
    }
    if (isOpen && focusSearch && searchInputEl) {
      requestAnimationFrame(() => {
        searchInputEl.focus({ preventScroll: true });
        searchInputEl.select?.();
      });
    }
  }

  function setColumnFilter(colKey, spec) {
    const col = columns.find((c) => c.key === colKey);
    if (!col) return;
    if (!spec || !isFilterSpecActive(col, spec)) {
      delete state.filters[colKey];
    } else {
      state.filters[colKey] = spec;
      state.toolbarOpen = true;
    }
    state.page = 1;
    syncToolbarControls();
    renderDataViews();
  }

  function setSearch(query = "") {
    state.search = String(query ?? "");
    state.page = 1;
    if (state.search) {
      state.toolbarOpen = true;
    }
    if (searchInputEl) searchInputEl.value = state.search;
    syncToolbarControls();
    renderDataViews();
  }

  function clearAllFilters() {
    state.search = "";
    state.filters = {};
    state.page = 1;
    if (searchInputEl) searchInputEl.value = "";
    syncToolbarControls();
    renderDataViews();
  }

  // زر «إلغاء التصفية» في شريط الأدوات يمسح تصفية الأعمدة فقط؛
  // نص البحث يُمسح من زر × المجاور لحقل البحث (أو اختصار X الشامل).
  function clearColumnFilters() {
    state.filters = {};
    state.page = 1;
    syncToolbarControls();
    renderDataViews();
  }

  function setViewMode(mode) {
    if (mode !== "table" && mode !== "cards") return;
    if (state.viewMode === mode) return;
    const focusWasInChooser = Boolean(
      mode === "cards" &&
        activeColumnsPopoverCleanup &&
        document.activeElement?.closest?.(".columns-popover")
    );
    if (mode === "cards" && activeColumnsPopoverCleanup) {
      closeColumnsPopover();
    }
    state.viewMode = mode;
    writeStoredViewMode(id, mode);
    closeFilterPopover();
    closeActiveActionMenu();
    syncToolbarControls();
    renderDataViews();
    if (focusWasInChooser) {
      viewToggleBtnEl?.focus({ preventScroll: true });
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Custom Themed Sort Dropdown (Never white OS popup!)                      */
  /* ------------------------------------------------------------------------ */

  function openSortMenu() {
    if (sortableColumns.length === 0) return;
    const anchor =
      sortTriggerBtn && sortTriggerBtn.getBoundingClientRect().width > 0
        ? sortTriggerBtn
        : (filterBtnEl && filterBtnEl.getBoundingClientRect().width > 0
            ? filterBtnEl
            : (columnsBtnEl && columnsBtnEl.getBoundingClientRect().width > 0
                ? columnsBtnEl
                : (filterToggleBtnEl && filterToggleBtnEl.getBoundingClientRect().width > 0 ? filterToggleBtnEl : rootEl)));
    if (!anchor) return;

    const items = [
      {
        id: "sort-none",
        label: "بدون ترتيب (افتراضي)",
        icon: state.sort ? null : "check",
        onSelect: () => setSort(null, null),
      },
      ...sortableColumns.map((col, idx) => {
        const isCurrent = state.sort?.key === col.key;
        return {
          id: `sort-${col.key}`,
          label: col.label,
          icon: isCurrent ? (state.sort.direction === "desc" ? "arrowDown" : "arrowUp") : null,
          dividerBefore: idx === 0,
          onSelect: () => setSort(col.key, isCurrent ? state.sort.direction : "asc"),
        };
      }),
    ];

    // Reuse clean portal action menu positioning directly under anchor
    closeActiveActionMenu();
    closeQuickFilterPopovers();
    closeFilterPopover();

    const backdrop = el("div", {
      className: "popover-transparent-backdrop",
      onClick: (e) => {
        e.stopPropagation();
        closeMenu();
      },
    });

    const menuNodes = [];
    for (const item of items) {
      if (item.dividerBefore && menuNodes.length > 0) {
        menuNodes.push(el("div", { className: "action-menu-divider", role: "separator" }));
      }
      const isActive = (item.id === "sort-none" && !state.sort) || (state.sort?.key && item.id === `sort-${state.sort.key}`);
      menuNodes.push(
        el("button", {
          type: "button",
          role: "menuitemradio",
          "aria-checked": String(Boolean(isActive)),
          className: `action-menu-item ${isActive ? "action-menu-item--active" : ""}`,
          onClick: (e) => {
            e.stopPropagation();
            closeMenu();
            item.onSelect();
          },
        }, [
          el("span", { className: "action-menu-item-icon" }, [
            item.icon ? createIcon(item.icon, { size: 14 }) : null,
          ]),
          el("span", { className: "action-menu-item-label", text: item.label }),
        ])
      );
    }

    const popover = el("div", {
      className: "action-menu-popover sort-menu-popover",
      role: "menu",
      "aria-label": "اختر عمود الترتيب",
      onClick: (e) => e.stopPropagation(),
    }, menuNodes);

    function position() {
      const margin = 12;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = anchor.getBoundingClientRect();

      // Measure natural size before clamping so we can show the full menu whenever it fits the viewport
      popover.style.maxHeight = "";
      popover.style.maxWidth = `${Math.max(180, vw - margin * 2)}px`;
      popover.style.minWidth = `${Math.round(Math.min(Math.max(196, rect.width), Math.max(180, vw - margin * 2)))}px`;

      const menuRect = popover.getBoundingClientRect();
      const menuW = menuRect.width || 200;
      const naturalH = popover.scrollHeight || menuRect.height || 200;
      const maxViewportH = Math.max(160, vh - margin * 2);
      const renderedH = Math.min(naturalH, maxViewportH);

      let left = rect.right - menuW;
      if (left < margin) left = rect.left;
      left = Math.max(margin, Math.min(left, vw - menuW - margin));

      let top = rect.bottom + 6;
      if (top + renderedH > vh - margin) {
        if (rect.top - renderedH - 6 >= margin) {
          top = rect.top - renderedH - 6;
        } else {
          // Shift cleanly into viewport so the entire menu stays visible instead of clipping
          top = Math.max(margin, vh - margin - renderedH);
        }
      }

      popover.style.maxHeight = `${maxViewportH}px`;
      popover.style.left = `${Math.round(left)}px`;
      popover.style.top = `${Math.round(top)}px`;
    }

    function onKey(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeMenu();
        anchor.focus?.({ preventScroll: true });
      }
    }

    function onScroll(e) {
      if (e.target === popover || popover.contains(e.target)) return;
      closeMenu();
    }

    // حالة الفتح تُعلن على الزر الفعلي الذي فُتحت منه القائمة (قد يكون الزر
    // الاحتياطي للتصفية/الأعمدة عند إخفاء زر الفرز)، حتى يقرأها قارئ الشاشة.
    const expandedAnchors = [sortTriggerBtn, anchor].filter(
      (node, idx, arr) => node && node.tagName === "BUTTON" && arr.indexOf(node) === idx
    );

    function closeMenu() {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", onScroll, true);
      popover.remove();
      backdrop.remove();
      expandedAnchors.forEach((node) => node.setAttribute("aria-expanded", "false"));
    }

    expandedAnchors.forEach((node) => node.setAttribute("aria-expanded", "true"));
    document.body.appendChild(backdrop);
    document.body.appendChild(popover);
    position();
    popover.querySelector(".action-menu-item--active")?.scrollIntoView({ block: "nearest" });
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", onScroll, true);
  }

  /* ------------------------------------------------------------------------ */
  /* Column Visibility Chooser                                                */
  /* ------------------------------------------------------------------------ */

  function openColumnsPopover() {
    if (!columnsBtnEl) return;
    if (activeColumnsPopoverCleanup) {
      closeColumnsPopover();
      return;
    }
    closeActiveActionMenu();
    closeQuickFilterPopovers();
    closeFilterPopover();

    const toggleableColumns = columns.filter((c) => !c.hideInTable);
    if (toggleableColumns.length === 0) return;

    const backdrop = el("div", {
      className: "popover-transparent-backdrop",
      onClick: (e) => {
        e.stopPropagation();
        cleanup();
      },
    });

    const optionNodes = toggleableColumns.map((col) => {
      const checkbox = el("input", {
        type: "checkbox",
        className: "table-checkbox",
        checked: !state.hiddenColumns.has(col.key),
        "aria-label": col.label,
      });
      checkbox.addEventListener("change", () => {
        if (!checkbox.checked && visibleTableColumns().length <= 1) {
          checkbox.checked = true;
          return;
        }
        if (checkbox.checked) {
          state.hiddenColumns.delete(col.key);
        } else {
          state.hiddenColumns.add(col.key);
        }
        writeStoredHiddenColumns(id, state.hiddenColumns);
        renderDataViews();
      });
      return el("label", { className: "action-menu-item columns-popover-item" }, [
        checkbox,
        el("span", { text: col.label }),
      ]);
    });

    const popover = el("div", {
      className: "action-menu-popover columns-popover",
      role: "dialog",
      "aria-label": "إظهار أو إخفاء الأعمدة",
      onClick: (e) => e.stopPropagation(),
    }, optionNodes);
    popover.style.maxHeight = "calc(100vh - 24px)";
    popover.style.maxWidth = "calc(100vw - 24px)";
    popover.style.overflowY = "auto";

    function position() {
      const rect = columnsBtnEl.getBoundingClientRect();
      popover.style.maxHeight = "";
      const menuRect = popover.getBoundingClientRect();
      const menuW = Math.max(rect.width, menuRect.width || 190);
      const menuH = menuRect.height || 200;
      let left = rect.right - menuW;
      if (left < 10) left = rect.left;
      if (left + menuW > window.innerWidth - 12) {
        left = rect.right - menuW;
      }
      left = Math.max(12, Math.min(left, window.innerWidth - menuW - 12));
      const spaceBelow = window.innerHeight - (rect.bottom + 6) - 12;
      const spaceAbove = rect.top - 6 - 12;
      let top;
      if (menuH <= spaceBelow) {
        top = rect.bottom + 6;
        popover.style.maxHeight = `${Math.max(0, spaceBelow)}px`;
      } else if (menuH <= spaceAbove) {
        top = rect.top - menuH - 6;
        popover.style.maxHeight = `${Math.max(0, spaceAbove)}px`;
      } else if (spaceBelow >= spaceAbove) {
        top = rect.bottom + 6;
        popover.style.maxHeight = `${Math.max(0, spaceBelow)}px`;
      } else {
        popover.style.maxHeight = `${Math.max(0, spaceAbove)}px`;
        top = rect.top - Math.min(menuH, Math.max(0, spaceAbove)) - 6;
      }
      top = Math.max(12, Math.min(top, Math.max(12, window.innerHeight - 12)));
      popover.style.left = `${Math.round(left)}px`;
      popover.style.top = `${Math.round(top)}px`;
      popover.style.minWidth = `${Math.round(Math.min(Math.max(180, rect.width), Math.max(0, window.innerWidth - 24)))}px`;
    }

    function onKey(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        cleanup({ restoreFocus: true });
        return;
      }
      if (e.key === "Tab") {
        const checkboxes = [...popover.querySelectorAll("input[type='checkbox']")];
        if (checkboxes.length === 0) return;
        const firstCheckbox = checkboxes[0];
        const lastCheckbox = checkboxes[checkboxes.length - 1];
        if (!e.shiftKey && document.activeElement === lastCheckbox) {
          e.preventDefault();
          firstCheckbox.focus({ preventScroll: true });
          firstCheckbox.scrollIntoView({ block: "nearest" });
        } else if (e.shiftKey && document.activeElement === firstCheckbox) {
          e.preventDefault();
          lastCheckbox.focus({ preventScroll: true });
          lastCheckbox.scrollIntoView({ block: "nearest" });
        }
      }
    }

    function onScroll(e) {
      if (e.target === popover || popover.contains(e.target)) return;
      cleanup();
    }

    function cleanup({ restoreFocus = false } = {}) {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", onScroll, true);
      popover.remove();
      backdrop.remove();
      if (activeColumnsPopoverCleanup === cleanup) {
        activeColumnsPopoverCleanup = null;
      }
      columnsBtnEl.setAttribute("aria-expanded", "false");
      if (restoreFocus) {
        columnsBtnEl.focus({ preventScroll: true });
      }
    }

    activeColumnsPopoverCleanup = cleanup;
    columnsBtnEl.setAttribute("aria-expanded", "true");
    document.body.appendChild(backdrop);
    document.body.appendChild(popover);
    position();
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", onScroll, true);
    popover.querySelector("input[type='checkbox']")?.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------------ */
  /* Bulk Actions: Smart Matching-Fields Edit & Bulk Delete                   */
  /* ------------------------------------------------------------------------ */

  function openBulkEditModal() {
    if (!bulkEdit || !Array.isArray(bulkEdit.fields)) return;
    const selectedRows = getSelectedRows();
    if (selectedRows.length === 0) return;

    if (typeof bulkEdit.canEdit === "function") {
      const guardMsg = bulkEdit.canEdit(selectedRows);
      if (guardMsg) {
        showToast(guardMsg, "warning", 4000);
        return;
      }
    }

    const evaluatedFields = getBulkMatchingFields(selectedRows, bulkEdit.fields);
    const editableFields = evaluatedFields.filter((f) => f.editable);

    let submitting = false;
    const errorBanner = el("div", { className: "form-error", hidden: true });
    const draftValues = {};
    const fieldInputs = [];
    const editableSelectRefs = new Map();

    const refreshDynamicBulkSelects = () => {
      for (const [fKey, { field, select }] of editableSelectRefs.entries()) {
        if (typeof field.getOptions !== "function") continue;
        const opts = field.getOptions(selectedRows, draftValues) || [];
        const curVal = String(draftValues[fKey] ?? "");
        select.replaceChildren(
          el("option", { value: "", text: field.placeholder || `اختر ${field.label}...` }),
          ...opts.map((opt) =>
            el("option", {
              value: String(opt.value),
              text: opt.label,
              selected: String(opt.value) === curVal,
            })
          )
        );
        if (curVal && opts.some((o) => String(o.value) === curVal)) {
          select.value = curVal;
        } else {
          select.value = "";
          draftValues[fKey] = "";
        }
      }
    };

    for (const field of evaluatedFields) {
      if (!field.editable) {
        fieldInputs.push(
          el("div", { className: "form-field form-field--full bulk-field-locked" }, [
            el("div", { className: "bulk-field-head" }, [
              el("span", { className: "form-label", text: field.label }),
              el("span", { className: "badge badge-inactive", text: field.reason }),
            ]),
            el("input", {
              className: "input",
              type: "text",
              disabled: true,
              value: "— غير قابل للتعديل لعدم تطابق القيم —",
            }),
          ])
        );
        continue;
      }

      draftValues[field.key] = field.sharedValue;
      let inputEl;

      if (field.type === "boolean") {
        const sw = createSwitchControl({
          checked: Boolean(field.sharedValue),
          label: field.label || "حالة التفعيل",
          activeBadge: "نشطة",
          inactiveBadge: "معطلة",
          activeDescription: field.checkboxLabel || "نشط ومتاح للاستخدام",
          inactiveDescription: "معطل وموقوف مؤقتاً عن الاستخدام الجديد",
          onChange: (checked) => {
            draftValues[field.key] = checked;
          },
        });
        inputEl = sw.element;
      } else if (field.type === "multi-enum") {
        const resolvedOpts = typeof field.getOptions === "function"
          ? (field.getOptions(selectedRows, draftValues) || [])
          : (field.options || []);
        const multi = createMultiSelect({
          options: resolvedOpts,
          values: Array.isArray(field.sharedValue) ? field.sharedValue : [],
          placeholder: field.placeholder || `اختر ${field.label}...`,
          searchPlaceholder: `ابحث في ${field.label}...`,
          allSelectedLabel: field.allSelectedLabel || "",
          ariaLabel: field.label,
          onChange: (values) => {
            draftValues[field.key] = values;
            if (typeof bulkEdit.onFieldChange === "function") {
              bulkEdit.onFieldChange(draftValues, field.key, selectedRows);
            }
            refreshDynamicBulkSelects();
          },
        });
        inputEl = multi.element;
      } else if (field.type === "enum" && (Array.isArray(field.options) || typeof field.getOptions === "function")) {
        const resolvedOpts = typeof field.getOptions === "function"
          ? (field.getOptions(selectedRows, draftValues) || [])
          : field.options;
        const sel = el("select", { className: "select" }, [
          typeof field.getOptions === "function"
            ? el("option", { value: "", text: field.placeholder || `اختر ${field.label}...` })
            : null,
          ...resolvedOpts.map((opt) =>
            el("option", {
              value: String(opt.value),
              text: opt.label,
              selected: String(opt.value) === String(field.sharedValue),
            })
          ),
        ]);
        editableSelectRefs.set(field.key, { field, select: sel });
        sel.addEventListener("change", () => {
          const currentOpts = typeof field.getOptions === "function"
            ? (field.getOptions(selectedRows, draftValues) || [])
            : field.options;
          const matched = currentOpts.find((o) => String(o.value) === sel.value);
          draftValues[field.key] = matched ? matched.value : sel.value;
          if (typeof bulkEdit.onFieldChange === "function") {
            bulkEdit.onFieldChange(draftValues, field.key, selectedRows);
          }
          refreshDynamicBulkSelects();
        });
        inputEl = sel;
      } else if (field.multiline) {
        const ta = el("textarea", {
          className: "textarea",
          rows: 3,
          maxLength: field.maxLength || 500,
          placeholder: field.placeholder || "",
        });
        ta.value = String(field.sharedValue ?? "");
        ta.addEventListener("input", () => {
          draftValues[field.key] = ta.value;
        });
        inputEl = ta;
      } else if (field.type === "date") {
        const dateCtrl = createDateInput({
          value: String(field.sharedValue ?? ""),
          ariaLabel: field.label,
          onInput: (val) => {
            draftValues[field.key] = parseDateToIso(val) || val;
          },
          onChange: (iso) => {
            draftValues[field.key] = iso;
          },
        });
        inputEl = dateCtrl.element;
      } else {
        const inp = el("input", {
          className: "input",
          type: field.type === "number" ? "number" : "text",
          step: field.type === "number" ? "any" : undefined,
          maxLength: field.maxLength || 120,
          placeholder: field.placeholder || "",
          value: String(field.sharedValue ?? ""),
        });
        inp.addEventListener("input", () => {
          draftValues[field.key] = field.type === "number" ? Number(inp.value) : inp.value;
        });
        inputEl = inp;
      }

      fieldInputs.push(
        el("div", { className: "form-field form-field--full bulk-field-editable" }, [
          el("div", { className: "bulk-field-head" }, [
            el("label", { className: "form-label", text: field.label }),
            el("span", { className: "badge badge-active", text: "قيمة متطابقة — قابل للتعديل" }),
          ]),
          inputEl,
        ])
      );
    }

    // Sync dependent account dropdowns with the initial shared values.
    refreshDynamicBulkSelects();

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      disabled: editableFields.length === 0,
      text: editableFields.length > 0 ? `تطبيق على ${formatNumber(selectedRows.length, 0)} عنصر` : "لا توجد حقول متطابقة",
    });

    const infoBanner = el("div", {
      className: `bulk-info-banner ${editableFields.length === 0 ? "bulk-info-banner--warn" : ""}`,
      text: editableFields.length > 0
        ? `تم تحديد ${formatNumber(selectedRows.length, 0)} عنصر. يُسمح فقط بتعديل الحقول المتطابقة القيم بين جميع العناصر المحددة.`
        : "لا توجد حقول ذات قيم متطابقة بين العناصر المحددة. التعديل الجماعي متاح فقط عندما تتطابق قيمة الحقل في جميع العناصر المحددة.",
    });

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting || editableFields.length === 0) return;

        const patch = {};
        for (const f of editableFields) {
          patch[f.key] = draftValues[f.key];
        }

        if (typeof bulkEdit.validate === "function") {
          const errMsg = bulkEdit.validate(patch, selectedRows);
          if (errMsg) {
            errorBanner.textContent = errMsg;
            errorBanner.hidden = false;
            return;
          }
        }

        errorBanner.hidden = true;
        submitting = true;
        saveBtn.disabled = true;
        saveBtn.textContent = "جاري التطبيق...";

        try {
          await bulkEdit.onSave({ selectedRows, patch });
          close();
          state.selectedIds.clear();
          syncToolbarControls();
        } catch (err) {
          errorBanner.textContent = err.message || "تعذر تطبيق التعديل الجماعي.";
          errorBanner.hidden = false;
          submitting = false;
          saveBtn.disabled = false;
          saveBtn.textContent = `تطبيق على ${formatNumber(selectedRows.length, 0)} عنصر`;
        }
      },
    }, [
      el("div", { className: "form-field form-field--full" }, [infoBanner]),
      el("div", { className: "form-field form-field--full" }, [errorBanner]),
      ...fieldInputs,
    ]);

    applyFieldLabels(form, { prefix: "dt-field", fieldSelector: ".form-field, .qe-inline-field" });

    saveBtn.addEventListener("click", () => form.requestSubmit());

    const close = openModal({
      title: `تعديل جماعي (${formatNumber(selectedRows.length, 0)} عنصر)`,
      body: [form],
      footerEnd: [saveBtn],
    });
  }

  async function handleBulkDeleteClick() {
    if (typeof onBulkDelete !== "function") return;
    const selectedRows = getSelectedRows();
    if (selectedRows.length === 0) return;

    if (typeof canBulkDelete === "function") {
      const guardMsg = canBulkDelete(selectedRows);
      if (guardMsg) {
        showToast(guardMsg, "warning", 4000);
        return;
      }
    }

    const confirmed = await confirmDialog({
      title: "تأكيد الحذف الجماعي",
      message: `هل أنت متأكد من حذف ${formatNumber(selectedRows.length, 0)} عنصر محدد نهائياً؟ لا يمكن التراجع عن هذا الإجراء.`,
      confirmText: `نعم، احذف (${formatNumber(selectedRows.length, 0)})`,
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    await onBulkDelete(selectedRows);
    state.selectedIds.clear();
    syncToolbarControls();
  }

  /* ------------------------------------------------------------------------ */
  /* Row Details Modal (Click on Row or Card)                                 */
  /* ------------------------------------------------------------------------ */

  function syncInspectingRowHighlight(nextRowId) {
    state.inspectingRowId = nextRowId ?? null;
    if (!bodySlot) return;
    bodySlot.querySelectorAll(".data-row-inspecting").forEach((node) => {
      node.classList.remove("data-row-inspecting");
    });
    if (state.inspectingRowId !== null && state.inspectingRowId !== undefined && state.inspectingRowId !== "") {
      const target = bodySlot.querySelector(`[data-row-id="${CSS.escape(String(state.inspectingRowId))}"]`);
      target?.classList.add("data-row-inspecting");
    }
  }

  // عند تحديث الصفوف (بحث/فلتر/فرز/بيانات جديدة) حدّث عدّاد وأزرار نافذة
  // التفاصيل المفتوحة من الصفوف الحالية، وأغلقها إن اختفى صفها الحالي.
  function syncActiveDetailRowNav(processedItems) {
    if (!activeDetailClose) return;
    const navState = resolveDetailRowNavState(processedItems, activeDetailRowId, getRowId);
    if (!navState.exists) {
      if (activeDetailRowId === null || activeDetailRowId === undefined || activeDetailRowId === "") return;
      const closeActive = activeDetailClose;
      closeActive();
      return;
    }
    activeDetailClose.refreshRowNavState?.(navState);
  }

  function renderDetailFieldValue(val) {
    return val instanceof Node
      ? val
      : el("span", { text: val === undefined || val === null || val === "" ? "—" : String(val) });
  }

  function buildDetailSectionNode(sec, idx) {
    if (!sec) return null;
    const titleNode = sec.title
      ? el("div", { className: "detail-section-title" }, [
          el("span", { className: "form-section-num", text: String(idx + 1) }),
          el("span", { text: sec.title }),
        ])
      : null;

    let contentNode = null;
    if (sec.type === "route") {
      contentNode = el("div", { className: "detail-route-box" }, [
        el("div", { className: "detail-route-node" }, [
          el("span", { className: "detail-route-label", text: sec.fromLabel || "من حساب (المصدر)" }),
          el("strong", { className: "detail-route-name", text: sec.fromValue || "—" }),
        ]),
        el("div", { className: "detail-route-arrow", "aria-hidden": "true", text: "←" }),
        el("div", { className: "detail-route-node detail-route-node--end" }, [
          el("span", { className: "detail-route-label", text: sec.toLabel || "إلى حساب (الوجهة)" }),
          el("strong", { className: "detail-route-name", text: sec.toValue || "—" }),
        ]),
      ]);
    } else if (sec.type === "metrics") {
      contentNode = el("div", { className: "detail-kpi-strip" }, (sec.items || []).filter(Boolean).map((m) =>
        el("div", { className: `detail-kpi-cell${m.accent ? " detail-kpi-cell--accent" : ""}` }, [
          el("span", { className: "detail-kpi-label", text: m.label }),
          el("div", { className: "detail-kpi-val" }, [renderDetailFieldValue(m.value)]),
          m.sub ? el("span", { className: "detail-kpi-sub", text: m.sub }) : null,
        ])
      ));
    } else if (sec.type === "notes") {
      const isDanger = sec.tone === "danger";
      contentNode = el("div", {
        className: `detail-notes-block${isDanger ? " detail-notes-block--danger" : ""}`,
      }, [
        el("div", { className: "detail-notes-label" }, [
          createIcon(isDanger ? "alert" : "fileText", { size: 14 }),
          el("span", { text: sec.title || "الملاحظات" }),
        ]),
        el("div", { className: "detail-notes-body" }, [renderDetailFieldValue(sec.value)]),
      ]);
    } else if (sec.type === "audit") {
      contentNode = el("div", { className: "detail-audit-row" }, (sec.items || []).filter(Boolean).map((item) =>
        el("span", { className: "detail-audit-chip" }, [
          createIcon(item.icon || "clock", { size: 13 }),
          el("span", { className: "detail-audit-label", text: `${item.label}:` }),
          el("span", { className: "detail-audit-value" }, [renderDetailFieldValue(item.value)]),
        ])
      ));
    } else if (sec.type === "custom" && sec.node) {
      contentNode = sec.node;
    } else {
      contentNode = el("div", { className: "detail-grid" }, (sec.fields || []).filter(Boolean).map((field) =>
        el("div", { className: `detail-item ${field.fullWidth ? "detail-item--full" : ""}` }, [
          el("span", { className: "detail-item-label", text: field.label }),
          el("div", { className: "detail-item-value" }, [renderDetailFieldValue(field.value)]),
        ])
      ));
    }

    if (sec.type === "audit" || sec.type === "notes") return contentNode;
    return el("section", { className: "detail-section" }, [titleNode, contentNode]);
  }

  function partitionDetailActions(actions = []) {
    const valid = actions.filter(Boolean);
    const overflowExplicit = valid.filter((a) => Boolean(a.danger || a.overflow));
    const safeActions = valid.filter((a) => !a.danger && !a.overflow);

    // Prioritize key safe workflow actions in the footer (max 2)
    const priorityRank = (a) => {
      if (a.primary) return 0;
      if (a.id === "approve") return 1;
      if (a.id === "edit") return 2;
      if (a.id === "addSameInvoice") return 3;
      if (a.id === "inspectTx") return 4;
      if (a.id === "adjust") return 5;
      return 10;
    };
    const sortedSafe = [...safeActions].sort((a, b) => priorityRank(a) - priorityRank(b));
    const footerSafeActions = sortedSafe.slice(0, 2);
    const overflowSafeActions = sortedSafe.slice(2);

    const secondaryOverflow = [...overflowSafeActions, ...overflowExplicit.filter((a) => !a.danger)];
    const dangerOverflow = overflowExplicit.filter((a) => Boolean(a.danger));

    const overflowActions = [...secondaryOverflow];
    dangerOverflow.forEach((act, idx) => {
      overflowActions.push(
        idx === 0 && secondaryOverflow.length > 0
          ? { ...act, dividerBefore: true }
          : act
      );
    });

    return { footerSafeActions, overflowActions };
  }

  function openRowDetailsModal(row, { replace = false, restoreFocusEl = null } = {}) {
    closeActiveActionMenu();
    closeFilterPopover();

    if (typeof onRowClick === "function") {
      onRowClick(row);
      return;
    }

    const rowId = getRowId(row);
    syncInspectingRowHighlight(rowId);

    const originFocusEl =
      restoreFocusEl instanceof HTMLElement
        ? restoreFocusEl
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;

    const processedItems = getProcessed().items || [];
    const currentIndex = processedItems.findIndex((r) => getRowId(r) === rowId);
    const rowNavEnabled = getStoredRowNavigation();
    const rowNav =
      rowNavEnabled && currentIndex >= 0 && processedItems.length > 1
        ? {
            currentIndex,
            total: processedItems.length,
            canPrev: currentIndex > 0,
            canNext: currentIndex < processedItems.length - 1,
            getState: () => resolveDetailRowNavState(getProcessed().items || [], rowId, getRowId),
            onPrev: () => {
              // أعد حساب الصفوف من الحالة الحالية بدل لقطة فتح النافذة:
              // قد تكون تغيّرت البيانات/البحث/الترتيب أثناء التصفح.
              const items = getProcessed().items || [];
              const navState = resolveDetailRowNavState(items, rowId, getRowId);
              if (!navState.exists || navState.currentIndex <= 0) return;
              const prevRow = items[navState.currentIndex - 1];
              if (prevRow) {
                isSteppingRow = true;
                openRowDetailsModal(prevRow, { replace: true, restoreFocusEl: originFocusEl });
              }
            },
            onNext: () => {
              const items = getProcessed().items || [];
              const navState = resolveDetailRowNavState(items, rowId, getRowId);
              if (!navState.exists || navState.currentIndex >= items.length - 1) return;
              const nextRow = items[navState.currentIndex + 1];
              if (nextRow) {
                isSteppingRow = true;
                openRowDetailsModal(nextRow, { replace: true, restoreFocusEl: originFocusEl });
              }
            },
          }
        : null;

    let isSteppingRow = false;

    const inactive = typeof isRowInactive === "function" ? Boolean(isRowInactive(row)) : false;
    const primaryCol = allDataColumns().find((c) => c.primary) || allDataColumns()[0];
    const resolvedTitle = typeof detailTitle === "function"
      ? detailTitle(row)
      : primaryCol
        ? `تفاصيل: ${String(row?.[primaryCol.key] ?? "")}`
        : "تفاصيل السجل";

    const eyebrowNode = typeof detailMeta === "function" ? detailMeta(row) : null;
    const customBadges = typeof detailBadges === "function" ? detailBadges(row) : null;
    const statusBadge =
      detailShowStatusBadge && typeof isRowInactive === "function"
        ? el("span", {
            className: `badge ${inactive ? "badge-inactive" : "badge-active"}`,
            text: inactive ? "معطلة (غير نشطة)" : "نشطة ومتاحة",
          })
        : null;

    const badgesList = [
      ...(Array.isArray(customBadges) ? customBadges : customBadges ? [customBadges] : []),
      statusBadge,
    ].filter(Boolean);

    const heroData = typeof detailHero === "function" ? detailHero(row) : null;
    let summaryNode = null;
    if (heroData) {
      const heroToneClass = heroData.tone === "danger"
        ? " detail-hero--danger"
        : heroData.tone === "warning"
          ? " detail-hero--warning"
          : "";
      summaryNode = el("div", { className: `detail-hero${heroToneClass}` }, [
        el("div", { className: "detail-hero-main" }, [
          el("span", { className: "detail-hero-label", text: heroData.label || "" }),
          el("div", { className: "detail-hero-value" }, [renderDetailFieldValue(heroData.value)]),
          heroData.sub ? el("span", { className: "detail-hero-sub", text: heroData.sub }) : null,
        ]),
        heroData.asideValue !== undefined && heroData.asideValue !== null && heroData.asideValue !== ""
          ? el("div", { className: "detail-hero-aside" }, [
              el("span", { className: "detail-hero-label", text: heroData.asideLabel || "" }),
              el("div", { className: "detail-hero-aside-val" }, [renderDetailFieldValue(heroData.asideValue)]),
              heroData.asideSub ? el("span", { className: "detail-hero-sub", text: heroData.asideSub }) : null,
            ])
          : null,
      ]);
    }

    const customSections = typeof detailSections === "function" ? (detailSections(row) || []).filter(Boolean) : null;
    let bodyNodes = [];

    if (customSections && customSections.length > 0) {
      let numberedIdx = 0;
      bodyNodes = [
        el(
          "div",
          { className: "detail-stack" },
          customSections.map((sec) => {
            const node = buildDetailSectionNode(
              sec,
              sec.type === "audit" || sec.type === "notes" ? numberedIdx : numberedIdx++
            );
            return node;
          }).filter(Boolean)
        ),
      ];
    } else {
      const fieldsToRender = typeof detailFields === "function"
        ? detailFields(row)
        : columns
            .filter((c) => c.detailVisible !== false)
            .map((c) => ({
              label: c.label,
              fullWidth: c.detailFullWidth,
              value: typeof c.renderDetail === "function"
                ? c.renderDetail(row)
                : typeof c.renderCell === "function"
                  ? c.renderCell(row)
                  : c.type === "boolean"
                    ? (row?.[c.key] ? "نشطة" : "معطلة")
                    : String(row?.[c.key] ?? "—"),
            }));

      const isAuditField = (f) =>
        /تاريخ الإضافة|تاريخ التسجيل|آخر تحديث|تاريخ الإنشاء|تاريخ التعديل|تاريخ التحديث/.test(String(f?.label || ""));
      const regularFields = [];
      const noteFields = [];
      const auditFields = [];
      for (const f of (fieldsToRender || []).filter(Boolean)) {
        if (isAuditField(f)) auditFields.push(f);
        else if (isDetailNoteField(f)) noteFields.push(f);
        else regularFields.push(f);
      }

      // Extract plain text even when wrapped in <strong>/<span> so we never repeat the modal title as row 1
      const getFieldPlainText = (val) => {
        if (val instanceof Node) return String(val.textContent || "").trim();
        return String(val ?? "").trim();
      };
      const normalizedTitle = String(resolvedTitle || "").trim();
      const specFields =
        regularFields.length > 1 && getFieldPlainText(regularFields[0]?.value) === normalizedTitle
          ? regularFields.slice(1)
          : regularFields;

      const detailSpecCard = specFields.length > 0
        ? el("div", { className: "detail-spec-list" }, specFields.map((field) =>
            el("div", { className: `detail-spec-row${field.fullWidth ? " detail-spec-row--full" : ""}` }, [
              el("span", { className: "detail-spec-label", text: field.label }),
              el("div", { className: "detail-spec-value" }, [renderDetailFieldValue(field.value)]),
            ])
          ))
        : null;

      const notesNodes = noteFields.map((nf) => {
        const isCancel = /إلغاء/.test(String(nf.label || ""));
        return el("div", { className: `detail-notes-block${isCancel ? " detail-notes-block--danger" : ""}` }, [
          el("div", { className: "detail-notes-label" }, [
            createIcon(isCancel ? "alert" : "fileText", { size: 14 }),
            el("span", { text: nf.label }),
          ]),
          el("div", { className: "detail-notes-body" }, [renderDetailFieldValue(nf.value)]),
        ]);
      });

      const auditNode = auditFields.length > 0
        ? el("div", { className: "detail-audit-row" }, auditFields.map((af) =>
            el("span", { className: "detail-audit-chip" }, [
              createIcon("clock", { size: 13 }),
              el("span", { className: "detail-audit-label", text: `${af.label}:` }),
              el("span", { className: "detail-audit-value" }, [renderDetailFieldValue(af.value)]),
            ])
          ))
        : null;

      bodyNodes = [
        el("div", { className: "detail-stack detail-stack--minimal" }, [detailSpecCard, ...notesNodes, auditNode].filter(Boolean)),
      ];
    }

    const actions = typeof getRowActions === "function" ? getRowActions(row) : [];
    const { footerSafeActions, overflowActions } = partitionDetailActions(actions);

    const footerEnd = footerSafeActions.map((action, idx) =>
      el("button", {
        type: "button",
        className: idx === 0 ? "btn btn-primary" : "btn btn-secondary",
        disabled: Boolean(action.disabled),
        onClick: () => {
          close();
          if (typeof action.onSelect === "function") {
            action.onSelect();
          }
        },
      }, [
        action.icon ? createIcon(action.icon, { size: 15 }) : null,
        el("span", { text: action.label }),
      ])
    );

    const resolvedTone = typeof detailAccentTone === "function"
      ? detailAccentTone(row)
      : inactive
        ? "danger"
        : "default";

    const close = openModal({
      title: resolvedTitle,
      replace,
      variant: "details",
      eyebrow: eyebrowNode,
      badges: badgesList.length > 0 ? badgesList : null,
      accentTone: resolvedTone,
      rowNav,
      initialRestoreFocus: originFocusEl,
      summary: summaryNode,
      overflowActions,
      overflowActionHandler: (action) => {
        close();
        if (typeof action.onSelect === "function") {
          action.onSelect();
        }
      },
      body: bodyNodes,
      footerEnd: footerEnd.length > 0 ? footerEnd : null,
      onClose: () => {
        if (activeDetailClose === close) {
          activeDetailClose = null;
          activeDetailRowId = null;
        }
        if (!isSteppingRow) {
          syncInspectingRowHighlight(null);
        }
      },
    });
    activeDetailClose = close;
    activeDetailRowId = rowId;
  }

  function isInteractiveTarget(target) {
    return Boolean(target?.closest?.(".row-menu-trigger, .td-select, .card-select-wrap, button, a, input, select, textarea, label"));
  }

  /* ------------------------------------------------------------------------ */
  /* Dynamic Excel Export / Import                                            */
  /* ------------------------------------------------------------------------ */

  function getExcelExportColumns() {
    if (Array.isArray(excel?.columns) && excel.columns.length > 0) {
      return excel.columns;
    }
    return columns.filter((c) => c.exportable !== false);
  }

  async function handleExportXlsx() {
    const processed = getProcessed();
    const exportRows = state.selectedIds.size > 0 ? getSelectedRows() : processed.items;
    if (exportRows.length === 0) {
      showToast("لا توجد بيانات متاحة للتصدير.", "warning");
      return;
    }
    try {
      const exportCols = getExcelExportColumns();
      const bytes = await buildXlsxBytes({
        sheetName: excel?.sheetName || title || "البيانات",
        columns: exportCols,
        rows: exportRows,
        rtl: true,
      });
      const dateStr = new Date().toISOString().slice(0, 10);
      triggerFileDownload(
        bytes,
        `${excel?.filePrefix || id}-${dateStr}.xlsx`,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      showToast(`تم تصدير ${formatNumber(exportRows.length, 0)} سجل إلى ملف Excel بنجاح.`, "success", 3000);
    } catch (err) {
      showToast(err.message || "تعذر تصدير ملف Excel.", "error");
    }
  }

  function handleExportCsv() {
    const processed = getProcessed();
    const exportRows = state.selectedIds.size > 0 ? getSelectedRows() : processed.items;
    if (exportRows.length === 0) {
      showToast("لا توجد بيانات متاحة للتصدير.", "warning");
      return;
    }
    const exportCols = getExcelExportColumns();
    const csv = buildCsvText({ columns: exportCols, rows: exportRows });
    const dateStr = new Date().toISOString().slice(0, 10);
    triggerFileDownload(
      csv,
      `${excel?.filePrefix || id}-${dateStr}.csv`,
      "text/csv;charset=utf-8"
    );
    showToast(`تم تصدير ${formatNumber(exportRows.length, 0)} سجل إلى ملف CSV بنجاح.`, "success", 3000);
  }

  async function handleDownloadTemplate() {
    try {
      const exportCols = getExcelExportColumns();
      const bytes = await buildXlsxBytes({
        sheetName: "النموذج",
        columns: exportCols,
        rows: excel?.templateRows || [],
        rtl: true,
      });
      triggerFileDownload(
        bytes,
        `${excel?.filePrefix || id}-template.xlsx`,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      showToast("تم تحميل نموذج Excel بنجاح.", "success", 2500);
    } catch (err) {
      showToast(err.message || "تعذر إنشاء ملف النموذج.", "error");
    }
  }

  function handleOpenImport() {
    if (!excel) return;
    openExcelImportModal({
      title: excel.importTitle || `استيراد ${title || "البيانات"} من Excel`,
      filePrefix: excel.filePrefix || id,
      schemaColumns: getExcelExportColumns(),
      getSchemaColumns: () => getExcelExportColumns(),
      existingRows: state.rows,
      getExistingRows: () => state.rows,
      templateRows: excel.templateRows || [],
      findExisting: excel.findExisting,
      validateRecord: excel.validateRecord,
      onCreateRow: excel.onCreateRow,
      onUpdateRow: excel.onUpdateRow,
      onComplete: excel.onImportComplete,
      missingEntities: excel.missingEntities || null,
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Column Filter Popover                                                    */
  /* ------------------------------------------------------------------------ */

  function openColumnFilterPopover(anchorEl, initialColKey = null) {
    closeActiveActionMenu();
    closeQuickFilterPopovers();
    closeColumnsPopover();
    closeFilterPopover();

    const targetCols = initialColKey
      ? columns.filter((c) => c.key === initialColKey && c.filterable !== false)
      : filterableColumns;

    if (targetCols.length === 0) return;

    let selectedKey = initialColKey || targetCols[0].key;
    const isSingleColumn = Boolean(initialColKey);

    const backdrop = el("div", {
      className: "col-filter-backdrop",
      onClick: (e) => {
        e.stopPropagation();
        cleanup({ restoreFocus: false });
      },
    });

    const popover = el("div", {
      className: "col-filter-popover",
      role: "dialog",
      "aria-label": "خيارات الترتيب والتصفية",
      onClick: (e) => e.stopPropagation(),
    });

    function positionPopover() {
      if (!anchorEl) return;
      if (window.innerWidth <= 640) {
        popover.style.left = "";
        popover.style.top = "";
        return;
      }
      const rect = anchorEl.getBoundingClientRect();
      const popRect = popover.getBoundingClientRect();
      const popW = popRect.width || 310;
      const popH = popRect.height || 260;

      let left = rect.left;
      if (left + popW > window.innerWidth - 12) {
        left = rect.right - popW;
      }
      left = Math.max(12, Math.min(left, window.innerWidth - popW - 12));

      let top = rect.bottom + 6;
      if (top + popH > window.innerHeight - 12 && rect.top - popH - 6 >= 12) {
        top = rect.top - popH - 6;
      } else {
        top = Math.max(12, Math.min(top, window.innerHeight - popH - 12));
      }

      popover.style.left = `${Math.round(left)}px`;
      popover.style.top = `${Math.round(top)}px`;
    }

    function cleanup({ restoreFocus = false } = {}) {
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", positionPopover);
      popover.remove();
      backdrop.remove();
      if (activeFilterPopoverCleanup === cleanup) {
        activeFilterPopoverCleanup = null;
      }
      if (restoreFocus) {
        anchorEl?.focus({ preventScroll: true });
      }
    }

    function onKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        cleanup({ restoreFocus: true });
      }
    }

    function renderPopoverContent() {
      clearChildren(popover);
      const col = columns.find((c) => c.key === selectedKey) || targetCols[0];
      const colType = col.type || "text";
      const existing = state.filters[col.key] || null;
      const operators = getFilterOperatorsForType(colType);

      let draftOperator = existing?.operator || getDefaultOperator(colType);
      let draftValue = existing?.value ?? "";
      let draftValueTo = existing?.valueTo ?? "";
      let draftValues = Array.isArray(existing?.values) ? [...existing.values] : [];

      const header = el("div", { className: "col-filter-header" }, [
        el("span", {
          className: "col-filter-title",
          text: isSingleColumn ? `تصفية: ${col.label}` : "تصفية الأعمدة",
        }),
        el("button", {
          type: "button",
          className: "btn btn-ghost btn-icon",
          "aria-label": "إغلاق نافذة التصفية",
          onClick: () => cleanup({ restoreFocus: true }),
        }, [createIcon("close", { size: 15 })]),
      ]);

      const body = el("div", { className: "col-filter-body" });

      if (!isSingleColumn) {
        const colSelect = el("select", { className: "select" },
          filterableColumns.map((c) =>
            el("option", {
              value: c.key,
              text: c.label,
              selected: c.key === col.key,
            })
          )
        );
        colSelect.addEventListener("change", () => {
          selectedKey = colSelect.value;
          renderPopoverContent();
          positionPopover();
        });
        body.appendChild(
          el("div", { className: "col-filter-field" }, [
            el("label", { className: "col-filter-label", text: "العمود" }),
            colSelect,
          ])
        );
      }

      const controlsSlot = el("div", { className: "col-filter-controls" });

      function applyDraft() {
        if (colType === "boolean" || colType === "enum") {
          setColumnFilter(col.key, draftValues.length > 0 ? { operator: "in", values: draftValues } : null);
        } else {
          setColumnFilter(col.key, {
            operator: draftOperator,
            value: draftValue,
            valueTo: draftValueTo,
          });
        }
        cleanup({ restoreFocus: false });
      }

      function renderFilterInputs() {
        clearChildren(controlsSlot);

        if (colType === "boolean" || colType === "enum") {
          const distinct = getDistinctColumnValues(state.rows, col);
          controlsSlot.appendChild(el("div", { className: "col-filter-label", text: "اختر القيم المطلوبة" }));
          const list = el("div", { className: "col-filter-checklist" });

          const showOptionSearch = distinct.length > 6;
          let searchQuery = "";

          const renderChecklist = () => {
            clearChildren(list);
            const normalizedQ = normalizeSearchText(searchQuery);
            const visibleOptions = normalizedQ
              ? distinct.filter((opt) =>
                  normalizeSearchText(`${opt.label} ${opt.value}`).includes(normalizedQ)
                )
              : distinct;

            for (const opt of visibleOptions) {
              const isChecked = draftValues.some((v) => String(v) === String(opt.value));
              const checkbox = el("input", {
                type: "checkbox",
                checked: isChecked,
              });
              checkbox.addEventListener("change", () => {
                if (checkbox.checked) {
                  if (!draftValues.some((v) => String(v) === String(opt.value))) {
                    draftValues.push(opt.value);
                  }
                } else {
                  draftValues = draftValues.filter((v) => String(v) !== String(opt.value));
                }
              });
              list.appendChild(
                el("label", { className: "col-filter-check-item" }, [
                  checkbox,
                  el("span", { text: opt.label }),
                ])
              );
            }

            if (distinct.length === 0) {
              list.appendChild(el("div", { className: "col-filter-empty", text: "لا توجد قيم متاحة" }));
            } else if (visibleOptions.length === 0) {
              list.appendChild(el("div", { className: "col-filter-empty", text: "لا توجد نتائج مطابقة للبحث" }));
            }
          };

          if (showOptionSearch) {
            const optSearchInput = el("input", {
              type: "text",
              className: "col-filter-search-input",
              placeholder: `ابحث في ${col.label}...`,
              autocomplete: "off",
              "aria-label": `بحث في خيارات ${col.label}`,
            });
            optSearchInput.addEventListener("input", () => {
              searchQuery = optSearchInput.value;
              renderChecklist();
            });
            optSearchInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyDraft();
              }
            });
            controlsSlot.appendChild(
              el("div", { className: "col-filter-search-wrap" }, [
                el("span", { className: "col-filter-search-icon" }, [createIcon("search", { size: 14 })]),
                optSearchInput,
              ])
            );
          }

          renderChecklist();
          controlsSlot.appendChild(list);
          return;
        }

        const opSelect = el("select", { className: "select" },
          operators.map((op) =>
            el("option", {
              value: op.id,
              text: op.label,
              selected: op.id === draftOperator,
            })
          )
        );
        opSelect.addEventListener("change", () => {
          draftOperator = opSelect.value;
          renderFilterInputs();
          positionPopover();
        });

        controlsSlot.appendChild(
          el("div", { className: "col-filter-field" }, [
            el("label", { className: "col-filter-label", text: "شرط التصفية" }),
            opSelect,
          ])
        );

        const opMeta = operators.find((o) => o.id === draftOperator) || operators[0];
        if (opMeta?.needsValue) {
          let valEl;
          if (colType === "date") {
            const dateCtrl = createDateInput({
              value: draftValue,
              placeholder: opMeta.needsRange ? "من (DD/MM/YYYY)" : "DD/MM/YYYY",
              ariaLabel: opMeta.needsRange ? "من القيمة" : "القيمة",
              onInput: (v) => {
                draftValue = parseDateToIso(v) || v;
              },
              onChange: (iso) => {
                draftValue = iso;
              },
              onKeydown: (e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyDraft();
                }
              },
            });
            valEl = dateCtrl.element;
          } else {
            const inputType = colType === "number" ? "number" : "text";
            const valInput = el("input", {
              className: "input",
              type: inputType,
              step: colType === "number" ? "any" : undefined,
              placeholder: opMeta.needsRange ? "من..." : "أدخل القيمة...",
              value: draftValue,
            });
            valInput.addEventListener("input", () => {
              draftValue = valInput.value;
            });
            valInput.addEventListener("keydown", (e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyDraft();
              }
            });
            valEl = valInput;
          }

          controlsSlot.appendChild(
            el("div", { className: "col-filter-field" }, [
              el("label", { className: "col-filter-label", text: opMeta.needsRange ? "من القيمة" : "القيمة" }),
              valEl,
            ])
          );

          if (opMeta.needsRange) {
            let valToEl;
            if (colType === "date") {
              const dateToCtrl = createDateInput({
                value: draftValueTo,
                placeholder: "إلى (DD/MM/YYYY)",
                ariaLabel: "إلى القيمة",
                onInput: (v) => {
                  draftValueTo = parseDateToIso(v) || v;
                },
                onChange: (iso) => {
                  draftValueTo = iso;
                },
                onKeydown: (e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyDraft();
                  }
                },
              });
              valToEl = dateToCtrl.element;
            } else {
              const inputType = colType === "number" ? "number" : "text";
              const valToInput = el("input", {
                className: "input",
                type: inputType,
                step: colType === "number" ? "any" : undefined,
                placeholder: "إلى...",
                value: draftValueTo,
              });
              valToInput.addEventListener("input", () => {
                draftValueTo = valToInput.value;
              });
              valToInput.addEventListener("keydown", (e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyDraft();
                }
              });
              valToEl = valToInput;
            }

            controlsSlot.appendChild(
              el("div", { className: "col-filter-field" }, [
                el("label", { className: "col-filter-label", text: "إلى القيمة" }),
                valToEl,
              ])
            );
          }
        }
      }

      renderFilterInputs();
      body.appendChild(controlsSlot);

      const footer = el("div", { className: "col-filter-footer" }, [
        el("button", {
          type: "button",
          className: "btn btn-ghost btn-sm",
          text: "مسح الفلتر",
          onClick: () => {
            setColumnFilter(col.key, null);
            cleanup({ restoreFocus: false });
          },
        }),
        el("button", {
          type: "button",
          className: "btn btn-primary btn-sm",
          text: "تطبيق",
          onClick: applyDraft,
        }),
      ]);

      popover.appendChild(header);
      popover.appendChild(body);
      popover.appendChild(footer);
    }

    activeFilterPopoverCleanup = cleanup;
    renderPopoverContent();
    document.body.appendChild(backdrop);
    document.body.appendChild(popover);
    positionPopover();

    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", positionPopover);

    const firstInput = popover.querySelector("input:not([type='checkbox']), select");
    firstInput?.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------------ */
  /* High-Speed Inline Quick-Entry Bar & Multi-Row Grid                       */
  /* ------------------------------------------------------------------------ */

  let quickEntryInlineCleanup = null;

  function clearQuickEntryInlineCleanup() {
    if (typeof quickEntryInlineCleanup === "function") {
      try {
        quickEntryInlineCleanup();
      } catch {
        // ignore cleanup error
      }
      quickEntryInlineCleanup = null;
    }
  }

  function openBatchQuickEntryGrid() {
    if (!quickEntryEnabled) return;
    openQuickEntryGridModal({
      title: quickEntry.gridTitle || `إدخال سريع متعدد — ${title || "البيانات"}`,
      fields: quickEntryFields,
      existingRows: state.rows,
      validateRecord: quickEntry.validate || null,
      onFieldChange: quickEntry.onFieldChange || null,
      onCreateRow: quickEntry.onCreateRow,
      onBatchSave: quickEntry.onBatchSave || null,
      onComplete: quickEntry.onComplete || onRefresh || null,
      missingEntities: quickEntry.missingEntities || null,
      concurrency: quickEntry.concurrency || 6,
    });
  }

  function toggleQuickEntryBar(forceState = null) {
    if (!quickEntryEnabled) return;
    const next = typeof forceState === "boolean" ? forceState : !state.quickEntryOpen;
    state.quickEntryOpen = next;
    syncToolbarControls();
    renderQuickEntryBar({ focusFirst: next });
  }

  function renderQuickEntryBar({ focusFirst = false } = {}) {
    if (!quickEntrySlot) return;
    clearQuickEntryInlineCleanup();
    clearChildren(quickEntrySlot);

    if (!quickEntryEnabled || !state.quickEntryOpen) {
      quickEntrySlot.hidden = true;
      return;
    }

    quickEntrySlot.hidden = false;
    const draft = buildQuickEntryDefaults(quickEntryFields, state.quickEntryLastRecord, {
      carryOver: state.quickEntryCarryOver,
    });
    if (typeof quickEntry.onFieldChange === "function") {
      quickEntry.onFieldChange(draft, null);
    }
    const errorEl = el("div", { className: "qe-inline-error", hidden: true });
    const inputNodes = [];
    const fieldWrappers = [];
    const inlineActiveFields = [];
    const inlineControlCleanups = [];
    let submitting = false;

    quickEntryInlineCleanup = () => {
      while (inlineControlCleanups.length > 0) {
        try {
          inlineControlCleanups.pop()();
        } catch {
          // ignore
        }
      }
    };

    const counterBadge = el("span", {
      className: "qe-session-counter ltr-num",
      hidden: state.quickEntryAddedCount === 0,
      text: `+${formatNumber(state.quickEntryAddedCount, 0)}`,
    });
    setTooltip(counterBadge, "عدد السجلات المضافة في هذه الجلسة");

    const carryToggleBtn = el("button", {
      type: "button",
      className: `btn btn-sm ${state.quickEntryCarryOver ? "btn-primary" : "btn-secondary"} qe-carry-btn`,
      "aria-pressed": String(state.quickEntryCarryOver),
      onClick: () => {
        state.quickEntryCarryOver = !state.quickEntryCarryOver;
        carryToggleBtn.className = `btn btn-sm ${state.quickEntryCarryOver ? "btn-primary" : "btn-secondary"} qe-carry-btn`;
        carryToggleBtn.setAttribute("aria-pressed", String(state.quickEntryCarryOver));
      },
    }, [createIcon("copy", { size: 13 }), el("span", { text: "تكرار المشترك" })]);
    setTooltip(carryToggleBtn, "الاحتفاظ بالقيم غير الفريدة (مثل الملاحظات) للسطر التالي", "Alt+D");

    const gridBtn = el("button", {
      type: "button",
      className: "btn btn-secondary btn-sm",
      onClick: openBatchQuickEntryGrid,
    }, [createIcon("table", { size: 13 }), el("span", { text: "جدول متعدد / لصق Excel" })]);
    setTooltip(gridBtn, "فتح جدول الإدخال الجماعي ولصق مئات السطور من Excel", "Shift+Q");

    const closeBtn = el("button", {
      type: "button",
      className: "btn btn-ghost btn-icon btn-sm",
      "aria-label": "إغلاق شريط الإدخال السريع",
      onClick: () => toggleQuickEntryBar(false),
    }, [createIcon("close", { size: 15 })]);
    setTooltip(closeBtn, "إغلاق شريط الإدخال السريع", "Q");

    const submitBtn = el("button", {
      type: "button",
      className: "btn btn-primary btn-sm qe-inline-submit",
    }, [createIcon("plus", { size: 14 }), el("span", { text: "حفظ وإضافة آخر" })]);
    setTooltip(submitBtn, "حفظ السطر والبقاء هنا لإدخال التالي فوراً", "Enter");

    async function persistInlineRecord(initialRecord) {
      if (submitting) return;
      // One normalization path for both the default field bar and custom
      // inline editors: coerce known fields and default is_active.
      const record = { ...(initialRecord || {}) };
      for (const field of quickEntryFields) {
        if (field.key in record) {
          record[field.key] = coerceQuickEntryValue(field, record[field.key], record);
        }
      }
      if (quickEntrySupportsActiveField && !("is_active" in record)) record.is_active = true;
      if (typeof quickEntry.validate === "function") {
        const err = quickEntry.validate(record, state.rows, null);
        if (err) {
          errorEl.textContent = err;
          errorEl.hidden = false;
          return false;
        }
      }

      errorEl.hidden = true;
      submitting = true;
      submitBtn.disabled = true;

      try {
        const created = await quickEntry.onCreateRow(record);
        state.quickEntryAddedCount += 1;
        state.quickEntryLastRecord = record;
        if (created && typeof created === "object") {
          state.rows = [created, ...state.rows];
        }
        if (typeof quickEntry.onComplete === "function") {
          await quickEntry.onComplete({ inline: true, created });
        } else {
          renderDataViews();
        }
        renderQuickEntryBar({ focusFirst: true });
        return true;
      } catch (err) {
        errorEl.textContent = err?.message || "تعذر حفظ السجل.";
        errorEl.hidden = false;
        submitting = false;
        submitBtn.disabled = false;
        return false;
      }
    }

    if (typeof quickEntry.renderInlineBar === "function") {
      const customBodyEl = el("div", { className: "qe-inline-bar__custom-body" });
      const headEl = el("div", { className: "qe-inline-bar__head" }, [
        el("div", { className: "qe-inline-bar__title" }, [
          createIcon("plus", { size: 15 }),
          el("span", { text: "الإدخال السريع" }),
          counterBadge,
        ]),
        el("div", { className: "qe-inline-bar__actions" }, [
          carryToggleBtn,
          gridBtn,
          closeBtn,
        ]),
      ]);
      const footerActionsEl = el("div", { className: "qe-inline-bar__custom-foot" }, [
        submitBtn,
      ]);
      const inlineBar = el("div", { className: "qe-inline-bar qe-inline-bar--custom" }, [
        headEl,
        errorEl,
        customBodyEl,
        footerActionsEl,
      ]);
      quickEntrySlot.appendChild(inlineBar);
      let customCleanup = null;
      let customFailed = false;
      try {
        customCleanup = quickEntry.renderInlineBar({
          container: customBodyEl,
          draft,
          lastRecord: state.quickEntryLastRecord,
          carryOver: state.quickEntryCarryOver,
          focusFirst,
          submitBtn,
          errorEl,
          onClose: () => toggleQuickEntryBar(false),
          onToggleCarryOver: () => carryToggleBtn.click(),
          onSubmit: persistInlineRecord,
        });
      } catch (err) {
        // A broken custom editor must not leave a half-built bar with a
        // dead submit button: tear it down and fall back to the default
        // field-based bar below.
        customFailed = true;
        inlineBar.remove();
        clearChildren(quickEntrySlot);
        errorEl.textContent = err?.message || "تعذر فتح محرر الإدخال المخصص.";
        errorEl.hidden = false;
      }
      if (!customFailed) {
        if (typeof customCleanup === "function") {
          quickEntryInlineCleanup = customCleanup;
        }
        return;
      }
    }

    async function submitInlineRow() {
      const record = { ...draft };
      if (quickEntrySupportsActiveField && !("is_active" in record)) record.is_active = true;
      await persistInlineRecord(record);
    }

    submitBtn.addEventListener("click", submitInlineRow);

    function advanceInlineFrom(idx) {
      let nextIdx = idx + 1;
      while (nextIdx < inlineActiveFields.length && isQuickEntryFieldReadOnly(inlineActiveFields[nextIdx], draft)) {
        nextIdx += 1;
      }
      if (nextIdx < inlineActiveFields.length) {
        const target = inputNodes[nextIdx];
        target?.focus({ preventScroll: true });
        if (typeof target?.select === "function" && target.tagName === "INPUT") {
          target.select();
        }
      } else {
        submitInlineRow();
      }
    }

    function syncInlineFieldsInDom(changedIdx = -1) {
      inlineActiveFields.forEach((f, idx) => {
        if (idx === changedIdx) return;
        const node = inputNodes[idx];
        if (!node) return;
        const isRO = isQuickEntryFieldReadOnly(f, draft);
        const val = draft[f.key] ?? "";
        if (f.type === "enum" && node.__combo) {
          const opts = getQuickEntryFieldOptions(f, draft);
          const ph = typeof f.getPlaceholder === "function"
            ? f.getPlaceholder(draft)
            : (f.placeholder || `اختر ${f.label}...`);
          node.__combo.setOptions(opts, { value: String(val), placeholder: ph });
          node.__combo.setDisabled(isRO);
        } else if (f.type === "multi-enum" && node.__multiSelect) {
          node.__multiSelect.setOptions(getQuickEntryFieldOptions(f, draft), {
            values: Array.isArray(val) ? val : [],
          });
          node.__multiSelect.setDisabled(isRO);
        } else if (f.type === "lines" && typeof node.__syncSummary === "function") {
          node.__syncSummary();
          node.disabled = isRO;
          node.classList.toggle("input-readonly-auto", isRO);
        } else if (f.type === "enum") {
          const opts = getQuickEntryFieldOptions(f, draft);
          const ph = typeof f.getPlaceholder === "function"
            ? f.getPlaceholder(draft)
            : (f.placeholder || `اختر ${f.label}...`);
          node.replaceChildren(
            el("option", { value: "", text: ph, selected: String(val) === "" }),
            ...opts.map((opt) =>
              el("option", {
                value: String(opt.value),
                text: opt.label,
                selected: String(opt.value) === String(val),
              })
            )
          );
          node.value = String(val);
          node.disabled = isRO;
          node.classList.toggle("input-readonly-auto", isRO);
        } else if (node.tagName === "INPUT") {
          node.value = f.type === "date" ? (formatDateDmy(val) || String(val)) : String(val);
          node.readOnly = isRO;
          node.tabIndex = isRO ? -1 : 0;
          node.classList.toggle("input-readonly-auto", isRO);
        }
      });
    }

    quickEntryFields.forEach((field) => {
      const idx = inlineActiveFields.length;
      inlineActiveFields.push(field);
      let inputEl;
      let wrapperEl;
      if (field.type === "lines") {
        const summarySpan = el("span", { className: "qe-lines-trigger__label" });
        const caretSpan = el("span", { className: "qe-lines-trigger__badge", text: "تعديل ▾" });
        const updateTriggerSummary = () => {
          const curVal = Array.isArray(draft[field.key]) ? draft[field.key] : [];
          const txt = typeof field.renderSummary === "function"
            ? field.renderSummary(curVal, draft)
            : `${curVal.length} سطر`;
          summarySpan.textContent = txt;
        };
        const isRO = isQuickEntryFieldReadOnly(field, draft);
        inputEl = el("button", {
          type: "button",
          className: `input qe-inline-input qe-lines-trigger ${isRO ? "input-readonly-auto" : ""}`.trim(),
          disabled: isRO,
          "aria-label": field.label,
        }, [summarySpan, caretSpan]);
        inputEl.__syncSummary = updateTriggerSummary;
        updateTriggerSummary();
        inputEl.addEventListener("click", () => {
          if (isQuickEntryFieldReadOnly(field, draft)) return;
          if (typeof field.renderPopoverContent !== "function") {
            openBatchQuickEntryGrid();
            return;
          }
          const host = el("div", { className: "qe-inline-lines-modal-body" });
          const cleanup = field.renderPopoverContent({
            container: host,
            value: Array.isArray(draft[field.key]) ? draft[field.key] : [],
            rowData: draft,
            onUpdate: (nextVal) => {
              draft[field.key] = Array.isArray(nextVal) ? nextVal : [];
              updateTriggerSummary();
              if (!errorEl.hidden) errorEl.hidden = true;
              if (typeof quickEntry.onFieldChange === "function") {
                quickEntry.onFieldChange(draft, field.key);
                syncInlineFieldsInDom(idx);
              }
            },
          });
          const doneBtn = el("button", {
            type: "button",
            className: "btn btn-primary",
            text: "تم",
            onClick: () => closeLinesModal(),
          });
          let linesModalActive = true;
          let closeLinesModal = null;
          const cleanupLinesModal = () => {
            if (linesModalActive && typeof closeLinesModal === "function") {
              closeLinesModal();
            }
          };
          closeLinesModal = openModal({
            title: field.label || "تفاصيل السطور",
            wide: true,
            variant: "form",
            stackKey: `qe-inline-lines:${field.key}`,
            restoreFocus: true,
            initialRestoreFocus: inputEl,
            body: [host],
            footerEnd: [doneBtn],
            onClose: () => {
              linesModalActive = false;
              const ci = inlineControlCleanups.indexOf(cleanupLinesModal);
              if (ci >= 0) inlineControlCleanups.splice(ci, 1);
              if (typeof cleanup === "function") cleanup();
              updateTriggerSummary();
            },
          });
          if (!host.isConnected) {
            linesModalActive = false;
            if (typeof cleanup === "function") cleanup();
          } else if (linesModalActive) {
            inlineControlCleanups.push(cleanupLinesModal);
          }
        });
        wrapperEl = inputEl;
      } else if (field.type === "boolean") {
        let currentBool = Boolean(draft[field.key]);
        const trueLabel = field.trueLabel || "نعم";
        const falseLabel = field.falseLabel || "لا";

        const falseBtn = el("button", {
          type: "button",
          className: `segmented-toggle-btn ${!currentBool ? "is-active" : ""}`.trim(),
          text: falseLabel,
          "aria-pressed": String(!currentBool),
        });
        const trueBtn = el("button", {
          type: "button",
          className: `segmented-toggle-btn is-positive ${currentBool ? "is-active" : ""}`.trim(),
          text: trueLabel,
          "aria-pressed": String(currentBool),
        });

        const syncBoolUI = (nextVal) => {
          currentBool = Boolean(nextVal);
          draft[field.key] = currentBool;
          falseBtn.classList.toggle("is-active", !currentBool);
          falseBtn.setAttribute("aria-pressed", String(!currentBool));
          trueBtn.classList.toggle("is-active", currentBool);
          trueBtn.setAttribute("aria-pressed", String(currentBool));
          if (!errorEl.hidden) errorEl.hidden = true;
        };

        falseBtn.addEventListener("click", () => syncBoolUI(false));
        trueBtn.addEventListener("click", () => syncBoolUI(true));

        inputEl = el("div", {
          className: "segmented-toggle qe-inline-input",
          role: "group",
          "aria-label": field.label,
          tabIndex: 0,
        }, [falseBtn, trueBtn]);

        inputEl.addEventListener("keydown", (e) => {
          if (e.key === " " || e.code === "Space") {
            e.preventDefault();
            syncBoolUI(!currentBool);
          }
        });
        wrapperEl = inputEl;
      } else if (field.type === "multi-enum") {
        const applyInlineCreatedMulti = (nextId, { emit = true } = {}) => {
          if (!bar.isConnected) return;
          const cur = Array.isArray(draft[field.key]) ? draft[field.key] : [];
          if (nextId && !cur.includes(nextId)) draft[field.key] = [...cur, nextId];
          if (!errorEl.hidden) errorEl.hidden = true;
          multi.setOptions(getQuickEntryFieldOptions(field, draft), { values: draft[field.key] });
          if (emit && typeof quickEntry.onFieldChange === "function") {
            quickEntry.onFieldChange(draft, field.key);
          }
          syncInlineFieldsInDom(-1);
          requestAnimationFrame(() => advanceInlineFrom(idx));
        };
        const wrappedInlineCreate = field.inlineCreate && typeof field.inlineCreate.onCreate === "function"
          ? {
              ...field.inlineCreate,
              onCreate: ({ query = "", trigger = null } = {}) => {
                field.inlineCreate.onCreate({
                  query,
                  rowData: draft,
                  trigger,
                  addValue: (nextId) => applyInlineCreatedMulti(nextId, { emit: true }),
                  select: {
                    setValue: (nextId, opts = {}) =>
                      applyInlineCreatedMulti(nextId, { emit: opts.emit !== false }),
                  },
                });
              },
            }
          : null;
        const multi = createMultiSelect({
          options: getQuickEntryFieldOptions(field, draft),
          values: Array.isArray(draft[field.key]) ? draft[field.key] : [],
          placeholder: field.placeholder || `اختر ${field.label}...`,
          searchPlaceholder: `ابحث في ${field.label}...`,
          allSelectedLabel: field.allSelectedLabel || "",
          className: "qe-inline-input",
          ariaLabel: field.label,
          disabled: isQuickEntryFieldReadOnly(field, draft),
          gridMode: true,
          inlineCreate: wrappedInlineCreate,
          onChange: (values) => {
            draft[field.key] = values;
            if (!errorEl.hidden) errorEl.hidden = true;
            if (typeof quickEntry.onFieldChange === "function") {
              quickEntry.onFieldChange(draft, field.key);
            }
            syncInlineFieldsInDom(idx);
          },
        });
        inlineControlCleanups.push(() => multi.destroy());
        inputEl = multi.trigger;
        inputEl.__multiSelect = multi;
        inputEl.addEventListener("mes:field-commit", () => {
          requestAnimationFrame(() => advanceInlineFrom(idx));
        });
        wrapperEl = multi.element;
      } else if (field.type === "enum" && (Array.isArray(field.options) || typeof field.getOptions === "function")) {
        const currentVal = String(draft[field.key] ?? "");
        const enumOptions = getQuickEntryFieldOptions(field, draft);
        const isRO = isQuickEntryFieldReadOnly(field, draft);
        const ph = typeof field.getPlaceholder === "function"
          ? field.getPlaceholder(draft)
          : (field.placeholder || `اختر ${field.label}...`);
        const applyInlineCreatedEnum = (nextId, { emit = true } = {}) => {
          if (!bar.isConnected) return;
          draft[field.key] = nextId;
          if (!errorEl.hidden) errorEl.hidden = true;
          combo.setOptions(getQuickEntryFieldOptions(field, draft), { value: String(nextId ?? "") });
          if (emit && typeof quickEntry.onFieldChange === "function") {
            quickEntry.onFieldChange(draft, field.key);
          }
          syncInlineFieldsInDom(-1);
          requestAnimationFrame(() => advanceInlineFrom(idx));
        };
        const wrappedInlineCreate = field.inlineCreate && typeof field.inlineCreate.onCreate === "function"
          ? {
              ...field.inlineCreate,
              onCreate: ({ query = "", trigger = null } = {}) => {
                field.inlineCreate.onCreate({
                  query,
                  rowData: draft,
                  trigger,
                  select: {
                    setValue: (nextId, opts = {}) =>
                      applyInlineCreatedEnum(nextId, { emit: opts.emit !== false }),
                    setOptions: (nextOpts, opts = {}) => {
                      if (opts?.value !== undefined) {
                        applyInlineCreatedEnum(opts.value, { emit: true });
                      } else {
                        combo.setOptions(nextOpts, opts);
                      }
                    },
                  },
                });
              },
              ...(field.inlineCreate.allowEditSelected && typeof field.inlineCreate.onEditSelected === "function"
                ? {
                    onEditSelected: ({ value, option, trigger }) =>
                      field.inlineCreate.onEditSelected({
                        value,
                        option,
                        trigger,
                        rowData: draft,
                        select: {
                          setValue: (nextId, opts = {}) =>
                            applyInlineCreatedEnum(nextId, { emit: opts.emit !== false }),
                        },
                      }),
                  }
                : {}),
            }
          : null;
        const combo = createSearchableSelect({
          options: enumOptions,
          value: currentVal,
          placeholder: ph,
          searchPlaceholder: `ابحث في ${field.label}...`,
          className: "qe-inline-input",
          ariaLabel: field.label,
          disabled: isRO,
          gridMode: true,
          inlineCreate: wrappedInlineCreate,
          onChange: (nextVal) => {
            draft[field.key] = nextVal;
            if (!errorEl.hidden) errorEl.hidden = true;
            if (typeof quickEntry.onFieldChange === "function") {
              quickEntry.onFieldChange(draft, field.key);
              syncInlineFieldsInDom(idx);
            }
          },
        });
        inlineControlCleanups.push(() => combo.destroy());
        inputEl = combo.trigger;
        inputEl.__combo = combo;
        inputEl.addEventListener("mes:field-commit", () => {
          requestAnimationFrame(() => advanceInlineFrom(idx));
        });
        wrapperEl = combo.element;
      } else if (field.type === "date") {
        const isRO = isQuickEntryFieldReadOnly(field, draft);
        const dateCtrl = createDateInput({
          value: String(draft[field.key] ?? ""),
          className: `qe-inline-input ${isRO ? "input-readonly-auto" : ""}`.trim(),
          readOnly: isRO,
          ariaLabel: field.label,
          onInput: (val) => {
            draft[field.key] = parseDateToIso(val) || val;
            if (!errorEl.hidden) errorEl.hidden = true;
            if (typeof quickEntry.onFieldChange === "function") {
              quickEntry.onFieldChange(draft, field.key);
              syncInlineFieldsInDom(idx);
            }
          },
          onChange: (iso) => {
            draft[field.key] = iso;
            if (!errorEl.hidden) errorEl.hidden = true;
            if (typeof quickEntry.onFieldChange === "function") {
              quickEntry.onFieldChange(draft, field.key);
              syncInlineFieldsInDom(idx);
            }
          },
        });
        inputEl = dateCtrl.input;
        wrapperEl = dateCtrl.element;
      } else {
        const isRO = isQuickEntryFieldReadOnly(field, draft);
        inputEl = el("input", {
          type: field.type === "number" ? "number" : "text",
          step: field.type === "number" ? "any" : undefined,
          maxLength: field.maxLength || undefined,
          readOnly: isRO,
          tabIndex: isRO ? -1 : 0,
          className: `input qe-inline-input ${isRO ? "input-readonly-auto" : ""}`.trim(),
          placeholder: `${field.label}${field.required ? " *" : ""}`,
          value: String(draft[field.key] ?? ""),
          "aria-label": field.label,
        });
        inputEl.addEventListener("input", () => {
          if (isQuickEntryFieldReadOnly(field, draft)) return;
          draft[field.key] = inputEl.value;
          if (!errorEl.hidden) errorEl.hidden = true;
          if (typeof quickEntry.onFieldChange === "function") {
            quickEntry.onFieldChange(draft, field.key);
            syncInlineFieldsInDom(idx);
          }
        });
        wrapperEl = inputEl;
      }

      inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          toggleQuickEntryBar(false);
          return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          submitInlineRow();
          return;
        }
        if (e.altKey && (e.code === "KeyD" || e.key.toLowerCase() === "d")) {
          e.preventDefault();
          carryToggleBtn.click();
          return;
        }
        if ((e.key === "ArrowDown" || e.key === "ArrowUp") && (field.type === "enum" || field.type === "multi-enum")) {
          if (inputEl.__combo || inputEl.__multiSelect) {
            e.preventDefault();
            e.stopPropagation();
            if (inputEl.getAttribute("aria-expanded") !== "true") {
              inputEl.click();
            }
            return;
          }
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          const isRtl = getComputedStyle(bar).direction === "rtl";
          const delta = e.key === "ArrowLeft" ? (isRtl ? 1 : -1) : (isRtl ? -1 : 1);
          const nextIdx = idx + delta;
          if (nextIdx < 0 || nextIdx >= inputNodes.length) return;

          if (inputEl.tagName === "INPUT" && inputEl.type === "text") {
            const len = inputEl.value.length;
            const start = inputEl.selectionStart ?? 0;
            const end = inputEl.selectionEnd ?? 0;
            const allSelected = len > 0 && start === 0 && end === len;
            const atStart = start === 0 && end === 0;
            const atEnd = start === len && end === len;
            const movingForward = delta > 0;
            if (!allSelected && !(movingForward ? atEnd : atStart)) {
              return;
            }
          }
          e.preventDefault();
          const target = inputNodes[nextIdx];
          target?.focus({ preventScroll: true });
          if (typeof target?.select === "function" && target.tagName === "INPUT") {
            target.select();
          }
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          advanceInlineFrom(idx);
        }
      });

      inputNodes.push(inputEl);
      fieldWrappers.push(wrapperEl);
    });

    const bar = el("div", { className: "qe-inline-bar", role: "region", "aria-label": "شريط الإدخال السريع" }, [
      el("div", { className: "qe-inline-header" }, [
        el("div", { className: "qe-inline-title-group" }, [
          createIcon("spark", { size: 15 }),
          el("span", { className: "qe-inline-title", text: "إدخال سريع متواصل" }),
          counterBadge,
        ]),
        el("div", { className: "qe-inline-header-actions" }, [
          carryToggleBtn,
          gridBtn,
          closeBtn,
        ]),
      ]),
      el("div", { className: "qe-inline-fields" }, [
        ...fieldWrappers.map((wrap, idx) =>
          el("div", { className: `qe-inline-field ${inlineActiveFields[idx].unique ? "qe-inline-field--unique" : ""}` }, [
            wrap,
          ])
        ),
        submitBtn,
      ]),
      errorEl,
    ]);

    applyFieldLabels(bar, { prefix: "dt-field", fieldSelector: ".form-field, .qe-inline-field" });

    quickEntrySlot.appendChild(bar);

    if (focusFirst && inputNodes[0]) {
      requestAnimationFrame(() => {
        inputNodes[0].focus({ preventScroll: true });
      });
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Toolbar Sync & Bars                                                      */
  /* ------------------------------------------------------------------------ */

  function syncToolbarControls() {
    if (searchClearBtn) {
      searchClearBtn.hidden = !state.search;
    }

    if (sortTriggerLabel) {
      const sortCol = state.sort?.key ? columns.find((c) => c.key === state.sort.key) : null;
      sortTriggerLabel.textContent = sortCol ? `ترتيب: ${sortCol.label}` : "بدون ترتيب";
    }
    if (sortDirBtn) {
      const hasSort = Boolean(state.sort?.key);
      sortDirBtn.disabled = !hasSort;
      const isDesc = state.sort?.direction === "desc";
      setTooltip(
        sortDirBtn,
        isDesc ? "الترتيب تنازلي — اضغط للتبديل إلى تصاعدي" : "الترتيب تصاعدي — اضغط للتبديل إلى تنازلي"
      );
      clearChildren(sortDirBtn);
      sortDirBtn.appendChild(createIcon(isDesc ? "arrowDown" : "arrowUp", { size: 15 }));
    }

    if (toolbarEl) {
      toolbarEl.hidden = !state.toolbarOpen;
      toolbarEl.classList.toggle("toolbar--table", state.viewMode === "table");
      toolbarEl.classList.toggle("toolbar--cards", state.viewMode === "cards");
    }

    let clearedStaleFilter = false;
    for (const [colKey, entry] of quickSelectMap.entries()) {
      const col = columns.find((c) => c.key === colKey);
      const options = Array.isArray(col?.filterOptions) ? col.filterOptions : [];
      const nextSig = options.map((opt) => `${String(opt.value)}::${opt.label}`).join("\n");
      const spec = state.filters[colKey];
      const op = spec?.operator || getDefaultOperator(col?.type);
      const isInSpec = Boolean(spec && op === "in" && Array.isArray(spec.values) && spec.values.length > 0);
      let nextValues = isInSpec ? spec.values.map((v) => String(v)) : [];

      if (isInSpec && options.length > 0) {
        const optionKeys = new Set(options.map((opt) => String(opt.value)));
        const validValues = spec.values.filter((v) => optionKeys.has(String(v)));
        if (validValues.length !== spec.values.length) {
          if (validValues.length === 0) {
            delete state.filters[colKey];
          } else {
            state.filters[colKey] = { ...spec, values: validValues };
          }
          nextValues = validValues.map((v) => String(v));
          clearedStaleFilter = true;
        }
      }

      if (entry.optsSig !== nextSig) {
        entry.optsSig = nextSig;
        entry.control.setOptions(options, { values: nextValues });
      } else {
        entry.control.setValue(nextValues);
      }

      if (nextValues.length > 0) {
        const selectedLabels = options
          .filter((opt) => nextValues.includes(String(opt.value)))
          .map((opt) => opt.label);
        const summary = selectedLabels.length > 0 ? selectedLabels.join("، ") : nextValues.join("، ");
        setTooltip(entry.control.element, `${col?.label || ""}: ${summary}`);
      } else {
        setTooltip(entry.control.element, `تصفية حسب ${col?.label || ""}`);
      }
    }
    if (clearedStaleFilter) {
      state.page = 1;
      renderDataViews();
    }

    const activeFilterCount = Object.entries(state.filters).filter(([k, spec]) => {
      const col = columns.find((c) => c.key === k);
      return col && isFilterSpecActive(col, spec);
    }).length;

    if (filterBtnEl) {
      filterBtnEl.hidden = filterableColumns.length === 0;
      filterBtnEl.classList.toggle("has-active-filters", activeFilterCount > 0);
    }
    if (filterBadgeEl) {
      filterBadgeEl.textContent = formatNumber(activeFilterCount, 0);
      filterBadgeEl.hidden = activeFilterCount === 0;
    }
    if (clearFiltersBtnEl) {
      clearFiltersBtnEl.hidden = activeFilterCount === 0;
    }

    const hasActiveSearchOrFilter = activeFilterCount > 0 || Boolean(state.search);
    if (filterToggleBtnEl) {
      filterToggleBtnEl.classList.toggle("is-active", state.toolbarOpen);
      filterToggleBtnEl.setAttribute("aria-expanded", String(state.toolbarOpen));
      const tip = activeFilterCount > 0
        ? `بحث وتصفية (${formatNumber(activeFilterCount, 0)} نشطة)`
        : state.search
          ? "بحث وتصفية (بحث نشط)"
          : "بحث وتصفية";
      setTooltip(filterToggleBtnEl, tip, "/");
    }
    if (filterToggleDotEl) {
      filterToggleDotEl.hidden = !hasActiveSearchOrFilter;
    }

    if (viewToggleBtnEl) {
      const isTable = state.viewMode === "table";
      clearChildren(viewToggleBtnEl);
      viewToggleBtnEl.appendChild(createIcon(isTable ? "cards" : "table", { size: 16 }));
      const label = isTable ? "التبديل إلى عرض الكروت" : "التبديل إلى عرض الجدول";
      viewToggleBtnEl.setAttribute("aria-label", label);
      viewToggleBtnEl.setAttribute("aria-pressed", String(!isTable));
      setTooltip(viewToggleBtnEl, label, "V");
    }

    if (cardsSelectAllWrap) {
      cardsSelectAllWrap.hidden = !selectionEnabled || state.viewMode !== "cards" || state.rows.length === 0;
    }

    if (cardsColsSelect) {
      cardsColsSelect.hidden = state.viewMode !== "cards";
      cardsColsSelect.value = state.cardsPerRow;
    }

    // Column visibility is a table-only preference, so the chooser is only
    // offered in table view; in card view it would change nothing on screen.
    if (columnsBtnEl) {
      columnsBtnEl.hidden = state.viewMode !== "table";
    }

    if (quickEntryBtnEl) {
      quickEntryBtnEl.classList.toggle("is-active", state.quickEntryOpen);
      quickEntryBtnEl.setAttribute("aria-pressed", String(state.quickEntryOpen));
    }
  }

  function renderActiveFiltersBar() {
    if (!activeFiltersSlot) return;
    clearChildren(activeFiltersSlot);

    const chips = [];

    for (const [colKey, spec] of Object.entries(state.filters)) {
      const col = columns.find((c) => c.key === colKey);
      if (!col || !isFilterSpecActive(col, spec)) continue;
      // Avoid duplicating quick-filter pills already highlighted in the toolbar above
      const op = spec.operator || getDefaultOperator(col.type);
      if (quickSelectMap.has(colKey) && op === "in") continue;

      const editBtn = el("button", {
        type: "button",
        className: "filter-chip-edit",
        "aria-label": `تعديل فلتر ${col.label}`,
        text: formatFilterChipLabel(col, spec),
        onClick: (e) => {
          e.stopPropagation();
          openColumnFilterPopover(e.currentTarget, colKey);
        },
      });
      setTooltip(editBtn, `اضغط لتعديل فلتر ${col.label}`);

      chips.push(
        el("span", { className: "filter-chip" }, [
          editBtn,
          el("button", {
            type: "button",
            className: "filter-chip-remove",
            "aria-label": `إزالة فلتر ${col.label}`,
            onClick: () => setColumnFilter(colKey, null),
          }, [createIcon("close", { size: 12 })]),
        ])
      );
    }

    if (chips.length === 0) {
      activeFiltersSlot.hidden = true;
      return;
    }

    activeFiltersSlot.hidden = false;
    activeFiltersSlot.appendChild(
      el("div", { className: "active-filters-bar" }, [
        el("span", { className: "active-filters-label", text: "فلاتر نشطة:" }),
        el("div", { className: "active-filters-list" }, chips),
      ])
    );
  }

  function getSelectedRowsOrdered(processedItems) {
    if (state.selectedIds.size === 0) return [];
    const ordered = [];
    const seen = new Set();
    for (const row of processedItems || []) {
      const rId = getRowId(row);
      if (state.selectedIds.has(rId)) {
        ordered.push(row);
        seen.add(rId);
      }
    }
    for (const row of state.rows) {
      const rId = getRowId(row);
      if (state.selectedIds.has(rId) && !seen.has(rId)) {
        ordered.push(row);
      }
    }
    return ordered;
  }

  function openPrintModal() {
    if (print === false) return;
    closeActiveActionMenu();
    closeQuickFilterPopovers();
    closeFilterPopover();
    closeColumnsPopover();

    const { processed, pageInfo } = getPagedData();
    const selectedOrdered = getSelectedRowsOrdered(processed.items);
    const printableCols = Array.isArray(print?.columns) && print.columns.length > 0
      ? print.columns
      : columns.filter((c) => c.printable !== false && !c.hideInTable);
    const visibleKeys = visibleTableColumns().map((c) => c.key);

    openPrintPreviewModal({
      title: print?.title || title || "تقرير البيانات",
      subtitle: print?.subtitle || "",
      systemName: print?.systemName || "نظام إدارة التصنيع الذكي (MES)",
      columns: printableCols,
      allColumns: columns,
      visibleColumnKeys: visibleKeys,
      selectedRows: selectedOrdered,
      filteredRows: processed.items,
      pageRows: pageInfo.pageItems,
      filters: state.filters,
      search: state.search,
      sort: state.sort,
      defaultOrientation: print?.orientation || null,
      defaultShowSignatures: typeof print?.showSignatures === "boolean" ? print.showSignatures : null,
    });
  }

  function renderBulkBar(processed, pageInfo) {
    if (!bulkBarSlot) return;
    clearChildren(bulkBarSlot);

    if (!selectionEnabled || state.selectedIds.size === 0) {
      bulkBarSlot.hidden = true;
      return;
    }

    const selectedRows = getSelectedRows();
    const selectedCount = state.selectedIds.size;
    const allPageSelected = pageInfo.pageItems.length > 0 && pageInfo.pageItems.every((r) => state.selectedIds.has(getRowId(r)));
    const canSelectAllFiltered = allPageSelected && processed.items.length > pageInfo.pageItems.length && selectedCount < processed.items.length;

    bulkBarSlot.hidden = false;
    bulkBarSlot.appendChild(
      el("div", { className: "bulk-action-bar", role: "region", "aria-label": "إجراءات العناصر المحددة" }, [
        el("div", { className: "bulk-action-summary" }, [
          el("span", { className: "bulk-count-pill", text: `تم تحديد ${formatNumber(selectedCount, 0)}` }),
          canSelectAllFiltered
            ? el("button", {
                type: "button",
                className: "btn btn-ghost btn-sm",
                text: `تحديد كل النتائج (${formatNumber(processed.items.length, 0)})`,
                onClick: () => selectAllFiltered(processed.items),
              })
            : null,
          el("button", {
            type: "button",
            className: "btn btn-ghost btn-sm",
            text: "إلغاء التحديد",
            onClick: clearSelection,
          }),
        ]),
        el("div", { className: "bulk-action-buttons" }, [
          print !== false
            ? (() => {
                const btn = el("button", {
                  type: "button",
                  className: "btn btn-secondary btn-sm",
                  onClick: openPrintModal,
                }, [
                  createIcon("printer", { size: 14 }),
                  el("span", { text: "طباعة المحدد" }),
                ]);
                setTooltip(btn, "معاينة وطباعة الصفوف المحددة فقط", "P");
                return btn;
              })()
            : null,
          bulkEdit
            ? (() => {
                const editGuard = typeof bulkEdit.canEdit === "function" ? bulkEdit.canEdit(selectedRows) : null;
                const btn = el("button", {
                  type: "button",
                  className: "btn btn-secondary btn-sm",
                  disabled: Boolean(editGuard),
                  onClick: openBulkEditModal,
                }, [
                  createIcon("edit", { size: 14 }),
                  el("span", { text: "تعديل المحدد" }),
                ]);
                setTooltip(btn, editGuard || "تعديل الحقول المتطابقة للعناصر المحددة");
                return btn;
              })()
            : null,
          typeof onBulkDelete === "function"
            ? (() => {
                const delGuard = typeof canBulkDelete === "function" ? canBulkDelete(selectedRows) : null;
                const btn = el("button", {
                  type: "button",
                  className: "btn btn-danger btn-sm",
                  disabled: Boolean(delGuard),
                  onClick: handleBulkDeleteClick,
                }, [
                  createIcon("trash", { size: 14 }),
                  el("span", { text: "حذف المحدد" }),
                ]);
                setTooltip(btn, delGuard || "حذف جميع العناصر المحددة", delGuard ? null : "Delete");
                return btn;
              })()
            : null,
        ]),
      ])
    );
  }

  function renderPaginationBar(pageInfo) {
    if (!paginationSlot) return;
    clearChildren(paginationSlot);

    if (!paginationEnabled || pageInfo.totalItems === 0) {
      paginationSlot.hidden = true;
      return;
    }

    paginationSlot.hidden = false;
    const range = getPaginationRange(pageInfo.page, pageInfo.totalPages, 1);

    const pageSizeListId = `pagination-sizes-${id}`;
    const pageSizeDatalist = el("datalist", { id: pageSizeListId },
      pageSizeOptions.map((sz) => el("option", { value: String(sz) }))
    );

    const pageSizeInput = el("input", {
      type: "number",
      className: "input pagination-size-input ltr-num",
      min: "1",
      max: "1000",
      step: "1",
      list: pageSizeListId,
      value: String(state.pageSize),
      "aria-label": "عدد الصفوف في الصفحة",
    });
    setTooltip(pageSizeInput, "أدخل أي عدد للصفوف في الصفحة (من 1 إلى 1000)");

    const applyPageSize = () => {
      const parsed = Math.floor(Number(pageSizeInput.value));
      if (!Number.isFinite(parsed) || parsed < 1) {
        pageSizeInput.value = String(state.pageSize);
        return;
      }
      const clamped = Math.min(1000, parsed);
      pageSizeInput.value = String(clamped);
      if (clamped !== state.pageSize) {
        state.pageSize = clamped;
        state.page = 1;
        writeStoredPageSize(id, state.pageSize);
        renderDataViews();
      }
    };

    pageSizeInput.addEventListener("change", applyPageSize);
    pageSizeInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyPageSize();
      }
    });

    const pageSizeWrap = el("label", { className: "pagination-size-wrap" }, [
      pageSizeInput,
      el("span", { className: "pagination-size-suffix", text: "/ صفحة" }),
      pageSizeDatalist,
    ]);

    const prevPageBtn = el("button", {
        type: "button",
        className: "pagination-btn",
        disabled: pageInfo.page <= 1,
        "aria-label": "الصفحة السابقة",
        onClick: () => {
          if (state.page > 1) {
            state.page -= 1;
            renderDataViews();
          }
        },
      }, [createIcon("chevronRight", { size: 15 })]);
    setTooltip(prevPageBtn, "الصفحة السابقة", "PageUp");

    const nextPageBtn = el("button", {
        type: "button",
        className: "pagination-btn",
        disabled: pageInfo.page >= pageInfo.totalPages,
        "aria-label": "الصفحة التالية",
        onClick: () => {
          if (state.page < pageInfo.totalPages) {
            state.page += 1;
            renderDataViews();
          }
        },
      }, [createIcon("chevronLeft", { size: 15 })]);
    setTooltip(nextPageBtn, "الصفحة التالية", "PageDown");

    const pageButtons = [
      prevPageBtn,
      ...range.map((token) => {
        if (token === "...") {
          return el("span", { className: "pagination-ellipsis", text: "…" });
        }
        const isActive = token === pageInfo.page;
        return el("button", {
          type: "button",
          className: `pagination-btn ltr-num ${isActive ? "is-active" : ""}`,
          "aria-current": isActive ? "page" : undefined,
          "aria-label": `صفحة ${token}`,
          text: formatNumber(token, 0),
          onClick: () => {
            if (state.page !== token) {
              state.page = token;
              renderDataViews();
            }
          },
        });
      }),
      nextPageBtn,
    ];

    paginationSlot.appendChild(
      el("div", { className: "pagination-bar", role: "navigation", "aria-label": "التنقل بين الصفحات" }, [
        el("div", { className: "pagination-info" }, [
          el("span", {
            className: "pagination-range-text",
            text: `عرض ${formatNumber(pageInfo.startIndex + 1, 0)}–${formatNumber(pageInfo.endIndex, 0)} من أصل ${formatNumber(pageInfo.totalItems, 0)}`,
          }),
          pageSizeWrap,
        ]),
        el("div", { className: "pagination-pages" }, pageButtons),
      ])
    );
  }

  /* ------------------------------------------------------------------------ */
  /* Table & Card Views                                                       */
  /* ------------------------------------------------------------------------ */

  function buildRowActionMenu(row) {
    if (typeof getRowActions !== "function") return null;
    const rowActions = getRowActions(row);
    if (!Array.isArray(rowActions) || rowActions.length === 0) return null;
    const items = (enableRowDetails && typeof onRowClick !== "function")
      ? [
          {
            id: "view-details",
            label: "عرض التفاصيل",
            icon: "eye",
            onSelect: () => openRowDetailsModal(row),
          },
          ...rowActions,
        ]
      : rowActions;
    return createActionMenuTrigger({
      items,
      ariaLabel: row?.name ? `إجراءات ${row.name}` : "إجراءات الصف",
    });
  }

  function bindClickableSurface(node, row) {
    if (!enableRowDetails && typeof onRowClick !== "function") return;
    node.classList.add("data-row-clickable");
    node.addEventListener("click", (e) => {
      if (isInteractiveTarget(e.target)) return;
      if (window.getSelection?.()?.toString()) return;
      openRowDetailsModal(row);
    });
  }

  function renderTableView(items) {
    const theadRow = el("tr");

    if (selectionEnabled) {
      const allSelected = items.length > 0 && items.every((r) => state.selectedIds.has(getRowId(r)));
      const someSelected = !allSelected && items.some((r) => state.selectedIds.has(getRowId(r)));
      const headerCb = el("input", {
        type: "checkbox",
        className: "table-checkbox",
        checked: allSelected,
        "aria-label": "تحديد كل العناصر في هذه الصفحة",
      });
      setTooltip(headerCb, "تحديد / إلغاء تحديد الكل في الصفحة", "Ctrl+A");
      headerCb.indeterminate = someSelected;
      headerCb.addEventListener("change", () => {
        togglePageSelection(items, headerCb.checked);
      });
      theadRow.appendChild(el("th", { className: "th-select" }, [headerCb]));
    }

    for (const col of visibleTableColumns()) {
      const isSorted = state.sort?.key === col.key;
      const sortDir = isSorted ? state.sort.direction : null;
      const isFiltered = isFilterSpecActive(col, state.filters[col.key]);

      const sortTrigger = col.sortable !== false
        ? (() => {
            const btn = el("button", {
              type: "button",
              className: `th-sort-btn ${isSorted ? "is-sorted" : ""}`,
              onClick: () => toggleSort(col.key),
            }, [
              el("span", { text: col.label }),
              el("span", { className: "th-sort-icon" }, [
                createIcon(
                  sortDir === "asc" ? "arrowUp" : sortDir === "desc" ? "arrowDown" : "arrowUpDown",
                  { size: 13 }
                ),
              ]),
            ]);
            setTooltip(btn, `ترتيب حسب ${col.label}`);
            return btn;
          })()
        : el("span", { className: "th-label-text", text: col.label });

      let helpEl = null;
      if (typeof col.help === "string" && col.help.trim()) {
        const headerLabelEl = sortTrigger.tagName === "SPAN" ? sortTrigger : sortTrigger.querySelector("span");
        if (headerLabelEl) {
          const tooltipTargetEl = sortTrigger.tagName === "BUTTON" ? sortTrigger : headerLabelEl;
          setTooltip(tooltipTargetEl, col.help);
          if (tooltipTargetEl.tagName !== "BUTTON") tooltipTargetEl.tabIndex = 0;
          const helpId = `dt-col-help-${id}-${col.key}`;
          helpEl = el("span", {
            id: helpId,
            style: "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap",
            text: col.help,
          });
          tooltipTargetEl.setAttribute("aria-describedby", helpId);
        }
      }

      const filterTrigger = col.filterable !== false
        ? (() => {
            const btn = el("button", {
              type: "button",
              className: `th-filter-btn ${isFiltered ? "is-filtered" : ""}`,
              "aria-label": `تصفية عمود ${col.label}`,
              onClick: (e) => {
                e.stopPropagation();
                openColumnFilterPopover(e.currentTarget, col.key);
              },
            }, [createIcon("filter", { size: 13 })]);
            setTooltip(btn, `تصفية حسب ${col.label}`);
            return btn;
          })()
        : null;

      theadRow.appendChild(
        el("th", {
          "aria-sort": isSorted ? (sortDir === "asc" ? "ascending" : "descending") : "none",
          className: col.thClassName || "",
        }, [
          el("div", { className: "th-inner" }, [sortTrigger, filterTrigger, helpEl]),
        ])
      );
    }

    if (typeof getRowActions === "function") {
      theadRow.appendChild(el("th", { className: "th-actions", text: "إجراءات" }));
    }

    const tbody = el("tbody");
    for (const row of items) {
      const rowId = getRowId(row);
      const isSelected = selectionEnabled && state.selectedIds.has(rowId);
      const isKbdFocused = state.focusedRowId !== null && state.focusedRowId === rowId;
      const isInspecting = state.inspectingRowId !== null && state.inspectingRowId === rowId;
      const inactive = typeof isRowInactive === "function" ? Boolean(isRowInactive(row)) : false;
      const extraRowClass = typeof getRowClassName === "function" ? String(getRowClassName(row) || "") : "";
      const tr = el("tr", {
        className: `${inactive ? "row-inactive" : ""} ${isSelected ? "row-selected" : ""} ${isKbdFocused ? "is-kbd-focused" : ""} ${isInspecting ? "data-row-inspecting" : ""} ${extraRowClass}`.trim(),
        dataset: { rowId: String(rowId) },
      });

      if (selectionEnabled) {
        const rowCb = el("input", {
          type: "checkbox",
          className: "table-checkbox",
          checked: isSelected,
          "aria-label": row?.name ? `تحديد ${row.name}` : "تحديد الصف",
        });
        rowCb.addEventListener("click", (e) => e.stopPropagation());
        rowCb.addEventListener("change", () => toggleRowSelection(rowId));
        tr.appendChild(
          el("td", {
            className: "td-select",
            onClick: (e) => {
              if (e.target !== rowCb) {
                e.stopPropagation();
                toggleRowSelection(rowId);
              }
            },
          }, [rowCb])
        );
      }

      for (const col of visibleTableColumns()) {
        const content = typeof col.renderCell === "function"
          ? col.renderCell(row)
          : document.createTextNode(String(row?.[col.key] ?? "—"));
        tr.appendChild(el("td", { className: col.tdClassName || "" }, [content]));
      }

      if (typeof getRowActions === "function") {
        tr.appendChild(
          el("td", { className: "td-actions" }, [
            el("div", { className: "row-actions-menu-wrap" }, [buildRowActionMenu(row)]),
          ])
        );
      }

      bindClickableSurface(tr, row);
      tbody.appendChild(tr);
    }

    const table = el("table", { className: "data-table" }, [
      el("thead", {}, [theadRow]),
      tbody,
    ]);

    const tableWrap = el("div", { className: "table-wrap" }, [table]);
    const scrollStartBtn = el("button", {
      type: "button",
      className: "table-scroll-btn table-scroll-btn--start",
      "aria-label": "التمرير لليمين",
    }, [createIcon("chevronRight", { size: 16 })]);
    const scrollEndBtn = el("button", {
      type: "button",
      className: "table-scroll-btn table-scroll-btn--end",
      "aria-label": "التمرير لليسار",
    }, [createIcon("chevronLeft", { size: 16 })]);

    const shell = el("div", { className: "table-scroll-shell" }, [
      tableWrap,
      scrollStartBtn,
      scrollEndBtn,
    ]);

    const syncScrollAffordances = () => {
      const overflow = tableWrap.scrollWidth - tableWrap.clientWidth;
      tableWrap.classList.toggle("is-pannable", overflow > 4);
      if (overflow <= 4) {
        shell.classList.remove("has-scroll-start", "has-scroll-end");
        return;
      }
      const isRtl = getComputedStyle(tableWrap).direction === "rtl";
      const sl = tableWrap.scrollLeft;
      if (isRtl) {
        // In modern Chromium/Firefox RTL, scrollLeft is 0 at right edge and negative toward left
        const absSl = Math.abs(sl);
        shell.classList.toggle("has-scroll-start", absSl > 4);
        shell.classList.toggle("has-scroll-end", absSl < overflow - 4);
      } else {
        shell.classList.toggle("has-scroll-start", sl > 4);
        shell.classList.toggle("has-scroll-end", sl < overflow - 4);
      }
    };

    const scrollByStep = (direction) => {
      const isRtl = getComputedStyle(tableWrap).direction === "rtl";
      const step = Math.max(220, Math.round(tableWrap.clientWidth * 0.45));
      const dx = direction === "start" ? (isRtl ? step : -step) : (isRtl ? -step : step);
      tableWrap.scrollBy({ left: dx, behavior: "smooth" });
    };

    scrollStartBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      scrollByStep("start");
    });
    scrollEndBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      scrollByStep("end");
    });

    tableWrap.addEventListener("scroll", syncScrollAffordances, { passive: true });
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(syncScrollAffordances);
      ro.observe(tableWrap);
      ro.observe(table);
    }

    // Shift + MouseWheel horizontal smooth scroll
    tableWrap.addEventListener("wheel", (e) => {
      if (!e.shiftKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (tableWrap.scrollWidth <= tableWrap.clientWidth) return;
      e.preventDefault();
      tableWrap.scrollLeft += e.deltaY;
    }, { passive: false });

    // Drag-to-pan horizontal scroll on non-interactive table areas
    let panState = null;
    let suppressNextClick = false;

    tableWrap.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || tableWrap.scrollWidth <= tableWrap.clientWidth) return;
      if (e.target?.closest?.("button, a, input, select, textarea, label, [role='button'], .action-menu-popover")) {
        return;
      }
      panState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startScrollLeft: tableWrap.scrollLeft,
        moved: false,
      };
    });

    tableWrap.addEventListener("pointermove", (e) => {
      if (!panState || e.pointerId !== panState.pointerId) return;
      const dx = e.clientX - panState.startX;
      if (!panState.moved && Math.abs(dx) > 5) {
        panState.moved = true;
        tableWrap.classList.add("is-panning");
        try {
          tableWrap.setPointerCapture(e.pointerId);
        } catch (_) {}
      }
      if (panState.moved) {
        tableWrap.scrollLeft = panState.startScrollLeft - dx;
      }
    });

    const endPan = (e) => {
      if (!panState || (e.pointerId !== undefined && e.pointerId !== panState.pointerId)) return;
      if (panState.moved) {
        suppressNextClick = true;
        setTimeout(() => {
          suppressNextClick = false;
        }, 0);
        try {
          if (tableWrap.hasPointerCapture(panState.pointerId)) {
            tableWrap.releasePointerCapture(panState.pointerId);
          }
        } catch (_) {}
      }
      panState = null;
      tableWrap.classList.remove("is-panning");
    };

    tableWrap.addEventListener("pointerup", endPan);
    tableWrap.addEventListener("pointercancel", endPan);

    tableWrap.addEventListener("click", (e) => {
      if (suppressNextClick) {
        e.stopPropagation();
        e.preventDefault();
      }
    }, true);

    requestAnimationFrame(syncScrollAffordances);

    return shell;
  }

  function renderDefaultCard(row) {
    const rowId = getRowId(row);
    const isSelected = selectionEnabled && state.selectedIds.has(rowId);
    const inactive = typeof isRowInactive === "function" ? Boolean(isRowInactive(row)) : false;
    const actionMenuButton = buildRowActionMenu(row);

    const cardCheckbox = selectionEnabled
      ? (() => {
          const cb = el("input", {
            type: "checkbox",
            className: "table-checkbox",
            checked: isSelected,
            "aria-label": row?.name ? `تحديد ${row.name}` : "تحديد الكارت",
          });
          cb.addEventListener("click", (e) => e.stopPropagation());
          cb.addEventListener("change", () => toggleRowSelection(rowId));
          return el("span", { className: "card-select-wrap" }, [cb]);
        })()
      : null;

    let cardEl;
    if (typeof renderCard === "function") {
      cardEl = renderCard(row, { actionMenuButton, cardCheckbox, isInactive: inactive, isSelected, columns });
    } else {
      const primaryCol = allDataColumns().find((c) => c.primary) || allDataColumns()[0];
      const chipCol = allDataColumns().find((c) => c.headerChip && c !== primaryCol);
      const bodyCols = allDataColumns().filter(
        (c) => c !== primaryCol && c !== chipCol && !c.hideInCard
      );

      cardEl = el("article", {
        className: `data-card ${inactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                primaryCol
                  ? (typeof primaryCol.renderCardValue === "function"
                      ? primaryCol.renderCardValue(row)
                      : el("strong", { className: "data-card-title", text: String(row?.[primaryCol.key] ?? "") }))
                  : null,
              ]),
              chipCol
                ? el("div", { className: "data-card-chips" }, [
                    typeof chipCol.renderCell === "function"
                      ? chipCol.renderCell(row)
                      : el("span", { className: "header-chip", text: String(row?.[chipCol.key] ?? "") }),
                  ])
                : null,
            ]),
          ]),
          actionMenuButton ? el("div", { className: "data-card-menu" }, [actionMenuButton]) : null,
        ]),
        bodyCols.length > 0
          ? el("div", { className: "data-card-body" }, bodyCols.map((col) => {
              const valNode = typeof col.renderCardValue === "function"
                ? col.renderCardValue(row)
                : typeof col.renderCell === "function"
                  ? col.renderCell(row)
                  : el("span", { text: String(row?.[col.key] ?? "—") });

              return el("div", { className: "data-card-meta-row" }, [
                el("span", { className: "data-card-meta-label", text: `${col.label}:` }),
                el("div", { className: "data-card-meta-value" }, [valNode]),
              ]);
            }))
          : null,
        typeof isRowInactive === "function"
          ? el("div", { className: "data-card-footer" }, [
              el("span", {
                className: `card-status-pill ${inactive ? "card-status-pill--inactive" : "card-status-pill--active"}`,
              }, [
                el("span", { className: "card-status-dot", "aria-hidden": "true" }),
                el("span", { text: inactive ? "معطلة" : "نشطة" }),
              ]),
              enableRowDetails
                ? el("span", { className: "data-card-details-hint" }, [
                    el("span", { text: "التفاصيل" }),
                    createIcon("chevronLeft", { size: 13 }),
                  ])
                : null,
            ])
          : null,
      ]);
    }

    if (isSelected) cardEl.classList.add("data-card--selected");
    if (state.focusedRowId !== null && state.focusedRowId === rowId) {
      cardEl.classList.add("is-kbd-focused");
    }
    if (state.inspectingRowId !== null && state.inspectingRowId === rowId) {
      cardEl.classList.add("data-row-inspecting");
    }
    cardEl.dataset.rowId = String(rowId);
    bindClickableSurface(cardEl, row);
    return cardEl;
  }

  function renderCardsView(items) {
    const gridAttrs = { className: "data-cards-grid" };
    if (state.cardsPerRow && state.cardsPerRow !== "auto") {
      gridAttrs.dataset = { cols: state.cardsPerRow };
    }
    return el("div", gridAttrs, items.map((row) => renderDefaultCard(row)));
  }

  function renderDataViews() {
    if (!bodySlot) return;

    const { processed, pageInfo } = getPagedData();
    syncActiveDetailRowNav(processed.items);

    if (countSubtitleEl) {
      countSubtitleEl.textContent = `يعرض ${formatNumber(processed.filteredCount, 0)} من أصل ${formatNumber(processed.totalCount, 0)} ${itemLabel}`;
    }

    if (cardsSelectAllCheckbox) {
      const allPageSelected =
        pageInfo.pageItems.length > 0 &&
        pageInfo.pageItems.every((r) => state.selectedIds.has(getRowId(r)));
      const somePageSelected =
        !allPageSelected &&
        pageInfo.pageItems.some((r) => state.selectedIds.has(getRowId(r)));
      cardsSelectAllCheckbox.checked = allPageSelected;
      cardsSelectAllCheckbox.indeterminate = somePageSelected;
    }

    renderActiveFiltersBar();
    renderBulkBar(processed, pageInfo);
    clearChildren(bodySlot);

    if (state.loading && state.rows.length === 0) {
      if (paginationSlot) paginationSlot.hidden = true;
      bodySlot.appendChild(
        el("div", { className: "skeleton-list", "aria-label": "جاري التحميل" }, [
          el("div", { className: "skeleton-row" }),
          el("div", { className: "skeleton-row" }),
          el("div", { className: "skeleton-row" }),
          el("div", { className: "skeleton-row" }),
        ])
      );
      return;
    }

    if (state.error) {
      if (paginationSlot) paginationSlot.hidden = true;
      bodySlot.appendChild(
        el("div", { className: "empty-state" }, [
          el("div", { className: "empty-icon-box" }, [createIcon("alert", { size: 24 })]),
          el("p", { text: state.error, style: "color: var(--color-danger); font-weight: 700;" }),
          typeof onRetry === "function"
            ? el("button", {
                type: "button",
                className: "btn btn-primary",
                onClick: onRetry,
              }, [
                createIcon("refresh", { size: 16 }),
                el("span", { text: "إعادة المحاولة" }),
              ])
            : null,
        ])
      );
      return;
    }

    if (processed.items.length === 0) {
      if (paginationSlot) paginationSlot.hidden = true;
      const hasRawData = state.rows.length > 0;
      bodySlot.appendChild(
        el("div", { className: "empty-state" }, [
          el("div", { className: "empty-icon-box" }, [createIcon(icon, { size: 24 })]),
          el("p", { text: hasRawData ? emptyFilteredTitle : emptyTitle }),
          hasRawData
            ? el("button", {
                type: "button",
                className: "btn btn-secondary",
                text: "إعادة ضبط الفلاتر",
                onClick: clearAllFilters,
              })
            : typeof onCreateEmpty === "function"
              ? el("button", {
                  type: "button",
                  className: "btn btn-primary",
                  onClick: onCreateEmpty,
                }, [
                  createIcon("plus", { size: 16 }),
                  el("span", { text: emptyActionLabel }),
                ])
              : null,
        ])
      );
      return;
    }

    if (state.viewMode === "cards") {
      bodySlot.appendChild(renderCardsView(pageInfo.pageItems));
    } else {
      bodySlot.appendChild(renderTableView(pageInfo.pageItems));
    }

    renderPaginationBar(pageInfo);
  }

  function buildExcelMenuTrigger() {
    if (!excel) return null;
    const items = [
      {
        id: "export-xlsx",
        label: "تصدير Excel (.xlsx)",
        icon: "download",
        onSelect: handleExportXlsx,
      },
      {
        id: "export-csv",
        label: "تصدير CSV (UTF-8)",
        icon: "fileSpreadsheet",
        onSelect: handleExportCsv,
      },
    ];

    if (typeof excel.onCreateRow === "function") {
      items.push({
        id: "import-excel",
        label: "استيراد من Excel / CSV",
        icon: "upload",
        dividerBefore: true,
        onSelect: handleOpenImport,
      });
      items.push({
        id: "download-template",
        label: "تحميل نموذج Excel فارغ",
        icon: "clipboardList",
        onSelect: handleDownloadTemplate,
      });
    }

    const triggerBtn = createActionMenuTrigger({
      items,
      ariaLabel: "أدوات استيراد وتصدير Excel",
      title: "استيراد وتصدير ملفات Excel",
      buttonClass: "header-util-btn excel-menu-btn",
    });

    clearChildren(triggerBtn);
    triggerBtn.appendChild(createIcon("fileSpreadsheet", { size: 16 }));
    setTooltip(triggerBtn, "أدوات Excel (تصدير E / استيراد I)", "E");
    return triggerBtn;
  }

  function buildElement() {
    quickSelectMap.clear();

    countSubtitleEl = el("p", { className: "panel-subtitle", text: "" });

    filterToggleDotEl = el("span", { className: "header-util-dot", hidden: true, "aria-hidden": "true" });
    filterToggleBtnEl = el("button", {
      type: "button",
      className: "header-util-btn header-util-btn--filter",
      "aria-label": "إظهار أو إخفاء شريط البحث والتصفية",
      "aria-expanded": String(state.toolbarOpen),
      onClick: () => setToolbarOpen(!state.toolbarOpen, { focusSearch: !state.toolbarOpen }),
    }, [
      createIcon("search", { size: 16 }),
      filterToggleDotEl,
    ]);
    setTooltip(filterToggleBtnEl, "بحث وتصفية", "/");

    viewToggleBtnEl = el("button", {
      type: "button",
      className: "header-util-btn",
      "aria-label": "التبديل إلى عرض الكروت",
      onClick: () => setViewMode(state.viewMode === "table" ? "cards" : "table"),
    }, [createIcon(state.viewMode === "table" ? "cards" : "table", { size: 16 })]);
    setTooltip(viewToggleBtnEl, "التبديل إلى عرض الكروت", "V");

    const excelMenuBtn = buildExcelMenuTrigger();

    const printBtnEl = print !== false
      ? el("button", {
          type: "button",
          className: "header-util-btn",
          "aria-label": "طباعة البيانات",
          onClick: () => openPrintModal(),
        }, [createIcon("printer", { size: 16 })])
      : null;
    if (printBtnEl) {
      setTooltip(printBtnEl, "معاينة وطباعة التقرير", "P");
    }

    refreshBtnEl = typeof onRefresh === "function"
      ? el("button", {
          type: "button",
          className: "header-util-btn",
          "aria-label": "تحديث البيانات",
          onClick: async (e) => {
            const btn = e.currentTarget;
            if (btn.classList.contains("btn-refreshing")) return;
            btn.classList.add("btn-refreshing");
            try {
              await onRefresh();
            } finally {
              btn.classList.remove("btn-refreshing");
            }
          },
        }, [createIcon("refresh", { size: 16 })])
      : null;
    if (refreshBtnEl) {
      setTooltip(refreshBtnEl, "تحديث البيانات", "R");
    }

    const utilsGroup = el("div", {
      className: "header-utils-group",
      role: "group",
      "aria-label": "أدوات البحث والعرض والبيانات",
      onPointerup: (e) => {
        if (e.pointerType !== "touch") return;
        const btn = e.target?.closest?.("button");
        if (btn) {
          // Avoid sticky focus ring after touch tap on mobile browsers
          requestAnimationFrame(() => btn.blur());
        }
      },
    }, [
      filterToggleBtnEl,
      viewToggleBtnEl,
      refreshBtnEl,
      excelMenuBtn,
      printBtnEl,
    ]);

    quickEntryGridBtnEl = quickEntryEnabled
      ? el("button", {
          type: "button",
          className: "btn btn-secondary btn-compact-tool",
          onClick: () => openBatchQuickEntryGrid(),
        }, [
          createIcon("table", { size: 15 }),
          el("span", { text: "إدخال متعدد" }),
        ])
      : null;
    if (quickEntryGridBtnEl) {
      setTooltip(quickEntryGridBtnEl, "فتح جدول الإدخال الجماعي ولصق مئات السطور من Excel", "Shift+Q");
    }

    quickEntryBtnEl = quickEntryEnabled
      ? el("button", {
          type: "button",
          className: "btn btn-secondary btn-compact-tool qe-toggle-btn",
          "aria-pressed": "false",
          onClick: () => toggleQuickEntryBar(),
        }, [
          createIcon("spark", { size: 15 }),
          el("span", { text: "إدخال سريع" }),
        ])
      : null;
    if (quickEntryBtnEl) {
      setTooltip(quickEntryBtnEl, "تشغيل شريط الإدخال السريع المتواصل", "Q");
    }

    const primaryBtn = primaryAction
      ? el("button", {
          type: "button",
          className: "btn btn-primary btn-compact-primary",
          onClick: primaryAction.onClick,
        }, [
          primaryAction.icon ? createIcon(primaryAction.icon, { size: 16 }) : null,
          el("span", { text: primaryAction.label }),
        ])
      : null;
    if (primaryBtn) {
      setTooltip(primaryBtn, primaryAction.label, "N");
    }

    searchInputEl = el("input", {
      id: searchInputId || undefined,
      className: "input input-search input-search-clearable",
      type: "text",
      placeholder: searchPlaceholder,
      value: state.search,
    });
    setTooltip(searchInputEl, "بحث فوري في جميع الحقول", "/");
    searchInputEl.addEventListener("input", () => {
      state.search = searchInputEl.value;
      state.page = 1;
      syncToolbarControls();
      renderDataViews();
    });

    searchClearBtn = el("button", {
      type: "button",
      className: "search-clear-btn",
      "aria-label": "مسح البحث",
      hidden: !state.search,
      onClick: () => {
        state.search = "";
        state.page = 1;
        searchInputEl.value = "";
        searchInputEl.focus({ preventScroll: true });
        syncToolbarControls();
        renderDataViews();
      },
    }, [createIcon("close", { size: 14 })]);
    setTooltip(searchClearBtn, "مسح نص البحث", "X");

    const quickFilterNodes = quickFilterColumns.map((col) => {
      const options = Array.isArray(col.filterOptions) ? col.filterOptions : [];
      const placeholder = col.quickFilterAllLabel || `كل ${col.label}`;
      const multi = createMultiSelect({
        options,
        values: [],
        placeholder,
        searchPlaceholder: `ابحث في ${col.label}...`,
        selectAllLabel: "تحديد الكل",
        clearLabel: "إلغاء الكل",
        showSearch: "auto",
        className: "toolbar-quick-filter",
        ariaLabel: `تصفية حسب ${col.label}`,
        onOpen: () => {
          closeActiveActionMenu();
          closeFilterPopover();
          closeColumnsPopover();
          for (const [otherKey, otherEntry] of quickSelectMap.entries()) {
            if (otherKey !== col.key) otherEntry.control?.close?.();
          }
        },
        onChange: (rawValues) => {
          if (!Array.isArray(rawValues) || rawValues.length === 0) {
            setColumnFilter(col.key, null);
            return;
          }
          // Read fresh options so dynamic option updates preserve typed values (e.g. booleans)
          const freshOptions = columns.find((c) => c.key === col.key)?.filterOptions;
          const optList = Array.isArray(freshOptions) ? freshOptions : options;
          const typedValues = rawValues.map((val) => {
            const matched = optList.find((o) => String(o.value) === String(val));
            return matched ? matched.value : val;
          });
          setColumnFilter(col.key, {
            operator: "in",
            values: typedValues,
          });
        },
      });

      const optsSig = options.map((opt) => `${String(opt.value)}::${opt.label}`).join("\n");
      quickSelectMap.set(col.key, { control: multi, optsSig });
      setTooltip(multi.element, `تصفية حسب ${col.label}`);
      return multi.element;
    });

    let sortControlWrap = null;
    if (sortableColumns.length > 0) {
      sortTriggerLabel = el("span", { className: "sort-trigger-label", text: "بدون ترتيب" });
      sortTriggerBtn = el("button", {
        type: "button",
        className: "joined-sort-trigger",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        "aria-label": "ترتيب حسب العمود",
        onClick: (e) => {
          e.stopPropagation();
          openSortMenu();
        },
      }, [
        sortTriggerLabel,
        createIcon("chevronDown", { size: 14 }),
      ]);
      setTooltip(sortTriggerBtn, "اختيار عمود الترتيب", "S");

      sortDirBtn = el("button", {
        type: "button",
        className: "joined-dir-btn",
        "aria-label": "عكس اتجاه الترتيب",
        onClick: () => {
          if (!state.sort?.key) return;
          setSort(state.sort.key, state.sort.direction === "asc" ? "desc" : "asc");
        },
      });

      sortControlWrap = el("div", { className: "joined-sort-control" }, [
        sortTriggerBtn,
        sortDirBtn,
      ]);
    }

    if (selectionEnabled) {
      cardsSelectAllCheckbox = el("input", {
        type: "checkbox",
        className: "table-checkbox",
        "aria-label": "تحديد الكل في الصفحة",
      });
      cardsSelectAllCheckbox.addEventListener("change", () => {
        const { pageInfo } = getPagedData();
        togglePageSelection(pageInfo.pageItems, cardsSelectAllCheckbox.checked);
      });
      cardsSelectAllWrap = el("label", { className: "cards-select-all-pill", hidden: true }, [
        cardsSelectAllCheckbox,
        el("span", { text: "تحديد الكل" }),
      ]);
    }

    cardsColsSelect = el("select", {
      className: "select select-compact cards-cols-select",
      "aria-label": "عدد الكروت في كل صف",
      hidden: state.viewMode !== "cards",
    }, [
      el("option", { value: "auto", text: "كروت/صف: تلقائي", selected: state.cardsPerRow === "auto" }),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
        el("option", {
          value: String(n),
          text: `${formatNumber(n, 0)} كارت / صف`,
          selected: state.cardsPerRow === String(n),
        })
      ),
    ]);
    cardsColsSelect.addEventListener("change", () => {
      state.cardsPerRow = cardsColsSelect.value || "auto";
      writeStoredCardsCols(id, state.cardsPerRow);
      renderDataViews();
    });

    setTooltip(cardsColsSelect, "عدد الكروت في كل صف");

    filterBadgeEl = el("span", { className: "filter-count-badge", hidden: true });
    filterBtnEl = el("button", {
      type: "button",
      className: "btn btn-secondary toolbar-filter-btn",
      hidden: filterableColumns.length === 0,
      onClick: (e) => openColumnFilterPopover(e.currentTarget, null),
    }, [
      createIcon("slidersHorizontal", { size: 15 }),
      el("span", { text: "تصفية" }),
      filterBadgeEl,
    ]);
    setTooltip(filterBtnEl, "تصفية لكل الأعمدة", "F");

    clearFiltersBtnEl = el("button", {
      type: "button",
      className: "btn btn-ghost btn-sm toolbar-clear-filters-btn",
      hidden: true,
      onClick: clearColumnFilters,
    }, [
      createIcon("close", { size: 13 }),
      el("span", { text: "إلغاء التصفية" }),
    ]);
    setTooltip(clearFiltersBtnEl, "إلغاء تصفية الأعمدة");

    columnsBtnEl = el("button", {
      type: "button",
      className: "btn btn-secondary toolbar-columns-btn",
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      onClick: (e) => {
        e.stopPropagation();
        openColumnsPopover();
      },
    }, [
      createIcon("table", { size: 15 }),
      el("span", { text: "الأعمدة" }),
    ]);
    setTooltip(columnsBtnEl, "إظهار أو إخفاء الأعمدة");

    toolbarEl = el("div", {
      className: `toolbar toolbar--${state.viewMode}`,
      hidden: !state.toolbarOpen,
    }, [
      el("div", { className: "search-field-wrap" }, [
        el("span", { className: "search-field-icon" }, [createIcon("search", { size: 16 })]),
        searchInputEl,
        searchClearBtn,
      ]),
      el("div", { className: "toolbar-controls" }, [
        clearFiltersBtnEl,
        cardsSelectAllWrap,
        cardsColsSelect,
        ...quickFilterNodes,
        filterBtnEl,
        columnsBtnEl,
        sortControlWrap,
        ...toolbarActions,
      ]),
    ]);

    activeFiltersSlot = el("div", { hidden: true });
    bulkBarSlot = el("div", { hidden: true });
    quickEntrySlot = el("div", { hidden: true });
    bodySlot = el("div");
    paginationSlot = el("div", { hidden: true });

    rootEl = el("section", { className: "panel" }, [
      el("div", { className: "panel-header" }, [
        el("div", { className: "panel-title-group" }, [
          el("span", { className: "panel-title-icon" }, [createIcon(icon, { size: 19 })]),
          el("div", {}, [
            el("h2", { className: "panel-title", text: title }),
            countSubtitleEl,
          ]),
        ]),
        el("div", { className: "panel-header-actions" }, [
          utilsGroup,
          (quickEntryGridBtnEl || quickEntryBtnEl || primaryBtn)
            ? el("span", { className: "header-actions-divider", "aria-hidden": "true" })
            : null,
          el("div", { className: "header-tools-group" }, [
            quickEntryGridBtnEl,
            quickEntryBtnEl,
            primaryBtn,
          ]),
        ]),
      ]),
      toolbarEl,
      activeFiltersSlot,
      bulkBarSlot,
      quickEntrySlot,
      bodySlot,
      paginationSlot,
    ]);

    registerTableShortcuts();
    syncToolbarControls();
    renderDataViews();
    return rootEl;
  }

  function moveRowFocus(delta) {
    const { pageInfo } = getPagedData();
    const items = pageInfo.pageItems;
    if (items.length === 0) return;

    const currentIdx = items.findIndex((r) => getRowId(r) === state.focusedRowId);
    let nextIdx;
    if (currentIdx < 0) {
      nextIdx = delta > 0 ? 0 : items.length - 1;
    } else {
      nextIdx = Math.max(0, Math.min(items.length - 1, currentIdx + delta));
    }

    const nextRow = items[nextIdx];
    const nextId = getRowId(nextRow);
    state.focusedRowId = nextId;
    renderDataViews();
    const node = bodySlot?.querySelector(`[data-row-id="${CSS.escape(String(nextId))}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }

  function registerTableShortcuts() {
    while (shortcutCleanups.length > 0) {
      shortcutCleanups.pop()?.();
    }

    const prefix = `table.${id}`;
    const reg = (subId, cfg) => {
      shortcutCleanups.push(shortcutManager.register(`${prefix}.${subId}`, {
        scope: "table",
        ...cfg,
        when: (e) => rootEl?.isConnected && (!cfg.when || cfg.when(e)),
      }));
    };

    reg("search", {
      keys: "/",
      altKeys: ["Ctrl+K"],
      label: "التركيز على مربع البحث",
      category: "الجدول والبيانات",
      allowInInput: true,
      when: (e) => {
        if (e.ctrlKey || e.metaKey) return true;
        return document.activeElement !== searchInputEl && !e.target?.closest?.("input, textarea, select");
      },
      handler: () => {
        setToolbarOpen(true, { focusSearch: true });
      },
    });

    if (primaryAction?.onClick) {
      reg("new", {
        keys: "N",
        altKeys: ["Alt+N"],
        label: primaryAction.label || "إضافة سجل جديد",
        category: "الجدول والبيانات",
        handler: () => primaryAction.onClick(),
      });
    }

    if (quickEntryEnabled) {
      reg("quickEntry", {
        keys: "Q",
        altKeys: ["Alt+Q"],
        label: "تشغيل / إغلاق الإدخال السريع المتواصل",
        category: "الإدخال السريع",
        handler: () => toggleQuickEntryBar(),
      });
      reg("quickEntryGrid", {
        keys: "Shift+Q",
        label: "فتح جدول الإدخال الجماعي (لصق Excel)",
        category: "الإدخال السريع",
        handler: () => openBatchQuickEntryGrid(),
      });
    }

    if (typeof onRefresh === "function") {
      reg("refresh", {
        keys: "R",
        altKeys: ["Alt+R"],
        label: "تحديث البيانات",
        category: "الجدول والبيانات",
        handler: () => refreshBtnEl?.click(),
      });
    }

    reg("toggleView", {
      keys: "V",
      altKeys: ["Alt+V"],
      label: "التبديل بين عرض الجدول والكروت",
      category: "الجدول والبيانات",
      handler: () => setViewMode(state.viewMode === "table" ? "cards" : "table"),
    });

    if (filterableColumns.length > 0) {
      reg("filter", {
        keys: "F",
        altKeys: ["Alt+F"],
        label: "فتح نافذة التصفية",
        category: "الجدول والبيانات",
        handler: () => {
        setToolbarOpen(true);
        openColumnFilterPopover(filterBtnEl, null);
      },
      });
    }

    if (sortableColumns.length > 0) {
      reg("sort", {
        keys: "S",
        altKeys: ["Alt+S"],
        label: "فتح قائمة الترتيب",
        category: "الجدول والبيانات",
        handler: () => openSortMenu(),
      });
    }

    if (print !== false) {
      reg("print", {
        keys: "P",
        altKeys: ["Alt+P"],
        label: "معاينة وطباعة البيانات",
        category: "الطباعة والتصدير",
        handler: () => openPrintModal(),
      });
    }

    if (excel) {
      reg("export", {
        keys: "E",
        altKeys: ["Alt+E"],
        label: "تصدير البيانات إلى Excel",
        category: "Excel والاستيراد",
        handler: () => handleExportXlsx(),
      });
      if (typeof excel.onCreateRow === "function") {
        reg("import", {
          keys: "I",
          altKeys: ["Alt+I"],
          label: "استيراد بيانات من Excel",
          category: "Excel والاستيراد",
          handler: () => handleOpenImport(),
        });
      }
    }

    reg("clearFilters", {
      keys: "X",
      altKeys: ["Alt+X"],
      label: "مسح جميع الفلاتر والبحث",
      category: "الجدول والبيانات",
      when: () => Boolean(state.search || Object.keys(state.filters).length > 0),
      handler: () => clearAllFilters(),
    });

    if (selectionEnabled) {
      reg("selectAll", {
        keys: "Ctrl+A",
        label: "تحديد كل الصفوف في الصفحة الحالية",
        category: "التحديد والتنقل",
        handler: () => {
          const { pageInfo } = getPagedData();
          togglePageSelection(pageInfo.pageItems, true);
        },
      });
      if (typeof onBulkDelete === "function") {
        reg("bulkDelete", {
          keys: "Delete",
          label: "حذف الصفوف المحددة",
          category: "التحديد والتنقل",
          when: () => state.selectedIds.size > 0,
          handler: () => handleBulkDeleteClick(),
        });
      }
    }

    reg("nextRow", {
      keys: "ArrowDown",
      altKeys: ["J"],
      label: "الانتقال للصف التالي",
      category: "التحديد والتنقل",
      handler: () => moveRowFocus(1),
    });

    reg("prevRow", {
      keys: "ArrowUp",
      altKeys: ["K"],
      label: "الانتقال للصف السابق",
      category: "التحديد والتنقل",
      handler: () => moveRowFocus(-1),
    });

    reg("openFocusedRow", {
      keys: "Enter",
      label: "عرض تفاصيل الصف المحدد",
      category: "التحديد والتنقل",
      when: () => state.focusedRowId !== null && state.rows.some((r) => getRowId(r) === state.focusedRowId),
      handler: () => {
        const row = state.rows.find((r) => getRowId(r) === state.focusedRowId);
        if (row) openRowDetailsModal(row);
      },
    });

    if (selectionEnabled) {
      reg("toggleFocusedSelect", {
        keys: "Space",
        label: "تحديد / إلغاء تحديد الصف الحالي",
        category: "التحديد والتنقل",
        when: () => state.focusedRowId !== null,
        handler: () => toggleRowSelection(state.focusedRowId),
      });
    }

    if (paginationEnabled) {
      reg("prevPage", {
        keys: "PageUp",
        label: "الصفحة السابقة",
        category: "التحديد والتنقل",
        when: () => state.page > 1,
        handler: () => {
          state.page -= 1;
          renderDataViews();
        },
      });
      reg("nextPage", {
        keys: "PageDown",
        label: "الصفحة التالية",
        category: "التحديد والتنقل",
        when: () => {
          const { pageInfo } = getPagedData();
          return state.page < pageInfo.totalPages;
        },
        handler: () => {
          state.page += 1;
          renderDataViews();
        },
      });
    }

    reg("escapeClear", {
      keys: "Escape",
      label: "إلغاء التحديد أو إغلاق الإدخال السريع",
      category: "التحديد والتنقل",
      when: () => state.selectedIds.size > 0 || state.quickEntryOpen || state.focusedRowId !== null,
      handler: () => {
        if (state.selectedIds.size > 0) {
          clearSelection();
        } else if (state.quickEntryOpen) {
          toggleQuickEntryBar(false);
        } else if (state.focusedRowId !== null) {
          state.focusedRowId = null;
          renderDataViews();
        }
      },
    });
  }

  return {
    get element() {
      if (!rootEl) buildElement();
      return rootEl;
    },
    setData(rows, { loading = false, error = null } = {}) {
      state.rows = Array.isArray(rows) ? rows : [];
      state.loading = Boolean(loading);
      state.error = error;
      pruneSelection();
      if (rootEl) {
        syncToolbarControls();
        renderDataViews();
      }
    },
    setLoading(loading) {
      state.loading = Boolean(loading);
      if (rootEl) renderDataViews();
    },
    setViewMode,
    setSearch,
    setColumnFilter,
    clearAllFilters,
    clearSelection,
    openRowDetailsModal,
    openPrintModal,
    toggleQuickEntryBar,
    openBatchQuickEntryGrid,
    destroy() {
      while (shortcutCleanups.length > 0) {
        shortcutCleanups.pop()?.();
      }
      for (const entry of quickSelectMap.values()) {
        entry.control?.destroy?.();
      }
      quickSelectMap.clear();
      clearQuickEntryInlineCleanup();
      closeFilterPopover();
      closeColumnsPopover();
      closeActiveActionMenu();
      if (typeof window !== "undefined") {
        window.removeEventListener("mes:close-popovers", onExternalPopoverClose);
      }
    },
  };
}
