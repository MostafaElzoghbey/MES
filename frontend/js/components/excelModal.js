import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatNumber } from "../utils/format.js";
import {
  analyzeSheetForImport,
  buildFailedImportRowsDataset,
  buildXlsxBytes,
  extractImportErrorMessage,
  mapRowsWithSchema,
  parseSpreadsheetBuffer,
  triggerFileDownload,
} from "../utils/excelEngine.js";
import { resolveExistingRecord, scanMissingEntities } from "../utils/missingEntitiesEngine.js";
import { openMissingEntitiesWizardModal } from "./missingEntitiesWizardModal.js";
import { openModal } from "./modal.js";
import { showToast } from "./toast.js";

const REPORT_STATUS_META = {
  created: { label: "تمت الإضافة", badgeClass: "badge-active", rowClass: "" },
  updated: { label: "تم التحديث", badgeClass: "excel-badge-update", rowClass: "" },
  failed: { label: "فشل الحفظ", badgeClass: "excel-badge-error", rowClass: "excel-row-error" },
  error: { label: "خطأ فحص", badgeClass: "excel-badge-error", rowClass: "excel-row-error" },
  skipped: { label: "تم التخطي", badgeClass: "badge-inactive", rowClass: "row-inactive" },
};

function formatSchemaCell(col, record) {
  const v = record?.[col.key];
  if (col.type === "boolean") return v ? "نشطة" : "معطلة";
  if (v === "" || v === undefined || v === null) return "—";
  return String(v);
}

function formatRowNumbersSummary(rowNumbers, maxDisplay = 12) {
  const formatted = rowNumbers.slice(0, maxDisplay).map((n) => formatNumber(n, 0));
  const extra = rowNumbers.length - maxDisplay;
  return extra > 0
    ? `${formatted.join("، ")} (+${formatNumber(extra, 0)} أخرى)`
    : formatted.join("، ");
}

function buildFilterTabsBar(tabs, activeKey, onSelect) {
  return el(
    "div",
    { className: "excel-summary-bar" },
    tabs
      .filter((t) => t.alwaysShow || t.count > 0)
      .map((tab) =>
        el("button", {
          type: "button",
          className: `excel-filter-pill excel-filter-pill--${tab.variant} ${activeKey === tab.key ? "is-active" : ""}`.trim(),
          "aria-pressed": activeKey === tab.key ? "true" : "false",
          onClick: () => onSelect(tab.key),
        }, [
          el("span", { text: tab.label }),
          el("span", { className: "excel-filter-count ltr-num", text: formatNumber(tab.count, 0) }),
        ])
      )
  );
}

/**
 * نافذة الاستيراد الديناميكي لملفات الإكسل والجداول (عامة لكل شاشات النظام).
 * تدعم:
 * - السحب والإفلات أو اختيار ملف بأي صيغة (XLSX / XLS / CSV / TSV / ODS / HTML-XLS)
 * - اختيار الورقة تلقائياً مع إمكانية التبديل بين أوراق العمل
 * - ربط الأعمدة تلقائياً مع إمكانية التعديل اليدوي
 * - معاينة صفوف البيانات مع تصفية الأخطاء وتحديد أرقام صفوف Excel بدقة
 * - تتبع التقدم أثناء الاستيراد وعرض تقرير تفصيلي بالصفوف الناجحة والفاشلة مع تصدير الأخطاء
 */
