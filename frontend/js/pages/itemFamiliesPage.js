import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { itemFamiliesService, validateItemFamilyPayload } from "../services/itemFamiliesService.js";
import { createDuplicateWarningBanner } from "../components/duplicateWarningBanner.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة عائلات الأصناف (Item Families Management Screen).
 */
export function createItemFamiliesPage(container) {
  const state = {
    families: [],
    loading: true,
    error: null,
  };

  async function loadItemFamilies() {
    const savedY = window.scrollY;
    const isInitialLoad = state.families.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      state.families = await itemFamiliesService.list();
    } catch (err) {
      state.error = err.message || "تعذر تحميل عائلات الأصناف.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const familyColumns = [
    {
      key: "name",
      label: "اسم عائلة الصنف",
      type: "text",
      required: true,
      unique: true,
      aliases: ["الاسم", "العائلة", "عائلة الصنف", "النوع", "name", "family", "item_family", "title"],
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (family) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: family.name }),
          !family.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطلة" }) : null,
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
      renderCell: (family) =>
        family.notes
          ? el("span", { className: "item-set-notes-text", text: family.notes })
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

  function openFamilyFormModal(existingFamily = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingFamily);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, familyColumns) : null;
    const initialData = isEdit ? existingFamily : isDuplicate ? duplicateInfo.draft : null;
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
        : "مثال: رومي، شيدر، موتزاريلا، ألبان خام",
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
      getExistingRecords: () => state.families,
      excludeId: existingFamily?.id || null,
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول عائلة الصنف (مثل الأصناف التي تندرج تحتها)",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة عائلة صنف جديدة";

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
      setTooltip(saveAndAnotherBtn, "حفظ هذه العائلة والبدء فوراً في إضافة عائلة أخرى", "Ctrl+Shift+Enter");
    }

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          name: nameInput.value,
          is_active: isEdit
            ? Boolean(existingFamily.is_active)
            : isDuplicate
              ? duplicateFrom.is_active !== false
              : true,
          notes: notesInput.value,
        };

        const validationError = validateItemFamilyPayload(payload, state.families, existingFamily?.id || null);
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
            await itemFamiliesService.update(existingFamily.id, payload);
            showToast("تم تحديث بيانات عائلة الصنف بنجاح.", "success");
            close();
          } else {
            await itemFamiliesService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من العائلة بنجاح." : "تمت إضافة عائلة الصنف الجديدة بنجاح.",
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
              await loadItemFamilies();
              return;
            }
            close();
          }
          await loadItemFamilies();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ عائلة الصنف.";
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
          "اسم عائلة الصنف",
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
        ? `تعديل عائلة: ${existingFamily.name}`
        : isDuplicate
          ? `نسخ عائلة: ${duplicateFrom.name}`
          : "إضافة عائلة صنف جديدة",
      variant: "form",
      eyebrow: "عائلات الأصناف",
      body: [form],
      footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => dupBanner.destroy(),
    });

    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(family) {
    try {
      await itemFamiliesService.toggleActive(family);
      showToast(
        family.is_active ? `تم تعطيل عائلة "${family.name}".` : `تم تفعيل عائلة "${family.name}".`,
        "success"
      );
      await loadItemFamilies();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة عائلة الصنف.", "error");
    }
  }

  async function handleDeleteFamily(family) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف عائلة الصنف",
      message: `هل أنت متأكد من حذف عائلة "${family.name}" نهائياً؟`,
      confirmText: "نعم، احذف العائلة",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await itemFamiliesService.remove(family.id);
      showToast(`تم حذف عائلة "${family.name}" بنجاح.`, "success");
      await loadItemFamilies();
    } catch (err) {
      showToast(err.message || "تعذر حذف عائلة الصنف.", "error");
    }
  }

  function renderKpis() {
    const total = state.families.length;
    const activeCount = state.families.filter((f) => f.is_active).length;
    const inactiveCount = total - activeCount;
    const activePercent = total > 0 ? (activeCount / total) * 100 : 0;
    const inactivePercent = total > 0 ? (inactiveCount / total) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "إجمالي عائلات الأصناف",
          value: formatNumber(total, 0),
          hint: "كافة العائلات المعرّفة في الدليل (مثل رومي، شيدر، ألبان)",
          icon: "tag",
          tone: "teal",
        },
        {
          label: "العائلات النشطة",
          value: formatNumber(activeCount, 0),
          hint: "متاحة للاختيار عند إضافة أو تعديل الأصناف",
          icon: "checkCircle",
          tone: "green",
          percent: activePercent,
        },
        {
          label: "العائلات المعطلة",
          value: formatNumber(inactiveCount, 0),
          hint: "موقوفة مؤقتاً عن الاستخدام الجديد",
          icon: "power",
          tone: "amber",
          percent: inactivePercent,
        },
      ],
      { ariaLabel: "ملخص عائلات الأصناف" }
    );
  }

  const dataTable = createDataTable({
    id: "itemFamilies",
    title: "دليل عائلات الأصناف",
    icon: "tag",
    itemLabel: "عائلة صنف مسجلة",
    searchPlaceholder: "ابحث باسم العائلة أو الملاحظة... (اضغط /)",
    searchInputId: "item-families-search-input",
    defaultSort: null,
    columns: familyColumns,
    isRowInactive: (family) => !family.is_active,
    detailTitle: (family) => family.name,
    detailMeta: () => "عائلات الأصناف",
    detailFields: (family) => [
      { label: "اسم عائلة الصنف", value: el("strong", { text: family.name }) },
      { label: "الملاحظات", value: family.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(family.created) },
      { label: "آخر تحديث", value: formatDateTime(family.updated) },
    ],
    getRowActions: (family) => [
      {
        id: "edit",
        label: "تعديل البيانات",
        icon: "edit",
        onSelect: () => openFamilyFormModal(family),
      },
      {
        id: "duplicate",
        label: "نسخ إلى سجل جديد",
        icon: "copy",
        onSelect: () => openFamilyFormModal(null, { duplicateFrom: family }),
      },
      {
        id: "toggle",
        label: family.is_active ? "تعطيل العائلة" : "تفعيل العائلة",
        icon: "power",
        onSelect: () => handleToggleActive(family),
      },
      {
        id: "delete",
        label: "حذف العائلة",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteFamily(family),
      },
    ],
    renderCard: (family, { actionMenuButton, cardCheckbox, isInactive, isSelected }) =>
      el("article", {
        className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: isInactive ? "عائلة معطلة — اضغط لعرض التفاصيل" : "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: family.name }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          family.notes
            ? el("p", { className: "item-set-notes", text: family.notes })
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
        { key: "name", label: "اسم عائلة الصنف", type: "text", unique: true, maxLength: 120 },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "العائلة نشطة ومتاحة للاستخدام في الأصناف",
        },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateItemFamilyPayload({ ...target, ...patch }, state.families, target.id);
        }
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const family of selectedRows) {
          try {
            await itemFamiliesService.update(family.id, {
              name: "name" in patch ? patch.name : family.name,
              is_active: "is_active" in patch ? Boolean(patch.is_active) : Boolean(family.is_active),
              notes: "notes" in patch ? patch.notes : (family.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadItemFamilies();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث العائلات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} عائلة وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} عائلة بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const family of selectedRows) {
        try {
          await itemFamiliesService.remove(family.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadItemFamilies();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} عائلة وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} عائلة بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "itemFamilies",
      sheetName: "عائلات الأصناف",
      importTitle: "استيراد عائلات الأصناف من Excel",
      templateRows: [
        { name: "رومي", notes: "عائلة أجبان الرومي بجميع درجات النضج", is_active: true },
        { name: "جبن أبيض", notes: "عائلة الأجبان البيضاء الطازجة", is_active: true },
      ],
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name);
        return list.find((f) => nameNorm && normalizeText(f.name) === nameNorm);
      },
      validateRecord: (record, list, editingId) => validateItemFamilyPayload(record, list, editingId),
      onCreateRow: (record) => itemFamiliesService.create(record),
      onUpdateRow: (id, record) => itemFamiliesService.update(id, record),
      onImportComplete: () => loadItemFamilies(),
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — عائلات الأصناف",
      fields: [
        { key: "name", label: "اسم عائلة الصنف", type: "text", required: true, unique: true, maxLength: 120, placeholder: "مثال: رومي" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      validate: (record, allRows) => validateItemFamilyPayload(record, allRows, null),
      onCreateRow: (record) => itemFamiliesService.create(record),
      onComplete: () => loadItemFamilies(),
    },
    primaryAction: {
      label: "إضافة عائلة جديدة",
      icon: "plus",
      onClick: () => openFamilyFormModal(null),
    },
    onRefresh: () => loadItemFamilies(),
    emptyTitle: "لا توجد عائلات أصناف مسجلة حتى الآن. ابدأ بإضافة أول عائلة.",
    emptyFilteredTitle: "لا توجد عائلات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول عائلة",
    onCreateEmpty: () => openFamilyFormModal(null),
    onRetry: () => loadItemFamilies(),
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
      dataTable.setData(state.families, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadItemFamilies();
    },
    destroy() {
      dataTable.destroy();
    },
  };
}
