import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { accountsService } from "../services/accountsService.js";
import { accountsSetsService, isStockHoldingAccountSet } from "../services/accountsSetsService.js";
import { itemsService } from "../services/itemsService.js";
import { unitsService } from "../services/unitsService.js";
import { itemUnitsRelationsService } from "../services/itemUnitsRelationsService.js";
import {
  ALERT_STATUS_OPTIONS,
  WAREHOUSE_TYPES,
  computeStockAlertStatus,
  parseOptionalThresholdNumber,
  parseThresholdNumber,
  reorderLevelsService,
  validateReorderLevelPayload,
} from "../services/reorderLevelsService.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { createInlineCreateConfig, onEntityCreated, openInlineCreate } from "../services/inlineCreateRegistry.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة حدود الطلب للمخازن (Reorder Levels Management Screen).
 */
export function createReorderLevelsPage(container) {
  const state = {
    records: [],
    warehouseAccounts: [],
    allAccounts: [],
    accountSets: [],
    items: [],
    units: [],
    itemUnitsRelations: [],
    loading: true,
    error: null,
  };

  function upsertInList(list, rec) {
    if (!rec?.id || !Array.isArray(list)) return;
    const idx = list.findIndex((x) => x.id === rec.id);
    if (idx >= 0) list[idx] = rec;
    else list.push(rec);
  }

  function handleMasterDataChanged(evt) {
    const type = evt?.type || evt?.entity;
    const rec = evt?.record;
    if (rec?.id) {
      if (type === "accountSet") {
        upsertInList(state.accountSets, rec);
        state.warehouseAccounts = resolveWarehouseAccounts(state.allAccounts, state.accountSets);
      }
      if (type === "account") {
        upsertInList(state.allAccounts, rec);
        state.warehouseAccounts = resolveWarehouseAccounts(state.allAccounts, state.accountSets);
      }
      if (type === "item") upsertInList(state.items, rec);
      if (type === "unit") upsertInList(state.units, rec);
      if (type === "itemUnitRelation") upsertInList(state.itemUnitsRelations, rec);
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
      state.itemUnitsRelations = state.itemUnitsRelations.filter((rel) => !deletedIds.has(rel.id));
    } else if (type === "item" && rec?.id && rels) {
      state.itemUnitsRelations = state.itemUnitsRelations.filter((rel) => rel.item !== rec.id);
    }
    for (const rel of rels || []) upsertInList(state.itemUnitsRelations, rel);
    syncOptions();
  }

  const unsubEntityCreated = onEntityCreated((evt) => {
    if (!container.isConnected) {
      unsubEntityCreated();
      return;
    }
    handleMasterDataChanged(evt);
  });

  const warehouseFilterOptions = [];
  const warehouseSelectOptions = [];
  const itemFilterOptions = [];
  const itemSelectOptions = [];
  const unitFilterOptions = [];
  const unitSelectOptions = [];

  function resolveWarehouseAccounts(accounts, accountSets) {
    // Any stock-holding location (warehouse, sales outlet, vehicle) can
    // carry reorder levels — classified by the stable flag, not the name.
    // (Accounts referenced by existing rules but currently unflagged are
    // preserved only inside that rule's edit form and in this page's
    // warehouse/source filter options — see openReorderFormModal and
    // syncOptions — never offered as new configurations.)
    const setById = new Map((accountSets || []).filter((s) => s?.id).map((s) => [s.id, s]));
    return (accounts || []).filter((a) => {
      const accSet = setById.get(a.account_set) || a.expand?.account_set || null;
      return isStockHoldingAccountSet(accSet);
    });
  }

  function getAccountName(accountId, expandedAccount = null) {
    if (!accountId) return "—";
    if (expandedAccount?.name) return expandedAccount.name;
    const found = state.allAccounts.find((a) => a.id === accountId);
    return found ? found.name : "—";
  }

  function getWarehouseName(rec) {
    return getAccountName(rec?.warehouse, rec?.expand?.warehouse);
  }

  function getSourceWarehouseName(rec) {
    if (!rec?.source_warehouse) return "—";
    return getAccountName(rec.source_warehouse, rec?.expand?.source_warehouse);
  }

  function getItemName(rec) {
    if (!rec) return "—";
    if (rec.expand?.item?.name) return rec.expand.item.name;
    const found = state.items.find((i) => i.id === rec.item);
    return found ? found.name : "—";
  }

  function getUnitName(rec) {
    if (!rec) return "—";
    if (rec.expand?.unit?.name) return rec.expand.unit.name;
    const found = state.units.find((u) => u.id === rec.unit);
    return found ? found.name : "—";
  }

  function getItemPreferredUnits(itemId) {
    if (!itemId) return { linkedIds: new Set(), baseUnitId: "" };
    const rels = state.itemUnitsRelations.filter(
      (r) => r.item === itemId && normalizeText(r.unit)
    );
    const linkedIds = new Set(rels.map((r) => r.unit));
    const baseRel = rels.find((r) => Boolean(r.is_base));
    return {
      linkedIds,
      baseUnitId: baseRel ? baseRel.unit : "",
    };
  }

  function syncOptions() {
    warehouseFilterOptions.length = 0;
    warehouseSelectOptions.length = 0;
    itemFilterOptions.length = 0;
    itemSelectOptions.length = 0;
    unitFilterOptions.length = 0;
    unitSelectOptions.length = 0;

    // Filter options (both warehouse and funding-source columns) also
    // include locations referenced by existing rules, even when their set
    // is currently unflagged — those rows remain visible/filterable.
    // Select options for new configurations stay flagged-only.
    const filterWarehouses = [...state.warehouseAccounts];
    const filterSeen = new Set(filterWarehouses.map((w) => w.id));
    for (const rec of state.records || []) {
      for (const refId of [rec?.warehouse, rec?.source_warehouse]) {
        if (refId && !filterSeen.has(refId)) {
          const refAcc =
            state.allAccounts.find((a) => a.id === refId) ||
            (refId === rec.warehouse ? rec.expand?.warehouse : rec.expand?.source_warehouse);
          if (refAcc?.id) {
            filterWarehouses.push(refAcc);
            filterSeen.add(refId);
          }
        }
      }
    }
    for (const wh of filterWarehouses) {
      warehouseFilterOptions.push({ value: wh.id, label: wh.name });
    }
    for (const wh of state.warehouseAccounts) {
      if (wh.is_active !== false) {
        warehouseSelectOptions.push({ value: wh.id, label: wh.name });
      }
    }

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

  async function loadData() {
    const savedY = window.scrollY;
    const isInitialLoad = state.records.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      const [records, accounts, accountSets, items, units, relations] = await Promise.all([
        reorderLevelsService.list(),
        accountsService.list(),
        accountsSetsService.list(),
        itemsService.list(),
        unitsService.list(),
        itemUnitsRelationsService.list(),
      ]);
      state.records = records;
      state.allAccounts = accounts;
      state.accountSets = accountSets;
      state.warehouseAccounts = resolveWarehouseAccounts(accounts, accountSets);
      state.items = items;
      state.units = units;
      state.itemUnitsRelations = relations;
      syncOptions();
    } catch (err) {
      state.error = err.message || "تعذر تحميل بيانات حدود الطلب.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  function renderAlertBadge(rec, { detailed = false } = {}) {
    const status = computeStockAlertStatus(rec);
    const badgeClass =
      status.level === "critical"
        ? "badge-alert-critical"
        : status.level === "warning"
          ? "badge-alert-warning"
          : "badge-alert-ok";

    return el("span", { className: `badge ${badgeClass}`, title: status.label }, [
      el("span", { className: "badge-alert-dot", "aria-hidden": "true" }),
      el("span", { text: detailed ? status.label : status.shortLabel }),
    ]);
  }

  const reorderColumns = [
    {
      key: "warehouse",
      label: "المخزن",
      type: "enum",
      required: true,
      aliases: ["المخزن", "اسم المخزن", "الحساب", "warehouse"],
      accessor: (rec) => getWarehouseName(rec),
      filterValue: (rec) => rec.warehouse,
      sortValue: (rec) => getWarehouseName(rec),
      exportValue: (rec) => getWarehouseName(rec),
      filterOptions: warehouseFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (rec) => el("div", { className: "table-primary-cell" }, [
        el("strong", { text: getWarehouseName(rec) }),
      ]),
    },
    {
      key: "warehouse_type",
      label: "نوع المخزن",
      type: "enum",
      required: true,
      aliases: ["نوع المخزن", "نوع التوريد", "طريقة التوريد", "warehouse_type", "type"],
      filterOptions: WAREHOUSE_TYPES,
      quickFilter: true,
      quickFilterAllLabel: "كل أنواع المخازن",
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) => {
        const isTransfer = rec.warehouse_type === "سحب من مخزن آخر";
        const sourceName = isTransfer && rec.source_warehouse ? getSourceWarehouseName(rec) : "";
        return el("div", { className: "table-primary-cell" }, [
          el("span", {
            className: `item-badge-chip ${isTransfer ? "warehouse-type-pill--transfer" : "warehouse-type-pill--purchase"}`,
            text: rec.warehouse_type || "—",
            title: sourceName ? `يسحب من: ${sourceName}` : undefined,
          }),
          sourceName
            ? el("span", {
                className: "item-set-notes-text",
                text: `← ${sourceName}`,
              })
            : null,
        ]);
      },
    },
    {
      key: "item",
      label: "الصنف",
      type: "enum",
      required: true,
      aliases: ["الصنف", "اسم الصنف", "item"],
      accessor: (rec) => getItemName(rec),
      filterValue: (rec) => rec.item,
      sortValue: (rec) => getItemName(rec),
      exportValue: (rec) => getItemName(rec),
      filterOptions: itemFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) => el("strong", { text: getItemName(rec) }),
    },
    {
      key: "unit",
      label: "الوحدة",
      type: "enum",
      required: true,
      aliases: ["الوحدة", "وحدة القياس", "unit"],
      accessor: (rec) => getUnitName(rec),
      filterValue: (rec) => rec.unit,
      sortValue: (rec) => getUnitName(rec),
      exportValue: (rec) => getUnitName(rec),
      filterOptions: unitFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) => el("span", { className: "item-type-pill", text: getUnitName(rec) }),
    },
    {
      key: "current_stock",
      label: "الرصيد الحالي",
      type: "number",
      required: false,
      hideInQuickEntry: true,
      defaultValue: 0,
      aliases: ["الرصيد", "الرصيد الحالي", "الكمية الحالية", "current_stock", "stock"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) =>
        el("span", {
          className: "ltr-num item-weight-cell",
          text: formatNumber(rec.current_stock ?? 0, 2),
        }),
    },
    {
      key: "reorder_point",
      label: "حد الطلب",
      type: "number",
      required: true,
      aliases: ["حد الطلب", "نقطة إعادة الطلب", "الحد", "reorder_point", "reorder"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) =>
        el("span", {
          className: "ltr-num item-weight-cell",
          text: formatNumber(rec.reorder_point ?? 0, 2),
        }),
    },
    {
      key: "safety_stock",
      label: "حد الأمان الحرج",
      type: "number",
      required: false,
      defaultValue: 0,
      aliases: ["حد الأمان", "الحد الأدنى", "حد الأمان الحرج", "safety_stock", "min_limit"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) => {
        const val = Number(rec.safety_stock);
        return Number.isFinite(val) && val > 0
          ? el("span", { className: "ltr-num", text: formatNumber(val, 2) })
          : el("span", { className: "item-set-notes-empty", text: "—" });
      },
    },
    {
      key: "max_stock",
      label: "الحد الأقصى",
      type: "number",
      required: false,
      defaultValue: 0,
      hideInTable: true,
      hideInCard: true,
      aliases: ["الحد الأقصى", "max_stock", "max"],
      sortable: true,
      filterable: true,
      searchable: false,
    },
    {
      key: "source_warehouse",
      label: "المخزن الممول",
      type: "enum",
      required: false,
      hideInTable: true,
      hideInCard: true,
      aliases: ["المخزن الممول", "المخزن المصدر", "يسحب من", "source_warehouse"],
      accessor: (rec) => (rec.source_warehouse ? getSourceWarehouseName(rec) : ""),
      filterValue: (rec) => rec.source_warehouse || "",
      sortValue: (rec) => getSourceWarehouseName(rec),
      exportValue: (rec) => (rec.source_warehouse ? getSourceWarehouseName(rec) : ""),
      filterOptions: warehouseFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
    },
    {
      key: "alert_status",
      label: "حالة التنبيه",
      type: "enum",
      required: false,
      exportable: false,
      hideInQuickEntry: true,
      detailVisible: false,
      quickFilter: true,
      quickFilterAllLabel: "كل التنبيهات",
      filterOptions: ALERT_STATUS_OPTIONS,
      accessor: (rec) => computeStockAlertStatus(rec).label,
      filterValue: (rec) => computeStockAlertStatus(rec).level,
      sortValue: (rec) => {
        const order = { critical: 0, warning: 1, ok: 2 };
        return order[computeStockAlertStatus(rec).level] ?? 9;
      },
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) => renderAlertBadge(rec),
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
      renderCell: (rec) =>
        rec.notes
          ? el("span", { className: "item-set-notes-text", text: rec.notes })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
  ];

  const excelColumns = reorderColumns.filter((c) => c.exportable !== false);

  function openReorderFormModal(existingRecord = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingRecord);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, reorderColumns) : null;
    const initialData = isEdit ? existingRecord : isDuplicate ? duplicateInfo.draft : null;

    // Edit form only: keep this rule's saved warehouse/source selectable
    // even if their set is currently unflagged, so an unrelated edit
    // cannot silently drop them (the server only revalidates eligibility
    // when those values change). New/duplicate forms offer flagged
    // stock-holding locations only, matching the server rule.
    const formWarehouseAccounts = [...state.warehouseAccounts];
    if (isEdit) {
      for (const savedId of [existingRecord.warehouse, existingRecord.source_warehouse]) {
        if (savedId && !formWarehouseAccounts.some((w) => w.id === savedId)) {
          const savedAcc = state.allAccounts.find((a) => a.id === savedId);
          if (savedAcc) formWarehouseAccounts.push(savedAcc);
        }
      }
    }

    let submitting = false;
    let keepOpenAfterSave = false;
    let unitTouchedManually = Boolean(initialData?.unit);

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const noWarehousesWarning =
      formWarehouseAccounts.length === 0
        ? el("div", {
            className: "bulk-info-banner",
            text: "لا توجد حسابات مسجلة تحت فئة تحمل مخزوناً (مخزن/منفذ بيع/سيارة) في دليل الحسابات بعد. أضف حساباً مناسباً من شاشة دليل الحسابات أولاً.",
          })
        : null;
    const duplicateBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ حد الطلب للصنف "${getItemName(duplicateFrom)}": يمكنك اختيار مخزن آخر أو تعديل الحدود قبل الحفظ.`,
        })
      : null;

    const mergeById = (list, rec) => {
      if (!rec?.id) return;
      const idx = list.findIndex((x) => x.id === rec.id);
      if (idx >= 0) list[idx] = rec;
      else list.push(rec);
    };

    const handleMasterCreated = (evt) => {
      if (!evt?.record?.id) return;
      if (evt.type === "unit") mergeById(state.units, evt.record);
      if (evt.type === "accountSet") mergeById(state.accountSets, evt.record);
      syncOptions();
    };

    const getWarehouseComboOptions = (excludeId = "", keepId = "") =>
      formWarehouseAccounts
        .filter((w) => w.id !== excludeId && (w.is_active !== false || w.id === keepId))
        .map((w) => ({
          value: w.id,
          label: w.is_active === false ? `${w.name} (معطل)` : w.name,
          subLabel: w.expand?.account_set?.name || "",
        }));

    const getItemComboOptions = (keepId = "") =>
      state.items
        .filter((i) => i.is_active !== false || i.id === keepId)
        .map((i) => ({
          value: i.id,
          label: i.is_active === false ? `${i.name} (معطل)` : i.name,
          subLabel: i.expand?.item_set?.name || "",
        }));

    const buildUnitComboOptions = (selectedItemId, currentVal = "") => {
      const { linkedIds, baseUnitId } = getItemPreferredUnits(selectedItemId);
      const availableUnits = state.units.filter(
        (u) => u.is_active !== false || u.id === currentVal
      );
      const linkedUnits = availableUnits.filter((u) => linkedIds.has(u.id));
      const otherUnits = availableUnits.filter((u) => !linkedIds.has(u.id));
      const options = [
        ...linkedUnits.map((u) => ({
          value: u.id,
          label: `${u.name}${u.id === baseUnitId ? " (الأساسية)" : ""}${u.is_active === false ? " - معطلة" : ""}`,
          subLabel: "وحدة معرّفة للصنف",
        })),
        ...otherUnits.map((u) => ({
          value: u.id,
          label: u.is_active === false ? `${u.name} (معطلة)` : u.name,
          subLabel: linkedUnits.length > 0 ? "وحدة قياس أخرى" : "",
        })),
      ];
      return { options, baseUnitId };
    };

    const makeWarehouseInlineCreate = (label, getCombo, excludeGetter) =>
      createInlineCreateConfig({
        entity: "account",
        label,
        getContext: () => ({
          accounts: state.allAccounts,
          accountSets: state.accountSets,
          onlyStockHolding: true,
          sideLabel: "مخزن",
          onMasterDataChanged: handleMasterCreated,
        }),
        onCreated: ({ record, select }) => {
          if (!record?.id) return;
          mergeById(state.allAccounts, record);
          const refreshed = resolveWarehouseAccounts(state.allAccounts, state.accountSets);
          state.warehouseAccounts = refreshed;
          if (!formWarehouseAccounts.some((w) => w.id === record.id)) {
            formWarehouseAccounts.push(record);
          }
          syncOptions();
          if (noWarehousesWarning) noWarehousesWarning.hidden = true;
          warehouseCombo.setOptions(getWarehouseComboOptions("", warehouseCombo.getValue()), {
            value: warehouseCombo.getValue(),
          });
          populateSourceWarehouses(warehouseCombo.getValue(), sourceWarehouseCombo.getValue());
          (select || getCombo()).setValue(record.id, { emit: true });
          const exId = excludeGetter();
          if (exId === record.id) populateSourceWarehouses(record.id, "");
        },
      });

    const warehouseCombo = createSearchableSelect({
      options: getWarehouseComboOptions("", initialData?.warehouse || ""),
      value: initialData?.warehouse || "",
      placeholder: "اختر المخزن...",
      searchPlaceholder: "ابحث عن المخزن...",
      required: true,
      ariaLabel: "المخزن",
      inlineCreate: makeWarehouseInlineCreate("إضافة مخزن جديد", () => warehouseCombo, () => ""),
      onChange: (nextWh) => {
        populateSourceWarehouses(nextWh);
      },
    });

    const warehouseTypeSelect = el(
      "select",
      { className: "select", required: true },
      [
        el("option", { value: "", text: "اختر نوع المخزن..." }),
        ...WAREHOUSE_TYPES.map((t) =>
          el("option", {
            value: t.value,
            text: t.label,
            selected: t.value === (initialData?.warehouse_type || "طلب شراء"),
          })
        ),
      ]
    );

    const mergeItemBundle = (record, meta) => {
      if (record?.id) mergeById(state.items, record);
      if (Array.isArray(meta?.relations)) {
        for (const r of meta.relations) mergeById(state.itemUnitsRelations, r);
      }
      if (Array.isArray(meta?.deletedRelationIds)) {
        const delSet = new Set(meta.deletedRelationIds);
        state.itemUnitsRelations = state.itemUnitsRelations.filter((r) => !delSet.has(r.id));
      }
      syncOptions();
    };

    const itemCombo = createSearchableSelect({
      options: getItemComboOptions(initialData?.item || ""),
      value: initialData?.item || "",
      placeholder: "اختر الصنف...",
      searchPlaceholder: "ابحث باسم الصنف...",
      required: true,
      ariaLabel: "الصنف",
      inlineCreate: createInlineCreateConfig({
        entity: "item",
        label: "إنشاء صنف جديد",
        allowEditSelected: true,
        getContext: () => ({
          mode: "compact",
          items: state.items,
          units: state.units,
          relations: state.itemUnitsRelations,
          onMasterDataChanged: handleMasterCreated,
        }),
        onCreated: ({ record, meta, select }) => {
          mergeItemBundle(record, meta);
          itemCombo.setOptions(getItemComboOptions(record?.id || ""), {
            value: itemCombo.getValue(),
          });
          if (record?.id) {
            unitTouchedManually = false;
            (select || itemCombo).setValue(record.id, { emit: true });
          }
        },
        onEditSelected: ({ value }) => {
          const existingItem = state.items.find((i) => i.id === value);
          if (!existingItem) return;
          openInlineCreate("item", {
            context: {
              existingItem,
              mode: "full",
              items: state.items,
              units: state.units,
              relations: state.itemUnitsRelations,
              onMasterDataChanged: handleMasterCreated,
            },
            onResult: ({ record, meta }) => {
              mergeItemBundle(record, meta);
              itemCombo.setOptions(getItemComboOptions(record?.id || value), {
                value: record?.id || value,
              });
              populateUnitOptions(itemCombo.getValue(), unitTouchedManually ? unitCombo.getValue() : "");
            },
          });
        },
      }),
      onChange: (nextItemVal) => {
        const prevVal = unitTouchedManually ? unitCombo.getValue() : "";
        populateUnitOptions(nextItemVal, prevVal);
      },
    });

    const unitCombo = createSearchableSelect({
      placeholder: "اختر الوحدة...",
      searchPlaceholder: "ابحث باسم الوحدة...",
      required: true,
      ariaLabel: "الوحدة",
      inlineCreate: {
        label: "إضافة / ربط وحدة",
        shortcut: "Alt+C",
        onCreate: ({ query = "", select }) => {
          const itemId = itemCombo.getValue();
          if (itemId) {
            openInlineCreate("itemUnitRelation", {
              query,
              context: {
                itemId,
                item: state.items.find((i) => i.id === itemId) || null,
                units: state.units,
                relations: state.itemUnitsRelations,
                onMasterDataChanged: handleMasterCreated,
              },
              onResult: ({ record }) => {
                if (!record?.id) return;
                mergeById(state.itemUnitsRelations, record);
                syncOptions();
                populateUnitOptions(itemId, record.unit || "");
                if (record.unit) {
                  unitTouchedManually = true;
                  (select || unitCombo).setValue(record.unit, { emit: true });
                }
              },
            });
          } else {
            openInlineCreate("unit", {
              query,
              context: { units: state.units },
              onResult: ({ record }) => {
                if (!record?.id) return;
                mergeById(state.units, record);
                syncOptions();
                populateUnitOptions("", record.id);
                unitTouchedManually = true;
                (select || unitCombo).setValue(record.id, { emit: true });
              },
            });
          }
        },
      },
      onChange: (val) => {
        unitTouchedManually = Boolean(val);
      },
    });

    function populateUnitOptions(selectedItemId, preferredUnitId = "") {
      const currentVal = preferredUnitId || unitCombo.getValue();
      const { options, baseUnitId } = buildUnitComboOptions(selectedItemId, currentVal);
      const targetUnitId = currentVal || (!unitTouchedManually && baseUnitId ? baseUnitId : "");
      const validTarget = targetUnitId && options.some((o) => o.value === targetUnitId) ? targetUnitId : "";
      unitCombo.setOptions(options, {
        value: validTarget,
        placeholder: "اختر الوحدة...",
      });
    }

    populateUnitOptions(initialData?.item || "", initialData?.unit || "");

    const sourceWarehouseCombo = createSearchableSelect({
      placeholder: "المخزن الممول (اختياري)...",
      searchPlaceholder: "ابحث عن المخزن الممول...",
      ariaLabel: "المخزن الممول (المصدر)",
      allowClear: true,
      inlineCreate: makeWarehouseInlineCreate(
        "إضافة مخزن ممول",
        () => sourceWarehouseCombo,
        () => warehouseCombo.getValue()
      ),
    });

    function populateSourceWarehouses(selectedWarehouseId, selectedSourceId = undefined) {
      const currentVal = selectedSourceId !== undefined ? selectedSourceId : sourceWarehouseCombo.getValue();
      const options = getWarehouseComboOptions(selectedWarehouseId, currentVal);
      const validVal = currentVal && options.some((o) => o.value === currentVal) ? currentVal : "";
      sourceWarehouseCombo.setOptions(options, {
        value: validVal,
        placeholder: "المخزن الممول (اختياري)...",
      });
    }

    populateSourceWarehouses(initialData?.warehouse || "", initialData?.source_warehouse || "");

    const sourceWarehouseField = el("div", { className: "form-field" }, [
      el("label", { className: "form-label", text: "المخزن الممول (المصدر)" }),
      sourceWarehouseCombo.element,
      el("span", { className: "form-help", text: "المخزن الذي يتم السحب منه عند الوصول لحد الطلب" }),
    ]);

    function syncSourceWarehouseVisibility() {
      const isTransfer = warehouseTypeSelect.value === "سحب من مخزن آخر";
      sourceWarehouseField.hidden = !isTransfer;
      if (!isTransfer) {
        sourceWarehouseCombo.setValue("", { emit: false });
      }
    }

    warehouseTypeSelect.addEventListener("change", syncSourceWarehouseVisibility);
    syncSourceWarehouseVisibility();

    const reorderPointInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "مثال: 50",
      value:
        initialData?.reorder_point !== undefined && initialData?.reorder_point !== null
          ? String(initialData.reorder_point)
          : "",
      required: true,
    });

    const safetyStockInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "مثال: 20 (اختياري — للتنبيه الأحمر)",
      value:
        initialData?.safety_stock !== undefined && initialData?.safety_stock !== null
          ? String(initialData.safety_stock)
          : "",
    });

    const currentStockInput = el("input", {
      className: "input ltr-num input-readonly-auto",
      type: "text",
      readOnly: true,
      tabIndex: -1,
      placeholder: "يُحسب آلياً من الحركات المعتمدة",
      value:
        isEdit && existingRecord?.current_stock !== undefined && existingRecord?.current_stock !== null
          ? formatNumber(existingRecord.current_stock, 4)
          : "",
    });

    const maxStockInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "مثال: 250 (اختياري)",
      value:
        initialData?.max_stock !== undefined && initialData?.max_stock !== null
          ? String(initialData.max_stock)
          : "",
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 2,
      maxLength: 500,
      placeholder: "ملاحظات تكميلية حول سياسة التوريد أو التنبيه",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة حد طلب";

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
      setTooltip(saveAndAnotherBtn, "حفظ حد الطلب والبدء فوراً في إضافة حد آخر", "Ctrl+Shift+Enter");
    }

    const form = el(
      "form",
      {
        className: "form-grid",
        onSubmit: async (e) => {
          e.preventDefault();
          if (submitting) return;

          const payload = {
            warehouse: warehouseCombo.getValue(),
            warehouse_type: warehouseTypeSelect.value,
            item: itemCombo.getValue(),
            unit: unitCombo.getValue(),
            reorder_point: reorderPointInput.value,
            safety_stock: safetyStockInput.value,
            max_stock: maxStockInput.value,
            source_warehouse: sourceWarehouseCombo.getValue(),
            notes: notesInput.value,
          };

          const validationError = validateReorderLevelPayload(
            payload,
            state.records,
            existingRecord?.id || null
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
              await reorderLevelsService.update(existingRecord.id, payload);
              showToast("تم تحديث حد الطلب بنجاح.", "success");
              close();
            } else {
              await reorderLevelsService.create(payload);
              showToast(
                isDuplicate ? "تم إنشاء نسخة جديدة من حد الطلب بنجاح." : "تمت إضافة حد الطلب بنجاح.",
                "success"
              );
              if (keepOpenAfterSave) {
                keepOpenAfterSave = false;
                submitting = false;
                saveBtn.disabled = false;
                if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
                saveBtn.textContent = submitLabel;
                itemCombo.setValue("", { emit: false });
                unitTouchedManually = false;
                populateUnitOptions("", "");
                reorderPointInput.value = "";
                safetyStockInput.value = "";
                maxStockInput.value = "";
                itemCombo.focus({ preventScroll: true });
                await loadData();
                return;
              }
              close();
            }
            await loadData();
          } catch (err) {
            keepOpenAfterSave = false;
            errorBanner.textContent = err.message || "تعذر حفظ حد الطلب.";
            errorBanner.hidden = false;
            submitting = false;
            saveBtn.disabled = false;
            if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
            saveBtn.textContent = submitLabel;
          }
        },
      },
      [
        noWarehousesWarning ? el("div", { className: "form-field form-field--full" }, [noWarehousesWarning]) : null,
        duplicateBanner ? el("div", { className: "form-field form-field--full" }, [duplicateBanner]) : null,
        el("div", { className: "form-field form-field--full" }, [errorBanner]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            "المخزن",
            el("span", { className: "form-required", text: "*" }),
          ]),
          warehouseCombo.element,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            "نوع المخزن",
            el("span", { className: "form-required", text: "*" }),
          ]),
          warehouseTypeSelect,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            "الصنف",
            el("span", { className: "form-required", text: "*" }),
          ]),
          itemCombo.element,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            "الوحدة",
            el("span", { className: "form-required", text: "*" }),
          ]),
          unitCombo.element,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            "حد الطلب (التنبيه الأصفر)",
            el("span", { className: "form-required", text: "*" }),
          ]),
          reorderPointInput,
        ]),
        sourceWarehouseField,
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "حد الأمان الحرج (التنبيه الأحمر)" }),
          safetyStockInput,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "الرصيد الحالي (تلقائي)" }),
          currentStockInput,
          el("span", {
            className: "form-help",
            text: "يُحسب تلقائياً من صافي الحركات اليومية المعتمدة ولا يقبل التعديل اليدوي",
          }),
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "الحد الأقصى للمخزون" }),
          maxStockInput,
        ]),
        el("div", { className: "form-field form-field--full" }, [
          el("label", { className: "form-label", text: "ملاحظات" }),
          notesInput,
        ]),
      ]
    );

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
        ? `تعديل حد الطلب: ${getWarehouseName(existingRecord)} — ${getItemName(existingRecord)}`
        : isDuplicate
          ? `نسخ حد الطلب: ${getItemName(duplicateFrom)}`
          : "إضافة حد طلب جديد",
      variant: "form",
      eyebrow: isEdit ? "حدود الطلب للمخازن • تعديل" : "حدود الطلب للمخازن",
      body: [form],
      footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => {
        warehouseCombo.destroy();
        sourceWarehouseCombo.destroy();
        itemCombo.destroy();
        unitCombo.destroy();
      },
    });

    warehouseCombo.focus({ preventScroll: true });
  }

  async function handleDeleteRecord(rec) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف حد الطلب",
      message: `هل أنت متأكد من حذف حد الطلب للصنف "${getItemName(rec)}" في "${getWarehouseName(rec)}" نهائياً؟`,
      confirmText: "نعم، احذف السجل",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await reorderLevelsService.remove(rec.id);
      showToast("تم حذف حد الطلب بنجاح.", "success");
      await loadData();
    } catch (err) {
      showToast(err.message || "تعذر حذف حد الطلب.", "error");
    }
  }

  function renderKpis() {
    const total = state.records.length;

    let okCount = 0;
    let warningCount = 0;
    let criticalCount = 0;

    for (const rec of state.records) {
      const { level } = computeStockAlertStatus(rec);
      if (level === "critical") criticalCount += 1;
      else if (level === "warning") warningCount += 1;
      else if (level === "ok") okCount += 1;
    }

    const okPercent = total > 0 ? (okCount / total) * 100 : 0;
    const warningPercent = total > 0 ? (warningCount / total) * 100 : 0;
    const criticalPercent = total > 0 ? (criticalCount / total) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "إجمالي حدود الطلب",
          value: formatNumber(total, 0),
          hint: `${formatNumber(state.warehouseAccounts.length, 0)} مخزن مسجل في دليل الحسابات`,
          icon: "warehouse",
          tone: "teal",
          title: "اضغط لإلغاء الفلاتر وعرض جميع السجلات",
          onClick: () => dataTable.clearAllFilters(),
        },
        {
          label: "مستوى آمن (أخضر)",
          value: formatNumber(okCount, 0),
          hint: "أصناف رصيدها أعلى من حد الطلب المعين",
          icon: "checkCircle",
          tone: "green",
          percent: okPercent,
          title: "اضغط لتصفية الجدول وعرض الأصناف الآمنة فقط",
          onClick: () => {
            dataTable.setColumnFilter("alert_status", {
              operator: "in",
              values: ["ok"],
            });
          },
        },
        {
          label: "تنبيهات حد الطلب (أصفر)",
          value: formatNumber(warningCount, 0),
          hint: warningCount > 0 ? "أصناف وصلت أو قلت عن حد الطلب وتحتاج توريداً" : "لا توجد تنبيهات صفراء حالياً",
          icon: "alert",
          tone: "amber",
          percent: warningPercent,
          title: "اضغط لتصفية الجدول وعرض التنبيهات الصفراء فقط",
          onClick: () => {
            dataTable.setColumnFilter("alert_status", {
              operator: "in",
              values: ["warning"],
            });
          },
        },
        {
          label: "حالات حرجة / نفاد (أحمر)",
          value: formatNumber(criticalCount, 0),
          hint: criticalCount > 0 ? "أصناف دون حد الأمان الحرج أو منعدمة الرصيد" : "لا توجد حالات حرجة حالياً",
          icon: "alert",
          tone: "danger",
          percent: criticalPercent,
          title: "اضغط لتصفية الجدول وعرض الحالات الحرجة الحمراء فقط",
          onClick: () => {
            dataTable.setColumnFilter("alert_status", {
              operator: "in",
              values: ["critical"],
            });
          },
        },
      ],
      { ariaLabel: "ملخص تنبيهات حدود الطلب" }
    );
  }

  const dataTable = createDataTable({
    id: "reorder-levels",
    title: "حدود الطلب للمخازن",
    icon: "alert",
    itemLabel: "حد طلب",
    searchPlaceholder: "ابحث باسم المخزن أو الصنف أو نوع المخزن... (اضغط /)",
    searchInputId: "reorder-levels-search-input",
    defaultSort: { key: "alert_status", direction: "asc" },
    columns: reorderColumns,
    getRowClassName: (rec) => {
      const { level } = computeStockAlertStatus(rec);
      if (level === "critical") return "row-alert-critical";
      if (level === "warning") return "row-alert-warning";
      return "";
    },
    detailTitle: (rec) => `${getItemName(rec)} — ${getWarehouseName(rec)}`,
    detailMeta: (rec) => `${getWarehouseName(rec)} • ${rec.warehouse_type || "—"}`,
    detailBadges: (rec) => [renderAlertBadge(rec, { detailed: true })],
    detailAccentTone: (rec) => {
      const st = computeStockAlertStatus(rec);
      return st.level === "critical" ? "danger" : st.level === "warning" ? "warning" : "success";
    },
    detailHero: (rec) => {
      const st = computeStockAlertStatus(rec);
      return {
        label: "الرصيد الحالي",
        value: `${formatNumber(rec.current_stock ?? 0, 2)} ${getUnitName(rec)}`,
        sub: `حد الطلب: ${formatNumber(rec.reorder_point ?? 0, 2)} • حد الأمان: ${formatNumber(rec.safety_stock ?? 0, 2)}`,
        asideLabel: "حالة التغطية",
        asideValue: st.label || "—",
        tone: st.level === "critical" ? "danger" : st.level === "warning" ? "warning" : "default",
      };
    },
    detailFields: (rec) => {
      const status = computeStockAlertStatus(rec);
      return [
        { label: "المخزن", value: el("strong", { text: getWarehouseName(rec) }) },
        { label: "نوع المخزن", value: rec.warehouse_type || "—" },
        {
          label: "المخزن الممول",
          value: rec.warehouse_type === "سحب من مخزن آخر" ? getSourceWarehouseName(rec) : "غير منطبق (طلب شراء)",
        },
        { label: "الصنف", value: el("strong", { text: getItemName(rec) }) },
        { label: "الوحدة", value: getUnitName(rec) },
        { label: "حالة التنبيه", value: renderAlertBadge(rec, { detailed: true }) },
        { label: "الرصيد الحالي", value: el("span", { className: "ltr-num", text: formatNumber(rec.current_stock ?? 0, 2) }) },
        { label: "حد الطلب (الأصفر)", value: el("span", { className: "ltr-num", text: formatNumber(rec.reorder_point ?? 0, 2) }) },
        { label: "حد الأمان الحرج (الأحمر)", value: el("span", { className: "ltr-num", text: formatNumber(rec.safety_stock ?? 0, 2) }) },
        { label: "الحد الأقصى للمخزون", value: rec.max_stock > 0 ? el("span", { className: "ltr-num", text: formatNumber(rec.max_stock, 2) }) : "غير محدد" },
        {
          label: "الإجراء والكمية المقترحة",
          value:
            status.suggestedQty > 0
              ? el("span", { className: "qty-with-unit" }, [
                  el("span", { text: `${status.actionLabel}: ` }),
                  el("span", { className: "ltr-num", text: formatNumber(status.suggestedQty, 2) }),
                  el("span", { className: "qty-unit-name", text: getUnitName(rec) }),
                ])
              : "لا يوجد عجز عن حد الطلب",
        },
        { label: "الملاحظات", value: rec.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
        { label: "تاريخ الإضافة", value: formatDateTime(rec.created) },
        { label: "آخر تحديث", value: formatDateTime(rec.updated) },
      ];
    },
    getRowActions: (rec) => [
      {
        id: "edit",
        label: "تعديل حد الطلب",
        icon: "edit",
        onSelect: () => openReorderFormModal(rec),
      },
      {
        id: "duplicate",
        label: "نسخ إلى مخزن/صنف آخر",
        icon: "copy",
        onSelect: () => openReorderFormModal(null, { duplicateFrom: rec }),
      },
      {
        id: "delete",
        label: "حذف السجل",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteRecord(rec),
      },
    ],
    renderCard: (rec, { actionMenuButton, cardCheckbox, isSelected }) => {
      const status = computeStockAlertStatus(rec);
      const alertCardClass =
        status.level === "critical"
          ? "data-card--alert-critical"
          : status.level === "warning"
            ? "data-card--alert-warning"
            : status.level === "ok"
              ? "data-card--alert-ok"
              : "";

      const maxRef = rec.max_stock > 0 ? rec.max_stock : Math.max(rec.reorder_point * 2, rec.current_stock || 1, 1);
      const fillPercent = Math.max(0, Math.min(100, Math.round(((rec.current_stock ?? 0) / maxRef) * 100)));

      return el(
        "article",
        {
          className: `data-card ${alertCardClass} ${isSelected ? "data-card--selected" : ""}`.trim(),
          title: "اضغط لعرض التفاصيل والتعديل",
        },
        [
          el("div", { className: "data-card-head" }, [
            el("div", { className: "data-card-head-main" }, [
              cardCheckbox,
              el("div", { className: "data-card-title-block" }, [
                el("div", { className: "data-card-title-row" }, [
                  el("strong", { className: "data-card-title", text: getItemName(rec) }),
                ]),
                el("div", { className: "item-set-notes-text", text: getWarehouseName(rec) }),
              ]),
            ]),
            el("div", { className: "data-card-menu" }, [actionMenuButton]),
          ]),
          el("div", { className: "data-card-body" }, [
            el("div", { className: "item-card-meta" }, [
              renderAlertBadge(rec),
              el("span", {
                className: `item-badge-chip ${rec.warehouse_type === "سحب من مخزن آخر" ? "warehouse-type-pill--transfer" : "warehouse-type-pill--purchase"}`,
                text: rec.warehouse_type || "—",
              }),
              el("span", { className: "item-type-pill", text: getUnitName(rec) }),
            ]),
            el("div", { className: "item-card-meta" }, [
              el("span", { className: "item-weight-pill" }, [
                el("span", { text: "الرصيد: " }),
                el("strong", { className: "ltr-num", text: formatNumber(rec.current_stock ?? 0, 2) }),
              ]),
              el("span", { className: "item-weight-pill" }, [
                el("span", { text: "حد الطلب: " }),
                el("strong", { className: "ltr-num", text: formatNumber(rec.reorder_point ?? 0, 2) }),
              ]),
              rec.safety_stock > 0
                ? el("span", { className: "item-weight-pill" }, [
                    el("span", { text: "الأمان: " }),
                    el("strong", { className: "ltr-num", text: formatNumber(rec.safety_stock, 2) }),
                  ])
                : null,
            ]),
            el("div", { className: "stock-level-bar-wrap" }, [
              el("div", { className: "stock-level-bar-track", "aria-hidden": "true" }, [
                el("div", {
                  className: `stock-level-bar-fill stock-level-bar-fill--${status.level}`,
                  style: `width: ${fillPercent}%;`,
                }),
              ]),
            ]),
            rec.notes
              ? el("p", { className: "item-set-notes", text: rec.notes })
              : el("p", { className: "item-set-notes item-set-notes--empty", text: "لا توجد ملاحظات مسجلة" }),
          ]),
          el("div", { className: "data-card-footer" }, [
            el("span", { className: "card-status-pill card-status-pill--active" }, [
              el("span", { className: "card-status-dot", "aria-hidden": "true" }),
              el("span", { className: "qty-with-unit" }, [
                status.suggestedQty > 0
                  ? el("span", { text: `${status.actionLabel}: ` })
                  : null,
                status.suggestedQty > 0
                  ? el("span", { className: "ltr-num", text: formatNumber(status.suggestedQty, 2) })
                  : el("span", { text: "مستوى آمن" }),
                status.suggestedQty > 0
                  ? el("span", { className: "qty-unit-name", text: getUnitName(rec) })
                  : null,
              ]),
            ]),
            el("span", { className: "data-card-details-hint" }, [
              el("span", { text: "التفاصيل" }),
              createIcon("chevronLeft", { size: 13 }),
            ]),
          ]),
        ]
      );
    },
    selectable: true,
    pagination: {
      enabled: true,
      pageSize: 10,
      pageSizeOptions: [10, 25, 50, 100],
    },
    bulkEdit: {
      fields: [
        { key: "warehouse_type", label: "نوع المخزن", type: "enum", options: WAREHOUSE_TYPES },
        { key: "unit", label: "الوحدة", type: "enum", options: unitSelectOptions },
        { key: "reorder_point", label: "حد الطلب", type: "number" },
        { key: "safety_stock", label: "حد الأمان الحرج", type: "number" },
        { key: "max_stock", label: "الحد الأقصى", type: "number" },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
      ],
      validate: (patch, selectedRows) => {
        for (const target of selectedRows) {
          const err = validateReorderLevelPayload({ ...target, ...patch }, state.records, target.id);
          if (err) return err;
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const rec of selectedRows) {
          try {
            await reorderLevelsService.update(rec.id, {
              warehouse: rec.warehouse,
              warehouse_type: "warehouse_type" in patch ? patch.warehouse_type : rec.warehouse_type,
              item: rec.item,
              unit: "unit" in patch ? patch.unit : rec.unit,
              reorder_point: "reorder_point" in patch ? patch.reorder_point : rec.reorder_point,
              safety_stock: "safety_stock" in patch ? patch.safety_stock : rec.safety_stock,
              max_stock: "max_stock" in patch ? patch.max_stock : rec.max_stock,
              source_warehouse: rec.source_warehouse || "",
              notes: "notes" in patch ? patch.notes : rec.notes || "",
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadData();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث السجلات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} سجل وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} سجل بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const rec of selectedRows) {
        try {
          await reorderLevelsService.remove(rec.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadData();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} سجل وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} سجل بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "reorder-levels",
      sheetName: "حدود الطلب للمخازن",
      importTitle: "استيراد حدود الطلب من Excel",
      columns: excelColumns,
      templateRows: [
        {
          warehouse: state.warehouseAccounts[0]?.id || "",
          warehouse_type: "طلب شراء",
          item: state.items[0]?.id || "",
          unit: state.units[0]?.id || "",
          current_stock: 120,
          reorder_point: 50,
          safety_stock: 20,
          max_stock: 250,
          source_warehouse: "",
          notes: "مثال لمخزن يطلب بالشراء",
        },
        {
          warehouse: state.warehouseAccounts[1]?.id || state.warehouseAccounts[0]?.id || "",
          warehouse_type: "سحب من مخزن آخر",
          item: state.items[1]?.id || state.items[0]?.id || "",
          unit: state.units[0]?.id || "",
          current_stock: 10,
          reorder_point: 15,
          safety_stock: 5,
          max_stock: 40,
          source_warehouse: state.warehouseAccounts[0]?.id || "",
          notes: "مثال لمخزن فرعي يسحب من المخزن الرئيسي",
        },
      ],
      findExisting: (record, list) => {
        const wh = normalizeText(record.warehouse);
        const itm = normalizeText(record.item);
        return list.find(
          (r) => wh && itm && normalizeText(r.warehouse) === wh && normalizeText(r.item) === itm
        );
      },
      validateRecord: (record, list, editingId) => validateReorderLevelPayload(record, list, editingId),
      onCreateRow: (record) => reorderLevelsService.create(record),
      onUpdateRow: (id, record) => reorderLevelsService.update(id, record),
      onImportComplete: () => loadData(),
      missingEntities: {
        getSources: () => ({
          accounts: state.allAccounts,
          accountSets: state.accountSets,
          items: state.items,
          units: state.units,
          itemUnitsRelations: state.itemUnitsRelations,
        }),
        fields: [
          { key: "warehouse", label: "المخزن", entity: "account", onlyStockHolding: true },
          { key: "source_warehouse", label: "المخزن الممول", entity: "account", onlyStockHolding: true },
          { key: "item", label: "الصنف", entity: "item", unitFieldKey: "unit" },
          { key: "unit", label: "الوحدة", entity: "unit" },
        ],
        relationPairs: [
          { itemFieldKey: "item", unitFieldKey: "unit", label: "علاقة الصنف بالوحدة" },
        ],
        onEntitiesResolved: () => {
          state.warehouseAccounts = resolveWarehouseAccounts(state.allAccounts, state.accountSets);
          syncOptions();
        },
      },
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — حدود الطلب",
      missingEntities: {
        getSources: () => ({
          accounts: state.allAccounts,
          accountSets: state.accountSets,
          items: state.items,
          units: state.units,
          itemUnitsRelations: state.itemUnitsRelations,
        }),
        fields: [
          { key: "warehouse", label: "المخزن", entity: "account", onlyStockHolding: true },
          { key: "source_warehouse", label: "المخزن الممول", entity: "account", onlyStockHolding: true },
          { key: "item", label: "الصنف", entity: "item", unitFieldKey: "unit" },
          { key: "unit", label: "الوحدة", entity: "unit" },
        ],
        relationPairs: [
          { itemFieldKey: "item", unitFieldKey: "unit", label: "علاقة الصنف بالوحدة" },
        ],
        onEntitiesResolved: () => {
          state.warehouseAccounts = resolveWarehouseAccounts(state.allAccounts, state.accountSets);
          syncOptions();
        },
      },
      fields: [
        {
          key: "warehouse",
          label: "المخزن",
          type: "enum",
          required: true,
          options: warehouseSelectOptions,
          placeholder: "اختر المخزن...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "account",
            label: "إضافة مخزن",
            getContext: () => ({
              accounts: state.allAccounts,
              accountSets: state.accountSets,
              onlyStockHolding: true,
              sideLabel: "مخزن",
            }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              if (!state.allAccounts.some((a) => a.id === record.id)) state.allAccounts.push(record);
              state.warehouseAccounts = resolveWarehouseAccounts(state.allAccounts, state.accountSets);
              syncOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        {
          key: "warehouse_type",
          label: "نوع المخزن",
          type: "enum",
          required: true,
          options: WAREHOUSE_TYPES,
          defaultValue: "طلب شراء",
          placeholder: "اختر النوع...",
          carryOver: true,
        },
        {
          key: "source_warehouse",
          label: "المخزن الممول",
          type: "enum",
          required: false,
          options: warehouseSelectOptions,
          placeholder: "اختياري (عند النقل)...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "account",
            label: "إضافة مخزن ممول",
            getContext: () => ({
              accounts: state.allAccounts,
              accountSets: state.accountSets,
              onlyStockHolding: true,
              sideLabel: "المخزن الممول",
              onMasterDataChanged: handleMasterDataChanged,
            }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              if (!state.allAccounts.some((a) => a.id === record.id)) state.allAccounts.push(record);
              state.warehouseAccounts = resolveWarehouseAccounts(state.allAccounts, state.accountSets);
              syncOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        {
          key: "item",
          label: "الصنف",
          type: "enum",
          required: true,
          options: itemSelectOptions,
          placeholder: "اختر الصنف...",
          carryOver: false,
          inlineCreate: createInlineCreateConfig({
            entity: "item",
            label: "إنشاء صنف",
            getContext: () => ({
              mode: "compact",
              items: state.items,
              units: state.units,
              relations: state.itemUnitsRelations,
              onMasterDataChanged: handleMasterDataChanged,
            }),
            onCreated: ({ record, meta, select }) => {
              if (!record?.id) return;
              if (!state.items.some((i) => i.id === record.id)) state.items.push(record);
              if (Array.isArray(meta?.relations)) {
                for (const r of meta.relations) {
                  if (!state.itemUnitsRelations.some((x) => x.id === r.id)) state.itemUnitsRelations.push(r);
                }
              }
              syncOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        {
          key: "unit",
          label: "الوحدة",
          type: "enum",
          required: true,
          options: unitSelectOptions,
          placeholder: "اختر الوحدة...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "itemUnitRelation",
            label: "إضافة / تعيين وحدة للصنف",
            getContext: ({ rowData }) => ({
              itemId: rowData?.item || "",
              item: state.items.find((i) => i.id === rowData?.item) || null,
              units: state.units,
              relations: state.itemUnitsRelations,
              onMasterDataChanged: handleMasterDataChanged,
            }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              upsertInList(state.itemUnitsRelations, record);
              syncOptions();
              if (record.unit) select?.setValue(record.unit, { emit: true });
            },
          }),
        },
        {
          key: "reorder_point",
          label: "حد الطلب",
          type: "number",
          required: true,
          placeholder: "50",
        },
        {
          key: "safety_stock",
          label: "حد الأمان",
          type: "number",
          required: false,
          placeholder: "20",
        },
        {
          key: "notes",
          label: "الملاحظات",
          type: "text",
          maxLength: 500,
          placeholder: "ملاحظات اختيارية",
          carryOver: true,
        },
      ],
      validate: (record, allRows) => validateReorderLevelPayload(record, allRows, null),
      onCreateRow: (record) => reorderLevelsService.create(record),
      onComplete: () => loadData(),
    },
    primaryAction: {
      label: "إضافة حد طلب",
      icon: "plus",
      onClick: () => openReorderFormModal(null),
    },
    onRefresh: () => loadData(),
    emptyTitle: "لا توجد حدود طلب مسجلة حتى الآن. ابدأ بتحديد حد الطلب لأول صنف في المخزن.",
    emptyFilteredTitle: "لا توجد سجلات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول حد طلب",
    onCreateEmpty: () => openReorderFormModal(null),
    onRetry: () => loadData(),
  });

  const kpiSlot = el("div", { className: "page-kpi-slot" });
  const alertSlot = el("div");
  const tableSlot = el("div");
  let slotsMounted = false;

  function ensureSlots() {
    if (slotsMounted) return;
    tableSlot.replaceChildren(dataTable.element);
    container.replaceChildren(kpiSlot, alertSlot, tableSlot);
    slotsMounted = true;
  }

  function renderNegativeStockBanner() {
    const negativeRows = state.records.filter((r) => Number(r.current_stock) < 0);
    if (negativeRows.length === 0) {
      return null;
    }
    return el("section", { className: "stock-anomaly-card", role: "alert" }, [
      el("div", { className: "stock-anomaly-head" }, [
        el("div", { className: "stock-anomaly-title-wrap" }, [
          el("span", { className: "stock-anomaly-icon" }, [createIcon("alert", { size: 18 })]),
          el("div", {}, [
            el("div", { className: "stock-anomaly-title" }, [
              el("span", { text: "تنبيه خطأ مخزني: رصد أرصدة سالبة في حدود الطلب" }),
              el("span", { className: "badge badge-alert-critical inline-count-with-word" }, [
                el("span", { className: "ltr-num", text: formatNumber(negativeRows.length, 0) }),
                el("span", { text: "سجل" }),
              ]),
            ]),
            el("p", {
              className: "stock-anomaly-subtitle",
              text: "توجد أصناف برصيد سالب ناتج عن حركات منصرف تتجاوز الوارد المعتمد. راجع دفتر الحركات اليومية أو سجّل تسوية جردية.",
            }),
          ]),
        ]),
        el("div", { className: "stock-anomaly-actions" }, [
          el("button", {
            type: "button",
            className: "btn btn-action-danger btn-sm",
            text: "تصفية الحالات الحرجة والسالبة",
            onClick: () => {
              dataTable.setColumnFilter("alert_status", { operator: "in", values: ["critical"] });
            },
          }),
        ]),
      ]),
      el("div", { className: "stock-anomaly-chips" }, [
        ...negativeRows.slice(0, 6).map((r) =>
          el("span", { className: "stock-anomaly-chip" }, [
            el("span", { text: `${getItemName(r)} — ${getWarehouseName(r)}` }),
            el("span", { className: "stock-anomaly-chip-qty qty-with-unit" }, [
              el("span", { className: "ltr-num", text: formatNumber(r.current_stock, 2) }),
              el("span", { className: "qty-unit-name", text: getUnitName(r) }),
            ]),
          ])
        ),
        negativeRows.length > 6
          ? el("span", {
              className: "tx-workspace-hint",
              text: `+${formatNumber(negativeRows.length - 6, 0)} سجلات أخرى`,
            })
          : null,
      ]),
    ]);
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
      const banner = renderNegativeStockBanner();
      if (banner) alertSlot.replaceChildren(banner);
      else alertSlot.replaceChildren();
      dataTable.setData(state.records, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadData();
    },
    destroy() {
      dataTable.destroy();
    },
  };
}
