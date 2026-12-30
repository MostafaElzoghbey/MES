import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { unitsService, validateUnitPayload } from "../services/unitsService.js";
import { parseSubUnits, uomGroupsService, validateUomGroupPayload } from "../services/uomGroupsService.js";
import { createDuplicateWarningBanner } from "../components/duplicateWarningBanner.js";
import { openUomGroupFormModal } from "../components/masterQuickModals.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة وحدات القياس (Units Management Screen).
 */
export function createUnitsPage(container) {
  const state = {
    activeTab: "units", // "units" | "uom-groups"
    units: [],
    uomGroups: [],
    loading: true,
    error: null,
  };

  const unitFilterOptions = [];

  function syncUnitFilterOptions() {
    unitFilterOptions.length = 0;
    for (const u of state.units) {
      unitFilterOptions.push({ value: u.id, label: u.name });
    }
  }

  async function loadUnits() {
    const savedY = window.scrollY;
    const isInitialLoad = state.units.length === 0 && state.uomGroups.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      const [units, uomGroups] = await Promise.all([
        unitsService.list(),
        uomGroupsService.list(),
      ]);
      state.units = units;
      state.uomGroups = uomGroups;
      syncUnitFilterOptions();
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

  function getUnitName(unitId, expanded = null) {
    if (!unitId) return "—";
    if (expanded?.name) return expanded.name;
    const found = state.units.find((u) => u.id === unitId);
    return found ? found.name : "—";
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
      renderCell: (unit) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: unit.name }),
          !unit.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطلة" }) : null,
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
          text: `نسخ من "${duplicateFrom.name}": تم نسخ البيانات المشتركة تلقائياً، وتفريغ الحقول الفريدة لتفادي التكرار.`,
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
    if (isDuplicate) {
      nameInput.addEventListener("input", () => {
        nameInput.classList.toggle("input-needs-unique", !normalizeText(nameInput.value));
      });
    }

    const dupBanner = createDuplicateWarningBanner({
      input: nameInput,
      getExistingRecords: () => state.units,
      excludeId: existingUnit?.id || null,
      useUnitSynonyms: true,
    });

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

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          name: nameInput.value,
          is_active: isEdit
            ? Boolean(existingUnit.is_active)
            : isDuplicate
              ? duplicateFrom.is_active !== false
              : true,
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
        ? `تعديل وحدة: ${existingUnit.name}`
        : isDuplicate
          ? `نسخ وحدة: ${duplicateFrom.name}`
          : "إضافة وحدة قياس جديدة",
      variant: "form",
      eyebrow: "وحدات القياس",
      body: [form],
      footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => dupBanner.destroy(),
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
      message: `هل أنت متأكد من حذف وحدة "${unit.name}" نهائياً؟`,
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
    const activePercent = total > 0 ? (activeCount / total) * 100 : 0;
    const inactivePercent = total > 0 ? (inactiveCount / total) * 100 : 0;

    return renderKpiGrid(
      [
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
          percent: activePercent,
        },
        {
          label: "الوحدات المعطلة",
          value: formatNumber(inactiveCount, 0),
          hint: "موقوفة مؤقتاً عن الاستخدام الجديد",
          icon: "power",
          tone: "amber",
          percent: inactivePercent,
        },
      ],
      { ariaLabel: "ملخص الوحدات" }
    );
  }

  const dataTable = createDataTable({
    id: "units",
    title: "دليل وحدات القياس المعتمدة",
    icon: "scale",
    itemLabel: "وحدة مسجلة",
    searchPlaceholder: "ابحث باسم الوحدة أو الملاحظة... (اضغط /)",
    searchInputId: "units-search-input",
    defaultSort: null,
    columns: unitColumns,
    isRowInactive: (unit) => !unit.is_active,
    detailTitle: (unit) => unit.name,
    detailMeta: () => "وحدات القياس",
    detailFields: (unit) => [
      { label: "اسم الوحدة", value: el("strong", { text: unit.name }) },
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
        { name: "شيكارة 50 كجم", notes: "لتعبئة الدقيق والأسمنت", is_active: true },
        { name: "بالتة خشب", notes: "وحدة تجميع للتحميل", is_active: true },
      ],
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name);
        return list.find((u) => nameNorm && normalizeText(u.name) === nameNorm);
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

  const uomGroupColumns = [
    {
      key: "name",
      label: "اسم القالب",
      type: "text",
      required: true,
      unique: true,
      primary: true,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (grp) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: grp.name }),
          !grp.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطل" }) : null,
        ]),
    },
    {
      key: "base_unit",
      label: "الوحدة الأساسية",
      type: "enum",
      accessor: (grp) => getUnitName(grp.base_unit, grp.expand?.base_unit),
      filterValue: (grp) => grp.base_unit,
      filterOptions: unitFilterOptions,
      sortValue: (grp) => getUnitName(grp.base_unit, grp.expand?.base_unit),
      exportValue: (grp) => getUnitName(grp.base_unit, grp.expand?.base_unit),
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (grp) =>
        el("span", { className: "item-type-pill", text: getUnitName(grp.base_unit, grp.expand?.base_unit) }),
    },
    {
      key: "sub_units_summary",
      label: "الوحدات الفرعية",
      type: "text",
      sortable: false,
      filterable: false,
      searchable: true,
      accessor: (grp) => {
        const subs = parseSubUnits(grp.sub_units);
        if (subs.length === 0) return "وحدة أساسية فقط";
        return subs
          .map((s) => `${getUnitName(s.unit)} (×${formatNumber(s.conversion_factor, 4)})`)
          .join("، ");
      },
      renderCell: (grp) => {
        const subs = parseSubUnits(grp.sub_units);
        if (subs.length === 0) {
          return el("span", { className: "unit-notes-empty", text: "وحدة أساسية فقط" });
        }
        return el("div", { className: "op-sets-chips" }, subs.map((s) =>
          el("span", {
            className: "op-set-chip",
            text: `${getUnitName(s.unit)} × ${formatNumber(s.conversion_factor, 4)}`,
          })
        ));
      },
    },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      sortable: true,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
      renderCell: (grp) =>
        grp.notes
          ? el("span", { className: "unit-notes-text", text: grp.notes })
          : el("span", { className: "unit-notes-empty", text: "—" }),
    },
    {
      key: "is_active",
      label: "الحالة",
      type: "boolean",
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

  function openGroupModal(existingGroup = null, { duplicateFrom = null } = {}) {
    openUomGroupFormModal({
      existingGroup,
      duplicateFrom,
      existingGroups: state.uomGroups,
      units: state.units,
      onUnitCreated: (u) => {
        if (!state.units.some((item) => item.id === u.id)) state.units.push(u);
      },
      onCreated: () => loadUnits(),
      onUpdated: () => loadUnits(),
    });
  }

  async function handleToggleGroupActive(grp) {
    try {
      await uomGroupsService.toggleActive(grp);
      showToast(
        grp.is_active ? `تم تعطيل قالب "${grp.name}".` : `تم تفعيل قالب "${grp.name}".`,
        "success"
      );
      await loadUnits();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة القالب.", "error");
    }
  }

  async function handleDeleteGroup(grp) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف قالب الوحدات",
      message: `هل أنت متأكد من حذف قالب "${grp.name}" نهائياً؟`,
      confirmText: "نعم، احذف القالب",
      cancelText: "تراجع",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await uomGroupsService.remove(grp.id);
      showToast(`تم حذف قالب "${grp.name}" بنجاح.`, "success");
      await loadUnits();
    } catch (err) {
      showToast(err.message || "تعذر حذف القالب.", "error");
    }
  }

  const uomGroupsTable = createDataTable({
    id: "uom-groups",
    title: "قوالب وحدات القياس (UoM Groups)",
    icon: "layers",
    itemLabel: "قالب وحدات",
    searchPlaceholder: "ابحث باسم القالب أو الوحدة... (اضغط /)",
    columns: uomGroupColumns,
    isRowInactive: (grp) => !grp.is_active,
    detailTitle: (grp) => grp.name,
    detailMeta: () => "قوالب وحدات القياس",
    detailFields: (grp) => {
      const subs = parseSubUnits(grp.sub_units);
      return [
        { label: "اسم القالب", value: el("strong", { text: grp.name }) },
        { label: "الوحدة الأساسية", value: getUnitName(grp.base_unit, grp.expand?.base_unit) },
        {
          label: "الوحدات الفرعية",
          value: subs.length > 0
            ? subs.map((s) => `1 ${getUnitName(s.unit)} = ${formatNumber(s.conversion_factor, 6)} ${getUnitName(grp.base_unit, grp.expand?.base_unit)}`).join(" • ")
            : "وحدة أساسية فقط",
          fullWidth: true,
        },
        { label: "الملاحظات", value: grp.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
        { label: "تاريخ الإضافة", value: formatDateTime(grp.created) },
        { label: "آخر تحديث", value: formatDateTime(grp.updated) },
      ];
    },
    getRowActions: (grp) => [
      { id: "edit", label: "تعديل القالب", icon: "edit", onSelect: () => openGroupModal(grp) },
      { id: "duplicate", label: "نسخ إلى قالب جديد", icon: "copy", onSelect: () => openGroupModal(null, { duplicateFrom: grp }) },
      { id: "toggle", label: grp.is_active ? "تعطيل القالب" : "تفعيل القالب", icon: "power", onSelect: () => handleToggleGroupActive(grp) },
      { id: "delete", label: "حذف القالب", icon: "trash", danger: true, dividerBefore: true, onSelect: () => handleDeleteGroup(grp) },
    ],
    pagination: { enabled: true, pageSize: 10, pageSizeOptions: [10, 25, 50] },
    selectable: true,
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const grp of selectedRows) {
        try {
          await uomGroupsService.remove(grp.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadUnits();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} قالب وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} قالب بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    primaryAction: {
      label: "إضافة قالب وحدات",
      icon: "plus",
      onClick: () => openGroupModal(null),
    },
    onRefresh: () => loadUnits(),
    emptyTitle: "لا توجد قوالب وحدات مسجلة بعد. أنشئ قالباً لتسريع تعريف الأصناف الجديدة بنقرة واحدة.",
    emptyFilteredTitle: "لا توجد قوالب مطابقة للبحث أو التصفية الحالية.",
    emptyActionLabel: "إنشاء أول قالب وحدات",
    onCreateEmpty: () => openGroupModal(null),
    onRetry: () => loadUnits(),
  });

  function renderTabsBar() {
    return el("div", { className: "tx-workspace-bar" }, [
      el("div", { className: "tx-segmented-tabs", role: "tablist", "aria-label": "وحدات القياس أو قوالب الوحدات" }, [
        el("button", {
          type: "button",
          role: "tab",
          "aria-selected": String(state.activeTab === "units"),
          className: `tx-tab-btn ${state.activeTab === "units" ? "is-active" : ""}`.trim(),
          onClick: () => {
            state.activeTab = "units";
            render();
          },
        }, [
          createIcon("scale", { size: 15 }),
          el("span", { text: "وحدات القياس" }),
          el("span", { className: "tx-tab-count ltr-num", text: formatNumber(state.units.length, 0) }),
        ]),
        el("button", {
          type: "button",
          role: "tab",
          "aria-selected": String(state.activeTab === "uom-groups"),
          className: `tx-tab-btn ${state.activeTab === "uom-groups" ? "is-active" : ""}`.trim(),
          onClick: () => {
            state.activeTab = "uom-groups";
            render();
          },
        }, [
          createIcon("layers", { size: 15 }),
          el("span", { text: "قوالب الوحدات (UoM)" }),
          el("span", { className: "tx-tab-count ltr-num", text: formatNumber(state.uomGroups.length, 0) }),
        ]),
      ]),
      el("div", { className: "tx-workspace-meta" }, [
        el("span", {
          className: "tx-workspace-hint",
          text: state.activeTab === "uom-groups"
            ? "القالب يُنسخ عند إنشاء الصنف — تعديله لاحقاً لا يغيّر الأصناف السابقة"
            : "تعريف كافة وحدات القياس المعتمدة في المصنع والمخازن",
        }),
      ]),
    ]);
  }

  const kpiSlot = el("div", { className: "page-kpi-slot" });
  const tabsSlot = el("div");
  const tableSlot = el("div");
  let slotsMounted = false;

  function ensureSlots() {
    if (slotsMounted) return;
    container.replaceChildren(kpiSlot, tabsSlot, tableSlot);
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
      tabsSlot.replaceChildren(renderTabsBar());
      if (state.activeTab === "uom-groups") {
        if (tableSlot.firstChild !== uomGroupsTable.element) {
          tableSlot.replaceChildren(uomGroupsTable.element);
        }
        uomGroupsTable.setData(state.uomGroups, {
          loading: state.loading,
          error: state.error,
        });
      } else {
        if (tableSlot.firstChild !== dataTable.element) {
          tableSlot.replaceChildren(dataTable.element);
        }
        dataTable.setData(state.units, {
          loading: state.loading,
          error: state.error,
        });
      }
    });
  }

  return {
    mount() {
      ensureSlots();
      loadUnits();
    },
    destroy() {
      dataTable.destroy();
      uomGroupsTable.destroy();
    },
  };
}
