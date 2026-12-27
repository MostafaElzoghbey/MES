import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { itemsSetsService, validateItemSetPayload } from "../services/itemsSetsService.js";
import { createDuplicateWarningBanner } from "../components/duplicateWarningBanner.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة فئات الأصناف (Items Sets Management Screen).
 */
export function createItemsSetsPage(container) {
  const state = {
    itemSets: [],
    loading: true,
    error: null,
  };

  async function loadItemsSets() {
    const savedY = window.scrollY;
    const isInitialLoad = state.itemSets.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      state.itemSets = await itemsSetsService.list();
    } catch (err) {
      state.error = err.message || "تعذر تحميل فئات الأصناف.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const itemSetColumns = [
    {
      key: "name",
      label: "اسم الصنف",
      type: "text",
      required: true,
      unique: true,
      aliases: ["الاسم", "الصنف", "الفئة", "name", "item", "category", "title"],
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (itemSet) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: itemSet.name }),
          !itemSet.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطلة" }) : null,
        ]),
    },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      aliases: ["ملاحظات", "الوصف", "ملاحظة", "notes", "note", "description", "remarks"],
      sortable: true,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
      renderCell: (itemSet) =>
        itemSet.notes
          ? el("span", { className: "item-set-notes-text", text: itemSet.notes })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "is_active",
      label: "الحالة",
      type: "boolean",
      aliases: ["نشط", "نشطة", "مفعل", "active", "is_active", "status", "enabled"],
      defaultValue: true,
      hideInTable: true,
      hideInCard: true,
      detailVisible: false,
      quickFilter: true,
      quickFilterAllLabel: "كل الحالات",
      sortable: true,
      filterable: true,
      searchable: false,
      exportLabels: ["نشطة", "معطلة"],
      filterOptions: [
        { value: true, label: "النشطة فقط" },
        { value: false, label: "المعطلة فقط" },
      ],
    },
  ];

  function openItemSetFormModal(existingItemSet = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingItemSet);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, itemSetColumns) : null;
    const initialData = isEdit ? existingItemSet : isDuplicate ? duplicateInfo.draft : null;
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
        : "مثال: مواد خام",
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
      getExistingRecords: () => state.itemSets,
      excludeId: existingItemSet?.id || null,
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول فئة الصنف",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة فئة صنف جديدة";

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
      setTooltip(saveAndAnotherBtn, "حفظ هذه الفئة والبدء فوراً في إضافة فئة أخرى", "Ctrl+Shift+Enter");
    }

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          name: nameInput.value,
          is_active: isEdit
            ? Boolean(existingItemSet.is_active)
            : isDuplicate
              ? duplicateFrom.is_active !== false
              : true,
          notes: notesInput.value,
        };

        const validationError = validateItemSetPayload(payload, state.itemSets, existingItemSet?.id || null);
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
            await itemsSetsService.update(existingItemSet.id, payload);
            showToast("تم تحديث بيانات فئة الصنف بنجاح.", "success");
            close();
          } else {
            await itemsSetsService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من الفئة بنجاح." : "تمت إضافة فئة الصنف الجديدة بنجاح.",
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
              await loadItemsSets();
              return;
            }
            close();
          }
          await loadItemsSets();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ فئة الصنف.";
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
          "اسم الصنف",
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
        ? `تعديل فئة: ${existingItemSet.name}`
        : isDuplicate
          ? `نسخ فئة: ${duplicateFrom.name}`
          : "إضافة فئة صنف جديدة",
      variant: "form",
      eyebrow: "فئات الأصناف",
      body: [form],
      footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => dupBanner.destroy(),
    });

    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(itemSet) {
    try {
      await itemsSetsService.toggleActive(itemSet);
      showToast(
        itemSet.is_active ? `تم تعطيل فئة "${itemSet.name}".` : `تم تفعيل فئة "${itemSet.name}".`,
        "success"
      );
      await loadItemsSets();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة الفئة.", "error");
    }
  }

  async function handleDeleteItemSet(itemSet) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف الفئة",
      message: `هل أنت متأكد من حذف فئة "${itemSet.name}" نهائياً؟`,
      confirmText: "نعم، احذف الفئة",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await itemsSetsService.remove(itemSet.id);
      showToast(`تم حذف فئة "${itemSet.name}" بنجاح.`, "success");
      await loadItemsSets();
    } catch (err) {
      showToast(err.message || "تعذر حذف الفئة.", "error");
    }
  }

  function renderKpis() {
    const total = state.itemSets.length;
    const activeCount = state.itemSets.filter((s) => s.is_active).length;
    const inactiveCount = total - activeCount;
    const activePercent = total > 0 ? (activeCount / total) * 100 : 0;
    const inactivePercent = total > 0 ? (inactiveCount / total) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "إجمالي فئات الأصناف",
          value: formatNumber(total, 0),
          hint: "كافة الفئات المعرّفة في الدليل",
          icon: "box",
          tone: "teal",
        },
        {
          label: "الفئات النشطة",
          value: formatNumber(activeCount, 0),
          hint: "متاحة للاختيار في الأصناف والفواتير",
          icon: "checkCircle",
          tone: "green",
          percent: activePercent,
        },
        {
          label: "الفئات المعطلة",
          value: formatNumber(inactiveCount, 0),
          hint: "موقوفة مؤقتاً عن الاستخدام الجديد",
          icon: "power",
          tone: "amber",
          percent: inactivePercent,
        },
      ],
      { ariaLabel: "ملخص فئات الأصناف" }
    );
  }

  const dataTable = createDataTable({
    id: "itemsSets",
    title: "دليل فئات الأصناف",
    icon: "box",
    itemLabel: "فئة صنف مسجلة",
    searchPlaceholder: "ابحث باسم الصنف أو الملاحظة... (اضغط /)",
    searchInputId: "items-sets-search-input",
    defaultSort: null,
    columns: itemSetColumns,
    isRowInactive: (itemSet) => !itemSet.is_active,
    detailTitle: (itemSet) => itemSet.name,
    detailMeta: () => "فئات الأصناف",
    detailFields: (itemSet) => [
      { label: "اسم الصنف", value: el("strong", { text: itemSet.name }) },
      { label: "الملاحظات", value: itemSet.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(itemSet.created) },
      { label: "آخر تحديث", value: formatDateTime(itemSet.updated) },
    ],
    getRowActions: (itemSet) => [
      {
        id: "edit",
        label: "تعديل البيانات",
        icon: "edit",
        onSelect: () => openItemSetFormModal(itemSet),
      },
      {
        id: "duplicate",
        label: "نسخ إلى سجل جديد",
        icon: "copy",
        onSelect: () => openItemSetFormModal(null, { duplicateFrom: itemSet }),
      },
      {
        id: "toggle",
        label: itemSet.is_active ? "تعطيل الفئة" : "تفعيل الفئة",
        icon: "power",
        onSelect: () => handleToggleActive(itemSet),
      },
      {
        id: "delete",
        label: "حذف الفئة",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteItemSet(itemSet),
      },
    ],
    renderCard: (itemSet, { actionMenuButton, cardCheckbox, isInactive, isSelected }) =>
      el("article", {
        className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: isInactive ? "فئة معطلة — اضغط لعرض التفاصيل" : "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: itemSet.name }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          itemSet.notes
            ? el("p", { className: "item-set-notes", text: itemSet.notes })
            : el("p", { className: "item-set-notes item-set-notes--empty", text: "لا توجد ملاحظات مسجلة" }),
        ]),
        el("div", { className: "data-card-footer" }, [
          el("span", {
            className: `card-status-pill ${isInactive ? "card-status-pill--inactive" : "card-status-pill--active"}`,
          }, [
            el("span", { className: "card-status-dot", "aria-hidden": "true" }),
            el("span", { text: isInactive ? "معطلة" : "نشطة" }),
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
        { key: "name", label: "اسم الصنف", type: "text", unique: true, maxLength: 120 },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "الفئة نشطة ومتاحة للاستخدام في الأصناف والفواتير",
        },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateItemSetPayload({ ...target, ...patch }, state.itemSets, target.id);
        }
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const itemSet of selectedRows) {
          try {
            await itemsSetsService.update(itemSet.id, {
              name: "name" in patch ? patch.name : itemSet.name,
              is_active: "is_active" in patch ? Boolean(patch.is_active) : Boolean(itemSet.is_active),
              notes: "notes" in patch ? patch.notes : (itemSet.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadItemsSets();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث الفئات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} فئة وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} فئة بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const itemSet of selectedRows) {
        try {
          await itemsSetsService.remove(itemSet.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadItemsSets();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} فئة وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} فئة بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "itemsSets",
      sheetName: "فئات الأصناف",
      importTitle: "استيراد فئات الأصناف من Excel",
      templateRows: [
        { name: "مواد خام", notes: "فئة المواد الأساسية للتصنيع", is_active: true },
        { name: "منتجات تامة", notes: "فئة المنتجات الجاهزة للبيع", is_active: true },
      ],
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name);
        return list.find((s) => nameNorm && normalizeText(s.name) === nameNorm);
      },
      validateRecord: (record, list, editingId) => validateItemSetPayload(record, list, editingId),
      onCreateRow: (record) => itemsSetsService.create(record),
      onUpdateRow: (id, record) => itemsSetsService.update(id, record),
      onImportComplete: () => loadItemsSets(),
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — فئات الأصناف",
      fields: [
        { key: "name", label: "اسم الصنف", type: "text", required: true, unique: true, maxLength: 120, placeholder: "مثال: مواد خام" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      validate: (record, allRows) => validateItemSetPayload(record, allRows, null),
      onCreateRow: (record) => itemsSetsService.create(record),
      onComplete: () => loadItemsSets(),
    },
    primaryAction: {
      label: "إضافة فئة جديدة",
      icon: "plus",
      onClick: () => openItemSetFormModal(null),
    },
    onRefresh: () => loadItemsSets(),
    emptyTitle: "لا توجد فئات مسجلة حتى الآن. ابدأ بإضافة أول فئة صنف.",
    emptyFilteredTitle: "لا توجد فئات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول فئة",
    onCreateEmpty: () => openItemSetFormModal(null),
    onRetry: () => loadItemsSets(),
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
    const prevY = window.scrollY;
    fn();
    if (window.scrollY !== prevY) {
      window.scrollTo({ top: prevY, behavior: "instant" });
    }
  }

  function render() {
    ensureSlots();
    preserveScroll(() => {
      kpiSlot.replaceChildren(renderKpis());
      dataTable.setData(state.itemSets, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadItemsSets();
    },
    destroy() {
      dataTable.destroy();
    },
  };
}
