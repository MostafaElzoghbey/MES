import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { unitsService, validateUnitPayload } from "../services/unitsService.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة وحدات القياس (Units Management Screen).
 */
export function createUnitsPage(container) {
  const state = {
    units: [],
    loading: true,
    error: null,
  };

  function formatDateTime(value) {
    if (!value) return "—";
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return new Intl.DateTimeFormat("ar-EG", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(d);
  }

  async function loadUnits() {
    const savedY = window.scrollY;
    const isInitialLoad = state.units.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      state.units = await unitsService.list();
    } catch (err) {
      state.error = err.message || "تعذر تحميل وحدات القياس.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const unitColumns = [
    {
      key: "name",
      label: "اسم الوحدة",
      type: "text",
      required: true,
      unique: true,
      aliases: ["الاسم", "الوحدة", "name", "unit", "unit name", "title"],
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (unit) => el("strong", { text: unit.name }),
    },
    {
      key: "symbol",
      label: "الرمز",
      type: "text",
      required: true,
      unique: true,
      aliases: ["الرمز المختصر", "اختصار", "كود", "symbol", "code", "abbr", "short"],
      sortable: true,
      filterable: true,
      searchable: true,
      headerChip: true,
      renderCell: (unit) => el("span", { className: "unit-symbol-chip", text: unit.symbol }),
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
      renderCell: (unit) =>
        unit.notes
          ? el("span", { className: "unit-notes-text", text: unit.notes })
          : el("span", { className: "unit-notes-empty", text: "—" }),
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

  function openUnitFormModal(existingUnit = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingUnit);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, unitColumns) : null;
    const initialData = isEdit ? existingUnit : isDuplicate ? duplicateInfo.draft : null;
    const uniqueOriginals = new Map(
      (duplicateInfo?.skippedUnique || []).map((item) => [item.key, item.originalValue])
    );

    let submitting = false;
    let keepOpenAfterSave = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const duplicateBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ من "${duplicateFrom.name} (${duplicateFrom.symbol})": تم نسخ البيانات المشتركة تلقائياً، وتفريغ الحقول الفريدة لتفادي التكرار.`,
        })
      : null;

    const nameInput = el("input", {
      className: `input ${isDuplicate ? "input-needs-unique" : ""}`.trim(),
      type: "text",
      placeholder: isDuplicate
        ? `أدخل اسماً جديداً (الأصل: ${uniqueOriginals.get("name") || ""})`
        : "مثال: كيلوجرام",
      value: initialData?.name || "",
      maxLength: 80,
      required: true,
    });
    const symbolInput = el("input", {
      className: `input ${isDuplicate ? "input-needs-unique" : ""}`.trim(),
      type: "text",
      placeholder: isDuplicate
        ? `أدخل رمزاً جديداً (الأصل: ${uniqueOriginals.get("symbol") || ""})`
        : "مثال: كجم",
      value: initialData?.symbol || "",
      maxLength: 20,
      required: true,
    });

    if (isDuplicate) {
      nameInput.addEventListener("input", () => {
        nameInput.classList.toggle("input-needs-unique", !normalizeText(nameInput.value));
      });
      symbolInput.addEventListener("input", () => {
        symbolInput.classList.toggle("input-needs-unique", !normalizeText(symbolInput.value));
      });
    }

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول استخدام الوحدة في المصنع والمخازن",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة الوحدة";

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
      setTooltip(saveAndAnotherBtn, "حفظ هذه الوحدة والبدء فوراً في إضافة وحدة أخرى", "Ctrl+Shift+Enter");
    }

    const cancelBtn = el("button", {
      type: "button",
      className: "btn btn-secondary",
      text: "إلغاء",
      onClick: () => close(),
    });
    setTooltip(cancelBtn, "إلغاء وإغلاق النافذة", "Escape");

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          name: nameInput.value,
          symbol: symbolInput.value,
          is_active: isEdit ? Boolean(existingUnit.is_active) : true,
          notes: notesInput.value,
        };

        const validationError = validateUnitPayload(payload, state.units, existingUnit?.id || null);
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
            await unitsService.update(existingUnit.id, payload);
            showToast("تم تحديث بيانات الوحدة بنجاح.", "success");
            close();
          } else {
            await unitsService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من الوحدة بنجاح." : "تمت إضافة الوحدة الجديدة بنجاح.",
              "success"
            );
            if (keepOpenAfterSave) {
              keepOpenAfterSave = false;
              submitting = false;
              saveBtn.disabled = false;
              if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
              saveBtn.textContent = submitLabel;
              nameInput.value = "";
              symbolInput.value = "";
              nameInput.focus({ preventScroll: true });
              await loadUnits();
              return;
            }
            close();
          }
          await loadUnits();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ الوحدة.";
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
          "اسم الوحدة",
          el("span", { className: "form-required", text: "*" }),
        ]),
        nameInput,
        isDuplicate && uniqueOriginals.get("name")
          ? el("span", { className: "form-help form-help--unique", text: `حقل فريد — الأصل: ${uniqueOriginals.get("name")}` })
          : null,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "الرمز المختصر",
          el("span", { className: "form-required", text: "*" }),
        ]),
        symbolInput,
        isDuplicate && uniqueOriginals.get("symbol")
          ? el("span", { className: "form-help form-help--unique", text: `حقل فريد — الأصل: ${uniqueOriginals.get("symbol")}` })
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
        ? `تعديل وحدة: ${existingUnit.name}`
        : isDuplicate
          ? `نسخ وحدة: ${duplicateFrom.name}`
          : "إضافة وحدة قياس جديدة",
      body: [form],
      footer: [
        cancelBtn,
        saveAndAnotherBtn,
        saveBtn,
      ],
    });

    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(unit) {
    try {
      await unitsService.toggleActive(unit);
      showToast(
        unit.is_active ? `تم تعطيل وحدة "${unit.name}".` : `تم تفعيل وحدة "${unit.name}".`,
        "success"
      );
      await loadUnits();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة الوحدة.", "error");
    }
  }

  async function handleDeleteUnit(unit) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف الوحدة",
      message: `هل أنت متأكد من حذف وحدة "${unit.name} (${unit.symbol})" نهائياً؟`,
      confirmText: "نعم، احذف الوحدة",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await unitsService.remove(unit.id);
      showToast(`تم حذف وحدة "${unit.name}" بنجاح.`, "success");
      await loadUnits();
    } catch (err) {
      showToast(err.message || "تعذر حذف الوحدة.", "error");
    }
  }

  function renderKpis() {
    const total = state.units.length;
    const activeCount = state.units.filter((u) => u.is_active).length;
    const inactiveCount = total - activeCount;

    const kpis = [
      {
        label: "إجمالي وحدات القياس",
        value: formatNumber(total, 0),
        hint: "كافة الوحدات المعرّفة في الدليل",
        icon: "scale",
        tone: "teal",
      },
      {
        label: "الوحدات النشطة",
        value: formatNumber(activeCount, 0),
        hint: "متاحة للاختيار في الفواتير والمخازن",
        icon: "checkCircle",
        tone: "green",
      },
      {
        label: "الوحدات المعطلة",
        value: formatNumber(inactiveCount, 0),
        hint: "موقوفة مؤقتاً عن الاستخدام الجديد",
        icon: "power",
        tone: "amber",
      },
    ];

    return el("section", { className: "kpi-grid", "aria-label": "ملخص الوحدات" }, kpis.map((item) =>
      el("article", { className: "kpi-card" }, [
        el("div", { className: "kpi-header" }, [
          el("span", { className: "kpi-label", text: item.label }),
          el("span", { className: `kpi-icon-badge kpi-icon-badge--${item.tone}` }, [
            createIcon(item.icon, { size: 18 }),
          ]),
        ]),
        el("div", { className: "kpi-value ltr-num", text: item.value }),
        el("div", { className: "kpi-hint", text: item.hint }),
      ])
    ));
  }

  const dataTable = createDataTable({
    id: "units",
    title: "دليل وحدات القياس المعتمدة",
    icon: "scale",
    itemLabel: "وحدة مسجلة",
    searchPlaceholder: "ابحث باسم الوحدة أو الرمز أو الملاحظة... (اضغط /)",
    searchInputId: "units-search-input",
    defaultSort: { key: "name", direction: "asc" },
    columns: unitColumns,
    isRowInactive: (unit) => !unit.is_active,
    detailTitle: (unit) => `بيانات الوحدة: ${unit.name}`,
    detailFields: (unit) => [
      { label: "اسم الوحدة", value: el("strong", { text: unit.name }) },
      { label: "الرمز المختصر", value: el("span", { className: "unit-symbol-chip", text: unit.symbol }) },
      { label: "الملاحظات", value: unit.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(unit.created) },
      { label: "آخر تحديث", value: formatDateTime(unit.updated) },
    ],
    getRowActions: (unit) => [
      {
        id: "edit",
        label: "تعديل البيانات",
        icon: "edit",
        onSelect: () => openUnitFormModal(unit),
      },
      {
        id: "duplicate",
        label: "نسخ إلى سجل جديد",
        icon: "copy",
        onSelect: () => openUnitFormModal(null, { duplicateFrom: unit }),
      },
      {
        id: "toggle",
        label: unit.is_active ? "تعطيل الوحدة" : "تفعيل الوحدة",
        icon: "power",
        onSelect: () => handleToggleActive(unit),
      },
      {
        id: "delete",
        label: "حذف الوحدة",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteUnit(unit),
      },
    ],
    renderCard: (unit, { actionMenuButton, cardCheckbox, isInactive, isSelected }) =>
      el("article", {
        className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: isInactive ? "وحدة معطلة — اضغط لعرض التفاصيل" : "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: unit.name }),
              ]),
              el("div", { className: "data-card-chips" }, [
                el("span", { className: "unit-symbol-chip", text: unit.symbol }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          unit.notes
            ? el("p", { className: "unit-notes", text: unit.notes })
            : el("p", { className: "unit-notes unit-notes--empty", text: "لا توجد ملاحظات مسجلة" }),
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
        { key: "name", label: "اسم الوحدة", type: "text", unique: true, maxLength: 80 },
        { key: "symbol", label: "الرمز المختصر", type: "text", unique: true, maxLength: 20 },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "الوحدة نشطة ومتاحة للاستخدام في الفواتير والمخازن",
        },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateUnitPayload({ ...target, ...patch }, state.units, target.id);
        }
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const unit of selectedRows) {
          try {
            await unitsService.update(unit.id, {
              name: "name" in patch ? patch.name : unit.name,
              symbol: "symbol" in patch ? patch.symbol : unit.symbol,
              is_active: "is_active" in patch ? Boolean(patch.is_active) : Boolean(unit.is_active),
              notes: "notes" in patch ? patch.notes : (unit.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadUnits();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث الوحدات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} وحدة وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} وحدة بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const unit of selectedRows) {
        try {
          await unitsService.remove(unit.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadUnits();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} وحدة وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} وحدة بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "units",
      sheetName: "وحدات القياس",
      importTitle: "استيراد وحدات القياس من Excel",
      templateRows: [
        { name: "شيكارة 50 كجم", symbol: "شيكارة", notes: "لتعبئة الدقيق والأسمنت", is_active: true },
        { name: "بالتة خشب", symbol: "بالتة", notes: "وحدة تجميع للتحميل", is_active: true },
      ],
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name);
        const symNorm = normalizeText(record.symbol);
        return list.find(
          (u) =>
            (nameNorm && normalizeText(u.name) === nameNorm) ||
            (symNorm && normalizeText(u.symbol) === symNorm)
        );
      },
      validateRecord: (record, list, editingId) => validateUnitPayload(record, list, editingId),
      onCreateRow: (record) => unitsService.create(record),
      onUpdateRow: (id, record) => unitsService.update(id, record),
      onImportComplete: () => loadUnits(),
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — وحدات القياس",
      fields: [
        { key: "name", label: "اسم الوحدة", type: "text", required: true, unique: true, maxLength: 80, placeholder: "مثال: كيلوجرام" },
        { key: "symbol", label: "الرمز", type: "text", required: true, unique: true, maxLength: 20, placeholder: "مثال: كجم" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      validate: (record, allRows) => validateUnitPayload(record, allRows, null),
      onCreateRow: (record) => unitsService.create(record),
      onComplete: () => loadUnits(),
    },
    primaryAction: {
      label: "إضافة وحدة جديدة",
      icon: "plus",
      onClick: () => openUnitFormModal(null),
    },
    onRefresh: () => loadUnits(),
    emptyTitle: "لا توجد وحدات مسجلة حتى الآن. ابدأ بإضافة أول وحدة قياس.",
    emptyFilteredTitle: "لا توجد وحدات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول وحدة",
    onCreateEmpty: () => openUnitFormModal(null),
    onRetry: () => loadUnits(),
  });

  const kpiSlot = el("div");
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
      dataTable.setData(state.units, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadUnits();
    },
  };
}
