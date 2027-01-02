import { clearChildren, el } from "../utils/dom.js";
import { formatDateDmy, formatNumber, parseDateToIso } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import {
  applyQuickEntryPasteMatrix,
  buildQuickEntryDefaults,
  clearQuickEntryRange,
  deleteQuickEntryRows,
  fillDownQuickEntryRange,
  getQuickEntryFieldOptions,
  isCellInRange,
  isQuickEntryFieldReadOnly,
  isQuickEntryRowEmpty,
  normalizeSelectionRange,
  parseClipboardGridText,
  resolveQuickEntryEnumOption,
  runConcurrentBatchSave,
  serializeQuickEntryRangeTsv,
  validateQuickEntryBatch,
} from "../utils/quickEntryEngine.js";
import { resolveExistingRecord, scanMissingEntities } from "../utils/missingEntitiesEngine.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { openMissingEntitiesWizardModal } from "./missingEntitiesWizardModal.js";
import { getTopOverlayZIndex, isElementInTopModal, openModal } from "./modal.js";
import { createMultiSelect } from "./multiSelect.js";
import { createSearchableSelect } from "./searchableSelect.js";
import { setTooltip } from "./tooltip.js";
import { showToast } from "./toast.js";

/**
 * نافذة الإدخال الجماعي السريع بنمط جدول البيانات (Spreadsheet Batch Quick-Entry Grid)
 * تدعم:
 * - اللصق المباشر من Excel / Google Sheets (Ctrl+V) لمئات أو آلاف الصفوف
 * - التنقل بالأسهم و Enter و Tab بين الخلايا
 * - تكرار السطر بـ Ctrl+D
 * - التحقق الفوري من التكرار والحقول المطلوبة قبل الحفظ
 * - الحفظ المتوازي السريع مع شريط التقدم
 */

