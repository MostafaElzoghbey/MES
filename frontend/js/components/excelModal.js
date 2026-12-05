import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatNumber } from "../utils/format.js";
import {
  analyzeSheetForImport,
  buildXlsxBytes,
  mapRowsWithSchema,
  parseSpreadsheetBuffer,
  triggerFileDownload,
} from "../utils/excelEngine.js";
import { openModal } from "./modal.js";
import { showToast } from "./toast.js";

/**
 * نافذة الاستيراد الديناميكي لملفات الإكسل والجداول (عامة لكل شاشات النظام).
 * تدعم:
 * - السحب والإفلات أو اختيار ملف بأي صيغة (XLSX / XLS / CSV / TSV / ODS / HTML-XLS)
 * - اختيار الورقة تلقائياً مع إمكانية التبديل بين أوراق العمل
 * - ربط الأعمدة تلقائياً مع إمكانية التعديل اليدوي
 * - معاينة صفوف البيانات والتحقق المسبق قبل الحفظ
 * - خيار تخطي السجلات الموجودة أو تحديثها
 */
export function openExcelImportModal({
  title = "استيراد بيانات من ملف Excel",
  filePrefix = "template",
  schemaColumns = [],
  existingRows = [],
  templateRows = [],
  findExisting = null,
  validateRecord = null,
  onCreateRow = null,
  onUpdateRow = null,
  onComplete = null,
} = {}) {
  let workbook = null;
  let selectedSheetIndex = 0;
  let analysis = null;
  let conflictMode = typeof onUpdateRow === "function" ? "skip" : "skip";
  let importing = false;

  const contentSlot = el("div", { className: "excel-modal-stack" });
  const importBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    disabled: true,
    text: "بدء الاستيراد",
  });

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

  function evaluatePreviewRows() {
    if (!analysis || analysis.dataRows.length === 0) return [];
    const mapped = mapRowsWithSchema(analysis.dataRows, schemaColumns, analysis.mapping);

    // Build working snapshot so in-file duplicates are detected sequentially
    const workingExisting = [...existingRows];
    const results = [];

    for (const item of mapped) {
      const existing = typeof findExisting === "function"
        ? findExisting(item.record, workingExisting)
        : null;

      if (existing) {
        if (conflictMode === "update" && typeof onUpdateRow === "function") {
          const err = typeof validateRecord === "function"
            ? validateRecord(item.record, workingExisting, existing.id)
            : null;
          if (err) {
            results.push({ ...item, status: "error", reason: err, existing });
          } else {
            results.push({ ...item, status: "update", reason: "تحديث سجل موجود", existing });
          }
        } else {
          results.push({ ...item, status: "skip", reason: "موجود مسبقاً (سيتم تخطيه)", existing });
        }
        continue;
      }

      const err = typeof validateRecord === "function"
        ? validateRecord(item.record, workingExisting, null)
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

  function renderUI(errorMessage = null) {
    clearChildren(contentSlot);

    const dropzone = el("div", {
      className: "excel-dropzone",
      tabindex: "0",
      role: "button",
      "aria-label": "اضغط لاختيار ملف إكسل أو اسحب الملف هنا",
      onClick: () => fileInput.click(),
      onKeydown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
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
          onClick: (e) => {
            e.stopPropagation();
            fileInput.click();
          },
        }, [createIcon("upload", { size: 14 }), el("span", { text: workbook ? "تغيير الملف" : "اختيار ملف" })]),
        el("button", {
          type: "button",
          className: "btn btn-ghost btn-sm",
          onClick: (e) => {
            e.stopPropagation();
            downloadTemplate();
          },
        }, [createIcon("download", { size: 14 }), el("span", { text: "تحميل نموذج Excel" })]),
      ]),
    ]);

    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("is-dragover");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileSelected(file);
    });

    contentSlot.appendChild(fileInput);
    contentSlot.appendChild(dropzone);

    if (errorMessage) {
      contentSlot.appendChild(el("div", { className: "form-error", text: errorMessage }));
      importBtn.disabled = true;
      importBtn.textContent = "بدء الاستيراد";
      return;
    }

    if (!workbook || !analysis) {
      importBtn.disabled = true;
      importBtn.textContent = "بدء الاستيراد";
      return;
    }

    // Sheet & Conflict controls
    const configRow = el("div", { className: "excel-config-grid" });

    if (workbook.sheets.length > 1) {
      const sheetSelect = el("select", { className: "select" },
        workbook.sheets.map((s, idx) =>
          el("option", { value: String(idx), text: `${s.name} (${s.rows.length} صف)`, selected: idx === selectedSheetIndex })
        )
      );
      sheetSelect.addEventListener("change", () => {
        selectedSheetIndex = Number(sheetSelect.value);
        analysis = analyzeSheetForImport(workbook.sheets[selectedSheetIndex]?.rows || [], schemaColumns);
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
      const conflictSelect = el("select", { className: "select" }, [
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
        const select = el("select", { className: "select" }, [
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

    const summaryBar = el("div", { className: "excel-summary-bar" }, [
      el("span", { className: "badge badge-active", text: `إضافة جديدة: ${formatNumber(createCount, 0)}` }),
      updateCount > 0 ? el("span", { className: "badge excel-badge-update", text: `تحديث: ${formatNumber(updateCount, 0)}` }) : null,
      skipCount > 0 ? el("span", { className: "badge badge-inactive", text: `تخطي: ${formatNumber(skipCount, 0)}` }) : null,
      errorCount > 0 ? el("span", { className: "badge excel-badge-error", text: `أخطاء: ${formatNumber(errorCount, 0)}` }) : null,
    ]);

    const previewTable = el("div", { className: "excel-preview-wrap" }, [
      el("table", { className: "data-table excel-preview-table" }, [
        el("thead", {}, [
          el("tr", {}, [
            el("th", { text: "#" }),
            ...schemaColumns.map((c) => el("th", { text: c.label })),
            el("th", { text: "نتيجة الفحص" }),
          ]),
        ]),
        el("tbody", {}, previewRows.slice(0, 50).map((item) =>
          el("tr", { className: item.status === "error" ? "excel-row-error" : item.status === "skip" ? "row-inactive" : "" }, [
            el("td", { className: "ltr-num", text: String(item.rowNumber) }),
            ...schemaColumns.map((c) => {
              const v = item.record[c.key];
              const display = c.type === "boolean" ? (v ? "نشطة" : "معطلة") : (v === "" || v === undefined ? "—" : String(v));
              return el("td", { text: display });
            }),
            el("td", {}, [
              el("span", {
                className: `excel-status-note excel-status-note--${item.status}`,
                text: item.reason,
              }),
            ]),
          ])
        )),
      ]),
    ]);

    contentSlot.appendChild(
      el("div", { className: "excel-section" }, [
        summaryBar,
        previewRows.length > 0
          ? previewTable
          : el("p", { className: "unit-notes", text: "لا توجد صفوف بيانات تحت صف العناوين." }),
        previewRows.length > 50
          ? el("p", { className: "form-help", text: `تُعرض أول 50 صفاً فقط في المعاينة من إجمالي ${formatNumber(previewRows.length, 0)} صف.` })
          : null,
      ])
    );

    const actionableCount = createCount + updateCount;
    importBtn.disabled = importing || actionableCount === 0;
    importBtn.textContent = actionableCount > 0
      ? `استيراد (${formatNumber(actionableCount, 0)})`
      : "لا توجد صفوف صالحة للاستيراد";
  }

  async function handleFileSelected(file) {
    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parseSpreadsheetBuffer(buffer, file.name);
      workbook = { ...parsed, filename: file.name };
      selectedSheetIndex = 0;
      analysis = analyzeSheetForImport(workbook.sheets[0]?.rows || [], schemaColumns);
      renderUI();
    } catch (err) {
      workbook = null;
      analysis = null;
      renderUI(err.message || "تعذر قراءة الملف المحدد.");
    } finally {
      fileInput.value = "";
    }
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) handleFileSelected(file);
  });

  importBtn.addEventListener("click", async () => {
    if (importing) return;
    const previewRows = evaluatePreviewRows();
    const actionable = previewRows.filter((r) => r.status === "create" || r.status === "update");
    if (actionable.length === 0) return;

    importing = true;
    importBtn.disabled = true;
    importBtn.textContent = "جاري الاستيراد...";

    let created = 0;
    let updated = 0;
    let failed = 0;

    for (const item of actionable) {
      try {
        if (item.status === "update" && typeof onUpdateRow === "function" && item.existing) {
          await onUpdateRow(item.existing.id, item.record);
          updated++;
        } else if (item.status === "create" && typeof onCreateRow === "function") {
          await onCreateRow(item.record);
          created++;
        }
      } catch (_) {
        failed++;
      }
    }

    importing = false;
    close();

    const parts = [];
    if (created > 0) parts.push(`إضافة ${formatNumber(created, 0)}`);
    if (updated > 0) parts.push(`تحديث ${formatNumber(updated, 0)}`);
    if (failed > 0) parts.push(`فشل ${formatNumber(failed, 0)}`);

    showToast(
      parts.length > 0 ? `نتيجة الاستيراد: ${parts.join("، ")}.` : "لم يتم استيراد أي سجلات.",
      failed > 0 && created === 0 && updated === 0 ? "error" : "success",
      4500
    );

    if (typeof onComplete === "function") {
      await onComplete({ created, updated, failed });
    }
  });

  renderUI();

  const close = openModal({
    title,
    body: [contentSlot],
    footer: [
      el("button", {
        type: "button",
        className: "btn btn-secondary",
        text: "إلغاء",
        onClick: () => close(),
      }),
      importBtn,
    ],
  });
}
