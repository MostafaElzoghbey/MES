import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { itemsSetsService } from "../services/itemsSetsService.js";
import { itemFamiliesService } from "../services/itemFamiliesService.js";
import { itemsService, parseNetWeight, validateItemPayload } from "../services/itemsService.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة الأصناف والخامات (Items Management Screen).
 */
export function createItemsPage(container) {
  const state = {
    items: [],
    itemSets: [],
    itemFamilies: [],
    loading: true,
    error: null,
  };

  const itemSetFilterOptions = [];
  const itemSetSelectOptions = [];
  const itemFamilyFilterOptions = [];
  const itemFamilySelectOptions = [];

  function getItemSetName(item) {
    if (!item) return "—";
    if (item.expand?.item_set?.name) return item.expand.item_set.name;
    const found = state.itemSets.find((s) => s.id === item.item_set);
    return found ? found.name : "—";
  }

  function getItemFamilyName(item) {
    if (!item || !item.item_family) return "—";
    if (item.expand?.item_family?.name) return item.expand.item_family.name;
    const found = state.itemFamilies.find((f) => f.id === item.item_family);
    return found ? found.name : "—";
  }

  function formatWeightValue(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return "—";
    return formatNumber(num, 3);
  }

  function syncItemSetOptions() {
    itemSetFilterOptions.length = 0;
    itemSetSelectOptions.length = 0;

    for (const itemSet of state.itemSets) {
      itemSetFilterOptions.push({ value: itemSet.id, label: itemSet.name });
      if (itemSet.is_active !== false) {
        itemSetSelectOptions.push({ value: itemSet.id, label: itemSet.name });
      }
    }
  }

  function syncItemFamilyOptions() {
    itemFamilyFilterOptions.length = 0;
    itemFamilySelectOptions.length = 0;

    for (const family of state.itemFamilies) {
      itemFamilyFilterOptions.push({ value: family.id, label: family.name });
      if (family.is_active !== false) {
        itemFamilySelectOptions.push({ value: family.id, label: family.name });
      }
    }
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

  async function loadItems() {
    const savedY = window.scrollY;
    const isInitialLoad = state.items.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      const [items, itemSets, itemFamilies] = await Promise.all([
        itemsService.list(),
        itemsSetsService.list(),
        itemFamiliesService.list(),
      ]);
      state.items = items;
      state.itemSets = itemSets;
      state.itemFamilies = itemFamilies;
      syncItemSetOptions();
      syncItemFamilyOptions();
    } catch (err) {
      state.error = err.message || "تعذر تحميل بيانات الأصناف.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const itemColumns = [
    {
      key: "name",
      label: "اسم الصنف",
      type: "text",
      required: true,
      unique: true,
      aliases: ["الاسم", "الصنف", "اسم الصنف", "name", "item", "title"],
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (item) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: item.name }),
          !item.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطل" }) : null,
        ]),
    },
    {
      key: "item_set",
      label: "فئة الصنف",
      type: "enum",
      required: false,
      aliases: ["الفئة", "فئة الصنف", "التصنيف", "item_set", "category", "set"],
      accessor: (item) => getItemSetName(item),
      filterValue: (item) => item.item_set,
      sortValue: (item) => getItemSetName(item),
      exportValue: (item) => getItemSetName(item),
      filterOptions: itemSetFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (item) =>
        el("span", { className: "item-badge-chip", text: getItemSetName(item) }),
    },
    {
      key: "item_family",
      label: "عائلة الصنف",
      type: "enum",
      required: false,
      aliases: ["العائلة", "عائلة الصنف", "عيلة الصنف", "item_family", "family"],
      accessor: (item) => getItemFamilyName(item),
      filterValue: (item) => item.item_family || "",
      sortValue: (item) => getItemFamilyName(item),
      exportValue: (item) => (item.item_family ? getItemFamilyName(item) : ""),
      filterOptions: itemFamilyFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (item) =>
        item.item_family
          ? el("span", { className: "item-badge-chip", text: getItemFamilyName(item) })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "net_weight",
      label: "الوزن الصافي",
      type: "number",
      required: false,
      aliases: ["الوزن", "الوزن الصافي", "net_weight", "weight"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (item) => {
        const weightText = formatWeightValue(item.net_weight);
        return el("span", {
          className: weightText === "—" ? "item-set-notes-empty" : "ltr-num item-weight-cell",
          text: weightText,
        });
      },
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
      renderCell: (item) =>
        item.notes
          ? el("span", { className: "item-set-notes-text", text: item.notes })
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

  function openItemFormModal(existingItem = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingItem);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, itemColumns) : null;
    const initialData = isEdit ? existingItem : isDuplicate ? duplicateInfo.draft : null;
    const uniqueOriginals = new Map(
      (duplicateInfo?.skippedUnique || []).map((entry) => [entry.key, entry.originalValue])
    );

    let submitting = false;
    let keepOpenAfterSave = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const duplicateBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ من "${duplicateFrom.name}": تم نسخ الفئة والعائلة والوزن والبيانات المشتركة، وتفريغ الاسم لتفادي التكرار.`,
        })
      : null;

    const nameInput = el("input", {
      className: `input ${isDuplicate ? "input-needs-unique" : ""}`.trim(),
      type: "text",
      placeholder: isDuplicate
        ? `أدخل اسماً جديداً (الأصل: ${uniqueOriginals.get("name") || ""})`
        : "مثال: جبن أبيض طازج 500 جم",
      value: initialData?.name || "",
      maxLength: 120,
      required: true,
    });
    if (isDuplicate) {
      nameInput.addEventListener("input", () => {
        nameInput.classList.toggle("input-needs-unique", !normalizeText(nameInput.value));
      });
    }

    const availableSets = state.itemSets.filter(
      (s) => s.is_active !== false || s.id === initialData?.item_set
    );
    const itemSetSelect = el(
      "select",
      { className: "select" },
      [
        el("option", { value: "", text: "بدون فئة (اختياري)..." }),
        ...availableSets.map((s) =>
          el("option", {
            value: s.id,
            text: s.is_active === false ? `${s.name} (معطلة)` : s.name,
            selected: s.id === initialData?.item_set,
          })
        ),
      ]
    );

    const availableFamilies = state.itemFamilies.filter(
      (f) => f.is_active !== false || f.id === initialData?.item_family
    );
    const itemFamilySelect = el(
      "select",
      { className: "select" },
      [
        el("option", { value: "", text: "بدون عائلة (اختياري)..." }),
        ...availableFamilies.map((f) =>
          el("option", {
            value: f.id,
            text: f.is_active === false ? `${f.name} (معطلة)` : f.name,
            selected: f.id === initialData?.item_family,
          })
        ),
      ]
    );

    const netWeightInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري — مثال: 1.000",
      value:
        initialData?.net_weight !== undefined &&
        initialData?.net_weight !== null &&
        Number(initialData.net_weight) > 0
          ? String(initialData.net_weight)
          : "",
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول الصنف ومواصفاته",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة صنف جديد";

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
      setTooltip(saveAndAnotherBtn, "حفظ هذا الصنف والبدء فوراً في إضافة صنف آخر", "Ctrl+Shift+Enter");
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
          item_set: itemSetSelect.value,
          item_family: itemFamilySelect.value,
          net_weight: netWeightInput.value,
          is_active: isEdit ? Boolean(existingItem.is_active) : true,
          notes: notesInput.value,
        };

        const validationError = validateItemPayload(payload, state.items, existingItem?.id || null);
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
            await itemsService.update(existingItem.id, payload);
            showToast("تم تحديث بيانات الصنف بنجاح.", "success");
            close();
          } else {
            await itemsService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من الصنف بنجاح." : "تمت إضافة الصنف الجديد بنجاح.",
              "success"
            );
            if (keepOpenAfterSave) {
              keepOpenAfterSave = false;
              submitting = false;
              saveBtn.disabled = false;
              if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
              saveBtn.textContent = submitLabel;
              nameInput.value = "";
              netWeightInput.value = "";
              nameInput.focus({ preventScroll: true });
              await loadItems();
              return;
            }
            close();
          }
          await loadItems();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ الصنف.";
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
        isDuplicate && uniqueOriginals.get("name")
          ? el("span", { className: "form-help form-help--unique", text: `حقل فريد — الأصل: ${uniqueOriginals.get("name")}` })
          : null,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "فئة الصنف (اختياري)" }),
        itemSetSelect,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "عائلة الصنف" }),
        itemFamilySelect,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "الوزن الصافي (اختياري)" }),
        netWeightInput,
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
        ? `تعديل صنف: ${existingItem.name}`
        : isDuplicate
          ? `نسخ صنف: ${duplicateFrom.name}`
          : "إضافة صنف جديد",
      body: [form],
      footer: [
        cancelBtn,
        saveAndAnotherBtn,
        saveBtn,
      ],
    });

    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(item) {
    try {
      await itemsService.toggleActive(item);
      showToast(
        item.is_active ? `تم تعطيل الصنف "${item.name}".` : `تم تفعيل الصنف "${item.name}".`,
        "success"
      );
      await loadItems();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة الصنف.", "error");
    }
  }

  async function handleDeleteItem(item) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف الصنف",
      message: `هل أنت متأكد من حذف الصنف "${item.name}" نهائياً؟`,
      confirmText: "نعم، احذف الصنف",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await itemsService.remove(item.id);
      showToast(`تم حذف الصنف "${item.name}" بنجاح.`, "success");
      await loadItems();
    } catch (err) {
      showToast(err.message || "تعذر حذف الصنف.", "error");
    }
  }

  function renderKpis() {
    const total = state.items.length;
    const activeCount = state.items.filter((i) => i.is_active).length;
    const inactiveCount = total - activeCount;
    const activePercent = total > 0 ? (activeCount / total) * 100 : 0;
    const inactivePercent = total > 0 ? (inactiveCount / total) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "إجمالي الأصناف",
          value: formatNumber(total, 0),
          hint: "كافة الأصناف والخامات المسجلة في الدليل",
          icon: "clipboardList",
          tone: "teal",
        },
        {
          label: "الأصناف النشطة",
          value: formatNumber(activeCount, 0),
          hint: "متاحة في أوامر التصنيع والمشتريات والمبيعات",
          icon: "checkCircle",
          tone: "green",
          percent: activePercent,
        },
        {
          label: "الأصناف المعطلة",
          value: formatNumber(inactiveCount, 0),
          hint: "موقوفة مؤقتاً عن الحركات الجديدة",
          icon: "power",
          tone: "amber",
          percent: inactivePercent,
        },
      ],
      { ariaLabel: "ملخص الأصناف" }
    );
  }

  const dataTable = createDataTable({
    id: "items",
    title: "دليل الأصناف والخامات",
    icon: "clipboardList",
    itemLabel: "صنف مسجل",
    searchPlaceholder: "ابحث باسم الصنف أو الفئة أو العائلة... (اضغط /)",
    searchInputId: "items-search-input",
    defaultSort: null,
    columns: itemColumns,
    isRowInactive: (item) => !item.is_active,
    detailTitle: (item) => `بيانات الصنف: ${item.name}`,
    detailFields: (item) => [
      { label: "اسم الصنف", value: el("strong", { text: item.name }) },
      { label: "فئة الصنف", value: getItemSetName(item) },
      { label: "عائلة الصنف", value: getItemFamilyName(item) },
      {
        label: "الوزن الصافي",
        value:
          formatWeightValue(item.net_weight) === "—"
            ? "غير محدد"
            : el("span", { className: "ltr-num", text: formatWeightValue(item.net_weight) }),
      },
      { label: "الملاحظات", value: item.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(item.created) },
      { label: "آخر تحديث", value: formatDateTime(item.updated) },
    ],
    getRowActions: (item) => [
      {
        id: "edit",
        label: "تعديل البيانات",
        icon: "edit",
        onSelect: () => openItemFormModal(item),
      },
      {
        id: "duplicate",
        label: "نسخ إلى صنف جديد",
        icon: "copy",
        onSelect: () => openItemFormModal(null, { duplicateFrom: item }),
      },
      {
        id: "toggle",
        label: item.is_active ? "تعطيل الصنف" : "تفعيل الصنف",
        icon: "power",
        onSelect: () => handleToggleActive(item),
      },
      {
        id: "delete",
        label: "حذف الصنف",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteItem(item),
      },
    ],
    renderCard: (item, { actionMenuButton, cardCheckbox, isInactive, isSelected }) =>
      el("article", {
        className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: isInactive ? "صنف معطل — اضغط لعرض التفاصيل" : "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: item.name }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          el("div", { className: "item-card-meta" }, [
            el("span", { className: "item-badge-chip", text: getItemSetName(item) }),
            item.item_family
              ? el("span", { className: "item-badge-chip", text: getItemFamilyName(item) })
              : null,
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "الوزن: " }),
              el("strong", {
                className: formatWeightValue(item.net_weight) === "—" ? "" : "ltr-num",
                text: formatWeightValue(item.net_weight),
              }),
            ]),
          ]),
          item.notes
            ? el("p", { className: "item-set-notes", text: item.notes })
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
        { key: "name", label: "اسم الصنف", type: "text", unique: true, maxLength: 120 },
        { key: "item_set", label: "فئة الصنف", type: "enum", options: itemSetSelectOptions },
        { key: "item_family", label: "عائلة الصنف", type: "enum", options: itemFamilySelectOptions },
        { key: "net_weight", label: "الوزن الصافي", type: "number" },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "الصنف نشط ومتاح للاستخدام في النظام",
        },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateItemPayload({ ...target, ...patch }, state.items, target.id);
        }
        if ("net_weight" in patch) {
          const w = parseNetWeight(patch.net_weight);
          if (w !== null && (Number.isNaN(w) || w < 0)) {
            return "الوزن الصافي يجب أن يكون رقماً موجباً أو صفراً.";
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
        for (const item of selectedRows) {
          try {
            await itemsService.update(item.id, {
              name: "name" in patch ? patch.name : item.name,
              item_set: "item_set" in patch ? patch.item_set : item.item_set,
              item_family: "item_family" in patch ? patch.item_family : (item.item_family || ""),
              net_weight: "net_weight" in patch ? patch.net_weight : item.net_weight,
              is_active: "is_active" in patch ? Boolean(patch.is_active) : Boolean(item.is_active),
              notes: "notes" in patch ? patch.notes : (item.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadItems();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث الأصناف المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} صنف وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} صنف بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const item of selectedRows) {
        try {
          await itemsService.remove(item.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadItems();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} صنف وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} صنف بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "items",
      sheetName: "دليل الأصناف",
      importTitle: "استيراد الأصناف من Excel",
      templateRows: [
        {
          name: "لبن جاموسي خام",
          item_set: state.itemSets[0]?.id || "",
          item_family: state.itemFamilies[0]?.id || "",
          net_weight: 1,
          notes: "مثال لصنف مادة خام",
          is_active: true,
        },
        {
          name: "جبن أبيض طازج 500 جم",
          item_set: state.itemSets[0]?.id || "",
          item_family: state.itemFamilies[0]?.id || "",
          net_weight: 0.5,
          notes: "مثال لمنتج تام الصنع",
          is_active: true,
        },
      ],
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name);
        return list.find((i) => nameNorm && normalizeText(i.name) === nameNorm);
      },
      validateRecord: (record, list, editingId) => validateItemPayload(record, list, editingId),
      onCreateRow: (record) => itemsService.create(record),
      onUpdateRow: (id, record) => itemsService.update(id, record),
      onImportComplete: () => loadItems(),
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — الأصناف",
      fields: [
        { key: "name", label: "اسم الصنف", type: "text", required: true, unique: true, maxLength: 120, placeholder: "مثال: لبن جاموسي خام" },
        { key: "item_set", label: "فئة الصنف", type: "enum", required: false, options: itemSetSelectOptions, placeholder: "بدون فئة (اختياري)...", carryOver: true },
        { key: "item_family", label: "عائلة الصنف", type: "enum", required: false, options: itemFamilySelectOptions, placeholder: "بدون عائلة...", carryOver: true },
        { key: "net_weight", label: "الوزن الصافي", type: "number", required: false, placeholder: "اختياري" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      validate: (record, allRows) => validateItemPayload(record, allRows, null),
      onCreateRow: (record) => itemsService.create(record),
      onComplete: () => loadItems(),
    },
    primaryAction: {
      label: "إضافة صنف جديد",
      icon: "plus",
      onClick: () => openItemFormModal(null),
    },
    onRefresh: () => loadItems(),
    emptyTitle: "لا توجد أصناف مسجلة حتى الآن. ابدأ بإضافة أول صنف.",
    emptyFilteredTitle: "لا توجد أصناف مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول صنف",
    onCreateEmpty: () => openItemFormModal(null),
    onRetry: () => loadItems(),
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
      dataTable.setData(state.items, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadItems();
    },
    destroy() {
      dataTable.destroy();
    },
  };
}