export function openQuickEntryGridModal({
  title = "إدخال سريع متعدد (جدول)",
  fields = [],
  existingRows = [],
  validateRecord = null,
  onFieldChange = null,
  onCreateRow = null,
  onBatchSave = null,
  onComplete = null,
  missingEntities = null,
  saveLabel = "حفظ الكل",
  saveTooltip = "حفظ جميع الصفوف الصالحة",
  successMessage = null,
  toolbarExtraControls = null,
  stackKey = null,
  concurrency = 6,
  initialRowCount = 8,
} = {}) {
  if (!Array.isArray(fields) || fields.length === 0 || (typeof onCreateRow !== "function" && typeof onBatchSave !== "function")) {
    return () => {};
  }

  let rows = Array.from({ length: initialRowCount }, () => buildQuickEntryDefaults(fields));
  let saving = false;
  let lastValidation = [];
  let activeRowIdx = 0;
  const revealedRows = new Set();
  const unmatchedRawByRow = new WeakMap(); // rowObj -> Map<fieldKey, rawText>
  const sessionAliasMap = new Map();
  let lastMissingScan = { entries: [], summary: { total: 0 } };
  let selAnchor = null;
  let selFocus = null;
  let isDraggingSelection = false;
  let dragMode = "cell"; // "cell" | "row" | "col"

  const missingBannerEl = el("div", { className: "mew-notice-bar", hidden: true });
  const missingBannerTextEl = el("div", { className: "mew-notice-bar__text" });
  const missingWizardBtnLabel = el("span");
  const missingWizardBtn = el("button", {
    type: "button",
    className: "btn btn-primary btn-sm",
    onClick: () => openMissingWizard(),
  }, [createIcon("spark", { size: 14 }), missingWizardBtnLabel]);
  missingBannerEl.append(missingBannerTextEl, missingWizardBtn);
  let lastMissingBannerSignature = "";
  const summaryEl = el("div", { className: "qe-grid-summary" });
  const selectionActionsEl = el("div", { className: "qe-selection-actions", hidden: true });
  const progressWrap = el("div", { className: "qe-progress-wrap", hidden: true });
  const progressFill = el("div", { className: "qe-progress-fill" });
  const progressText = el("span", { className: "qe-progress-text" });
  progressWrap.appendChild(el("div", { className: "qe-progress-track" }, [progressFill]));
  progressWrap.appendChild(progressText);

  const tbody = el("tbody");
  const cellCleanups = [];

  function cleanupCellControls() {
    while (cellCleanups.length > 0) {
      try {
        cellCleanups.pop()();
      } catch {
        // ignore cleanup error
      }
    }
  }

  function advanceFromCell(rowIdx, colIdx) {
    const rowData = rows[rowIdx];
    let nextCol = colIdx + 1;
    while (nextCol < fields.length && isQuickEntryFieldReadOnly(fields[nextCol], rowData)) {
      nextCol += 1;
    }
    if (nextCol < fields.length) {
      setSelection({ row: rowIdx, col: nextCol });
      focusCell(rowIdx, nextCol);
      return;
    }
    if (rowIdx + 1 >= rows.length) {
      appendRows(1);
    }
    const nextRowData = rows[rowIdx + 1];
    let firstEditable = 0;
    while (firstEditable < fields.length && isQuickEntryFieldReadOnly(fields[firstEditable], nextRowData)) {
      firstEditable += 1;
    }
    const targetCol = firstEditable < fields.length ? firstEditable : 0;
    setSelection({ row: rowIdx + 1, col: targetCol });
    focusCell(rowIdx + 1, targetCol);
  }

  const saveAllBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
  }, [createIcon("check", { size: 15 }), el("span", { text: saveLabel })]);
  setTooltip(saveAllBtn, saveTooltip, "Ctrl+Enter");

  const addRowsBtn = el("button", {
    type: "button",
    className: "btn btn-secondary btn-sm",
  }, [createIcon("plus", { size: 14 }), el("span", { text: "إضافة 10 صفوف" })]);
  setTooltip(addRowsBtn, "إضافة 10 صفوف فارغة للجدول");

  const clearEmptyBtn = el("button", {
    type: "button",
    className: "btn btn-ghost btn-sm",
    text: "تنظيف الفارغ",
  });
  setTooltip(clearEmptyBtn, "إزالة الصفوف الفارغة الزائدة");

  const clearSelectedBtn = el("button", {
    type: "button",
    className: "btn btn-secondary btn-sm",
    text: "مسح المحدد",
  });
  setTooltip(clearSelectedBtn, "مسح محتوى الخلايا المحددة", "Delete");

  const fillDownBtn = el("button", {
    type: "button",
    className: "btn btn-secondary btn-sm",
    text: "تعبئة لأسفل",
  });
  setTooltip(fillDownBtn, "نسخ قيم الصف الأول في التحديد إلى باقي الصفوف المحددة", "Ctrl+D");

  const deleteSelectedRowsBtn = el("button", {
    type: "button",
    className: "btn btn-ghost btn-sm",
    text: "حذف الصفوف المحددة",
  });
  setTooltip(deleteSelectedRowsBtn, "حذف الصفوف التي يشملها التحديد نهائياً");

  selectionActionsEl.append(clearSelectedBtn, fillDownBtn, deleteSelectedRowsBtn);

  function getSelectionRange() {
    if (!selAnchor || !selFocus) return null;
    const maxRow = Math.max(0, rows.length - 1);
    const maxCol = Math.max(0, fields.length - 1);
    return normalizeSelectionRange(
      {
        row: Math.max(0, Math.min(maxRow, selAnchor.row)),
        col: Math.max(0, Math.min(maxCol, selAnchor.col)),
      },
      {
        row: Math.max(0, Math.min(maxRow, selFocus.row)),
        col: Math.max(0, Math.min(maxCol, selFocus.col)),
      }
    );
  }

  function hasMultiSelection() {
    const range = getSelectionRange();
    return Boolean(range && (range.r2 > range.r1 || range.c2 > range.c1));
  }

  function syncSelectionUI() {
    const range = getSelectionRange();
    const isMulti = hasMultiSelection();

    const cellTds = tbody.querySelectorAll("td.qe-cell-td");
    cellTds.forEach((td) => {
      const r = Number(td.dataset.row);
      const c = Number(td.dataset.col);
      const inRange = isMulti && isCellInRange(r, c, range);
      const isAnchor = Boolean(selAnchor && selAnchor.row === r && selAnchor.col === c && isMulti);
      td.classList.toggle("is-selected", inRange);
      td.classList.toggle("is-selection-anchor", isAnchor);
    });

    const rowHeaders = tbody.querySelectorAll("td.qe-col-num[data-row-select]");
    rowHeaders.forEach((td) => {
      const r = Number(td.dataset.rowSelect);
      const fullRowSelected = Boolean(
        isMulti && range && r >= range.r1 && r <= range.r2 && range.c1 === 0 && range.c2 === fields.length - 1
      );
      td.classList.toggle("is-selected-header", fullRowSelected);
    });

    const colHeaders = table?.querySelectorAll("thead th[data-col-idx]") || [];
    colHeaders.forEach((th) => {
      const c = Number(th.dataset.colIdx);
      const fullColSelected = Boolean(
        isMulti && range && c >= range.c1 && c <= range.c2 && range.r1 === 0 && range.r2 === rows.length - 1
      );
      th.classList.toggle("is-selected-header", fullColSelected);
    });

    selectionActionsEl.hidden = !isMulti;
    fillDownBtn.hidden = !(range && range.r2 > range.r1);

    const existingPill = summaryEl.querySelector(".qe-stat-pill--selection");
    if (isMulti && range) {
      const rowCount = range.r2 - range.r1 + 1;
      const colCount = range.c2 - range.c1 + 1;
      const cellCount = rowCount * colCount;
      const text = colCount === fields.length
        ? `محدد: ${formatNumber(rowCount, 0)} صف`
        : `محدد: ${formatNumber(cellCount, 0)} خلية`;
      if (existingPill) {
        existingPill.textContent = text;
      } else {
        summaryEl.appendChild(el("span", { className: "qe-stat-pill qe-stat-pill--selection", text }));
      }
    } else if (existingPill) {
      existingPill.remove();
    }
  }

  function clearSelection() {
    selAnchor = null;
    selFocus = null;
    syncSelectionUI();
  }

  function setSelection(anchor, focus = anchor) {
    selAnchor = anchor;
    selFocus = focus;
    syncSelectionUI();
  }

  function handleClearSelectedRange() {
    const range = getSelectionRange();
    if (!range) return;
    const cleared = clearQuickEntryRange(rows, fields, range, { onFieldChange });
    if (cleared > 0) {
      renderBody({ forceRevealAll: true });
      syncSelectionUI();
      showToast(`تم مسح ${formatNumber(cleared, 0)} خلية محددة.`, "info", 2000);
    }
  }

  function handleFillDownSelectedRange() {
    const range = getSelectionRange();
    if (!range || range.r2 <= range.r1) return;
    const updated = fillDownQuickEntryRange(rows, fields, range, { onFieldChange });
    if (updated > 0) {
      for (let r = range.r1; r <= range.r2; r++) {
        revealedRows.add(r);
      }
      renderBody({ forceRevealAll: true });
      syncSelectionUI();
      showToast(`تمت تعبئة ${formatNumber(range.r2 - range.r1, 0)} صفوف لأسفل بنجاح.`, "info", 2200);
    }
  }

  function handleDeleteSelectedRows() {
    const range = getSelectionRange();
    if (!range) return;
    const deletedCount = range.r2 - range.r1 + 1;
    deleteQuickEntryRows(rows, fields, range.r1, range.r2);
    const nextRow = Math.min(range.r1, rows.length - 1);
    selAnchor = { row: nextRow, col: 0 };
    selFocus = { row: nextRow, col: 0 };
    renderBody();
    focusCell(nextRow, 0);
    showToast(`تم حذف ${formatNumber(deletedCount, 0)} صف.`, "info", 2200);
  }

  async function handleCopySelectedRange() {
    const range = getSelectionRange();
    if (!range) return false;
    const tsv = serializeQuickEntryRangeTsv(rows, fields, range);
    if (!tsv && tsv !== "") return false;
    try {
      await navigator.clipboard.writeText(tsv);
      const count = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1);
      showToast(`تم نسخ ${formatNumber(count, 0)} خلية إلى الحافظة.`, "info", 1800);
      return true;
    } catch (_) {
      return false;
    }
  }

  function getCellInput(rowIdx, colIdx) {
    return tbody.querySelector(
      `.qe-cell-input[data-row="${rowIdx}"][data-col="${colIdx}"], .segmented-toggle[data-row="${rowIdx}"][data-col="${colIdx}"]`
    );
  }

  function focusCell(rowIdx, colIdx) {
    requestAnimationFrame(() => {
      const target = getCellInput(rowIdx, colIdx);
      if (target) {
        target.focus({ preventScroll: false });
        if (typeof target.select === "function" && target.tagName === "INPUT" && target.type !== "checkbox") {
          target.select();
        }
      }
    });
  }

  function runValidationAndSyncSummary({ forceRevealAll = false } = {}) {
    lastValidation = validateQuickEntryBatch(rows, {
      fields,
      existingRows,
      validateRecord,
    });

    if (forceRevealAll) {
      lastValidation.forEach((res, idx) => {
        if (!res.empty) revealedRows.add(idx);
      });
    }

    const nonEmpty = lastValidation.filter((r) => !r.empty);
    const validCount = nonEmpty.filter((r) => r.valid).length;
    const visibleErrorCount = lastValidation.filter(
      (res, idx) => !res.empty && !res.valid && (forceRevealAll || (idx !== activeRowIdx && revealedRows.has(idx)))
    ).length;

    clearChildren(summaryEl);
    summaryEl.appendChild(
      el("span", { className: "qe-stat-pill qe-stat-pill--ready", text: `جاهز للحفظ: ${formatNumber(validCount, 0)}` })
    );
    if (visibleErrorCount > 0) {
      summaryEl.appendChild(
        el("span", { className: "qe-stat-pill qe-stat-pill--error", text: `أخطاء: ${formatNumber(visibleErrorCount, 0)}` })
      );
    }

    // Update row error states without rebuilding DOM (preserves focus!)
    const trNodes = tbody.querySelectorAll("tr");
    lastValidation.forEach((res, idx) => {
      const tr = trNodes[idx];
      if (!tr) return;
      const showError = !res.empty && !res.valid && (forceRevealAll || (idx !== activeRowIdx && revealedRows.has(idx)));
      const errCell = tr.querySelector(".qe-row-status");
      tr.classList.toggle("qe-row--invalid", showError);
      tr.classList.toggle("qe-row--valid", !res.empty && res.valid);
      if (errCell) {
        clearChildren(errCell);
        if (showError) {
          const badge = el("span", { className: "qe-row-error-badge", text: "خطأ" });
          setTooltip(badge, res.error);
          errCell.appendChild(badge);
        } else if (!res.empty && res.valid) {
          const okIcon = el("span", { className: "qe-row-ok-badge" }, [createIcon("check", { size: 13 })]);
          setTooltip(okIcon, "صف صالح وجاهز للحفظ");
          errCell.appendChild(okIcon);
        } else {
          errCell.appendChild(el("span", { className: "qe-row-empty-dot", text: "—" }));
        }
      }
    });

    saveAllBtn.disabled = saving || validCount === 0;
    syncSelectionUI();
    syncMissingBanner();
  }

  function getRowUnmatchedMap(rowObj) {
    if (!rowObj || typeof rowObj !== "object") return null;
    return unmatchedRawByRow.get(rowObj) || null;
  }

  function setRowUnmatchedValue(rowObj, fieldKey, rawValue) {
    if (!rowObj || !fieldKey) return;
    let map = unmatchedRawByRow.get(rowObj);
    if (!map) {
      map = new Map();
      unmatchedRawByRow.set(rowObj, map);
    }
    const clean = String(rawValue ?? "").trim();
    if (clean) map.set(fieldKey, clean);
    else map.delete(fieldKey);
  }

  function clearRowUnmatchedValue(rowObj, fieldKey) {
    const map = getRowUnmatchedMap(rowObj);
    if (map) map.delete(fieldKey);
  }

  function computeMissingEntitiesScan() {
    if (!missingEntities || typeof missingEntities.getSources !== "function") {
      lastMissingScan = { entries: [], summary: { total: 0 } };
      return lastMissingScan;
    }
    const cfgFields = Array.isArray(missingEntities.fields) ? missingEntities.fields : [];
    const relationPairs = Array.isArray(missingEntities.relationPairs) ? missingEntities.relationPairs : [];
    if (cfgFields.length === 0 && relationPairs.length === 0) {
      lastMissingScan = { entries: [], summary: { total: 0 } };
      return lastMissingScan;
    }

    const scanRows = [];
    rows.forEach((rowObj, idx) => {
      const uMap = getRowUnmatchedMap(rowObj);
      const hasUnmatched = Boolean(uMap && uMap.size > 0);
      if (!hasUnmatched && relationPairs.length === 0) return;
      if (isQuickEntryRowEmpty(rowObj, fields) && !hasUnmatched) return;
      const rawValues = { ...rowObj };
      if (uMap) {
        for (const [k, v] of uMap.entries()) {
          rawValues[k] = v;
        }
      }
      scanRows.push({
        rowNumber: idx + 1,
        values: rowObj,
        rawValues,
      });
    });

    if (scanRows.length === 0) {
      lastMissingScan = { entries: [], summary: { total: 0 } };
      return lastMissingScan;
    }

    lastMissingScan = scanMissingEntities({
      rows: scanRows,
      fields: cfgFields,
      lookupSources: missingEntities.getSources() || {},
      aliasMap: sessionAliasMap,
      fuzzyOptions: missingEntities.fuzzyOptions || {},
      relationPairs,
    });
    return lastMissingScan;
  }

  function rebindRowsAfterWizard() {
    const sources = missingEntities?.getSources?.() || {};
    const cfgFields = Array.isArray(missingEntities?.fields) ? missingEntities.fields : [];
    const entityByFieldKey = new Map(cfgFields.map((f) => [f.key, f.entity]));

    rows.forEach((rowObj, rIdx) => {
      const uMap = getRowUnmatchedMap(rowObj);
      if (!uMap || uMap.size === 0) return;
      for (const field of fields) {
        if (!uMap.has(field.key)) continue;
        const rawText = uMap.get(field.key);
        const entity = entityByFieldKey.get(field.key);
        let resolvedId = "";
        if (entity) {
          const found = resolveExistingRecord(entity, rawText, sources, sessionAliasMap);
          if (found?.id) {
            if (field.valueType === "name") {
              resolvedId = found.name || "";
            } else {
              resolvedId = found.id;
            }
          }
        }
        if (!resolvedId && field.type === "enum") {
          const optMatch = resolveQuickEntryEnumOption(field, rawText, rowObj);
          if (optMatch.matched && optMatch.value) resolvedId = optMatch.value;
        }
        if (resolvedId) {
          rowObj[field.key] = resolvedId;
          clearRowUnmatchedValue(rowObj, field.key);
          if (typeof onFieldChange === "function") {
            onFieldChange(rowObj, field.key, rows, rIdx);
          }
        }
      }
    });

    fields.forEach((_, cIdx) => refreshColumnOptions(cIdx));
  }

  function syncMissingBanner() {
    const scan = computeMissingEntitiesScan();
    const total = scan?.entries?.length || 0;
    if (total === 0) {
      if (lastMissingBannerSignature !== "") {
        lastMissingBannerSignature = "";
        missingBannerEl.hidden = true;
      }
      return;
    }

    const rowCount = scan.summary?.affectedRows || 0;
    const autoLinked = scan.summary?.autoLinked || 0;
    const signature = `${total}|${rowCount}|${autoLinked}|${scan.entries.map((e) => e.key).join(",")}`;
    // Preserve persistent button DOM node so tbody focusout during mousedown never cancels click!
    if (signature === lastMissingBannerSignature && !missingBannerEl.hidden) {
      return;
    }
    lastMissingBannerSignature = signature;

    clearChildren(missingBannerTextEl);
    missingBannerTextEl.append(
      createIcon("alert", { size: 16 }),
      el("span", {}, [
        el("strong", { text: `رُصد ${formatNumber(total, 0)} نواقص علائقية ` }),
        el("span", {
          text: `في ${formatNumber(rowCount, 0)} صفوف${autoLinked > 0 ? ` (منها ${formatNumber(autoLinked, 0)} لها تطابق ذكي جاهز للربط)` : ""}.`,
        }),
      ])
    );
    missingWizardBtnLabel.textContent = `معالج النواقص الذكي (${formatNumber(total, 0)})`;
    missingBannerEl.hidden = false;
  }

  function openMissingWizard() {
    if (!missingEntities || typeof missingEntities.getSources !== "function") return;
    const scan = computeMissingEntitiesScan();
    if (!scan.entries.length) {
      showToast("لا توجد نواقص علائقية حالياً.", "info", 2000);
      return;
    }
    openMissingEntitiesWizardModal({
      title: `معالج النواقص الذكي — ${title}`,
      entries: scan.entries,
      lookupSources: missingEntities.getSources() || {},
      services: missingEntities.services || null,
      initialRestoreFocus: missingWizardBtn,
      onEntitiesResolved: async (resolved) => {
        if (resolved?.aliasMap) {
          for (const [k, v] of resolved.aliasMap.entries()) {
            sessionAliasMap.set(k, v);
          }
        }
        if (typeof missingEntities.onEntitiesResolved === "function") {
          await missingEntities.onEntitiesResolved(resolved);
        }
        rebindRowsAfterWizard();
        lastMissingBannerSignature = "";
        renderBody({ forceRevealAll: true });
      },
    });
  }

  function appendRows(count = 1) {
    for (let i = 0; i < count; i++) {
      rows.push(buildQuickEntryDefaults(fields));
    }
    renderBody();
  }

  function duplicateRowToNext(rowIdx) {
    const source = rows[rowIdx];
    if (!source) return;
    const nextDraft = buildQuickEntryDefaults(fields, source, { carryOver: true });
    if (typeof onFieldChange === "function") {
      onFieldChange(nextDraft, "item", rows, rowIdx + 1);
    }
    if (rowIdx + 1 >= rows.length) {
      rows.push(nextDraft);
    } else if (isQuickEntryRowEmpty(rows[rowIdx + 1], fields)) {
      rows[rowIdx + 1] = nextDraft;
    } else {
      rows.splice(rowIdx + 1, 0, nextDraft);
    }
    renderBody();
    const firstUniqueIdx = fields.findIndex((f) => f.unique);
    focusCell(rowIdx + 1, firstUniqueIdx >= 0 ? firstUniqueIdx : 0);
  }

  function handlePasteAt(startRow, startCol, text) {
    const matrix = parseClipboardGridText(text);
    if (matrix.length === 0) return false;

    const startField = fields[startCol];
    const isSingleCell = matrix.length === 1 && matrix[0].length === 1;
    // Single-cell paste into text/number inputs: let native paste happen normally;
    // for select/boolean cells or multi-cell pastes, resolve & apply via matrix helper.
    if (
      isSingleCell
      && startField?.type !== "enum"
      && startField?.type !== "boolean"
      && startField?.type !== "lines"
    ) {
      return false;
    }

    const { unmatched } = applyQuickEntryPasteMatrix(rows, fields, matrix, startRow, startCol, {
      onFieldChange,
    });

    // Save raw unmatched texts per row object so moving/deleting rows never loses them
    for (const u of unmatched) {
      const targetRow = rows[u.rowIndex !== undefined ? u.rowIndex : u.rowNumber - 1];
      if (targetRow && u.rawValue) {
        setRowUnmatchedValue(targetRow, u.fieldKey, u.rawValue);
      }
    }

    // Always keep 1 spare empty row at the bottom
    if (!isQuickEntryRowEmpty(rows[rows.length - 1], fields)) {
      rows.push(buildQuickEntryDefaults(fields));
    }

    for (let r = 0; r < matrix.length; r++) {
      revealedRows.add(startRow + r);
    }
    renderBody({ forceRevealAll: true });

    const missingCount = lastMissingScan?.entries?.length || 0;
    if (unmatched.length > 0 && missingEntities && missingCount > 0) {
      showToast(
        `رُصد ${formatNumber(missingCount, 0)} نواقص علائقية في اللصق — اضغط "معالج النواقص الذكي" لربطها أو إنشائها دفعة واحدة.`,
        "warning",
        5500
      );
    } else if (unmatched.length > 0) {
      const preview = unmatched
        .slice(0, 3)
        .map((u) => `"${u.rawValue}" في ${u.fieldLabel} (صف ${formatNumber(u.rowNumber, 0)})`)
        .join("، ");
      const extra = unmatched.length > 3 ? ` و${formatNumber(unmatched.length - 3, 0)} قيم أخرى` : "";
      showToast(
        `تنبيه: لم يتم العثور على بعض الاختيارات في قاعدة البيانات: ${preview}${extra}. يرجى إضافتها أولاً أو اختيارها يدوياً.`,
        "warning",
        6000
      );
    } else {
      showToast(`تم لصق ${formatNumber(matrix.length, 0)} سطر في جدول الإدخال السريع.`, "info", 2200);
    }
    return true;
  }

  let activeLinesPopover = null;

  function closeActiveLinesPopover({ restoreFocus = false, appendPendingRow = true } = {}) {
    if (!activeLinesPopover) return;
    const state = activeLinesPopover;
    activeLinesPopover = null;
    try {
      state.cleanup?.();
    } catch {
      // ignore editor cleanup errors
    }
    state.popover?.remove();
    if (
      appendPendingRow
      && state.rowIdx === rows.length - 1
      && !isQuickEntryRowEmpty(state.rowData, fields)
    ) {
      rows.push(buildQuickEntryDefaults(fields));
      renderBody();
    } else {
      runValidationAndSyncSummary();
    }
    if (restoreFocus) {
      const targetBtn = getCellInput(state.rowIdx, state.colIdx);
      targetBtn?.focus({ preventScroll: true });
    }
  }

  function openLinesPopover({ triggerEl, field, rowData, rowIdx, colIdx }) {
    if (isQuickEntryFieldReadOnly(field, rowData)) return;
    if (activeLinesPopover && activeLinesPopover.triggerEl === triggerEl) {
      closeActiveLinesPopover({ restoreFocus: true });
      return;
    }
    closeActiveLinesPopover({ restoreFocus: false, appendPendingRow: false });

    const headerTitle = el("span", {
      className: "qe-lines-popover__title",
      text: `${field.label} — صف ${formatNumber(rowIdx + 1, 0)}`,
    });
    const doneBtn = el("button", {
      type: "button",
      className: "btn btn-primary btn-sm",
      text: "تم",
      onClick: () => closeActiveLinesPopover({ restoreFocus: true }),
    });
    const contentEl = el("div", { className: "qe-lines-popover__body" });
    const popoverEl = el("div", {
      className: "qe-lines-popover",
      dir: "rtl",
    }, [
      el("div", { className: "qe-lines-popover__head" }, [headerTitle, doneBtn]),
      contentEl,
    ]);
    popoverEl.style.zIndex = String(getTopOverlayZIndex());
    const popoverHost = triggerEl.closest?.(".modal-dialog") || document.body;
    popoverHost.appendChild(popoverEl);

    const positionPopover = () => {
      if (!popoverEl.isConnected || !triggerEl.isConnected) return;
      const rect = triggerEl.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const popWidth = Math.min(880, vw - 24);
      popoverEl.style.width = `${popWidth}px`;

      const rightAlignedLeft = rect.right - popWidth;
      const clampedLeft = Math.max(12, Math.min(rightAlignedLeft, vw - popWidth - 12));
      popoverEl.style.left = `${clampedLeft}px`;

      const spaceBelow = vh - rect.bottom - 14;
      const spaceAbove = rect.top - 14;
      if (spaceBelow >= 260 || spaceBelow >= spaceAbove) {
        popoverEl.style.top = `${Math.min(rect.bottom + 6, vh - 160)}px`;
        popoverEl.style.bottom = "";
        popoverEl.style.maxHeight = `${Math.max(220, Math.min(540, spaceBelow))}px`;
      } else {
        popoverEl.style.bottom = `${Math.max(12, vh - rect.top + 6)}px`;
        popoverEl.style.top = "";
        popoverEl.style.maxHeight = `${Math.max(220, Math.min(540, spaceAbove))}px`;
      }
    };

    positionPopover();

    const onOutsidePointerDown = (e) => {
      if (!popoverEl.isConnected) return;
      if (!isElementInTopModal(triggerEl)) return;
      if (popoverEl.contains(e.target) || triggerEl.contains(e.target)) return;
      if (e.target.closest?.(".searchable-select__popover, .multi-select__popover")) return;
      closeActiveLinesPopover({ restoreFocus: false });
    };

    const onKeyDown = (e) => {
      if (e.key !== "Escape") return;
      if (!isElementInTopModal(triggerEl)) return;
      if (document.querySelector(".searchable-select__popover, .multi-select__popover")) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      closeActiveLinesPopover({ restoreFocus: true });
    };

    window.addEventListener("resize", positionPopover);
    document.addEventListener("pointerdown", onOutsidePointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);

    // Register the popover (and its cleanup) BEFORE invoking the editor, so
    // an editor that throws cannot leak the popover element and listeners
    // with no handle to close them.
    let editorCleanup = null;
    activeLinesPopover = {
      popover: popoverEl,
      triggerEl,
      rowData,
      rowIdx,
      colIdx,
      cleanup: () => {
        try {
          editorCleanup?.();
        } catch {
          // ignore
        }
        window.removeEventListener("resize", positionPopover);
        document.removeEventListener("pointerdown", onOutsidePointerDown, true);
        document.removeEventListener("keydown", onKeyDown, true);
      },
    };

    if (typeof field.renderPopoverContent === "function") {
      try {
        editorCleanup = field.renderPopoverContent({
        container: contentEl,
        value: Array.isArray(rowData[field.key]) ? rowData[field.key] : [],
        rowData,
        rowIdx,
        allRows: rows,
        reposition: positionPopover,
        onUpdate: (nextLines) => {
          rowData[field.key] = Array.isArray(nextLines) ? nextLines : [];
          triggerEl.__syncSummary?.();
          if (typeof onFieldChange === "function") {
            onFieldChange(rowData, field.key, rows, rowIdx);
            syncRowCellsInDom(rowIdx, colIdx);
          }
          runValidationAndSyncSummary();
          positionPopover();
        },
        close: () => closeActiveLinesPopover({ restoreFocus: true }),
        });
      } catch (err) {
        closeActiveLinesPopover({ restoreFocus: false, appendPendingRow: false });
        showToast(err?.message || "تعذر فتح محرر الأسطر.", "error");
        return;
      }
    }

    requestAnimationFrame(() => {
      if (!popoverEl.isConnected || popoverEl.contains(document.activeElement)) return;
      const preferred = contentEl.querySelector(
        'input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), button:not(:disabled)'
      ) || doneBtn;
      preferred?.focus({ preventScroll: true });
    });
  }

  function refreshColumnOptions(colIdx) {
    const f = fields[colIdx];
    if (!f || (f.type !== "enum" && f.type !== "multi-enum")) return;
    rows.forEach((rowData, rIdx) => {
      const cellEl = getCellInput(rIdx, colIdx);
      if (!cellEl) return;
      const val = rowData[f.key] ?? "";
      const isRO = isQuickEntryFieldReadOnly(f, rowData);
      if (f.type === "enum") {
        const opts = getQuickEntryFieldOptions(f, rowData);
        const ph = typeof f.getPlaceholder === "function"
          ? f.getPlaceholder(rowData)
          : (f.placeholder || `اختر ${f.label}...`);
        if (cellEl.__combo) {
          cellEl.__combo.setOptions(opts, { value: String(val), placeholder: ph });
          cellEl.__combo.setDisabled(isRO);
        } else {
          cellEl.replaceChildren(
            el("option", { value: "", text: ph, selected: String(val) === "" }),
            ...opts.map((opt) =>
              el("option", {
                value: String(opt.value),
                text: opt.label,
                selected: String(opt.value) === String(val),
              })
            )
          );
          cellEl.value = String(val);
          cellEl.disabled = isRO;
          cellEl.classList.toggle("qe-cell-input--readonly", isRO);
        }
      } else if (f.type === "multi-enum" && cellEl.__multiSelect) {
        cellEl.__multiSelect.setOptions(getQuickEntryFieldOptions(f, rowData), {
          values: Array.isArray(val) ? val : [],
        });
        cellEl.__multiSelect.setDisabled(isRO);
      }
    });
  }

  function applyInlineCreateValue(rowData, colIdx, nextVal, { emit = true, append = false } = {}) {
    if (!table?.isConnected) return;
    const f = fields[colIdx];
    const rowIdx = rows.indexOf(rowData);
    if (!f || rowIdx < 0) return;
    if (append) {
      const cur = Array.isArray(rowData[f.key]) ? rowData[f.key] : [];
      if (!cur.includes(nextVal)) rowData[f.key] = [...cur, nextVal];
    } else {
      rowData[f.key] = nextVal;
    }
    refreshColumnOptions(colIdx);
    if (emit && typeof onFieldChange === "function") {
      onFieldChange(rowData, f.key, rows, rowIdx);
      syncRowCellsInDom(rowIdx, colIdx);
    }
    if (rowIdx === rows.length - 1 && !isQuickEntryRowEmpty(rowData, fields)) {
      rows.push(buildQuickEntryDefaults(fields));
      renderBody();
      requestAnimationFrame(() => advanceFromCell(rowIdx, colIdx));
      return;
    }
    runValidationAndSyncSummary();
    requestAnimationFrame(() => advanceFromCell(rowIdx, colIdx));
  }

  function syncRowCellsInDom(rowIdx, changedColIdx = -1) {
    const rowData = rows[rowIdx];
    if (!rowData) return;
    fields.forEach((f, cIdx) => {
      if (cIdx === changedColIdx) return;
      const cellEl = getCellInput(rowIdx, cIdx);
      if (!cellEl) return;
      const isRO = isQuickEntryFieldReadOnly(f, rowData);
      const val = rowData[f.key] ?? "";
      if (f.type === "enum") {
        const opts = getQuickEntryFieldOptions(f, rowData);
        const ph = typeof f.getPlaceholder === "function"
          ? f.getPlaceholder(rowData)
          : (f.placeholder || `اختر ${f.label}...`);
        if (cellEl.__combo) {
          cellEl.__combo.setOptions(opts, { value: String(val), placeholder: ph });
          cellEl.__combo.setDisabled(isRO);
        } else {
          cellEl.replaceChildren(
            el("option", { value: "", text: ph, selected: String(val) === "" }),
            ...opts.map((opt) =>
              el("option", {
                value: String(opt.value),
                text: opt.label,
                selected: String(opt.value) === String(val),
              })
            )
          );
          cellEl.value = String(val);
          cellEl.disabled = isRO;
          cellEl.classList.toggle("qe-cell-input--readonly", isRO);
        }
      } else if (f.type === "multi-enum") {
        if (cellEl.__multiSelect) {
          cellEl.__multiSelect.setOptions(getQuickEntryFieldOptions(f, rowData), {
            values: Array.isArray(val) ? val : [],
          });
          cellEl.__multiSelect.setDisabled(isRO);
        }
        cellEl.classList.toggle("qe-cell-input--readonly", isRO);
      } else if (f.type === "lines") {
        cellEl.__syncSummary?.();
        cellEl.disabled = isRO;
        cellEl.classList.toggle("qe-cell-input--readonly", isRO);
      } else if (cellEl.tagName === "INPUT") {
        cellEl.value = f.type === "date" ? (formatDateDmy(val) || String(val)) : String(val);
        cellEl.readOnly = isRO;
        cellEl.tabIndex = isRO ? -1 : 0;
        cellEl.classList.toggle("qe-cell-input--readonly", isRO);
      }
    });
  }

  function renderBody({ forceRevealAll = false } = {}) {
    closeActiveLinesPopover({ restoreFocus: false, appendPendingRow: false });
    cleanupCellControls();
    clearChildren(tbody);

    rows.forEach((rowData, rowIdx) => {
      const tr = el("tr", { className: "qe-grid-row", dataset: { rowIdx: String(rowIdx) } });

      const rowNumTd = el("td", {
        className: "qe-col-num ltr-num",
        text: formatNumber(rowIdx + 1, 0),
        dataset: { rowSelect: String(rowIdx) },
        title: "اضغط أو اسحب لتحديد الصف بالكامل",
      });
      rowNumTd.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        dragMode = "row";
        isDraggingSelection = true;
        table.classList.add("is-dragging-selection");
        if (e.shiftKey && selAnchor) {
          setSelection(
            { row: selAnchor.row, col: 0 },
            { row: rowIdx, col: fields.length - 1 }
          );
        } else {
          setSelection({ row: rowIdx, col: 0 }, { row: rowIdx, col: fields.length - 1 });
        }
        focusCell(rowIdx, 0);
      });
      rowNumTd.addEventListener("mouseenter", () => {
        if (!isDraggingSelection || dragMode !== "row") return;
        setSelection(
          { row: selAnchor.row, col: 0 },
          { row: rowIdx, col: fields.length - 1 }
        );
      });
      tr.appendChild(rowNumTd);

      fields.forEach((field, colIdx) => {
        const val = rowData[field.key] ?? "";
        let inputEl;
        let cellControlNode = null;

        if (field.type === "boolean") {
          let currentBool = Boolean(val);
          const trueLabel = field.trueLabel || "نعم";
          const falseLabel = field.falseLabel || "لا";

          const falseBtn = el("button", {
            type: "button",
            className: `segmented-toggle-btn ${!currentBool ? "is-active" : ""}`.trim(),
            text: falseLabel,
            tabIndex: -1,
            "aria-pressed": String(!currentBool),
          });
          const trueBtn = el("button", {
            type: "button",
            className: `segmented-toggle-btn is-positive ${currentBool ? "is-active" : ""}`.trim(),
            text: trueLabel,
            tabIndex: -1,
            "aria-pressed": String(currentBool),
          });

          const syncBoolUI = (nextVal) => {
            currentBool = Boolean(nextVal);
            rowData[field.key] = currentBool;
            falseBtn.classList.toggle("is-active", !currentBool);
            falseBtn.setAttribute("aria-pressed", String(!currentBool));
            trueBtn.classList.toggle("is-active", currentBool);
            trueBtn.setAttribute("aria-pressed", String(currentBool));
            runValidationAndSyncSummary();
          };

          falseBtn.addEventListener("click", () => {
            syncBoolUI(false);
            inputEl.focus({ preventScroll: true });
          });
          trueBtn.addEventListener("click", () => {
            syncBoolUI(true);
            inputEl.focus({ preventScroll: true });
          });

          inputEl = el("div", {
            className: "segmented-toggle segmented-toggle--cell",
            role: "group",
            tabIndex: 0,
            dataset: { row: String(rowIdx), col: String(colIdx) },
            "aria-label": `${field.label} - صف ${rowIdx + 1}`,
          }, [falseBtn, trueBtn]);

          inputEl.addEventListener("keydown", (e) => {
            if (e.key === " " || e.code === "Space") {
              e.preventDefault();
              syncBoolUI(!currentBool);
            }
          });
        } else if (field.type === "multi-enum") {
          const isRO = isQuickEntryFieldReadOnly(field, rowData);
          const wrappedInlineCreate = field.inlineCreate && typeof field.inlineCreate.onCreate === "function"
            ? {
                ...field.inlineCreate,
                onCreate: ({ query = "", trigger = null } = {}) => {
                  field.inlineCreate.onCreate({
                    query,
                    rowData,
                    trigger,
                    addValue: (nextId) => applyInlineCreateValue(rowData, colIdx, nextId, { emit: true, append: true }),
                    select: {
                      setValue: (nextId, opts = {}) =>
                        applyInlineCreateValue(rowData, colIdx, nextId, { emit: opts.emit !== false, append: true }),
                    },
                  });
                },
              }
            : null;
          const multi = createMultiSelect({
            options: getQuickEntryFieldOptions(field, rowData),
            values: Array.isArray(val) ? val : [],
            placeholder: field.placeholder || `اختر ${field.label}...`,
            searchPlaceholder: `ابحث في ${field.label}...`,
            allSelectedLabel: field.allSelectedLabel || "",
            ariaLabel: `${field.label} - صف ${rowIdx + 1}`,
            disabled: isRO,
            gridMode: true,
            inlineCreate: wrappedInlineCreate,
            onChange: (values) => {
              rowData[field.key] = values;
              if (typeof onFieldChange === "function") {
                onFieldChange(rowData, field.key, rows, rowIdx);
                syncRowCellsInDom(rowIdx, colIdx);
              }
              runValidationAndSyncSummary();
            },
          });
          cellCleanups.push(() => multi.destroy());
          inputEl = multi.trigger;
          inputEl.classList.add("qe-cell-input");
          inputEl.dataset.row = String(rowIdx);
          inputEl.dataset.col = String(colIdx);
          inputEl.__multiSelect = multi;
          cellControlNode = el("div", {
            className: `qe-cell-input qe-cell-input--multi ${isRO ? "qe-cell-input--readonly" : ""}`.trim(),
          }, [multi.element]);
          inputEl.addEventListener("mes:field-commit", () => {
            requestAnimationFrame(() => advanceFromCell(rowIdx, colIdx));
          });
        } else if (field.type === "lines") {
          const isRO = isQuickEntryFieldReadOnly(field, rowData);
          const summarySpan = el("span", { className: "qe-lines-trigger__label" });
          const caretSpan = el("span", { className: "qe-lines-trigger__badge", text: "تعديل ▾" });
          const updateTriggerSummary = () => {
            const curVal = Array.isArray(rowData[field.key]) ? rowData[field.key] : [];
            const txt = typeof field.renderSummary === "function"
              ? field.renderSummary(curVal, rowData)
              : `${formatNumber(curVal.length, 0)} بنود`;
            summarySpan.textContent = txt;
            summarySpan.title = txt;
          };
          inputEl = el("button", {
            type: "button",
            className: `qe-cell-input qe-cell-input--lines ${isRO ? "qe-cell-input--readonly" : ""}`.trim(),
            disabled: isRO,
            dataset: { row: String(rowIdx), col: String(colIdx) },
            "aria-label": `${field.label} - صف ${rowIdx + 1}`,
          }, [summarySpan, caretSpan]);
          inputEl.__syncSummary = updateTriggerSummary;
          updateTriggerSummary();
          inputEl.addEventListener("click", (e) => {
            if (e.shiftKey || hasMultiSelection()) return;
            openLinesPopover({ triggerEl: inputEl, field, rowData, rowIdx, colIdx });
          });
        } else if (field.type === "enum" && (Array.isArray(field.options) || typeof field.getOptions === "function")) {
          const enumOptions = getQuickEntryFieldOptions(field, rowData);
          const isRO = isQuickEntryFieldReadOnly(field, rowData);
          const ph = typeof field.getPlaceholder === "function"
            ? field.getPlaceholder(rowData)
            : (field.placeholder || `اختر ${field.label}...`);
          const wrappedInlineCreate = field.inlineCreate && typeof field.inlineCreate.onCreate === "function"
            ? {
                ...field.inlineCreate,
                onCreate: ({ query = "", trigger = null } = {}) => {
                  field.inlineCreate.onCreate({
                    query,
                    rowData,
                    trigger,
                    select: {
                      setValue: (nextId, opts = {}) =>
                        applyInlineCreateValue(rowData, colIdx, nextId, { emit: opts.emit !== false }),
                      setOptions: (nextOpts, opts = {}) => {
                        if (opts?.value !== undefined) {
                          applyInlineCreateValue(rowData, colIdx, opts.value, { emit: true });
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
                          rowData,
                          select: {
                            setValue: (nextId, opts = {}) =>
                              applyInlineCreateValue(rowData, colIdx, nextId, { emit: opts.emit !== false }),
                          },
                        }),
                    }
                  : {}),
              }
            : null;
          const combo = createSearchableSelect({
            options: enumOptions,
            value: String(val),
            placeholder: ph,
            searchPlaceholder: `ابحث في ${field.label}...`,
            ariaLabel: `${field.label} - صف ${rowIdx + 1}`,
            disabled: isRO,
            gridMode: true,
            inlineCreate: wrappedInlineCreate,
            onChange: (nextVal) => {
              rowData[field.key] = nextVal;
              if (nextVal) clearRowUnmatchedValue(rowData, field.key);
              if (typeof onFieldChange === "function") {
                onFieldChange(rowData, field.key, rows, rowIdx);
                syncRowCellsInDom(rowIdx, colIdx);
              }
              runValidationAndSyncSummary();
            },
          });
          cellCleanups.push(() => combo.destroy());
          inputEl = combo.trigger;
          inputEl.classList.add("qe-cell-input");
          inputEl.dataset.row = String(rowIdx);
          inputEl.dataset.col = String(colIdx);
          inputEl.__combo = combo;
          cellControlNode = el("div", {
            className: `qe-cell-input qe-cell-input--combo ${isRO ? "qe-cell-input--readonly" : ""}`.trim(),
          }, [combo.element]);
          inputEl.addEventListener("mes:field-commit", () => {
            requestAnimationFrame(() => advanceFromCell(rowIdx, colIdx));
          });
        } else {
          const isRO = isQuickEntryFieldReadOnly(field, rowData);
          const displayVal = field.type === "date" ? (formatDateDmy(val) || String(val)) : String(val);
          inputEl = el("input", {
            type: field.type === "number" ? "number" : "text",
            inputMode: field.type === "date" ? "numeric" : undefined,
            dir: field.type === "date" ? "ltr" : undefined,
            step: field.type === "number" ? "any" : undefined,
            maxLength: field.maxLength || undefined,
            readOnly: isRO,
            tabIndex: isRO ? -1 : 0,
            className: `qe-cell-input ${field.type === "date" ? "ltr-num" : ""} ${isRO ? "qe-cell-input--readonly" : ""}`.trim(),
            placeholder: field.type === "date"
              ? "DD/MM/YYYY"
              : (rowIdx === 0 ? (field.placeholder || field.label) : ""),
            value: displayVal,
            dataset: { row: String(rowIdx), col: String(colIdx) },
            "aria-label": `${field.label} - صف ${rowIdx + 1}`,
          });

          inputEl.addEventListener("input", () => {
            if (isQuickEntryFieldReadOnly(field, rowData)) return;
            if (field.type === "date") {
              const iso = parseDateToIso(inputEl.value);
              rowData[field.key] = iso || inputEl.value;
            } else {
              rowData[field.key] = inputEl.value;
            }
            if (typeof onFieldChange === "function") {
              onFieldChange(rowData, field.key, rows, rowIdx);
              syncRowCellsInDom(rowIdx, colIdx);
            }
            if (rowIdx === rows.length - 1 && !isQuickEntryRowEmpty(rowData, fields)) {
              // Auto-append 1 empty row when user starts typing in the last row
              rows.push(buildQuickEntryDefaults(fields));
              const activeRow = rowIdx;
              const activeCol = colIdx;
              const selStart = inputEl.selectionStart;
              const selEnd = inputEl.selectionEnd;
              renderBody();
              const restored = getCellInput(activeRow, activeCol);
              if (restored) {
                restored.focus({ preventScroll: true });
                try {
                  if (selStart !== null && selEnd !== null) {
                    restored.setSelectionRange(selStart, selEnd);
                  }
                } catch (_) {}
              }
              return;
            }
            runValidationAndSyncSummary();
          });

          if (field.type === "date") {
            inputEl.addEventListener("blur", () => {
              const iso = parseDateToIso(inputEl.value);
              if (iso) {
                rowData[field.key] = iso;
                inputEl.value = formatDateDmy(iso);
              }
            });
          }
        }

        inputEl.addEventListener("paste", (e) => {
          const text = e.clipboardData?.getData("text/plain");
          if (!text) return;
          if (handlePasteAt(rowIdx, colIdx, text)) {
            e.preventDefault();
            focusCell(rowIdx, colIdx);
          }
        });

        inputEl.addEventListener("keydown", (e) => {
          if (e.key === "Escape" && hasMultiSelection()) {
            e.preventDefault();
            e.stopPropagation();
            setSelection({ row: rowIdx, col: colIdx }, { row: rowIdx, col: colIdx });
            return;
          }
          if (matchesShortcutEvent(e, "Ctrl+A")) {
            const isTextEditable = inputEl.tagName === "INPUT" && (inputEl.type === "text" || inputEl.type === "number");
            const valLen = String(inputEl.value || "").length;
            const allTextSelected = isTextEditable && inputEl.selectionStart === 0 && inputEl.selectionEnd === valLen;
            if (!isTextEditable || valLen === 0 || allTextSelected) {
              e.preventDefault();
              setSelection({ row: 0, col: 0 }, { row: rows.length - 1, col: fields.length - 1 });
              return;
            }
          }
          if ((e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "C" || e.code === "KeyC")) {
            if (hasMultiSelection() || field.type === "enum" || field.type === "multi-enum" || field.type === "boolean" || field.type === "lines") {
              e.preventDefault();
              handleCopySelectedRange();
              return;
            }
          }
          if ((e.key === "Delete" || e.key === "Backspace") && (hasMultiSelection() || field.type === "enum" || field.type === "multi-enum" || field.type === "boolean" || field.type === "lines")) {
            e.preventDefault();
            handleClearSelectedRange();
            return;
          }
          if (field.type === "lines" && (e.key === "Enter" || e.key === " " || e.code === "Space") && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            e.stopPropagation();
            openLinesPopover({ triggerEl: inputEl, field, rowData, rowIdx, colIdx });
            return;
          }
          if (matchesShortcutEvent(e, "Ctrl+D")) {
            e.preventDefault();
            const range = getSelectionRange();
            if (range && range.r2 > range.r1) {
              handleFillDownSelectedRange();
            } else {
              duplicateRowToNext(rowIdx);
            }
            return;
          }
          if (matchesShortcutEvent(e, "Ctrl+Enter") || matchesShortcutEvent(e, "Ctrl+S")) {
            e.preventDefault();
            handleBatchSave();
            return;
          }
          if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "ArrowRight")) {
            e.preventDefault();
            const anchor = selAnchor || { row: rowIdx, col: colIdx };
            const cur = selFocus || { row: rowIdx, col: colIdx };
            const isRtl = getComputedStyle(tbody).direction === "rtl";
            let nextR = cur.row;
            let nextC = cur.col;
            if (e.key === "ArrowDown") {
              nextR = Math.min(rows.length - 1, cur.row + 1);
            } else if (e.key === "ArrowUp") {
              nextR = Math.max(0, cur.row - 1);
            } else if (e.key === "ArrowLeft") {
              nextC = Math.max(0, Math.min(fields.length - 1, cur.col + (isRtl ? 1 : -1)));
            } else if (e.key === "ArrowRight") {
              nextC = Math.max(0, Math.min(fields.length - 1, cur.col + (isRtl ? -1 : 1)));
            }
            setSelection(anchor, { row: nextR, col: nextC });
            return;
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (rowIdx + 1 >= rows.length) {
              appendRows(1);
            }
            setSelection({ row: rowIdx + 1, col: colIdx });
            focusCell(rowIdx + 1, colIdx);
          } else if (e.key === "ArrowUp" && rowIdx > 0) {
            e.preventDefault();
            setSelection({ row: rowIdx - 1, col: colIdx });
            focusCell(rowIdx - 1, colIdx);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            const isRtl = getComputedStyle(tbody).direction === "rtl";
            const delta = e.key === "ArrowLeft" ? (isRtl ? 1 : -1) : (isRtl ? -1 : 1);
            const nextCol = colIdx + delta;
            if (nextCol < 0 || nextCol >= fields.length) return;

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
            setSelection({ row: rowIdx, col: nextCol });
            focusCell(rowIdx, nextCol);
          } else if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            let nextCol = colIdx + 1;
            while (nextCol < fields.length && isQuickEntryFieldReadOnly(fields[nextCol], rowData)) {
              nextCol += 1;
            }
            if (nextCol < fields.length) {
              setSelection({ row: rowIdx, col: nextCol });
              focusCell(rowIdx, nextCol);
            } else {
              if (rowIdx + 1 >= rows.length) {
                appendRows(1);
              }
              const nextRowData = rows[rowIdx + 1];
              let firstEditable = 0;
              while (firstEditable < fields.length && isQuickEntryFieldReadOnly(fields[firstEditable], nextRowData)) {
                firstEditable += 1;
              }
              const targetCol = firstEditable < fields.length ? firstEditable : 0;
              setSelection({ row: rowIdx + 1, col: targetCol });
              focusCell(rowIdx + 1, targetCol);
            }
          }
        });

        const tdContent = cellControlNode || inputEl;
        const unmatchedRaw = getRowUnmatchedMap(rowData)?.get(field.key) || "";
        const cellTd = el("td", {
          className: `qe-cell-td ${unmatchedRaw ? "is-unmatched" : ""}`.trim(),
          dataset: { row: String(rowIdx), col: String(colIdx) },
          title: unmatchedRaw ? `قيمة ملصقة غير مطابقة: "${unmatchedRaw}" — افتح معالج النواقص الذكي` : undefined,
        }, [tdContent]);

        cellTd.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          dragMode = "cell";
          isDraggingSelection = true;
          table.classList.add("is-dragging-selection");
          if (e.shiftKey && selAnchor) {
            e.preventDefault();
            setSelection(selAnchor, { row: rowIdx, col: colIdx });
          } else {
            setSelection({ row: rowIdx, col: colIdx }, { row: rowIdx, col: colIdx });
          }
        });
        cellTd.addEventListener("mouseenter", (e) => {
          if (!isDraggingSelection || dragMode !== "cell" || e.buttons !== 1) return;
          setSelection(selAnchor || { row: rowIdx, col: colIdx }, { row: rowIdx, col: colIdx });
        });

        tr.appendChild(cellTd);
      });

      tr.appendChild(el("td", { className: "qe-row-status" }));

      const removeBtn = el("button", {
        type: "button",
        className: "btn btn-ghost btn-icon qe-row-del-btn",
        "aria-label": `حذف الصف ${rowIdx + 1}`,
        onClick: () => {
          if (rows.length <= 1) {
            rows[0] = buildQuickEntryDefaults(fields);
          } else {
            rows.splice(rowIdx, 1);
          }
          renderBody();
        },
      }, [createIcon("close", { size: 14 })]);
      setTooltip(removeBtn, "حذف هذا السطر");
      tr.appendChild(el("td", { className: "qe-col-remove" }, [removeBtn]));

      tbody.appendChild(tr);
    });

    runValidationAndSyncSummary({ forceRevealAll });
  }

  tbody.addEventListener("focusin", (e) => {
    const tr = e.target?.closest?.("tr[data-row-idx]");
    if (!tr) return;
    const nextIdx = Number(tr.dataset.rowIdx);
    if (Number.isInteger(nextIdx) && nextIdx !== activeRowIdx) {
      const prevIdx = activeRowIdx;
      activeRowIdx = nextIdx;
      if (prevIdx >= 0 && prevIdx < rows.length && !isQuickEntryRowEmpty(rows[prevIdx], fields)) {
        revealedRows.add(prevIdx);
      }
      runValidationAndSyncSummary();
    }
  });

  tbody.addEventListener("focusout", (e) => {
    const prevTr = e.target?.closest?.("tr[data-row-idx]");
    if (!prevTr) return;
    const nextTarget = e.relatedTarget;
    if (nextTarget && tbody.contains(nextTarget)) return;
    // Defer row-error reveal when focus moves into the missing-entities banner button
    // so the click completes cleanly without shifting layout mid-press.
    if (nextTarget && missingBannerEl.contains(nextTarget)) return;
    const leftIdx = Number(prevTr.dataset.rowIdx);
    activeRowIdx = -1;
    if (Number.isInteger(leftIdx) && leftIdx >= 0 && leftIdx < rows.length && !isQuickEntryRowEmpty(rows[leftIdx], fields)) {
      revealedRows.add(leftIdx);
    }
    runValidationAndSyncSummary();
  });

  async function handleBatchSave() {
    if (saving) return;
    runValidationAndSyncSummary({ forceRevealAll: true });

    const validItems = lastValidation.filter((r) => !r.empty && r.valid);
    const invalidItems = lastValidation.filter((r) => !r.empty && !r.valid);

    if (validItems.length === 0) {
      showToast(
        invalidItems.length > 0
          ? "يرجى تصحيح الأخطاء المظللة باللون الأحمر قبل الحفظ."
          : "أدخل سطراً واحداً على الأقل للحفظ.",
        "warning"
      );
      return;
    }

    saving = true;
    saveAllBtn.disabled = true;
    addRowsBtn.disabled = true;
    clearEmptyBtn.disabled = true;
    progressWrap.hidden = false;
    progressFill.style.width = "0%";
    progressText.textContent = `جاري حفظ 0 من ${formatNumber(validItems.length, 0)}...`;

    let result;
    if (typeof onBatchSave === "function") {
      try {
        result = await onBatchSave(validItems, {
          onProgress: ({ completed, total }) => {
            const pct = total > 0 ? Math.round((completed / total) * 100) : 100;
            progressFill.style.width = `${pct}%`;
            progressText.textContent = `جاري حفظ ${formatNumber(completed, 0)} من ${formatNumber(total, 0)}...`;
          },
        });
      } catch (err) {
        result = {
          created: 0,
          failed: validItems.length,
          errors: validItems.map((it) => ({ index: it.index, message: err?.message || "تعذر حفظ الدفعة." })),
        };
      }
    } else {
      result = await runConcurrentBatchSave(validItems, onCreateRow, {
        concurrency: Math.max(1, Number(concurrency) || 6),
        onProgress: ({ completed, total }) => {
          const pct = Math.round((completed / total) * 100);
          progressFill.style.width = `${pct}%`;
          progressText.textContent = `جاري حفظ ${formatNumber(completed, 0)} من ${formatNumber(total, 0)}...`;
        },
      });
    }

    saving = false;
    addRowsBtn.disabled = false;
    clearEmptyBtn.disabled = false;

    if (typeof onComplete === "function") {
      await onComplete();
    }

    if (result.failed === 0 && invalidItems.length === 0) {
      const msg = typeof successMessage === "function"
        ? successMessage(result)
        : `تمت إضافة ${formatNumber(result.created, 0)} سجل بنجاح وبسرعة فائقة.`;
      showToast(msg, "success", 3500);
      close();
      return;
    }

    // Keep only failed + invalid rows so user doesn't lose anything
    const failedIndices = new Set(result.errors.map((e) => e.index));
    const remainingRows = [];
    rows.forEach((r, idx) => {
      const valRes = lastValidation[idx];
      if (!valRes || valRes.empty) return;
      if (!valRes.valid || failedIndices.has(idx)) {
        remainingRows.push(r);
      }
    });
    if (remainingRows.length === 0) {
      remainingRows.push(buildQuickEntryDefaults(fields));
    }
    rows = remainingRows;
    progressWrap.hidden = true;
    renderBody();

    showToast(
      `تم حفظ ${formatNumber(result.created, 0)} سجل، وتبقّت ${formatNumber(remainingRows.length, 0)} صفوف تحتاج مراجعة.`,
      "warning",
      4500
    );
  }

  addRowsBtn.addEventListener("click", () => appendRows(10));
  clearEmptyBtn.addEventListener("click", () => {
    const nonEmpty = rows.filter((r) => !isQuickEntryRowEmpty(r, fields));
    rows = nonEmpty.length > 0 ? [...nonEmpty, buildQuickEntryDefaults(fields)] : [buildQuickEntryDefaults(fields)];
    clearSelection();
    renderBody();
  });
  clearSelectedBtn.addEventListener("click", handleClearSelectedRange);
  fillDownBtn.addEventListener("click", handleFillDownSelectedRange);
  deleteSelectedRowsBtn.addEventListener("click", handleDeleteSelectedRows);
  saveAllBtn.addEventListener("click", handleBatchSave);

  const selectAllTh = el("th", {
    className: "qe-col-num",
    text: "#",
    title: "اضغط لتحديد الجدول بالكامل",
  });
  selectAllTh.addEventListener("click", () => {
    setSelection({ row: 0, col: 0 }, { row: rows.length - 1, col: fields.length - 1 });
    focusCell(0, 0);
  });

  const colHeaderThs = fields.map((f, colIdx) => {
    const th = el("th", {
      dataset: { colIdx: String(colIdx) },
      title: f.inlineCreate
        ? `اضغط لتحديد العمود بالكامل • ${f.inlineCreate.label || "إنشاء فوري"}`
        : `اضغط أو اسحب لتحديد عمود ${f.label} بالكامل`,
    }, [
      el("span", { text: f.label }),
      f.required ? el("span", { className: "form-required", text: " *" }) : null,
      f.inlineCreate
        ? el("span", {
            className: "qe-col-inline-badge",
            text: "+",
            "aria-label": f.inlineCreate.label || "إنشاء فوري",
            title: f.inlineCreate.label || "إنشاء فوري",
          })
        : null,
    ]);
    th.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragMode = "col";
      isDraggingSelection = true;
      table.classList.add("is-dragging-selection");
      if (e.shiftKey && selAnchor) {
        setSelection(
          { row: 0, col: selAnchor.col },
          { row: rows.length - 1, col: colIdx }
        );
      } else {
        setSelection({ row: 0, col: colIdx }, { row: rows.length - 1, col: colIdx });
      }
      focusCell(0, colIdx);
    });
    th.addEventListener("mouseenter", () => {
      if (!isDraggingSelection || dragMode !== "col") return;
      setSelection(
        { row: 0, col: selAnchor.col },
        { row: rows.length - 1, col: colIdx }
      );
    });
    return th;
  });

  const table = el("table", { className: "qe-grid-table" }, [
    el("thead", {}, [
      el("tr", {}, [
        selectAllTh,
        ...colHeaderThs,
        el("th", { className: "qe-row-status", text: "الحالة" }),
        el("th", { className: "qe-col-remove" }),
      ]),
    ]),
    tbody,
  ]);

  const stopDraggingSelection = () => {
    if (!table.isConnected) {
      document.removeEventListener("mouseup", stopDraggingSelection);
      return;
    }
    if (!isDraggingSelection) return;
    isDraggingSelection = false;
    table.classList.remove("is-dragging-selection");
  };
  document.addEventListener("mouseup", stopDraggingSelection);

  const tipBanner = el("div", { className: "bulk-info-banner qe-tip-banner" }, [
    el("span", {}, [
      "مثل Excel: انسخ والصق من Excel ",
      el("span", { className: "shortcut-hint", text: "(Ctrl+V)" }),
      "، حدد خلايا أو صفوفاً أو أعمدة بالسحب أو ",
      el("span", { className: "shortcut-hint", text: "Shift+الأسهم" }),
      "، واضغط ",
      el("span", { className: "shortcut-hint", text: "Delete / Ctrl+D / Ctrl+C" }),
      " للتعديل السريع. الأعمدة المعلَّمة بـ (+) تدعم الإنشاء الفوري",
      el("span", { className: "shortcut-hint", text: " (Alt+C)" }),
      ".",
    ]),
  ]);

  const extraToolbarNodes = Array.isArray(toolbarExtraControls)
    ? toolbarExtraControls.filter(Boolean)
    : [];
  const toolbarRow = el("div", { className: "qe-grid-toolbar" }, [
    summaryEl,
    el("div", { className: "qe-grid-toolbar-actions" }, [
      ...extraToolbarNodes,
      selectionActionsEl,
      clearEmptyBtn,
      addRowsBtn,
    ]),
  ]);

  const close = openModal({
    title,
    wide: true,
    variant: "utility",
    ...(stackKey ? { stackKey } : {}),
    onClose: () => {
      closeActiveLinesPopover({ restoreFocus: false, appendPendingRow: false });
      cleanupCellControls();
    },
    body: [
      tipBanner,
      missingBannerEl,
      toolbarRow,
      progressWrap,
      el("div", { className: "qe-grid-scroll" }, [table]),
    ],
    footer: [saveAllBtn],
  });

  renderBody();
  focusCell(0, 0);

  return close;
}