export function openExcelImportModal({
  title = "استيراد بيانات من ملف Excel",
  filePrefix = "template",
  schemaColumns = [],
  existingRows = [],
  getExistingRows = null,
  getSchemaColumns = null,
  templateRows = [],
  findExisting = null,
  validateRecord = null,
  onCreateRow = null,
  onUpdateRow = null,
  onComplete = null,
  missingEntities = null,
} = {}) {
  let workbook = null;
  let selectedSheetIndex = 0;
  let analysis = null;
  let conflictMode = "skip";
  let importing = false;
  let previewFilter = "all";
  let importReport = null;
  let reportFilter = "all";
  const sessionAliasMap = new Map();
  let lastMissingScan = { entries: [], summary: { total: 0 } };

  const resolveActiveSchema = () =>
    (typeof getSchemaColumns === "function" ? getSchemaColumns() : schemaColumns) || schemaColumns;
  const resolveActiveExisting = () =>
    (typeof getExistingRows === "function" ? getExistingRows() : existingRows) || existingRows;

  const contentSlot = el("div", { className: "excel-modal-stack" });
  const footerSlot = el("div", { className: "excel-footer-actions" });

  const fileInput = el("input", {
    type: "file",
    accept: ".xlsx,.xlsm,.xls,.csv,.tsv,.ods,.xml,.txt",
    hidden: true,
  });

  async function downloadTemplate() {
    try {
      const sampleRows = templateRows.length > 0 ? templateRows : [];
      const bytes = await buildXlsxBytes({
        sheetName: "النموذج",
        columns: schemaColumns,
        rows: sampleRows,
        rtl: true,
      });
      triggerFileDownload(
        bytes,
        `${filePrefix}-template.xlsx`,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      showToast("تم تحميل ملف النموذج بنجاح.", "success", 2500);
    } catch (err) {
      showToast(err.message || "تعذر إنشاء ملف النموذج.", "error");
    }
  }

  async function downloadFailedRowsExcel() {
    if (!importReport) return;
    try {
      const { columns, rows } = buildFailedImportRowsDataset(importReport.rows, schemaColumns);
      if (rows.length === 0) return;
      const bytes = await buildXlsxBytes({
        sheetName: "السطور الفاشلة",
        columns,
        rows,
        rtl: true,
      });
      triggerFileDownload(
        bytes,
        `${filePrefix}-failed-rows.xlsx`,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      showToast("تم تصدير ملف السطور الفاشلة بنجاح.", "success", 2500);
    } catch (err) {
      showToast(err.message || "تعذر تصدير ملف السطور الفاشلة.", "error");
    }
  }

  function applyAliasesToMappedItem(item) {
    if (!missingEntities || sessionAliasMap.size === 0) return item;
    const sources = missingEntities.getSources?.() || {};
    const cfgFields = Array.isArray(missingEntities.fields) ? missingEntities.fields : [];
    const nextRecord = { ...item.record };
    for (const f of cfgFields) {
      if (!f?.entity || !f?.key) continue;
      const rawVal = nextRecord[f.key];
      if (!rawVal || typeof rawVal !== "string") continue;
      const found = resolveExistingRecord(f.entity, rawVal, sources, sessionAliasMap);
      if (found?.id) {
        nextRecord[f.key] = f.valueType === "name" ? (found.name || rawVal) : found.id;
      }
    }
    if (typeof missingEntities.transformRecordWithAliases === "function") {
      return {
        ...item,
        record: missingEntities.transformRecordWithAliases(nextRecord, sessionAliasMap, sources),
      };
    }
    return { ...item, record: nextRecord };
  }

  function evaluatePreviewRows() {
    if (!analysis || analysis.dataRows.length === 0) return [];
    const activeCols = resolveActiveSchema();
    const mapped = mapRowsWithSchema(
      analysis.dataRows,
      activeCols,
      analysis.mapping,
      analysis.dataRowNumbers
    ).map((item) => applyAliasesToMappedItem(item));

    if (missingEntities && typeof missingEntities.getSources === "function") {
      const sources = missingEntities.getSources() || {};
      const entityByField = new Map(
        (Array.isArray(missingEntities.fields) ? missingEntities.fields : [])
          .filter((f) => f?.key && f?.entity)
          .map((f) => [f.key, f.entity])
      );
      const scanRows = mapped.map((item, idx) => {
        const rawRow = analysis.dataRows[idx] || [];
        const rawValues = { ...item.record };
        for (const col of activeCols) {
          const cIdx = analysis.mapping?.[col.key];
          if (cIdx !== undefined && cIdx !== null && cIdx >= 0 && rawRow[cIdx] !== undefined) {
            const rawCell = rawRow[cIdx];
            if (rawCell !== "" && rawCell !== null && typeof rawCell !== "object") {
              const entity = entityByField.get(col.key);
              const coerced = item.record[col.key];
              const alreadyResolved = Boolean(
                entity
                && typeof coerced === "string"
                && coerced
                && resolveExistingRecord(entity, coerced, sources, sessionAliasMap)
              );
              if (!alreadyResolved) {
                rawValues[col.key] = String(rawCell).trim();
              }
            }
          }
        }
        return {
          rowNumber: item.excelRowNumber ?? item.rowNumber,
          values: item.record,
          rawValues,
        };
      });
      lastMissingScan = scanMissingEntities({
        rows: scanRows,
        fields: Array.isArray(missingEntities.fields) ? missingEntities.fields : [],
        lookupSources: sources,
        aliasMap: sessionAliasMap,
        fuzzyOptions: missingEntities.fuzzyOptions || {},
        relationPairs: Array.isArray(missingEntities.relationPairs) ? missingEntities.relationPairs : [],
      });
    } else {
      lastMissingScan = { entries: [], summary: { total: 0 } };
    }

    const workingExisting = [...resolveActiveExisting()];
    const results = [];
    // In update mode each existing record may be claimed by only one sheet
    // row per evaluation: a second row matching the same record would
    // silently overwrite the first row's write, so it is reported as an
    // ambiguous error instead of being written.
    const claimedExistingIds = new Set();
    const importContext = { mapping: analysis?.mapping || null };

    for (const item of mapped) {
      const existing = typeof findExisting === "function"
        ? findExisting(item.record, workingExisting)
        : null;

      if (existing) {
        if (conflictMode === "update" && typeof onUpdateRow === "function") {
          if (claimedExistingIds.has(existing.id)) {
            results.push({
              ...item,
              status: "error",
              reason: "صف مكرر أو غير محدد: يطابق هذا الصف سجلاً طابقه صف آخر في نفس الملف، فلم تتم كتابته.",
              existing,
            });
            continue;
          }
          const err = typeof validateRecord === "function"
            ? validateRecord(item.record, workingExisting, existing.id, importContext)
            : null;
          if (err) {
            // Not claimed: a later valid row may still target this record
            results.push({ ...item, status: "error", reason: err, existing });
          } else {
            claimedExistingIds.add(existing.id);
            results.push({ ...item, status: "update", reason: "تحديث سجل موجود", existing });
          }
        } else {
          results.push({ ...item, status: "skip", reason: "موجود مسبقاً (سيتم تخطيه)", existing });
        }
        continue;
      }

      const err = typeof validateRecord === "function"
        ? validateRecord(item.record, workingExisting, null, importContext)
        : null;

      if (err) {
        results.push({ ...item, status: "error", reason: err });
      } else {
        workingExisting.push({ id: `__pending_${item.rowNumber}`, ...item.record });
        results.push({ ...item, status: "create", reason: "إضافة جديدة" });
      }
    }

    return results;
  }

  function renderFooter({ actionableCount = 0 } = {}) {
    clearChildren(footerSlot);

    if (importReport) {
      const totalErrors = importReport.failed + importReport.preErrors;
      if (totalErrors > 0) {
        footerSlot.appendChild(
          el("button", {
            type: "button",
            className: "btn btn-secondary",
            onClick: downloadFailedRowsExcel,
          }, [
            createIcon("download", { size: 15 }),
            el("span", { text: `تحميل السطور الفاشلة (${formatNumber(totalErrors, 0)})` }),
          ])
        );
      }

      footerSlot.appendChild(
        el("button", {
          type: "button",
          className: "btn btn-primary",
          onClick: () => {
            workbook = null;
            analysis = null;
            importReport = null;
            previewFilter = "all";
            reportFilter = "all";
            renderUI();
          },
        }, [
          createIcon("refresh", { size: 15 }),
          el("span", { text: "استيراد ملف آخر" }),
        ])
      );
      return;
    }

    // Pre-import stage footer (close via X / Esc)
    footerSlot.appendChild(
      el("button", {
        type: "button",
        className: "btn btn-primary",
        disabled: importing || !workbook || !analysis || actionableCount === 0,
        text: importing
          ? "جاري الاستيراد..."
          : actionableCount > 0
            ? `استيراد (${formatNumber(actionableCount, 0)})`
            : "لا توجد صفوف صالحة للاستيراد",
        onClick: handleStartImport,
      })
    );
  }

  function renderReportView() {
    const { rows, created, updated, failed, skipped, preErrors } = importReport;
    const totalSucceeded = created + updated;
    const totalProblems = failed + preErrors;

    let bannerVariant = "success";
    let bannerIcon = "checkCircle";
    let bannerTitle = "تم استيراد البيانات بنجاح";
    let bannerSub = `تمت معالجة ${formatNumber(rows.length, 0)} صفاً من ملف "${workbook?.filename || ""}".`;

    if (totalProblems > 0 && totalSucceeded > 0) {
      bannerVariant = "warning";
      bannerIcon = "alert";
      bannerTitle = "اكتمل الاستيراد مع وجود سطور تحتاج مراجعة";
      bannerSub = `نجح ${formatNumber(totalSucceeded, 0)} صف، بينما فشل أو تعذر إدخال ${formatNumber(totalProblems, 0)} صف.`;
    } else if (totalProblems > 0 && totalSucceeded === 0) {
      bannerVariant = "danger";
      bannerIcon = "alert";
      bannerTitle = "تعذر استيراد السطور المحددة";
      bannerSub = `فشل إدخال ${formatNumber(totalProblems, 0)} صف. راجع أرقام الصفوف وأسباب الفشل أدناه.`;
    }

    contentSlot.appendChild(
      el("div", { className: `excel-report-banner excel-report-banner--${bannerVariant}` }, [
        el("div", { className: "excel-report-banner-icon" }, [createIcon(bannerIcon, { size: 22 })]),
        el("div", { className: "excel-report-banner-text" }, [
          el("strong", { text: bannerTitle }),
          el("span", { text: bannerSub }),
        ]),
      ])
    );

    const failedRowNums = rows
      .filter((r) => r.status === "failed")
      .map((r) => r.excelRowNumber ?? r.rowNumber);
    const preErrorRowNums = rows
      .filter((r) => r.status === "error")
      .map((r) => r.excelRowNumber ?? r.rowNumber);

    if (failedRowNums.length > 0 || preErrorRowNums.length > 0) {
      const allProblemRows = [...failedRowNums, ...preErrorRowNums].sort((a, b) => a - b);
      const calloutLines = [];
      if (failedRowNums.length > 0) {
        calloutLines.push(
          el("div", { className: "excel-problem-line" }, [
            el("strong", { text: "سطور فشل حفظها في قاعدة البيانات (صف Excel): " }),
            el("span", { className: "ltr-num", text: formatRowNumbersSummary(failedRowNums, 15) }),
          ])
        );
      }
      if (preErrorRowNums.length > 0) {
        calloutLines.push(
          el("div", { className: "excel-problem-line" }, [
            el("strong", { text: "سطور بها أخطاء فحص مسبق (صف Excel): " }),
            el("span", { className: "ltr-num", text: formatRowNumbersSummary(preErrorRowNums, 15) }),
          ])
        );
      }

      contentSlot.appendChild(
        el("div", { className: "excel-problem-callout" }, [
          el("div", { className: "excel-problem-callout-body" }, calloutLines),
          navigator?.clipboard?.writeText
            ? el("button", {
                type: "button",
                className: "btn btn-ghost btn-sm",
                onClick: async () => {
                  try {
                    await navigator.clipboard.writeText(allProblemRows.join(", "));
                    showToast("تم نسخ أرقام السطور الفاشلة.", "success", 2000);
                  } catch (_) {
                    showToast("تعذر النسخ إلى الحافظة.", "error", 2000);
                  }
                },
              }, [
                createIcon("copy", { size: 14 }),
                el("span", { text: "نسخ أرقام السطور" }),
              ])
            : null,
        ])
      );
    }

    const tabs = [
      { key: "all", label: "الكل", count: rows.length, variant: "neutral", alwaysShow: true },
      { key: "failed", label: "فشل الحفظ", count: failed, variant: "danger" },
      { key: "error", label: "أخطاء فحص", count: preErrors, variant: "danger" },
      { key: "created", label: "تمت الإضافة", count: created, variant: "success" },
      { key: "updated", label: "تم التحديث", count: updated, variant: "accent" },
      { key: "skipped", label: "تم التخطي", count: skipped, variant: "muted" },
    ];

    const filteredRows = reportFilter === "all"
      ? rows
      : rows.filter((r) => r.status === reportFilter);
    const displayLimit = 200;
    const visibleRows = filteredRows.slice(0, displayLimit);

    const reportTable = el("div", { className: "excel-preview-wrap excel-report-wrap" }, [
      el("table", { className: "data-table excel-preview-table" }, [
        el("thead", {}, [
          el("tr", {}, [
            el("th", { text: "صف Excel" }),
            el("th", { text: "الحالة" }),
            el("th", { text: "التفاصيل / سبب الفشل" }),
            ...schemaColumns.map((c) => el("th", { text: c.label })),
          ]),
        ]),
        el("tbody", {}, visibleRows.map((item) => {
          const meta = REPORT_STATUS_META[item.status] || REPORT_STATUS_META.failed;
          const rowNum = item.excelRowNumber ?? item.rowNumber;
          return el("tr", { className: meta.rowClass }, [
            el("td", {}, [
              el("span", { className: "excel-row-chip ltr-num", text: `صف ${formatNumber(rowNum, 0)}` }),
            ]),
            el("td", {}, [
              el("span", { className: `badge ${meta.badgeClass}`, text: meta.label }),
            ]),
            el("td", {}, [
              el("span", {
                className: `excel-status-note excel-status-note--${item.status === "skipped" ? "skip" : item.status === "failed" ? "error" : item.status}`,
                text: item.reason || "—",
              }),
            ]),
            ...schemaColumns.map((c) => el("td", { text: formatSchemaCell(c, item.record) })),
          ]);
        })),
      ]),
    ]);

    contentSlot.appendChild(
      el("div", { className: "excel-section" }, [
        buildFilterTabsBar(tabs, reportFilter, (key) => {
          reportFilter = key;
          renderUI();
        }),
        visibleRows.length > 0
          ? reportTable
          : el("p", { className: "unit-notes", text: "لا توجد سطور مطابقة للتصفية المحددة." }),
        filteredRows.length > displayLimit
          ? el("p", {
              className: "form-help",
              text: `تُعرض أول ${formatNumber(displayLimit, 0)} صفاً من أصل ${formatNumber(filteredRows.length, 0)} صف في هذه التصفية.`,
            })
          : null,
      ])
    );

    renderFooter();
  }

  function renderUI(errorMessage = null) {
    clearChildren(contentSlot);

    if (importReport) {
      renderReportView();
      return;
    }

    const dropzone = el("div", {
      className: "excel-dropzone",
      tabindex: "0",
      role: "button",
      "aria-label": "اضغط لاختيار ملف إكسل أو اسحب الملف هنا",
      onClick: () => !importing && fileInput.click(),
      onKeydown: (e) => {
        if ((e.key === "Enter" || e.key === " ") && !importing) {
          e.preventDefault();
          fileInput.click();
        }
      },
    }, [
      el("div", { className: "excel-dropzone-icon" }, [createIcon("fileSpreadsheet", { size: 26 })]),
      el("div", { className: "excel-dropzone-text" }, [
        el("strong", {
          text: workbook
            ? `الملف المحمّل: ${workbook.filename} (${workbook.format.toUpperCase()})`
            : "اسحب ملف الإكسل أو CSV وأفلته هنا، أو اضغط للاختيار",
        }),
        el("span", {
          text: "يدعم تلقائياً صيغ XLSX و XLS و CSV و TSV و ODS بترتيب أعمدة مرن وترجمات عربية/إنجليزية",
        }),
      ]),
      el("div", { className: "excel-dropzone-actions" }, [
        el("button", {
          type: "button",
          className: "btn btn-secondary btn-sm",
          disabled: importing,
          onClick: (e) => {
            e.stopPropagation();
            fileInput.click();
          },
        }, [createIcon("upload", { size: 14 }), el("span", { text: workbook ? "تغيير الملف" : "اختيار ملف" })]),
        el("button", {
          type: "button",
          className: "btn btn-ghost btn-sm",
          disabled: importing,
          onClick: (e) => {
            e.stopPropagation();
            downloadTemplate();
          },
        }, [createIcon("download", { size: 14 }), el("span", { text: "تحميل نموذج Excel" })]),
      ]),
    ]);

    dropzone.addEventListener("dragover", (e) => {
      if (importing) return;
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("is-dragover");
    });
    dropzone.addEventListener("drop", (e) => {
      if (importing) return;
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileSelected(file);
    });

    contentSlot.appendChild(fileInput);
    contentSlot.appendChild(dropzone);

    if (errorMessage) {
      contentSlot.appendChild(el("div", { className: "form-error", text: errorMessage }));
      renderFooter({ actionableCount: 0 });
      return;
    }

    if (!workbook || !analysis) {
      renderFooter({ actionableCount: 0 });
      return;
    }

    // Sheet & Conflict controls
    const configRow = el("div", { className: "excel-config-grid" });

    if (workbook.sheets.length > 1) {
      const sheetSelect = el("select", { className: "select", disabled: importing },
        workbook.sheets.map((s, idx) =>
          el("option", { value: String(idx), text: `${s.name} (${s.rows.length} صف)`, selected: idx === selectedSheetIndex })
        )
      );
      sheetSelect.addEventListener("change", () => {
        selectedSheetIndex = Number(sheetSelect.value);
        analysis = analyzeSheetForImport(workbook.sheets[selectedSheetIndex]?.rows || [], schemaColumns);
        previewFilter = "all";
        renderUI();
      });
      configRow.appendChild(
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "ورقة العمل" }),
          sheetSelect,
        ])
      );
    }

    if (typeof onUpdateRow === "function") {
      const conflictSelect = el("select", { className: "select", disabled: importing }, [
        el("option", { value: "skip", text: "تخطي السجلات الموجودة مسبقاً", selected: conflictMode === "skip" }),
        el("option", { value: "update", text: "تحديث السجلات الموجودة مسبقاً", selected: conflictMode === "update" }),
      ]);
      conflictSelect.addEventListener("change", () => {
        conflictMode = conflictSelect.value;
        renderUI();
      });
      configRow.appendChild(
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "عند وجود تطابق" }),
          conflictSelect,
        ])
      );
    }

    if (configRow.hasChildNodes()) {
      contentSlot.appendChild(configRow);
    }

    // Dynamic Column Mapping section
    const mappingGrid = el("div", { className: "excel-mapping-grid" },
      schemaColumns.map((col) => {
        const select = el("select", { className: "select", disabled: importing }, [
          el("option", { value: "-1", text: "— غير مربوط (افتراضي) —", selected: analysis.mapping[col.key] === undefined }),
          ...analysis.headers.map((h, idx) =>
            el("option", {
              value: String(idx),
              text: h,
              selected: analysis.mapping[col.key] === idx,
            })
          ),
        ]);
        select.addEventListener("change", () => {
          const val = Number(select.value);
          if (val < 0) delete analysis.mapping[col.key];
          else analysis.mapping[col.key] = val;
          renderUI();
        });

        return el("div", { className: "excel-mapping-item" }, [
          el("label", { className: "excel-mapping-label" }, [
            col.label,
            col.required ? el("span", { className: "form-required", text: "*" }) : null,
          ]),
          select,
        ]);
      })
    );

    contentSlot.appendChild(
      el("div", { className: "excel-section" }, [
        el("div", { className: "excel-section-title", text: "ربط الأعمدة تلقائياً (يمكنك تعديل أي عمود):" }),
        mappingGrid,
      ])
    );

    // Evaluate rows
    const previewRows = evaluatePreviewRows();
    const createCount = previewRows.filter((r) => r.status === "create").length;
    const updateCount = previewRows.filter((r) => r.status === "update").length;
    const skipCount = previewRows.filter((r) => r.status === "skip").length;
    const errorCount = previewRows.filter((r) => r.status === "error").length;

    const previewTabs = [
      { key: "all", label: "الكل", count: previewRows.length, variant: "neutral", alwaysShow: true },
      { key: "create", label: "إضافة جديدة", count: createCount, variant: "success", alwaysShow: true },
      { key: "update", label: "تحديث", count: updateCount, variant: "accent" },
      { key: "skip", label: "تخطي", count: skipCount, variant: "muted" },
      { key: "error", label: "أخطاء الفحص", count: errorCount, variant: "danger" },
    ];

    if (previewFilter !== "all" && !previewRows.some((r) => r.status === previewFilter)) {
      previewFilter = "all";
    }

    const filteredPreview = previewFilter === "all"
      ? previewRows
      : previewRows.filter((r) => r.status === previewFilter);
    const displayLimit = 150;
    const visiblePreview = filteredPreview.slice(0, displayLimit);

    const previewTable = el("div", { className: "excel-preview-wrap" }, [
      el("table", { className: "data-table excel-preview-table" }, [
        el("thead", {}, [
          el("tr", {}, [
            el("th", { text: "صف Excel" }),
            ...schemaColumns.map((c) => el("th", { text: c.label })),
            el("th", { text: "نتيجة الفحص" }),
          ]),
        ]),
        el("tbody", {}, visiblePreview.map((item) => {
          const rowNum = item.excelRowNumber ?? item.rowNumber;
          return el("tr", { className: item.status === "error" ? "excel-row-error" : item.status === "skip" ? "row-inactive" : "" }, [
            el("td", {}, [
              el("span", { className: "excel-row-chip ltr-num", text: `صف ${formatNumber(rowNum, 0)}` }),
            ]),
            ...schemaColumns.map((c) => el("td", { text: formatSchemaCell(c, item.record) })),
            el("td", {}, [
              el("span", {
                className: `excel-status-note excel-status-note--${item.status}`,
                text: item.reason,
              }),
            ]),
          ]);
        })),
      ]),
    ]);

    const errorRowNumbers = previewRows
      .filter((r) => r.status === "error")
      .map((r) => r.excelRowNumber ?? r.rowNumber);

    contentSlot.appendChild(
      el("div", { className: "excel-section" }, [
        buildFilterTabsBar(previewTabs, previewFilter, (key) => {
          previewFilter = key;
          renderUI();
        }),
        errorRowNumbers.length > 0
          ? el("div", { className: "excel-precheck-alert" }, [
              createIcon("alert", { size: 15 }),
              el("span", {
                text: `تم رصد أخطاء فحص مسبق في صفوف Excel: ${formatRowNumbersSummary(errorRowNumbers, 10)}`,
              }),
            ])
          : null,
        missingEntities && lastMissingScan.entries.length > 0
          ? el("div", { className: "mew-notice-bar" }, [
              el("div", { className: "mew-notice-bar__text" }, [
                createIcon("spark", { size: 16 }),
                el("span", {}, [
                  el("strong", {
                    text: `رُصد ${formatNumber(lastMissingScan.entries.length, 0)} نواقص علائقية `,
                  }),
                  el("span", {
                    text: `في ${formatNumber(lastMissingScan.summary?.affectedRows || 0, 0)} صفوف — يمكنك ربط المتشابهات أو إنشاؤها الآن وإعادة الفحص تلقائياً.`,
                  }),
                ]),
              ]),
              el("button", {
                type: "button",
                className: "btn btn-primary btn-sm",
                disabled: importing,
                onClick: () => {
                  openMissingEntitiesWizardModal({
                    title: `معالج النواقص الذكي — ${title}`,
                    entries: lastMissingScan.entries,
                    lookupSources: missingEntities.getSources?.() || {},
                    services: missingEntities.services || null,
                    onEntitiesResolved: async (resolved) => {
                      if (resolved?.aliasMap) {
                        for (const [k, v] of resolved.aliasMap.entries()) {
                          sessionAliasMap.set(k, v);
                        }
                      }
                      if (typeof missingEntities.onEntitiesResolved === "function") {
                        await missingEntities.onEntitiesResolved(resolved);
                      }
                      previewFilter = "all";
                      renderUI();
                    },
                  });
                },
              }, [
                createIcon("spark", { size: 14 }),
                el("span", { text: `فتح معالج النواقص (${formatNumber(lastMissingScan.entries.length, 0)})` }),
              ]),
            ])
          : null,
        visiblePreview.length > 0
          ? previewTable
          : el("p", { className: "unit-notes", text: "لا توجد صفوف بيانات تحت صف العناوين." }),
        filteredPreview.length > displayLimit
          ? el("p", {
              className: "form-help",
              text: `تُعرض أول ${formatNumber(displayLimit, 0)} صفاً فقط في المعاينة من إجمالي ${formatNumber(filteredPreview.length, 0)} صف.`,
            })
          : null,
      ])
    );

    renderFooter({ actionableCount: createCount + updateCount });
  }

  async function handleFileSelected(file) {
    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parseSpreadsheetBuffer(buffer, file.name);
      workbook = { ...parsed, filename: file.name };
      selectedSheetIndex = 0;
      previewFilter = "all";
      importReport = null;
      analysis = analyzeSheetForImport(workbook.sheets[0]?.rows || [], schemaColumns);
      renderUI();
    } catch (err) {
      workbook = null;
      analysis = null;
      importReport = null;
      renderUI(err.message || "تعذر قراءة الملف المحدد.");
    } finally {
      fileInput.value = "";
    }
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) handleFileSelected(file);
  });

  async function handleStartImport() {
    if (importing) return;
    const previewRows = evaluatePreviewRows();
    const actionable = previewRows.filter((r) => r.status === "create" || r.status === "update");
    if (actionable.length === 0) return;

    importing = true;
    renderFooter({ actionableCount: actionable.length });

    const progressFill = el("div", { className: "excel-progress-fill", style: "width: 0%" });
    const progressText = el("span", {
      className: "excel-progress-text",
      text: `جاري استيراد 0 من ${formatNumber(actionable.length, 0)}...`,
    });
    const progressBox = el("div", { className: "excel-progress-box" }, [
      el("div", { className: "excel-progress-header" }, [progressText]),
      el("div", { className: "excel-progress-track" }, [progressFill]),
    ]);
    contentSlot.prepend(progressBox);

    let created = 0;
    let updated = 0;
    let failed = 0;
    const outcomesByRow = new Map();

    for (let i = 0; i < actionable.length; i++) {
      const item = actionable[i];
      const rowKey = item.excelRowNumber ?? item.rowNumber;
      try {
        if (item.status === "update" && typeof onUpdateRow === "function" && item.existing) {
          // Handlers may return null to signal a deliberate no-op (e.g. an
          // unchanged locked row): report it as skipped, not updated.
          const updateResult = await onUpdateRow(item.existing.id, item.record, {
            mapping: analysis?.mapping || null,
          });
          if (updateResult === null) {
            outcomesByRow.set(rowKey, { status: "skipped", reason: "بدون تغيير (تم تخطيه)" });
          } else {
            updated++;
            outcomesByRow.set(rowKey, { status: "updated", reason: "تم التحديث بنجاح" });
          }
        } else if (item.status === "create" && typeof onCreateRow === "function") {
          await onCreateRow(item.record);
          created++;
          outcomesByRow.set(rowKey, { status: "created", reason: "تمت الإضافة بنجاح" });
        }
      } catch (err) {
        failed++;
        outcomesByRow.set(rowKey, { status: "failed", reason: extractImportErrorMessage(err) });
      }

      const doneCount = i + 1;
      const pct = Math.round((doneCount / actionable.length) * 100);
      progressFill.style.width = `${pct}%`;
      progressText.textContent = `جاري استيراد ${formatNumber(doneCount, 0)} من ${formatNumber(actionable.length, 0)}...`;
    }

    const reportRows = previewRows.map((item) => {
      const rowKey = item.excelRowNumber ?? item.rowNumber;
      const execOutcome = outcomesByRow.get(rowKey);
      if (execOutcome) {
        return { ...item, status: execOutcome.status, reason: execOutcome.reason };
      }
      if (item.status === "skip") {
        return { ...item, status: "skipped", reason: "موجود مسبقاً (تم تخطيه)" };
      }
      return item;
    });

    const skipped = reportRows.filter((r) => r.status === "skipped").length;
    const preErrors = reportRows.filter((r) => r.status === "error").length;

    importing = false;
    importReport = { rows: reportRows, created, updated, failed, skipped, preErrors };
    reportFilter = failed > 0 ? "failed" : preErrors > 0 ? "error" : "all";
    renderUI();

    const parts = [];
    if (created > 0) parts.push(`إضافة ${formatNumber(created, 0)}`);
    if (updated > 0) parts.push(`تحديث ${formatNumber(updated, 0)}`);
    if (failed > 0) parts.push(`فشل ${formatNumber(failed, 0)}`);

    showToast(
      parts.length > 0 ? `نتيجة الاستيراد: ${parts.join("، ")}.` : "لم يتم استيراد أي سجلات.",
      failed > 0 && created === 0 && updated === 0
        ? "error"
        : failed > 0 || preErrors > 0
          ? "warning"
          : "success",
      4500
    );

    if (typeof onComplete === "function") {
      await onComplete({ created, updated, failed, skipped, preErrors, results: reportRows });
    }
  }

  renderUI();

  const close = openModal({
    title,
    wide: true,
    variant: "utility",
    body: [contentSlot],
    footer: [footerSlot],
  });
}
