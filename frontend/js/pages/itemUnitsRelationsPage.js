import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { itemsService } from "../services/itemsService.js";
import { unitsService } from "../services/unitsService.js";
import {
  itemUnitsRelationsService,
  parseNumericInput,
  parseOptionalPrice,
  validateItemUnitRelationPayload,
} from "../services/itemUnitsRelationsService.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة علاقات الأصناف بالوحدات (Item-Unit Relations Screen).
 */
export function createItemUnitsRelationsPage(container) {
  const state = {
    relations: [],
    items: [],
    units: [],
    loading: true,
    error: null,
  };

  const itemFilterOptions = [];
  const itemSelectOptions = [];
  const unitFilterOptions = [];
  const unitSelectOptions = [];

  function getItemName(rel) {
    if (!rel) return "—";
    if (rel.expand?.item?.name) return rel.expand.item.name;
    const found = state.items.find((i) => i.id === rel.item);
    return found ? found.name : "—";
  }

  function getUnitName(rel) {
    if (!rel) return "—";
    if (rel.expand?.unit?.name) return rel.expand.unit.name;
    const found = state.units.find((u) => u.id === rel.unit);
    return found ? found.name : "—";
  }

  function formatOptionalPriceDisplay(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return "—";
    return formatNumber(num, 2);
  }

  function formatDateTime(value) {
    if (!value) return "—";
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return new Intl.DateTimeFormat("ar-EG", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(d);
  }

  function syncSelectOptions() {
    itemFilterOptions.length = 0;
    itemSelectOptions.length = 0;
    unitFilterOptions.length = 0;
    unitSelectOptions.length = 0;

    for (const item of state.items) {
      itemFilterOptions.push({ value: item.id, label: item.name });
      if (item.is_active !== false) {
        itemSelectOptions.push({ value: item.id, label: item.name });
      }
    }

    for (const unit of state.units) {
      unitFilterOptions.push({ value: unit.id, label: unit.name });
      if (unit.is_active !== false) {
        unitSelectOptions.push({ value: unit.id, label: unit.name });
      }
    }
  }

  async function loadRelations() {
    const savedY = window.scrollY;
    const isInitialLoad = state.relations.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      const [relations, items, units] = await Promise.all([
        itemUnitsRelationsService.list(),
        itemsService.list(),
        unitsService.list(),
      ]);
      state.relations = relations;
      state.items = items;
      state.units = units;
      syncSelectOptions();
    } catch (err) {
      state.error = err.message || "تعذر تحميل بيانات وحدات الأصناف.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const relationColumns = [
    {
      key: "item",
      label: "اسم الصنف",
      type: "enum",
      required: true,
      aliases: ["الصنف", "اسم الصنف", "item", "item_name"],
      accessor: (rel) => getItemName(rel),
      filterValue: (rel) => rel.item,
      sortValue: (rel) => getItemName(rel),
      exportValue: (rel) => getItemName(rel),
      filterOptions: itemFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (rel) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: getItemName(rel) }),
          !rel.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطل" }) : null,
        ]),
    },
    {
      key: "unit",
      label: "الوحدة",
      type: "enum",
      required: true,
      aliases: ["الوحدة", "وحدة القياس", "unit", "unit_name"],
      accessor: (rel) => getUnitName(rel),
      filterValue: (rel) => rel.unit,
      sortValue: (rel) => getUnitName(rel),
      exportValue: (rel) => getUnitName(rel),
      filterOptions: unitFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rel) =>
        el("span", { className: "item-type-pill", text: getUnitName(rel) }),
    },
    {
      key: "is_base",
      label: "النوع",
      type: "boolean",
      aliases: ["أساسي", "أساسية", "وحدة أساسية", "is_base", "base", "نوع الوحدة"],
      defaultValue: false,
      quickFilter: true,
      quickFilterAllLabel: "الكل (أساسية/فرعية)",
      sortable: true,
      filterable: true,
      searchable: false,
      exportLabels: ["أساسية", "فرعية"],
      filterOptions: [
        { value: true, label: "وحدة أساسية" },
        { value: false, label: "وحدة فرعية" },
      ],
      renderCell: (rel) =>
        el("span", {
          className: `badge ${rel.is_base ? "badge-success" : "badge-neutral"}`,
          text: rel.is_base ? "أساسية" : "فرعية",
        }),
    },
    {
      key: "conversion_factor",
      label: "معامل التحويل",
      type: "number",
      required: true,
      aliases: ["معامل التحويل", "التحويل", "conversion_factor", "factor"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num item-weight-cell",
          text: formatNumber(rel.conversion_factor ?? 1, 6),
        }),
    },
    {
      key: "purchase_price",
      label: "سعر الشراء",
      type: "number",
      required: false,
      aliases: ["سعر الشراء", "الشراء", "purchase_price", "cost"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num",
          text: formatOptionalPriceDisplay(rel.purchase_price),
        }),
    },
    {
      key: "retail_price",
      label: "سعر قطاعي",
      type: "number",
      required: false,
      aliases: ["سعر البيع قطاعي", "سعر قطاعي", "قطاعي", "retail_price", "retail"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num",
          text: formatOptionalPriceDisplay(rel.retail_price),
        }),
    },
    {
      key: "wholesale_price",
      label: "سعر جملة",
      type: "number",
      required: false,
      aliases: ["سعر البيع جملة", "سعر جملة", "جملة", "wholesale_price", "wholesale"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num",
          text: formatOptionalPriceDisplay(rel.wholesale_price),
        }),
    },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      aliases: ["ملاحظات", "الوصف", "ملاحظة", "notes", "note", "remarks"],
      sortable: true,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
      renderCell: (rel) =>
        rel.notes
          ? el("span", { className: "item-set-notes-text", title: rel.notes, text: rel.notes })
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
      exportLabels: ["نشط", "معطل"],
      filterOptions: [
        { value: true, label: "النشطة فقط" },
        { value: false, label: "المعطلة فقط" },
      ],
    },
  ];

  function openRelationFormModal(existingRel = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingRel);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, relationColumns) : null;
    const initialData = isEdit ? existingRel : isDuplicate ? duplicateInfo.draft : null;

    let submitting = false;
    let keepOpenAfterSave = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const duplicateBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ علاقة "${getItemName(duplicateFrom)}": يمكنك تغيير الوحدة أو تعديل معامل التحويل والأسعار الاسترشادية.`,
        })
      : null;

    const availableItems = state.items.filter(
      (i) => i.is_active !== false || i.id === initialData?.item
    );
    const itemSelect = el(
      "select",
      { className: "select", required: true },
      [
        el("option", { value: "", text: "اختر الصنف..." }),
        ...availableItems.map((i) =>
          el("option", {
            value: i.id,
            text: i.is_active === false ? `${i.name} (معطل)` : i.name,
            selected: i.id === initialData?.item,
          })
        ),
      ]
    );

    const availableUnits = state.units.filter(
      (u) => u.is_active !== false || u.id === initialData?.unit
    );
    const unitSelect = el(
      "select",
      { className: "select", required: true },
      [
        el("option", { value: "", text: "اختر الوحدة..." }),
        ...availableUnits.map((u) =>
          el("option", {
            value: u.id,
            text: u.is_active === false ? `${u.name} (معطلة)` : u.name,
            selected: u.id === initialData?.unit,
          })
        ),
      ]
    );

    let isBaseValue = isDuplicate ? false : Boolean(initialData?.is_base);

    const conversionFactorInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0.000001",
      placeholder: "مثال: 1 أو 0.001 أو 24",
      value:
        initialData?.conversion_factor !== undefined && initialData?.conversion_factor !== null
          ? String(initialData.conversion_factor)
          : "",
      required: true,
    });

    const subUnitBtn = el("button", {
      type: "button",
      className: `segmented-toggle-btn ${!isBaseValue ? "is-active" : ""}`.trim(),
      text: "وحدة فرعية",
      "aria-pressed": String(!isBaseValue),
    });
    const baseUnitBtn = el("button", {
      type: "button",
      className: `segmented-toggle-btn is-positive ${isBaseValue ? "is-active" : ""}`.trim(),
      text: "وحدة أساسية",
      "aria-pressed": String(isBaseValue),
    });

    function setIsBase(nextVal) {
      isBaseValue = Boolean(nextVal);
      subUnitBtn.classList.toggle("is-active", !isBaseValue);
      subUnitBtn.setAttribute("aria-pressed", String(!isBaseValue));
      baseUnitBtn.classList.toggle("is-active", isBaseValue);
      baseUnitBtn.setAttribute("aria-pressed", String(isBaseValue));
      if (isBaseValue && !String(conversionFactorInput.value).trim()) {
        conversionFactorInput.value = "1";
      }
    }

    subUnitBtn.addEventListener("click", () => setIsBase(false));
    baseUnitBtn.addEventListener("click", () => setIsBase(true));

    const isBaseToggle = el("div", {
      className: "segmented-toggle segmented-toggle--full",
      role: "group",
      "aria-label": "نوع الوحدة",
    }, [subUnitBtn, baseUnitBtn]);

    const priceInputValue = (val) => {
      const num = Number(val);
      return Number.isFinite(num) && num > 0 ? String(num) : "";
    };

    const purchasePriceInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري (استرشادي)",
      value: priceInputValue(initialData?.purchase_price),
    });

    const retailPriceInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري (استرشادي)",
      value: priceInputValue(initialData?.retail_price),
    });

    const wholesalePriceInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري (استرشادي)",
      value: priceInputValue(initialData?.wholesale_price),
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول العلاقة أو التعبئة",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة علاقة وحدة";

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
          text: "حفظ وإضافة أخرى",
        })
      : null;
    if (saveAndAnotherBtn) {
      setTooltip(saveAndAnotherBtn, "حفظ هذه العلاقة والبدء فوراً في إضافة علاقة أخرى", "Ctrl+Shift+Enter");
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
          item: itemSelect.value,
          unit: unitSelect.value,
          is_base: isBaseValue,
          conversion_factor: conversionFactorInput.value,
          purchase_price: purchasePriceInput.value,
          retail_price: retailPriceInput.value,
          wholesale_price: wholesalePriceInput.value,
          is_active: isEdit ? Boolean(existingRel.is_active) : true,
          notes: notesInput.value,
        };

        const validationError = validateItemUnitRelationPayload(
          payload,
          state.relations,
          existingRel?.id || null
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
            await itemUnitsRelationsService.update(existingRel.id, payload);
            showToast("تم تحديث علاقة الصنف بالوحدة بنجاح.", "success");
            close();
          } else {
            await itemUnitsRelationsService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من العلاقة بنجاح." : "تمت إضافة علاقة الوحدة بنجاح.",
              "success"
            );
            if (keepOpenAfterSave) {
              keepOpenAfterSave = false;
              submitting = false;
              saveBtn.disabled = false;
              if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
              saveBtn.textContent = submitLabel;
              unitSelect.value = "";
              setIsBase(false);
              conversionFactorInput.value = "";
              purchasePriceInput.value = "";
              retailPriceInput.value = "";
              wholesalePriceInput.value = "";
              unitSelect.focus({ preventScroll: true });
              await loadRelations();
              return;
            }
            close();
          }
          await loadRelations();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ العلاقة.";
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
        itemSelect,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "الوحدة",
          el("span", { className: "form-required", text: "*" }),
        ]),
        unitSelect,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "نوع الوحدة" }),
        isBaseToggle,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "معامل التحويل (يقبل الكسور)",
          el("span", { className: "form-required", text: "*" }),
        ]),
        conversionFactorInput,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("div", {
          className: "form-help",
          text: "الأسعار التالية استرشادية واختيارية — يمكن إدخال أحدها أو تركها فارغة (السعر الفعلي يُسجل في الفاتورة والعمليات).",
        }),
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر الشراء (اختياري)" }),
        purchasePriceInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر البيع قطاعي (اختياري)" }),
        retailPriceInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر البيع جملة (اختياري)" }),
        wholesalePriceInput,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "form-label", text: "ملاحظات (تكميلي)" }),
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
        ? `تعديل وحدة الصنف: ${getItemName(existingRel)}`
        : isDuplicate
          ? `نسخ علاقة وحدة: ${getItemName(duplicateFrom)}`
          : "إضافة علاقة صنف بوحدة",
      body: [form],
      footer: [cancelBtn, saveAndAnotherBtn, saveBtn],
    });

    itemSelect.focus({ preventScroll: true });
  }

  async function handleToggleActive(rel) {
    try {
      await itemUnitsRelationsService.toggleActive(rel);
      showToast(
        rel.is_active
          ? `تم تعطيل علاقة "${getItemName(rel)} — ${getUnitName(rel)}".`
          : `تم تفعيل علاقة "${getItemName(rel)} — ${getUnitName(rel)}".`,
        "success"
      );
      await loadRelations();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة العلاقة.", "error");
    }
  }

  async function handleDeleteRelation(rel) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف علاقة الوحدة",
      message: `هل أنت متأكد من حذف ربط الصنف "${getItemName(rel)}" بالوحدة "${getUnitName(rel)}" نهائياً؟`,
      confirmText: "نعم، احذف العلاقة",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await itemUnitsRelationsService.remove(rel.id);
      showToast("تم حذف العلاقة بنجاح.", "success");
      await loadRelations();
    } catch (err) {
      showToast(err.message || "تعذر حذف العلاقة.", "error");
    }
  }

  function renderKpis() {
    const itemIds = new Set(state.items.map((i) => i.id));
    const totalItems = itemIds.size;

    const itemsWithAnyUnit = new Set();
    const itemsWithBaseUnit = new Set();
    for (const rel of state.relations) {
      if (!rel.item || !itemIds.has(rel.item)) continue;
      itemsWithAnyUnit.add(rel.item);
      if (rel.is_base) {
        itemsWithBaseUnit.add(rel.item);
      }
    }

    const withUnitsCount = itemsWithAnyUnit.size;
    const withBaseCount = itemsWithBaseUnit.size;
    const withUnitsPercent = totalItems > 0 ? (withUnitsCount / totalItems) * 100 : 0;
    const withBasePercent = totalItems > 0 ? (withBaseCount / totalItems) * 100 : 0;

    const totalRelations = state.relations.length;
    const activeCount = state.relations.filter((r) => r.is_active).length;
    const activePercent = totalRelations > 0 ? (activeCount / totalRelations) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "نسبة الأصناف المعين لها وحدات",
          value: `${formatNumber(withUnitsPercent, 1)}%`,
          hint: `${formatNumber(withUnitsCount, 0)} من أصل ${formatNumber(totalItems, 0)} صنف مسجل له وحدات`,
          icon: "scale",
          tone: "teal",
          percent: withUnitsPercent,
        },
        {
          label: "نسبة الأصناف بوحدة أساسية",
          value: `${formatNumber(withBasePercent, 1)}%`,
          hint: `${formatNumber(withBaseCount, 0)} من أصل ${formatNumber(totalItems, 0)} صنف له وحدة أساسية`,
          icon: "checkCircle",
          tone: "green",
          percent: withBasePercent,
        },
        {
          label: "العلاقات النشطة",
          value: formatNumber(activeCount, 0),
          hint: `من أصل ${formatNumber(totalRelations, 0)} علاقة مسجلة في الجدول`,
          icon: "layers",
          tone: "amber",
          percent: activePercent,
        },
      ],
      { ariaLabel: "ملخص علاقات الأصناف بالوحدات" }
    );
  }

  const dataTable = createDataTable({
    id: "item-units-relations",
    title: "علاقات الأصناف بالوحدات",
    icon: "scale",
    itemLabel: "علاقة وحدة",
    searchPlaceholder: "ابحث باسم الصنف أو الوحدة... (اضغط /)",
    searchInputId: "item-units-relations-search-input",
    defaultSort: { key: "item", direction: "asc" },
    columns: relationColumns,
    isRowInactive: (rel) => !rel.is_active,
    detailTitle: (rel) => `${getItemName(rel)} — ${getUnitName(rel)}`,
    detailFields: (rel) => [
      { label: "اسم الصنف", value: el("strong", { text: getItemName(rel) }) },
      { label: "الوحدة", value: getUnitName(rel) },
      { label: "نوع الوحدة", value: rel.is_base ? "وحدة أساسية" : "وحدة فرعية" },
      {
        label: "معامل التحويل",
        value: el("span", { className: "ltr-num", text: formatNumber(rel.conversion_factor ?? 1, 6) }),
      },
      {
        label: "سعر الشراء (استرشادي)",
        value: el("span", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.purchase_price) }),
      },
      {
        label: "سعر البيع قطاعي (استرشادي)",
        value: el("span", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.retail_price) }),
      },
      {
        label: "سعر البيع جملة (استرشادي)",
        value: el("span", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.wholesale_price) }),
      },
      { label: "الملاحظات", value: rel.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(rel.created) },
      { label: "آخر تحديث", value: formatDateTime(rel.updated) },
    ],
    getRowActions: (rel) => [
      {
        id: "edit",
        label: "تعديل البيانات",
        icon: "edit",
        onSelect: () => openRelationFormModal(rel),
      },
      {
        id: "duplicate",
        label: "نسخ إلى علاقة جديدة",
        icon: "copy",
        onSelect: () => openRelationFormModal(null, { duplicateFrom: rel }),
      },
      {
        id: "toggle",
        label: rel.is_active ? "تعطيل العلاقة" : "تفعيل العلاقة",
        icon: "power",
        onSelect: () => handleToggleActive(rel),
      },
      {
        id: "delete",
        label: "حذف العلاقة",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteRelation(rel),
      },
    ],
    renderCard: (rel, { actionMenuButton, cardCheckbox, isInactive, isSelected }) =>
      el("article", {
        className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: isInactive ? "علاقة معطلة — اضغط لعرض التفاصيل" : "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: getItemName(rel) }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          el("div", { className: "item-card-meta" }, [
            el("span", { className: "item-type-pill", text: getUnitName(rel) }),
            el("span", {
              className: `badge ${rel.is_base ? "badge-success" : "badge-neutral"}`,
              text: rel.is_base ? "أساسية" : "فرعية",
            }),
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "المعامل: " }),
              el("strong", { className: "ltr-num", text: formatNumber(rel.conversion_factor ?? 1, 6) }),
            ]),
          ]),
          el("div", { className: "item-card-meta" }, [
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "شراء: " }),
              el("strong", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.purchase_price) }),
            ]),
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "قطاعي: " }),
              el("strong", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.retail_price) }),
            ]),
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "جملة: " }),
              el("strong", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.wholesale_price) }),
            ]),
          ]),
          rel.notes
            ? el("p", { className: "item-set-notes", text: rel.notes })
            : el("p", { className: "item-set-notes item-set-notes--empty", text: "لا توجد ملاحظات مسجلة" }),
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
        { key: "conversion_factor", label: "معامل التحويل", type: "number" },
        { key: "purchase_price", label: "سعر الشراء (اختياري)", type: "number" },
        { key: "retail_price", label: "سعر البيع قطاعي (اختياري)", type: "number" },
        { key: "wholesale_price", label: "سعر البيع جملة (اختياري)", type: "number" },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "العلاقة نشطة ومتاحة للاستخدام في النظام",
        },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateItemUnitRelationPayload({ ...target, ...patch }, state.relations, target.id);
        }
        if ("conversion_factor" in patch) {
          const cf = parseNumericInput(patch.conversion_factor);
          if (Number.isNaN(cf) || cf <= 0) {
            return "معامل التحويل يجب أن يكون رقماً موجباً أكبر من الصفر.";
          }
        }
        for (const [key, label] of [
          ["purchase_price", "سعر الشراء"],
          ["retail_price", "سعر البيع قطاعي"],
          ["wholesale_price", "سعر البيع جملة"],
        ]) {
          if (key in patch) {
            const p = parseOptionalPrice(patch[key]);
            if (p !== null && (Number.isNaN(p) || p < 0)) {
              return `${label} يجب أن يكون رقماً موجباً أو صفراً.`;
            }
          }
        }
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const rel of selectedRows) {
          try {
            await itemUnitsRelationsService.update(rel.id, {
              item: rel.item,
              unit: rel.unit,
              is_base: Boolean(rel.is_base),
              conversion_factor: "conversion_factor" in patch ? patch.conversion_factor : rel.conversion_factor,
              purchase_price: "purchase_price" in patch ? patch.purchase_price : rel.purchase_price,
              retail_price: "retail_price" in patch ? patch.retail_price : rel.retail_price,
              wholesale_price: "wholesale_price" in patch ? patch.wholesale_price : rel.wholesale_price,
              is_active: "is_active" in patch ? Boolean(patch.is_active) : Boolean(rel.is_active),
              notes: "notes" in patch ? patch.notes : (rel.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadRelations();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث العلاقات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} علاقة وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} علاقة بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const rel of selectedRows) {
        try {
          await itemUnitsRelationsService.remove(rel.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadRelations();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} علاقة وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} علاقة بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "item_units_relations",
      sheetName: "علاقات الأصناف بالوحدات",
      importTitle: "استيراد علاقات الأصناف بالوحدات من Excel",
      templateRows: [
        {
          item: state.items[0]?.id || "",
          unit: state.units[0]?.id || "",
          is_base: true,
          conversion_factor: 1,
          purchase_price: 25,
          retail_price: 35,
          wholesale_price: 30,
          notes: "مثال لوحدة أساسية",
          is_active: true,
        },
      ],
      findExisting: (record, list) => {
        const itemId = normalizeText(record.item);
        const unitId = normalizeText(record.unit);
        return list.find(
          (r) => itemId && unitId && normalizeText(r.item) === itemId && normalizeText(r.unit) === unitId
        );
      },
      validateRecord: (record, list, editingId) => validateItemUnitRelationPayload(record, list, editingId),
      onCreateRow: (record) => itemUnitsRelationsService.create(record),
      onUpdateRow: (id, record) => itemUnitsRelationsService.update(id, record),
      onImportComplete: () => loadRelations(),
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — وحدات الأصناف",
      fields: [
        { key: "item", label: "اسم الصنف", type: "enum", required: true, options: itemSelectOptions, placeholder: "اختر الصنف...", carryOver: true },
        { key: "unit", label: "الوحدة", type: "enum", required: true, options: unitSelectOptions, placeholder: "اختر الوحدة..." },
        { key: "is_base", label: "النوع", type: "boolean", defaultValue: false, trueLabel: "أساسية", falseLabel: "فرعية" },
        { key: "conversion_factor", label: "معامل التحويل", type: "number", required: true, placeholder: "1" },
        { key: "purchase_price", label: "سعر الشراء", type: "number", placeholder: "اختياري" },
        { key: "retail_price", label: "سعر قطاعي", type: "number", placeholder: "اختياري" },
        { key: "wholesale_price", label: "سعر جملة", type: "number", placeholder: "اختياري" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      validate: (record, allRows) => validateItemUnitRelationPayload(record, allRows, null),
      onCreateRow: (record) => itemUnitsRelationsService.create(record),
      onComplete: () => loadRelations(),
    },
    primaryAction: {
      label: "إضافة علاقة وحدة",
      icon: "plus",
      onClick: () => openRelationFormModal(null),
    },
    onRefresh: () => loadRelations(),
    emptyTitle: "لا توجد علاقات وحدات مسجلة حتى الآن. ابدأ بربط أول صنف بوحدته.",
    emptyFilteredTitle: "لا توجد علاقات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول علاقة",
    onCreateEmpty: () => openRelationFormModal(null),
    onRetry: () => loadRelations(),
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
      dataTable.setData(state.relations, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadRelations();
    },
    destroy() {
      dataTable.destroy();
    },
  };
}
