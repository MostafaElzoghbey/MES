import { clearChildren, el } from "../utils/dom.js";
import { formatNumber } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import {
  applyQuickEntryPasteMatrix,
  buildQuickEntryDefaults,
  isQuickEntryRowEmpty,
  parseClipboardGridText,
  runConcurrentBatchSave,
  validateQuickEntryBatch,
} from "../utils/quickEntryEngine.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { openModal } from "./modal.js";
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
  onCreateRow = null,
  onComplete = null,
  initialRowCount = 8,
} = {}) {
  if (!Array.isArray(fields) || fields.length === 0 || typeof onCreateRow !== "function") {
    return () => {};
  }

  let rows = Array.from({ length: initialRowCount }, () => buildQuickEntryDefaults(fields));
  let saving = false;
  let lastValidation = [];
  let activeRowIdx = 0;
  const revealedRows = new Set();

  const summaryEl = el("div", { className: "qe-grid-summary" });
  const progressWrap = el("div", { className: "qe-progress-wrap", hidden: true });
  const progressFill = el("div", { className: "qe-progress-fill" });
  const progressText = el("span", { className: "qe-progress-text" });
  progressWrap.appendChild(el("div", { className: "qe-progress-track" }, [progressFill]));
  progressWrap.appendChild(progressText);

  const tbody = el("tbody");

  const saveAllBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
  }, [createIcon("check", { size: 15 }), el("span", { text: "حفظ الكل" })]);
  setTooltip(saveAllBtn, "حفظ جميع الصفوف الصالحة", "Ctrl+Enter");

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

  function getCellInput(rowIdx, colIdx) {
    return tbody.querySelector(`[data-row="${rowIdx}"][data-col="${colIdx}"]`);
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
    if (isSingleCell && startField?.type !== "enum" && startField?.type !== "boolean") {
      return false;
    }

    const { unmatched } = applyQuickEntryPasteMatrix(rows, fields, matrix, startRow, startCol);

    // Always keep 1 spare empty row at the bottom
    if (!isQuickEntryRowEmpty(rows[rows.length - 1], fields)) {
      rows.push(buildQuickEntryDefaults(fields));
    }

    for (let r = 0; r < matrix.length; r++) {
      revealedRows.add(startRow + r);
    }
    renderBody({ forceRevealAll: true });

    if (unmatched.length > 0) {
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

  function renderBody({ forceRevealAll = false } = {}) {
    clearChildren(tbody);

    rows.forEach((rowData, rowIdx) => {
      const tr = el("tr", { className: "qe-grid-row", dataset: { rowIdx: String(rowIdx) } });

      tr.appendChild(
        el("td", { className: "qe-col-num ltr-num", text: formatNumber(rowIdx + 1, 0) })
      );

      fields.forEach((field, colIdx) => {
        const val = rowData[field.key] ?? "";
        let inputEl;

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
        } else if (field.type === "enum" && Array.isArray(field.options)) {
          inputEl = el("select", {
            className: "qe-cell-input",
            dataset: { row: String(rowIdx), col: String(colIdx) },
            "aria-label": `${field.label} - صف ${rowIdx + 1}`,
          }, [
            el("option", {
              value: "",
              text: field.placeholder || `اختر ${field.label}...`,
              selected: String(val) === "",
            }),
            ...field.options.map((opt) =>
              el("option", {
                value: String(opt.value),
                text: opt.label,
                selected: String(opt.value) === String(val),
              })
            ),
          ]);
          inputEl.addEventListener("change", () => {
            rowData[field.key] = inputEl.value;
            runValidationAndSyncSummary();
          });
        } else {
          inputEl = el("input", {
            type: field.type === "number" ? "number" : field.type === "date" ? "date" : "text",
            step: field.type === "number" ? "any" : undefined,
            maxLength: field.maxLength || undefined,
            className: "qe-cell-input",
            placeholder: rowIdx === 0 ? (field.placeholder || field.label) : "",
            value: String(val),
            dataset: { row: String(rowIdx), col: String(colIdx) },
            "aria-label": `${field.label} - صف ${rowIdx + 1}`,
          });

          inputEl.addEventListener("input", () => {
            rowData[field.key] = inputEl.value;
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
          if (matchesShortcutEvent(e, "Ctrl+D")) {
            e.preventDefault();
            duplicateRowToNext(rowIdx);
            return;
          }
          if (matchesShortcutEvent(e, "Ctrl+Enter") || matchesShortcutEvent(e, "Ctrl+S")) {
            e.preventDefault();
            handleBatchSave();
            return;
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (rowIdx + 1 >= rows.length) {
              appendRows(1);
            }
            focusCell(rowIdx + 1, colIdx);
          } else if (e.key === "ArrowUp" && rowIdx > 0) {
            e.preventDefault();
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
            focusCell(rowIdx, nextCol);
          } else if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            if (colIdx < fields.length - 1) {
              focusCell(rowIdx, colIdx + 1);
            } else {
              if (rowIdx + 1 >= rows.length) {
                appendRows(1);
              }
              focusCell(rowIdx + 1, 0);
            }
          }
        });

        tr.appendChild(el("td", { className: "qe-cell-td" }, [inputEl]));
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

    const result = await runConcurrentBatchSave(validItems, onCreateRow, {
      concurrency: 6,
      onProgress: ({ completed, total }) => {
        const pct = Math.round((completed / total) * 100);
        progressFill.style.width = `${pct}%`;
        progressText.textContent = `جاري حفظ ${formatNumber(completed, 0)} من ${formatNumber(total, 0)}...`;
      },
    });

    saving = false;
    addRowsBtn.disabled = false;
    clearEmptyBtn.disabled = false;

    if (typeof onComplete === "function") {
      await onComplete();
    }

    if (result.failed === 0 && invalidItems.length === 0) {
      showToast(`تمت إضافة ${formatNumber(result.created, 0)} سجل بنجاح وبسرعة فائقة.`, "success", 3500);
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
    renderBody();
  });
  saveAllBtn.addEventListener("click", handleBatchSave);

  const table = el("table", { className: "qe-grid-table" }, [
    el("thead", {}, [
      el("tr", {}, [
        el("th", { className: "qe-col-num", text: "#" }),
        ...fields.map((f) =>
          el("th", {}, [
            el("span", { text: f.label }),
            f.required ? el("span", { className: "form-required", text: " *" }) : null,
          ])
        ),
        el("th", { className: "qe-row-status", text: "الحالة" }),
        el("th", { className: "qe-col-remove" }),
      ]),
    ]),
    tbody,
  ]);

  const tipBanner = el("div", { className: "bulk-info-banner qe-tip-banner" }, [
    el("span", {
      text: "لإدخال مئات السطور فوراً: انسخ الأعمدة من Excel والصقها هنا (Ctrl+V)، أو تنقّل بـ Tab و Enter، واضغط Ctrl+D لتكرار السطر.",
    }),
  ]);

  const toolbarRow = el("div", { className: "qe-grid-toolbar" }, [
    summaryEl,
    el("div", { className: "qe-grid-toolbar-actions" }, [
      clearEmptyBtn,
      addRowsBtn,
    ]),
  ]);

  const cancelBtn = el("button", {
    type: "button",
    className: "btn btn-secondary",
    text: "إغلاق",
    onClick: () => close(),
  });
  setTooltip(cancelBtn, "إغلاق نافذة الإدخال الجماعي", "Escape");

  const close = openModal({
    title,
    wide: true,
    body: [
      tipBanner,
      toolbarRow,
      progressWrap,
      el("div", { className: "qe-grid-scroll" }, [table]),
    ],
    footer: [cancelBtn, saveAllBtn],
  });

  renderBody();
  focusCell(0, 0);

  return close;
}
