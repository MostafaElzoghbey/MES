import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText, toWesternDigits } from "../utils/format.js";
import { normalizeBarcodeValue } from "../utils/fuzzyArabic.js";
import { itemsSetsService } from "../services/itemsSetsService.js";
import { itemFamiliesService } from "../services/itemFamiliesService.js";
import { unitsService } from "../services/unitsService.js";
import { parseSubUnits, uomGroupsService } from "../services/uomGroupsService.js";
import { itemUnitsRelationsService, parseOptionalPrice } from "../services/itemUnitsRelationsService.js";
import { itemsService, parseNetWeight, validateItemPayload } from "../services/itemsService.js";
import { openItemCardModal } from "../components/itemCardModal.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { createInlineCreateConfig, onEntityCreated } from "../services/inlineCreateRegistry.js";
import { confirmDialog } from "../components/modal.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";

/**
 * شاشة إدارة الأصناف والخامات (Items Management Screen).
 */
export function createItemsPage(container) {
  const state = {
    items: [],
    itemSets: [],
    itemFamilies: [],
    units: [],
    uomGroups: [],
    relations: [],
    loading: true,
    error: null,
  };

  const itemSetFilterOptions = [];
  const itemSetSelectOptions = [];
  const itemFamilyFilterOptions = [];
  const itemFamilySelectOptions = [];
  const unitSelectOptions = [];
  const uomGroupFilterOptions = [];
  const uomGroupSelectOptions = [];

  function syncUomGroupOptions() {
    uomGroupFilterOptions.length = 0;
    uomGroupSelectOptions.length = 0;
    for (const g of state.uomGroups) {
      uomGroupFilterOptions.push({ value: g.id, label: g.name });
      if (g.is_active !== false) {
        uomGroupSelectOptions.push({ value: g.id, label: g.name });
      }
    }
  }

  function handleMasterDataChanged(evt) {
    const type = evt?.type || evt?.entity;
    const rec = evt?.record;
    const upsert = (arr, item) => {
      if (!item?.id) return;
      const idx = arr.findIndex((x) => x.id === item.id);
      if (idx >= 0) arr[idx] = item;
      else arr.push(item);
    };
    if (type === "unit" && rec?.id) {
      upsert(state.units, rec);
      syncUnitOptions();
    }
    if (type === "itemSet" && rec?.id) {
      upsert(state.itemSets, rec);
      syncItemSetOptions();
    }
    if (type === "itemFamily" && rec?.id) {
      upsert(state.itemFamilies, rec);
      syncItemFamilyOptions();
    }
    if (type === "uomGroup" && rec?.id) {
      upsert(state.uomGroups, rec);
      syncUomGroupOptions();
    }
    const deletedIds = Array.isArray(evt?.meta?.deletedRelationIds)
      ? new Set(evt.meta.deletedRelationIds)
      : null;
    const rels = Array.isArray(evt?.relations)
      ? evt.relations
      : Array.isArray(evt?.meta?.relations)
        ? evt.meta.relations
        : null;
    if (deletedIds && deletedIds.size > 0) {
      state.relations = state.relations.filter((rel) => !deletedIds.has(rel.id));
    } else if (type === "item" && rec?.id && rels) {
      state.relations = state.relations.filter((rel) => rel.item !== rec.id);
    }
    for (const rel of rels || []) upsert(state.relations, rel);
  }

  const unsubEntityCreated = onEntityCreated((evt) => {
    if (!container.isConnected) {
      unsubEntityCreated();
      return;
    }
    handleMasterDataChanged(evt);
  });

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

  function syncUnitOptions() {
    unitSelectOptions.length = 0;
    for (const unit of state.units) {
      if (unit.is_active !== false) {
        unitSelectOptions.push({ value: unit.id, label: unit.name });
      }
    }
  }

  function getUomGroupName(item) {
    if (!item || !item.uom_group) return "—";
    if (item.expand?.uom_group?.name) return item.expand.uom_group.name;
    const found = state.uomGroups.find((g) => g.id === item.uom_group);
    return found ? found.name : "—";
  }

  function getItemUnitsSummary(itemId) {
    const rels = state.relations.filter((r) => normalizeText(r.item) === normalizeText(itemId));
    const baseRel = rels.find((r) => Boolean(r.is_base) && normalizeText(r.unit));
    const subCount = rels.filter((r) => !r.is_base && normalizeText(r.unit)).length;
    const baseUnitObj = baseRel ? state.units.find((u) => u.id === baseRel.unit) : null;
    const baseName = baseRel ? (baseRel.expand?.unit?.name || baseUnitObj?.name || "—") : "";
    return {
      hasBase: Boolean(baseRel),
      baseName,
      subCount,
      totalAssigned: (baseRel ? 1 : 0) + subCount,
    };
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
      const [items, itemSets, itemFamilies, units, uomGroups, relations] = await Promise.all([
        itemsService.list(),
        itemsSetsService.list(),
        itemFamiliesService.list(),
        unitsService.list(),
        uomGroupsService.list(),
        itemUnitsRelationsService.list(),
      ]);
      state.items = items;
      state.itemSets = itemSets;
      state.itemFamilies = itemFamilies;
      state.units = units;
      state.uomGroups = uomGroups;
      state.relations = relations;
      syncItemSetOptions();
      syncItemFamilyOptions();
      syncUnitOptions();
      syncUomGroupOptions();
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
      key: "units_summary",
      label: "الوحدات",
      type: "text",
      sortable: false,
      filterable: false,
      searchable: true,
      exportable: false,
      accessor: (item) => {
        const s = getItemUnitsSummary(item.id);
        if (!s.hasBase) return "—";
        return s.subCount > 0 ? `${s.baseName} (+${s.subCount} فرعية)` : s.baseName;
      },
      renderCell: (item) => {
        const s = getItemUnitsSummary(item.id);
        if (!s.hasBase) {
          return el("button", {
            type: "button",
            className: "item-unit-missing-badge",
            title: "اضغط لفتح بطاقة الصنف وتعيين الوحدة الأساسية",
            onClick: (e) => {
              e.stopPropagation();
              openItemFormModal(item, { focusTarget: "base_unit" });
            },
          }, [el("span", { text: "بلا وحدة أساسية" })]);
        }
        return el("span", { className: "item-units-summary-chip" }, [
          el("span", { text: s.baseName }),
          s.subCount > 0
            ? el("span", { className: "ltr-num item-units-subcount", text: `+${formatNumber(s.subCount, 0)}` })
            : null,
        ]);
      },
    },
    {
      key: "item_code",
      label: "كود الصنف (SKU)",
      type: "text",
      required: false,
      unique: true,
      hideByDefault: true,
      aliases: ["الكود", "كود الصنف", "sku", "code", "item_code"],
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (item) =>
        item.item_code
          ? el("span", { className: "ltr-num", text: item.item_code })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "barcode",
      label: "الباركود",
      type: "text",
      required: false,
      unique: true,
      hideByDefault: true,
      aliases: ["باركود", "الباركود", "barcode", "ean"],
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (item) =>
        item.barcode
          ? el("span", { className: "ltr-num", text: item.barcode })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "uom_group",
      label: "قالب الوحدات",
      type: "enum",
      filterOptions: uomGroupFilterOptions,
      filterValue: (item) => item.uom_group || "",
      required: false,
      hideByDefault: true,
      exportValue: (item) => (item.uom_group ? getUomGroupName(item) : ""),
      accessor: (item) => getUomGroupName(item),
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (item) =>
        item.uom_group
          ? el("span", { className: "item-badge-chip", text: getUomGroupName(item) })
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

  function openItemFormModal(existingItem = null, { duplicateFrom = null, focusTarget = "name" } = {}) {
    openItemCardModal({
      existingItem,
      duplicateFrom,
      mode: "full",
      focusTarget,
      items: state.items,
      itemSets: state.itemSets,
      itemFamilies: state.itemFamilies,
      units: state.units,
      uomGroups: state.uomGroups,
      relations: state.relations,
      onMasterDataChanged: handleMasterDataChanged,
      onSaved: async () => {
        await loadItems();
      },
    });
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
    searchPlaceholder: "ابحث باسم الصنف أو الكود أو الباركود أو الفئة... (اضغط /)",
    searchInputId: "items-search-input",
    defaultSort: null,
    columns: itemColumns,
    isRowInactive: (item) => !item.is_active,
    detailTitle: (item) => item.name,
    detailMeta: (item) => {
      const setName = getItemSetName(item);
      return `الأصناف والخامات • ${setName && setName !== "—" ? setName : "عام"}`;
    },
    detailFields: (item) => {
      const unitSummary = getItemUnitsSummary(item.id);
      return [
        { label: "اسم الصنف", value: el("strong", { text: item.name }) },
        {
          label: "الوحدات المرتبطة",
          value: unitSummary.hasBase
            ? `${unitSummary.baseName}${unitSummary.subCount > 0 ? ` (+${formatNumber(unitSummary.subCount, 0)} وحدة فرعية)` : ""}`
            : "—",
        },
        { label: "فئة الصنف", value: getItemSetName(item) },
        { label: "عائلة الصنف", value: getItemFamilyName(item) },
        { label: "قالب الوحدات", value: getUomGroupName(item) },
        {
          label: "كود الصنف (SKU)",
          value: item.item_code ? el("span", { className: "ltr-num", text: item.item_code }) : "—",
        },
        {
          label: "الباركود",
          value: item.barcode ? el("span", { className: "ltr-num", text: item.barcode }) : "—",
        },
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
      ];
    },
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
      missingEntities: {
        getSources: () => ({
          items: state.items,
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          uomGroups: state.uomGroups,
          units: state.units,
          itemUnitsRelations: state.relations,
        }),
        fields: [
          { key: "item_set", label: "فئة الصنف", entity: "itemSet" },
          { key: "item_family", label: "عائلة الصنف", entity: "itemFamily" },
          { key: "uom_group", label: "قالب الوحدات", entity: "uomGroup" },
        ],
        onEntitiesResolved: () => {
          syncItemSetOptions();
          syncItemFamilyOptions();
          syncUomGroupOptions();
          syncUnitOptions();
        },
      },
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — الأصناف ووحداتها",
      missingEntities: {
        getSources: () => ({
          items: state.items,
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          uomGroups: state.uomGroups,
          units: state.units,
          itemUnitsRelations: state.relations,
        }),
        fields: [
          { key: "item_set", label: "فئة الصنف", entity: "itemSet" },
          { key: "item_family", label: "عائلة الصنف", entity: "itemFamily" },
          { key: "uom_group", label: "قالب الوحدات", entity: "uomGroup" },
          { key: "base_unit", label: "الوحدة الأساسية", entity: "unit" },
        ],
        onEntitiesResolved: () => {
          syncItemSetOptions();
          syncItemFamilyOptions();
          syncUomGroupOptions();
          syncUnitOptions();
        },
      },
      fields: [
        { key: "name", label: "اسم الصنف", type: "text", required: true, unique: true, maxLength: 120, placeholder: "مثال: لبن جاموسي خام" },
        {
          key: "item_set",
          label: "فئة الصنف",
          type: "enum",
          required: false,
          options: itemSetSelectOptions,
          placeholder: "بدون فئة (اختياري)...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "itemSet",
            label: "إضافة فئة صنف",
            getContext: () => ({ itemSets: state.itemSets }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              if (!state.itemSets.some((s) => s.id === record.id)) state.itemSets.push(record);
              syncItemSetOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        {
          key: "item_family",
          label: "عائلة الصنف",
          type: "enum",
          required: false,
          options: itemFamilySelectOptions,
          placeholder: "بدون عائلة...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "itemFamily",
            label: "إضافة عائلة صنف",
            getContext: () => ({ itemFamilies: state.itemFamilies }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              if (!state.itemFamilies.some((f) => f.id === record.id)) state.itemFamilies.push(record);
              syncItemFamilyOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        { key: "net_weight", label: "الوزن الصافي", type: "number", required: false, placeholder: "اختياري" },
        { key: "item_code", label: "كود الصنف (SKU)", type: "text", required: false, unique: true, maxLength: 60, placeholder: "اختياري" },
        { key: "barcode", label: "الباركود الرئيسي", type: "text", required: false, unique: true, maxLength: 80, placeholder: "اختياري" },
        {
          key: "uom_group",
          label: "قالب الوحدات",
          type: "enum",
          required: false,
          options: uomGroupSelectOptions,
          placeholder: "بدون قالب (اختياري)...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "uomGroup",
            label: "إنشاء قالب وحدات",
            getContext: () => ({
              uomGroups: state.uomGroups,
              units: state.units,
              onMasterDataChanged: handleMasterDataChanged,
            }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              if (!state.uomGroups.some((g) => g.id === record.id)) state.uomGroups.push(record);
              syncUomGroupOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        {
          key: "base_unit",
          label: "الوحدة الأساسية",
          type: "enum",
          required: true,
          options: unitSelectOptions,
          placeholder: "اختر الوحدة...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "unit",
            label: "إضافة وحدة جديدة",
            getContext: () => ({ units: state.units }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              if (!state.units.some((u) => u.id === record.id)) state.units.push(record);
              syncUnitOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        { key: "purchase_price", label: "سعر الشراء", type: "number", required: false, placeholder: "اختياري" },
        { key: "retail_price", label: "سعر البيع قطاعي", type: "number", required: false, placeholder: "اختياري" },
        { key: "wholesale_price", label: "سعر البيع جملة", type: "number", required: false, placeholder: "اختياري" },
        { key: "special_price", label: "سعر خاص", type: "number", required: false, placeholder: "اختياري" },
        { key: "base_barcode", label: "باركود الوحدة الأساسية", type: "text", required: false, unique: true, maxLength: 80, placeholder: "اختياري" },
        {
          key: "sub_units",
          label: "وحدات فرعية",
          type: "lines",
          required: false,
          renderSummary: (lines) => {
            const valid = (Array.isArray(lines) ? lines : []).filter((l) => l?.unit && Number(l?.conversion_factor) > 0);
            if (valid.length === 0) return "اختياري (0)";
            return `${formatNumber(valid.length, 0)} وحدة فرعية`;
          },
          renderPopoverContent: ({ container: host, value, onUpdate }) => {
            const priceToDraft = (v) => {
              if (v === null || v === undefined || v === "") return "";
              const num = Number(v);
              return Number.isFinite(num) && num > 0 ? String(num) : (String(v).trim() && Number(v) !== 0 ? String(v) : "");
            };
            const drafts = (Array.isArray(value) ? value : []).map((l) => ({
              unit: normalizeText(l?.unit || ""),
              conversion_factor: l?.conversion_factor !== undefined && l?.conversion_factor !== null ? String(l.conversion_factor) : "",
              purchase_price: priceToDraft(l?.purchase_price),
              retail_price: priceToDraft(l?.retail_price),
              wholesale_price: priceToDraft(l?.wholesale_price),
              special_price: priceToDraft(l?.special_price),
              barcode: l?.barcode ? String(l.barcode) : "",
            }));
            if (drafts.length === 0) {
              drafts.push({
                unit: "",
                conversion_factor: "",
                purchase_price: "",
                retail_price: "",
                wholesale_price: "",
                special_price: "",
                barcode: "",
              });
            }
            const cleanups = [];
            const wrap = el("div", { className: "qe-subunits-popover" });

            const emit = () => {
              onUpdate(drafts.map((d) => ({ ...d })));
            };

            const paint = () => {
              while (cleanups.length > 0) cleanups.pop()();
              wrap.replaceChildren();
              drafts.forEach((d, idx) => {
                const uCombo = createSearchableSelect({
                  options: unitSelectOptions,
                  value: d.unit,
                  placeholder: "اختر وحدة فرعية...",
                  searchPlaceholder: "ابحث عن وحدة...",
                  ariaLabel: `وحدة فرعية ${idx + 1}`,
                  inlineCreate: createInlineCreateConfig({
                    entity: "unit",
                    label: "إضافة وحدة جديدة",
                    getContext: () => ({ units: state.units }),
                    onCreated: ({ record, select }) => {
                      if (!record?.id) return;
                      if (!state.units.some((u) => u.id === record.id)) state.units.push(record);
                      syncUnitOptions();
                      d.unit = record.id;
                      select?.setOptions(unitSelectOptions, { value: record.id });
                      emit();
                    },
                  }),
                  onChange: (val) => {
                    d.unit = val;
                    emit();
                  },
                });
                cleanups.push(() => uCombo.destroy());

                const factorInput = el("input", {
                  className: "input ltr-num",
                  type: "number",
                  step: "any",
                  min: "0.000001",
                  placeholder: "المعامل (مثل 24)",
                  value: d.conversion_factor,
                  onInput: () => {
                    d.conversion_factor = factorInput.value;
                    emit();
                  },
                });
                const barcodeInput = el("input", {
                  className: "input ltr-num",
                  type: "text",
                  maxLength: 80,
                  placeholder: "باركود الوحدة (اختياري)",
                  value: d.barcode,
                  onInput: () => {
                    d.barcode = barcodeInput.value;
                    emit();
                  },
                });
                const purchaseInput = el("input", {
                  className: "input ltr-num",
                  type: "number",
                  step: "any",
                  min: "0",
                  placeholder: "اختياري",
                  value: d.purchase_price,
                  onInput: () => {
                    d.purchase_price = purchaseInput.value;
                    emit();
                  },
                });
                const retailInput = el("input", {
                  className: "input ltr-num",
                  type: "number",
                  step: "any",
                  min: "0",
                  placeholder: "اختياري",
                  value: d.retail_price,
                  onInput: () => {
                    d.retail_price = retailInput.value;
                    emit();
                  },
                });
                const wholesaleInput = el("input", {
                  className: "input ltr-num",
                  type: "number",
                  step: "any",
                  min: "0",
                  placeholder: "اختياري",
                  value: d.wholesale_price,
                  onInput: () => {
                    d.wholesale_price = wholesaleInput.value;
                    emit();
                  },
                });
                const specialInput = el("input", {
                  className: "input ltr-num",
                  type: "number",
                  step: "any",
                  min: "0",
                  placeholder: "اختياري",
                  value: d.special_price,
                  onInput: () => {
                    d.special_price = specialInput.value;
                    emit();
                  },
                });
                const rmBtn = el("button", {
                  type: "button",
                  className: "btn btn-ghost btn-icon",
                  "aria-label": "حذف السطر",
                  onClick: () => {
                    drafts.splice(idx, 1);
                    emit();
                    paint();
                  },
                }, [createIcon("trash", { size: 14 })]);

                wrap.appendChild(
                  el("div", { className: "qe-subunits-row" }, [
                    el("div", { className: "qe-subunits-row-top" }, [
                      el("div", { className: "form-field" }, [
                        el("label", { className: "form-label", text: "الوحدة الفرعية" }),
                        uCombo.element,
                      ]),
                      el("div", { className: "form-field" }, [
                        el("label", { className: "form-label", text: "معامل التحويل" }),
                        factorInput,
                      ]),
                      el("div", { className: "form-field" }, [
                        el("label", { className: "form-label", text: "باركود الوحدة" }),
                        barcodeInput,
                      ]),
                      rmBtn,
                    ]),
                    el("div", { className: "qe-subunits-row-prices" }, [
                      el("div", { className: "form-field" }, [
                        el("label", { className: "form-label", text: "سعر الشراء" }),
                        purchaseInput,
                      ]),
                      el("div", { className: "form-field" }, [
                        el("label", { className: "form-label", text: "سعر البيع قطاعي" }),
                        retailInput,
                      ]),
                      el("div", { className: "form-field" }, [
                        el("label", { className: "form-label", text: "سعر البيع جملة" }),
                        wholesaleInput,
                      ]),
                      el("div", { className: "form-field" }, [
                        el("label", { className: "form-label", text: "سعر خاص" }),
                        specialInput,
                      ]),
                    ]),
                  ])
                );
              });

              wrap.appendChild(
                el("button", {
                  type: "button",
                  className: "btn btn-secondary btn-sm",
                  onClick: () => {
                    drafts.push({
                      unit: "",
                      conversion_factor: "",
                      purchase_price: "",
                      retail_price: "",
                      wholesale_price: "",
                      special_price: "",
                      barcode: "",
                    });
                    paint();
                  },
                }, [createIcon("plus", { size: 14 }), el("span", { text: "إضافة وحدة فرعية" })])
              );
            };

            paint();
            host.replaceChildren(wrap);
            return () => {
              while (cleanups.length > 0) cleanups.pop()();
            };
          },
        },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      onFieldChange: (draft, key) => {
        if (key === null && Array.isArray(draft.sub_units) && draft.sub_units.length > 0) {
          draft.sub_units = draft.sub_units.map((row) => ({ ...row, barcode: "" }));
        }
        if (key === "base_unit") {
          const group = state.uomGroups.find((g) => g.id === draft.uom_group);
          if (group && normalizeText(draft.base_unit) !== normalizeText(group.base_unit)) {
            draft.uom_group = "";
            draft.sub_units = [];
          }
          return;
        }
        if (key !== "uom_group" && key !== null) return;
        const group = state.uomGroups.find((g) => g.id === draft.uom_group);
        if (!group) {
          if (key === "uom_group") {
            draft.base_unit = "";
            draft.sub_units = [];
          }
          return;
        }
        draft.base_unit = group.base_unit;
        draft.sub_units = parseSubUnits(group.sub_units).map((row) => ({ ...row }));
      },
      validate: (record, allRows) => {
        const baseErr = validateItemPayload(record, allRows, null);
        if (baseErr) return baseErr;
        const baseUnitId = normalizeText(record.base_unit);
        if (!baseUnitId) return "الوحدة الأساسية للصنف مطلوبة.";

        const priceFields = [
          ["purchase_price", "سعر الشراء"],
          ["retail_price", "سعر البيع قطاعي"],
          ["wholesale_price", "سعر البيع جملة"],
          ["special_price", "سعر خاص"],
        ];
        for (const [key, label] of priceFields) {
          const parsed = parseOptionalPrice(record[key]);
          if (parsed !== null && (Number.isNaN(parsed) || parsed < 0)) {
            return `${label} للوحدة الأساسية يجب أن يكون رقماً موجباً أو صفراً.`;
          }
        }

        const seenBarcodes = new Map();
        const registerBc = (raw, label) => {
          const bc = normalizeBarcodeValue(raw || "");
          if (!bc) return null;
          if (bc.length > 80) return `باركود ${label} يجب ألا يتجاوز 80 حرفاً.`;
          if (seenBarcodes.has(bc)) {
            return `الباركود "${bc}" مكرر بين "${seenBarcodes.get(bc)}" و"${label}".`;
          }
          seenBarcodes.set(bc, label);
          return null;
        };
        const bcErr1 = registerBc(record.barcode, "الصنف الرئيسي");
        if (bcErr1) return bcErr1;
        const bcErr2 = registerBc(record.base_barcode, "الوحدة الأساسية");
        if (bcErr2) return bcErr2;

        const subs = Array.isArray(record.sub_units) ? record.sub_units : [];
        const seen = new Set([baseUnitId]);
        for (let i = 0; i < subs.length; i++) {
          const s = subs[i] || {};
          const u = normalizeText(s.unit);
          const fStr = toWesternDigits(String(s.conversion_factor ?? "")).replace(/,/g, "").trim();
          const hasAnyPrice = priceFields.some(([k]) => {
            const p = s[k];
            if (p === null || p === undefined) return false;
            const cleaned = toWesternDigits(String(p)).replace(/,/g, "").trim();
            return cleaned !== "" && Number(cleaned) !== 0;
          });
          const hasBc = Boolean(normalizeBarcodeValue(s.barcode || ""));
          if (!u && !fStr && !hasAnyPrice && !hasBc) continue;
          if (!u) return `يرجى اختيار الوحدة الفرعية رقم ${i + 1}.`;
          if (seen.has(u)) return `الوحدة الفرعية رقم ${i + 1} مكررة أو مطابقة للوحدة الأساسية.`;
          seen.add(u);
          const fNum = Number(fStr);
          if (!fStr || !Number.isFinite(fNum) || fNum <= 0) {
            return `معامل التحويل للوحدة الفرعية رقم ${i + 1} يجب أن يكون موجباً.`;
          }
          for (const [key, label] of priceFields) {
            const parsed = parseOptionalPrice(s[key]);
            if (parsed !== null && (Number.isNaN(parsed) || parsed < 0)) {
              return `${label} للوحدة الفرعية رقم ${i + 1} يجب أن يكون رقماً موجباً أو صفراً.`;
            }
          }
          const subBcErr = registerBc(s.barcode, `الوحدة الفرعية رقم ${i + 1}`);
          if (subBcErr) return subBcErr;
        }
        return null;
      },
      onCreateRow: (record) => {
        const subs = (Array.isArray(record.sub_units) ? record.sub_units : [])
          .filter((s) => normalizeText(s?.unit) && String(s?.conversion_factor ?? "").trim())
          .map((s) => ({
            unit: normalizeText(s.unit),
            conversion_factor: s.conversion_factor,
            purchase_price: s.purchase_price || 0,
            retail_price: s.retail_price || 0,
            wholesale_price: s.wholesale_price || 0,
            special_price: s.special_price || 0,
            barcode: s.barcode || "",
          }));
        return itemsService.saveWithUnits({
          item: {
            name: record.name,
            item_set: record.item_set || "",
            item_family: record.item_family || "",
            uom_group: record.uom_group || "",
            item_code: record.item_code || "",
            barcode: record.barcode || "",
            net_weight: record.net_weight || 0,
            notes: record.notes || "",
            is_active: true,
          },
          baseUnit: {
            unit: normalizeText(record.base_unit),
            purchase_price: record.purchase_price || 0,
            retail_price: record.retail_price || 0,
            wholesale_price: record.wholesale_price || 0,
            special_price: record.special_price || 0,
            barcode: record.base_barcode || "",
          },
          subUnits: subs,
        }).then((bundle) => bundle.item);
      },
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
      unsubEntityCreated();
      dataTable.destroy();
    },
  };
}
