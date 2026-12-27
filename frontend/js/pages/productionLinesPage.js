import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { productionLinesService, validateProductionLinePayload } from "../services/productionLinesService.js";
import { createDuplicateWarningBanner } from "../components/duplicateWarningBanner.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة خطوط الإنتاج (Production Lines Management Screen).
 */
export function createProductionLinesPage(container) {
  const state = {
    productionLines: [],
    loading: true,
    error: null,
  };

  async function loadProductionLines() {
    const savedY = window.scrollY;
    const isInitialLoad = state.productionLines.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      state.productionLines = await productionLinesService.list();
    } catch (err) {
      state.error = err.message || "تعذر تحميل خطوط الإنتاج.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        requestAnimationFrame(() => window.scrollTo(0, savedY));
      }
    }
  }

  const productionLineColumns = [
    {
      key: "name",
      label: "اسم خط الإنتاج",
      type: "text",
      required: true,
      unique: true,
      aliases: ["الاسم", "الخط", "خط الإنتاج", "name", "line", "production_line", "title"],
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (productionLine) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: productionLine.name }),
          !productionLine.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطل" }) : null,
        ]),
    },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      aliases: ["ملاحظات", "الوصف", "notes", "description"],
      sortable: true,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
      renderCell: (productionLine) =>
        productionLine.notes
          ? el("span", { className: "production-line-notes-text", text: productionLine.notes })
          : el("span", { className: "production-line-notes-empty", text: "—" }),
    },
    {
      key: "is_active",
      label: "الحالة",
      type: "boolean",
      aliases: ["نشط", "مفعل", "active", "is_active", "status", "enabled"],
      defaultValue: true,
      hideInTable: true,
      hideInCard: true,
      detailVisible: false,
      quickFilter: true,
      quickFilterAllLabel: "كل الحالات",
      sortable: true,
      filterable: true,
      searchable: false,
      exportLabels: ["نشط", "معطل"],
      filterOptions: [
        { value: true, label: "النشطة فقط" },
        { value: false, label: "المعطلة فقط" },
      ],
    },
  ];

  function openProductionLineFormModal(existingProductionLine = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingProductionLine);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, productionLineColumns) : null;
    const initialData = isEdit ? existingProductionLine : isDuplicate ? duplicateInfo.draft : null;
    const uniqueOriginals = new Map(
      (duplicateInfo?.skippedUnique || []).map((item) => [item.key, item.originalValue])
    );

    let submitting = false;
    let keepOpenAfterSave = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const duplicateBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ من "${duplicateFrom.name}": تم نسخ البيانات المشتركة تلقائياً، وتفريغ الحقول الفريدة لتفادي التكرار.`,
        })
      : null;

    const nameInput = el("input", {
      className: `input ${isDuplicate ? "input-needs-unique" : ""}`.trim(),
      type: "text",
      placeholder: isDuplicate
        ? `أدخل اسماً جديداً (الأصل: ${uniqueOriginals.get("name") || ""})`
        : "مثال: خط الإنتاج الرئيسي",
      value: initialData?.name || "",
      maxLength: 120,
      required: true,
    });
    if (isDuplicate) {
      nameInput.addEventListener("input", () => {
        nameInput.classList.toggle("input-needs-unique", !normalizeText(nameInput.value));
      });
    }

    const dupBanner = createDuplicateWarningBanner({
      input: nameInput,
      getExistingRecords: () => state.productionLines,
      excludeId: existingProductionLine?.id || null,
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول خط الإنتاج",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة خط إنتاج جديد";

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      text: submitLabel,
    });
    setTooltip(saveBtn, submitLabel, "Ctrl+Enter");

    const saveAndAnotherBtn = !isEdit
      ? el("button", {
          type: "button",
          className: "btn btn-secondary",
          text: "حفظ وإضافة آخر",
        })
      : null;
    if (saveAndAnotherBtn) {
      setTooltip(saveAndAnotherBtn, "حفظ هذا الخط والبدء فوراً في إضافة خط آخر", "Ctrl+Shift+Enter");
    }

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          name: nameInput.value,
          is_active: isEdit
            ? Boolean(existingProductionLine.is_active)
            : isDuplicate
              ? duplicateFrom.is_active !== false
              : true,
          notes: notesInput.value,
        };

        const validationError = validateProductionLinePayload(
          payload,
          state.productionLines,
          existingProductionLine?.id || null
        );
        if (validationError) {
          errorBanner.textContent = validationError;
          errorBanner.hidden = false;
          return;
        }

        errorBanner.hidden = true;
        submitting = true;
        saveBtn.disabled = true;
        if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = true;
        saveBtn.textContent = "جاري الحفظ...";

        try {
          if (isEdit) {
            await productionLinesService.update(existingProductionLine.id, payload);
            showToast("تم تحديث بيانات خط الإنتاج بنجاح.", "success");
            close();
          } else {
            await productionLinesService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من خط الإنتاج بنجاح." : "تمت إضافة خط الإنتاج الجديد بنجاح.",
              "success"
            );
            if (keepOpenAfterSave) {
              keepOpenAfterSave = false;
              submitting = false;
              saveBtn.disabled = false;
              if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
              saveBtn.textContent = submitLabel;
              nameInput.value = "";
              dupBanner.checkNow();
              nameInput.focus({ preventScroll: true });
              await loadProductionLines();
              return;
            }
            close();
          }
          await loadProductionLines();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ خط الإنتاج.";
          errorBanner.hidden = false;
          submitting = false;
          saveBtn.disabled = false;
          if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
          saveBtn.textContent = submitLabel;
        }
      },
    }, [
      duplicateBanner ? el("div", { className: "form-field form-field--full" }, [duplicateBanner]) : null,
      el("div", { className: "form-field form-field--full" }, [errorBanner]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "اسم خط الإنتاج",
          el("span", { className: "form-required", text: "*" }),
        ]),
        nameInput,
        dupBanner.element,
        isDuplicate && uniqueOriginals.get("name")
          ? el("span", { className: "form-help form-help--unique", text: `حقل فريد — الأصل: ${uniqueOriginals.get("name")}` })
          : null,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "form-label", text: "ملاحظات" }),
        notesInput,
      ]),
    ]);

    saveBtn.addEventListener("click", () => {
      keepOpenAfterSave = false;
      form.requestSubmit();
    });
    if (saveAndAnotherBtn) {
      saveAndAnotherBtn.addEventListener("click", () => {
        keepOpenAfterSave = true;
        form.requestSubmit();
      });
    }

    form.addEventListener("keydown", (e) => {
      if (!isEdit && matchesShortcutEvent(e, "Ctrl+Shift+Enter")) {
        e.preventDefault();
        keepOpenAfterSave = true;
        form.requestSubmit();
      }
    });

    const close = openModal({
      title: isEdit
        ? `تعديل خط: ${existingProductionLine.name}`
        : isDuplicate
          ? `نسخ خط: ${duplicateFrom.name}`
          : "إضافة خط إنتاج جديد",
      variant: "form",
      eyebrow: "خطوط الإنتاج",
      body: [form],
      footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => dupBanner.destroy(),
    });

    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(productionLine) {
    try {
      await productionLinesService.toggleActive(productionLine);
      showToast(
        productionLine.is_active
          ? `تم تعطيل خط "${productionLine.name}".`
          : `تم تفعيل خط "${productionLine.name}".`,
        "success"
      );
      await loadProductionLines();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة خط الإنتاج.", "error");
    }
  }

  async function handleDeleteProductionLine(productionLine) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف خط الإنتاج",
      message: `هل أنت متأكد من حذف خط "${productionLine.name}" نهائياً؟`,
      confirmText: "نعم، احذف الخط",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await productionLinesService.remove(productionLine.id);
      showToast(`تم حذف خط "${productionLine.name}" بنجاح.`, "success");
      await loadProductionLines();
    } catch (err) {
      showToast(err.message || "تعذر حذف خط الإنتاج.", "error");
    }
  }

  function renderKpis() {
    const total = state.productionLines.length;
    const activeCount = state.productionLines.filter((line) => line.is_active).length;
    const inactiveCount = total - activeCount;
    const activePercent = total > 0 ? (activeCount / total) * 100 : 0;
    const inactivePercent = total > 0 ? (inactiveCount / total) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "إجمالي خطوط الإنتاج",
          value: formatNumber(total, 0),
          hint: "كافة الخطوط المعرّفة في المصنع",
          icon: "cog",
          tone: "teal",
        },
        {
          label: "الخطوط النشطة",
          value: formatNumber(activeCount, 0),
          hint: "متاحة للتشغيل وعمليات الإنتاج",
          icon: "checkCircle",
          tone: "green",
          percent: activePercent,
        },
        {
          label: "الخطوط المعطلة",
          value: formatNumber(inactiveCount, 0),
          hint: "متوقفة مؤقتاً عن التشغيل الجديد",
          icon: "power",
          tone: "amber",
          percent: inactivePercent,
        },
      ],
      { ariaLabel: "ملخص خطوط الإنتاج" }
    );
  }

  const dataTable = createDataTable({
    id: "productionLines",
    title: "دليل خطوط الإنتاج",
    icon: "cog",
    itemLabel: "خط إنتاج مسجل",
    searchPlaceholder: "ابحث باسم خط الإنتاج أو الملاحظة... (اضغط /)",
    searchInputId: "production-lines-search-input",
    defaultSort: null,
    columns: productionLineColumns,
    isRowInactive: (productionLine) => !productionLine.is_active,
    detailTitle: (productionLine) => productionLine.name,
    detailMeta: () => "خطوط الإنتاج",
    // الاسم ظاهر أصلًا في عنوان النافذة (detailTitle) فلا نكرره كأول حقل.
    detailFields: (productionLine) => [
      { label: "الملاحظات", value: productionLine.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(productionLine.created) },
      { label: "آخر تحديث", value: formatDateTime(productionLine.updated) },
    ],
    getRowActions: (productionLine) => [
      {
        id: "edit",
        label: "تعديل البيانات",
        icon: "edit",
        onSelect: () => openProductionLineFormModal(productionLine),
      },
      {
        id: "duplicate",
        label: "نسخ إلى سجل جديد",
        icon: "copy",
        onSelect: () => openProductionLineFormModal(null, { duplicateFrom: productionLine }),
      },
      {
        id: "toggle",
        label: productionLine.is_active ? "تعطيل الخط" : "تفعيل الخط",
        icon: "power",
        onSelect: () => handleToggleActive(productionLine),
      },
      {
        id: "delete",
        label: "حذف الخط",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteProductionLine(productionLine),
      },
    ],
    renderCard: (productionLine, { actionMenuButton, cardCheckbox, isInactive, isSelected }) =>
      el("article", {
        className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: isInactive ? "خط معطل — اضغط لعرض التفاصيل" : "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: productionLine.name }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          productionLine.notes
            ? el("p", { className: "production-line-notes", text: productionLine.notes })
            : el("p", { className: "production-line-notes production-line-notes--empty", text: "لا توجد ملاحظات مسجلة" }),
        ]),
        el("div", { className: "data-card-footer" }, [
          el("span", {
            className: `card-status-pill ${isInactive ? "card-status-pill--inactive" : "card-status-pill--active"}`,
          }, [
            el("span", { className: "card-status-dot", "aria-hidden": "true" }),
            el("span", { text: isInactive ? "معطل" : "نشط" }),
          ]),
          el("span", { className: "data-card-details-hint" }, [
            el("span", { text: "التفاصيل" }),
            createIcon("chevronLeft", { size: 13 }),
          ]),
        ]),
      ]),
    selectable: true,
    pagination: {
      enabled: true,
      pageSize: 10,
      pageSizeOptions: [10, 25, 50, 100],
    },
    bulkEdit: {
      fields: [
        { key: "name", label: "اسم خط الإنتاج", type: "text", unique: true, maxLength: 120 },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "الخط نشط ومتاح للتشغيل وعمليات الإنتاج",
        },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateProductionLinePayload({ ...target, ...patch }, state.productionLines, target.id);
        }
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const productionLine of selectedRows) {
          try {
            await productionLinesService.update(productionLine.id, {
              name: "name" in patch ? patch.name : productionLine.name,
              is_active: "is_active" in patch ? Boolean(patch.is_active) : Boolean(productionLine.is_active),
              notes: "notes" in patch ? patch.notes : (productionLine.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadProductionLines();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث الخطوط المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} خط وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} خط بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const productionLine of selectedRows) {
        try {
          await productionLinesService.remove(productionLine.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadProductionLines();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} خط وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} خط بنجاح.`,
        failed > 0 ? "warning" : "success"
      );
    },
    excel: {
      filePrefix: "productionLines",
      sheetName: "خطوط الإنتاج",
      importTitle: "استيراد خطوط الإنتاج من Excel",
      templateRows: [
        { name: "خط الإنتاج الرئيسي", notes: "الخط الأساسي لعمليات التصنيع", is_active: true },
        { name: "خط التعبئة والتغليف", notes: "خط تعبئة وتغليف المنتجات النهائية", is_active: true },
      ],
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name);
        return list.find((line) => nameNorm && normalizeText(line.name) === nameNorm);
      },
      validateRecord: (record, list, editingId) => validateProductionLinePayload(record, list, editingId),
      onCreateRow: (record) => productionLinesService.create(record),
      onUpdateRow: (id, record) => productionLinesService.update(id, record),
      onImportComplete: () => loadProductionLines(),
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — خطوط الإنتاج",
      fields: [
        { key: "name", label: "اسم خط الإنتاج", type: "text", required: true, unique: true, maxLength: 120, placeholder: "مثال: خط الإنتاج الرئيسي" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      validate: (record, allRows) => validateProductionLinePayload(record, allRows, null),
      onCreateRow: (record) => productionLinesService.create(record),
      onComplete: () => loadProductionLines(),
    },
    primaryAction: {
      label: "إضافة خط جديد",
      icon: "plus",
      onClick: () => openProductionLineFormModal(null),
    },
    onRefresh: () => loadProductionLines(),
    emptyTitle: "لا توجد خطوط إنتاج مسجلة حتى الآن. ابدأ بإضافة أول خط إنتاج.",
    emptyFilteredTitle: "لا توجد خطوط إنتاج مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول خط",
    onCreateEmpty: () => openProductionLineFormModal(null),
    onRetry: () => loadProductionLines(),
  });

  const kpiSlot = el("div", { className: "page-kpi-slot" });
  const tableSlot = el("div");
  let slotsMounted = false;

  function ensureSlots() {
    if (slotsMounted) return;
    tableSlot.replaceChildren(dataTable.element);
    container.replaceChildren(kpiSlot, tableSlot);
    slotsMounted = true;
  }

  function preserveScroll(fn) {
    const x = window.scrollX;
    const y = window.scrollY;
    fn();
    requestAnimationFrame(() => {
      if (window.scrollY !== y) window.scrollTo(x, y);
    });
  }

  function render() {
    ensureSlots();
    preserveScroll(() => {
      kpiSlot.replaceChildren(renderKpis());
      dataTable.setData(state.productionLines, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadProductionLines();
    },
    destroy() {
      dataTable.destroy();
    },
  };
}
