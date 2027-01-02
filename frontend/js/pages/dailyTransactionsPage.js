import { el, renderCurrency } from "../utils/dom.js";
import { applyFieldLabels } from "../utils/formLabels.js";
import { createIcon } from "../utils/icons.js";
import { formatCurrency, formatDateDmy, formatDateTime, formatNumber, normalizeText, parseDateToIso } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { accountsService } from "../services/accountsService.js";
import { accountsSetsService, isStockHoldingAccountSet } from "../services/accountsSetsService.js";
import { itemsService } from "../services/itemsService.js";
import { itemsSetsService } from "../services/itemsSetsService.js";
import { itemFamiliesService } from "../services/itemFamiliesService.js";
import { unitsService } from "../services/unitsService.js";
import { uomGroupsService } from "../services/uomGroupsService.js";
import { itemUnitsRelationsService } from "../services/itemUnitsRelationsService.js";
import { operationTypesService } from "../services/operationTypesService.js";
import { reorderLevelsService } from "../services/reorderLevelsService.js";
import {
  PRICE_LIST_OPTIONS,
  TRANSACTION_STATUSES,
  computeDailyTransactionKpis,
  computeDatedStockWarning,
  computeTransactionTotals,
  computeWarehouseStockBalances,
  dailyTransactionsService,
  filterAccountsForTransaction,
  findItemUnitRelation,
  findMatchingTransactionRecord,
  findMatchingTransactionRecords,
  findOperationTypeRecord,
  findReorderSourceWarehouse,
  generateNextTransactionNumber,
  getAllowedAccountSetIdsForTransaction,
  getAvailablePriceOptionsForRelation,
  getDailyTransactionsBulkDeleteGuard,
  getDailyTransactionsBulkEditGuard,
  getItemLinkedUnitRelations,
  getRecentTransactionGroups,
  getTodayIsoDate,
  getTransactionTypeOptions,
  isUnchangedLockedTransactionRecord,
  parseTransactionNumberValue,
  resolvePriceFromRelation,
  resolveSmartAccountDefaults,
  saveMruAccountsForType,
  suggestDefaultPriceList,
  syncQuickEntryTransactionRow,
  toIsoDateString,
  validateDailyTransactionPayload,
  validateDailyTransactionsBulkEdit,
} from "../services/dailyTransactionsService.js";
import { createDateInput } from "../components/dateInput.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { createInlineCreateConfig, onEntityCreated, openInlineCreate } from "../services/inlineCreateRegistry.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { PENDING_TX_FILTER_KEY, PENDING_VOUCHER_ACTION_KEY } from "../services/vouchersService.js";

/**
 * شاشة إدارة الحركات اليومية (Daily Transactions Ledger & Stock Balances Screen).
 */
export function createDailyTransactionsPage(container, { navigate = null } = {}) {
  const state = {
    activeTab: "ledger", // "ledger" | "balances"
    records: [],
    stockBalances: [],
    accounts: [],
    accountSets: [],
    items: [],
    itemSets: [],
    itemFamilies: [],
    units: [],
    uomGroups: [],
    itemUnitsRelations: [],
    reorderLevels: [],
    operationTypes: [],
    loading: true,
    error: null,
  };

  const accountFilterOptions = [];
  const accountSelectOptions = [];
  const operationTypeFilterOptions = [];
  const operationTypeSelectOptions = [];
  const itemFilterOptions = [];
  const itemSelectOptions = [];
  const unitFilterOptions = [];
  const warehouseFilterOptions = [];

  function pageUpsertById(list, rec) {
    if (!rec?.id || !Array.isArray(list)) return;
    const idx = list.findIndex((x) => x.id === rec.id);
    if (idx >= 0) list[idx] = rec;
    else list.push(rec);
  }

  function pageHandleMasterDataChanged(evt) {
    const type = evt?.type || evt?.entity;
    const rec = evt?.record;
    if (rec?.id) {
      if (type === "unit") pageUpsertById(state.units, rec);
      if (type === "itemSet") pageUpsertById(state.itemSets, rec);
      if (type === "itemFamily") pageUpsertById(state.itemFamilies, rec);
      if (type === "uomGroup") pageUpsertById(state.uomGroups, rec);
      if (type === "item") pageUpsertById(state.items, rec);
      if (type === "itemUnitRelation") pageUpsertById(state.itemUnitsRelations, rec);
      if (type === "accountSet") pageUpsertById(state.accountSets, rec);
      if (type === "account") pageUpsertById(state.accounts, rec);
      if (type === "operationType") pageUpsertById(state.operationTypes, rec);
    }
    const rels = Array.isArray(evt?.relations)
      ? evt.relations
      : Array.isArray(evt?.meta?.relations)
        ? evt.meta.relations
        : null;
    if (type === "item" && rec?.id && rels) {
      state.itemUnitsRelations = state.itemUnitsRelations.filter((rel) => rel.item !== rec.id);
    }
    if (Array.isArray(evt?.meta?.deletedRelationIds) && evt.meta.deletedRelationIds.length > 0) {
      const delSet = new Set(evt.meta.deletedRelationIds);
      state.itemUnitsRelations = state.itemUnitsRelations.filter((r) => !delSet.has(r.id));
    }
    for (const rel of rels || []) pageUpsertById(state.itemUnitsRelations, rel);
    syncOptions();
  }

  const unsubEntityCreated = onEntityCreated((evt) => {
    if (!container.isConnected) {
      unsubEntityCreated();
      return;
    }
    pageHandleMasterDataChanged(evt);
  });

  function getAccountName(accountId, expanded = null) {
    if (!accountId) return "—";
    if (expanded?.name) return expanded.name;
    const found = state.accounts.find((a) => a.id === accountId);
    return found ? found.name : "—";
  }

  function getAccountOptionLabel(acc) {
    const setName = acc.expand?.account_set?.name;
    const base = setName ? `${acc.name} (${setName})` : acc.name;
    return acc.is_active === false ? `${base} - معطل` : base;
  }

  function getItemName(rec) {
    if (!rec) return "—";
    if (rec.expand?.item?.name) return rec.expand.item.name;
    const found = state.items.find((i) => i.id === rec.item);
    return found ? found.name : "—";
  }

  function getUnitNameById(unitId, expanded = null) {
    if (!unitId) return "—";
    if (expanded?.name) return expanded.name;
    const found = state.units.find((u) => u.id === unitId);
    return found ? found.name : "—";
  }

  function getUnitName(rec) {
    if (!rec) return "—";
    return getUnitNameById(rec.unit, rec.expand?.unit);
  }

  function getBaseUnitNameForItem(itemId) {
    if (!itemId) return "";
    const baseRel = state.itemUnitsRelations.find(
      (r) => normalizeText(r.item) === normalizeText(itemId) && Boolean(r.is_base) && normalizeText(r.unit)
    );
    if (!baseRel) return "";
    return getUnitNameById(baseRel.unit, baseRel.expand?.unit);
  }

  function getTransactionTypeMeta(typeValue) {
    const dynOp = findOperationTypeRecord(state.operationTypes, typeValue);
    if (dynOp) {
      return {
        value: dynOp.name,
        label: dynOp.name,
        tone: dynOp.tone || "adjustment",
      };
    }
    return {
      value: typeValue,
      label: typeValue || "—",
      tone: "adjustment",
    };
  }

  function getStatusMeta(statusValue) {
    return (
      TRANSACTION_STATUSES.find((s) => s.value === statusValue) || {
        value: statusValue || "معتمد",
        label: statusValue || "معتمد",
        tone: "approved",
      }
    );
  }

  function getInvoiceLineCounts() {
    const counts = new Map();
    for (const r of state.records) {
      const num = normalizeText(r.transaction_number);
      if (!num) continue;
      counts.set(num, (counts.get(num) || 0) + 1);
    }
    return counts;
  }

  function hasActiveReversal(recordId) {
    return state.records.some(
      (r) => r.reversed_transaction === recordId && r.status !== "ملغى"
    );
  }

  function syncOptions() {
    accountFilterOptions.length = 0;
    accountSelectOptions.length = 0;
    itemFilterOptions.length = 0;
    itemSelectOptions.length = 0;
    unitFilterOptions.length = 0;
    warehouseFilterOptions.length = 0;

    for (const acc of state.accounts) {
      accountFilterOptions.push({ value: acc.id, label: acc.name });
      if (acc.is_active !== false) {
        accountSelectOptions.push({ value: acc.id, label: acc.name });
      }
      const accSet =
        state.accountSets.find((s) => s.id === acc.account_set) || acc.expand?.account_set || null;
      if (isStockHoldingAccountSet(accSet)) {
        warehouseFilterOptions.push({ value: acc.id, label: acc.name });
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
    }

    operationTypeSelectOptions.length = 0;
    for (const opt of getTransactionTypeOptions(state.operationTypes)) {
      operationTypeSelectOptions.push(opt);
    }

    operationTypeFilterOptions.length = 0;
    const seenFilterTypes = new Set();
    for (const opt of getTransactionTypeOptions(state.operationTypes)) {
      seenFilterTypes.add(opt.value);
      operationTypeFilterOptions.push(opt);
    }
    for (const rec of state.records) {
      const recType = normalizeText(rec.transaction_type);
      if (recType && !seenFilterTypes.has(recType)) {
        seenFilterTypes.add(recType);
        operationTypeFilterOptions.push({ value: recType, label: recType, tone: "adjustment" });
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
      const [records, accounts, accountSets, items, units, relations, reorderLevels, operationTypes, itemSets, itemFamilies, uomGroups] =
        await Promise.all([
          dailyTransactionsService.list(),
          accountsService.list(),
          accountsSetsService.list(),
          itemsService.list(),
          unitsService.list(),
          itemUnitsRelationsService.list(),
          reorderLevelsService.list(),
          operationTypesService.list(),
          itemsSetsService.list(),
          itemFamiliesService.list(),
          uomGroupsService.list(),
        ]);
      state.records = records;
      state.accounts = accounts;
      state.accountSets = accountSets;
      state.items = items;
      state.units = units;
      state.itemUnitsRelations = relations;
      state.reorderLevels = reorderLevels;
      state.operationTypes = operationTypes;
      state.itemSets = itemSets;
      state.itemFamilies = itemFamilies;
      state.uomGroups = uomGroups;
      state.stockBalances = computeWarehouseStockBalances({
        records,
        accounts,
        accountSets,
        items,
        units,
        relations,
        reorderLevels,
      });
      syncOptions();
    } catch (err) {
      state.error = err.message || "تعذر تحميل بيانات الحركات اليومية.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  function renderTransactionTypeBadge(typeValue) {
    const meta = getTransactionTypeMeta(typeValue);
    return el("span", {
      className: `tx-type-pill tx-type-pill--${meta.tone}`,
      text: meta.label,
    });
  }

  function renderStatusBadge(statusValue) {
    const meta = getStatusMeta(statusValue);
    return el("span", {
      className: `tx-status-pill tx-status-pill--${meta.tone}`,
      text: meta.label,
    });
  }

  // Columns ordered with `transaction_type` second-to-last and `transaction_number` at the very end
  const transactionColumns = [
    {
      key: "transaction_date",
      label: "التاريخ",
      type: "date",
      required: true,
      primary: true,
      aliases: ["التاريخ", "تاريخ الحركة", "transaction_date", "date"],
      accessor: (rec) => formatDateDmy(rec.transaction_date),
      filterValue: (rec) => toIsoDateString(rec.transaction_date),
      sortValue: (rec) => toIsoDateString(rec.transaction_date),
      exportValue: (rec) => formatDateDmy(rec.transaction_date),
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) =>
        el("span", {
          className: "ltr-num",
          text: formatDateDmy(rec.transaction_date) || "—",
        }),
    },
    {
      key: "from_account",
      label: "من حساب",
      type: "enum",
      required: true,
      aliases: ["من حساب", "المصدر", "حساب المصدر", "from_account", "from"],
      accessor: (rec) => getAccountName(rec.from_account, rec.expand?.from_account),
      filterValue: (rec) => rec.from_account,
      sortValue: (rec) => getAccountName(rec.from_account, rec.expand?.from_account),
      exportValue: (rec) => getAccountName(rec.from_account, rec.expand?.from_account),
      filterOptions: accountFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) =>
        el("span", { text: getAccountName(rec.from_account, rec.expand?.from_account) }),
    },
    {
      key: "to_account",
      label: "إلى حساب",
      type: "enum",
      required: true,
      aliases: ["إلى حساب", "الي حساب", "الوجهة", "حساب الوجهة", "to_account", "to"],
      accessor: (rec) => getAccountName(rec.to_account, rec.expand?.to_account),
      filterValue: (rec) => rec.to_account,
      sortValue: (rec) => getAccountName(rec.to_account, rec.expand?.to_account),
      exportValue: (rec) => getAccountName(rec.to_account, rec.expand?.to_account),
      filterOptions: accountFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) =>
        el("span", { text: getAccountName(rec.to_account, rec.expand?.to_account) }),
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
      key: "quantity",
      label: "الكمية",
      type: "number",
      required: true,
      aliases: ["الكمية", "quantity", "qty"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) =>
        el("span", {
          className: "ltr-num item-weight-cell",
          text: formatNumber(rec.quantity ?? 0, 4),
        }),
    },
    {
      key: "conversion_factor",
      label: "معامل التحويل",
      type: "number",
      required: false,
      hideInQuickEntry: true,
      hideByDefault: true,
      help: "معامل التحويل يُحسب آلياً من ربط الصنف بالوحدة، ويُستخدم لتحويل الكمية إلى الوحدة الأساسية.",
      aliases: ["معامل التحويل", "التحويل", "conversion_factor", "factor"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) =>
        el("span", {
          className: "ltr-num",
          text: formatNumber(rec.conversion_factor ?? 1, 6),
        }),
    },
    {
      key: "total_quantity",
      label: "إجمالي الكمية",
      type: "number",
      required: false,
      hideInQuickEntry: true,
      aliases: ["إجمالي الكمية", "الكمية الأساسية", "total_quantity", "total_qty"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) =>
        el("span", {
          className: "ltr-num item-weight-cell",
          text: formatNumber(rec.total_quantity ?? 0, 4),
        }),
    },
    {
      key: "price_list",
      label: "قائمة الأسعار",
      type: "enum",
      required: true,
      hideByDefault: true,
      aliases: ["قائمة الأسعار", "نوع السعر", "price_list"],
      filterOptions: PRICE_LIST_OPTIONS,
      quickFilter: true,
      quickFilterAllLabel: "كل قوائم الأسعار",
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) =>
        el("span", {
          className: `badge ${rec.price_list === "يدوي" ? "badge-neutral" : "badge-success"}`,
          text: rec.price_list || "—",
        }),
    },
    {
      key: "unit_price",
      label: "سعر الوحدة",
      type: "number",
      required: false,
      aliases: ["سعر الوحدة", "السعر", "unit_price", "price"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) =>
        el("span", {
          className: "ltr-num",
          text: formatNumber(rec.unit_price ?? 0, 2),
        }),
    },
    {
      key: "total_price",
      label: "إجمالي السعر",
      type: "number",
      required: false,
      hideInQuickEntry: true,
      aliases: ["إجمالي السعر", "الإجمالي", "القيمة", "total_price", "total"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rec) =>
        el("span", {
          className: "ltr-num tx-total-value",
          text: formatNumber(rec.total_price ?? 0, 2),
        }),
    },
    {
      key: "status",
      label: "الحالة",
      type: "enum",
      required: true,
      defaultValue: "معتمد",
      filterOptions: TRANSACTION_STATUSES,
      quickFilter: true,
      quickFilterAllLabel: "كل الحالات",
      aliases: ["الحالة", "حالة الاعتماد", "status"],
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) => renderStatusBadge(rec.status),
    },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      required: false,
      hideInTable: true,
      hideByDefault: true,
      aliases: ["ملاحظات", "الملاحظات", "الوصف", "notes", "note"],
      sortable: true,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
    },
    {
      key: "cancel_reason",
      label: "سبب الإلغاء",
      type: "text",
      required: false,
      hideInTable: true,
      hideInCard: true,
      hideInQuickEntry: true,
      hideByDefault: true,
      aliases: ["سبب الإلغاء", "cancel_reason"],
      sortable: false,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
    },
    {
      // Stable record identity for Excel round-trips: exported so update
      // mode matches the intended row even when mutable fields were edited
      key: "id",
      label: "المعرّف",
      type: "text",
      required: false,
      hideInTable: true,
      hideInCard: true,
      hideInQuickEntry: true,
      hideByDefault: true,
      detailVisible: false,
      aliases: ["المعرّف", "معرف السجل", "id", "record_id"],
      sortable: false,
      filterable: false,
      searchable: false,
    },
    // Second-to-last column (hidden by default): نوع العملية
    {
      key: "transaction_type",
      label: "نوع العملية",
      type: "enum",
      valueType: "name",
      required: true,
      hideByDefault: true,
      aliases: ["نوع العملية", "العملية", "الحركة", "transaction_type", "type"],
      filterOptions: operationTypeFilterOptions,
      quickFilter: true,
      quickFilterAllLabel: "كل أنواع العمليات",
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) => renderTransactionTypeBadge(rec.transaction_type),
    },
    // Last column (visible by default): رقم العملية
    {
      key: "transaction_number",
      label: "رقم العملية",
      type: "text",
      required: false,
      aliases: ["رقم العملية", "رقم الفاتورة", "رقم المستند", "transaction_number", "invoice_no"],
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rec) => {
        const counts = getInvoiceLineCounts();
        const lineCount = counts.get(normalizeText(rec.transaction_number)) || 1;
        return el("div", { className: "table-primary-cell" }, [
          el("strong", { className: "ltr-num", text: rec.transaction_number || "—" }),
          lineCount > 1
            ? el("span", {
                className: "tx-invoice-badge",
                text: `${formatNumber(lineCount, 0)} بنود`,
                title: "عملية مجمعة ضمن فاتورة واحدة",
              })
            : null,
          rec.reversed_transaction
            ? el("span", { className: "tx-invoice-badge", text: "عكسية" })
            : null,
        ]);
      },
    },
  ];

  const excelColumns = transactionColumns.filter((c) => c.exportable !== false);

  function openTransactionFormModal(
    existingRecord = null,
    { duplicateFrom = null, sameInvoiceFrom = null, adjustmentPreset = null, quickPresetType = null } = {}
  ) {
    if (existingRecord && existingRecord.status !== "مسودة") {
      showToast(
        "لا يمكن تعديل الحركة المعتمدة أو الملغاة مباشرة؛ لتصحيح حركة معتمدة أنشئ حركة عكسية.",
        "warning"
      );
      return;
    }

    // A cancelled invoice is closed: adding a (possibly approved) line
    // under its number would resurrect a discarded document.
    if (sameInvoiceFrom && normalizeText(sameInvoiceFrom.status) === "ملغى") {
      showToast(
        "لا يمكن إضافة بند جديد إلى فاتورة ملغاة؛ أنشئ حركة جديدة مستقلة أو انسخ البند كمسودة جديدة.",
        "warning"
      );
      return;
    }

    const isEdit = Boolean(existingRecord);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const isSameInvoice = Boolean(!isEdit && !isDuplicate && sameInvoiceFrom);
    const isQuickPreset = Boolean(!isEdit && !isDuplicate && !isSameInvoice && quickPresetType);

    let initialData = null;
    if (isEdit) {
      initialData = existingRecord;
    } else if (isDuplicate) {
      const dup = buildDuplicateDraft(duplicateFrom, transactionColumns);
      const dupDate = toIsoDateString(duplicateFrom.transaction_date) || getTodayIsoDate();
      initialData = {
        ...dup.draft,
        status: "مسودة",
        transaction_date: dupDate,
        transaction_number: generateNextTransactionNumber(state.records, dupDate),
      };
    } else if (isSameInvoice) {
      initialData = {
        transaction_date: toIsoDateString(sameInvoiceFrom.transaction_date) || getTodayIsoDate(),
        transaction_number: sameInvoiceFrom.transaction_number,
        transaction_type: sameInvoiceFrom.transaction_type,
        from_account: sameInvoiceFrom.from_account,
        to_account: sameInvoiceFrom.to_account,
        status: sameInvoiceFrom.status === "مسودة" ? "مسودة" : "معتمد",
        item: "",
        unit: "",
        quantity: "",
        price_list: "",
        unit_price: "",
        notes: "",
      };
    } else if (adjustmentPreset) {
      const adjAccount = state.accounts.find(
        (a) => a.is_active !== false && normalizeText(a.expand?.account_set?.name) === "تسوية"
      );
      initialData = {
        transaction_date: getTodayIsoDate(),
        transaction_type: "تسوية جردية",
        from_account: adjAccount?.id || "",
        to_account: adjustmentPreset.warehouse || "",
        item: adjustmentPreset.item || "",
        quantity: adjustmentPreset.deficitQty > 0 ? String(adjustmentPreset.deficitQty) : "",
        status: "معتمد",
        notes: adjustmentPreset.notes || "تسوية عجز رصيد مخزني",
      };
    } else if (isQuickPreset) {
      const opTypeRec = findOperationTypeRecord(state.operationTypes, quickPresetType);
      const smartInit = resolveSmartAccountDefaults({
        transactionType: quickPresetType,
        accounts: state.accounts,
        accountSets: state.accountSets,
        operationTypes: state.operationTypes,
        reorderLevels: state.reorderLevels,
      });
      initialData = {
        transaction_date: getTodayIsoDate(),
        transaction_type: quickPresetType,
        from_account: smartInit.from_account || "",
        to_account: smartInit.to_account || "",
        status: "معتمد",
        price_list: opTypeRec?.default_price_list || "",
      };
    }

    let submitting = false;
    let saveFollowUpMode = "close"; // "close" | "new" | "same_invoice"
    let priceTouchedManually = Boolean(!isQuickPreset && initialData?.price_list);

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const mergeMasterById = (list, rec) => {
      if (!rec?.id) return;
      const idx = list.findIndex((x) => x.id === rec.id);
      if (idx >= 0) list[idx] = rec;
      else list.push(rec);
    };

    const handleMasterDataChanged = (evt) => {
      pageHandleMasterDataChanged(evt);
      syncOptions();
    };

    const mergeItemBundle = (record, meta) => {
      if (record?.id) mergeMasterById(state.items, record);
      if (Array.isArray(meta?.relations)) {
        if (record?.id) {
          state.itemUnitsRelations = state.itemUnitsRelations.filter((r) => r.item !== record.id);
        }
        for (const r of meta.relations) mergeMasterById(state.itemUnitsRelations, r);
      }
      if (Array.isArray(meta?.deletedRelationIds)) {
        const delSet = new Set(meta.deletedRelationIds);
        state.itemUnitsRelations = state.itemUnitsRelations.filter((r) => !delSet.has(r.id));
      }
      syncOptions();
    };

    const smartFillHintBanner = el("div", {
      className: "bulk-info-banner",
      hidden: true,
    });
    const modeInfoBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ الحركة رقم ${duplicateFrom.transaction_number} كمسودة جديدة برقم عملية جديد.`,
        })
      : isSameInvoice
        ? el("div", {
            className: "bulk-info-banner",
            text: `إضافة صنف جديد ضمن العملية / الفاتورة رقم ${sameInvoiceFrom.transaction_number}.`,
          })
        : adjustmentPreset
          ? el("div", {
              className: "bulk-info-banner",
              text: `تسوية جردية لتصحيح الرصيد السالب في "${adjustmentPreset.warehouseName}" للصنف "${adjustmentPreset.itemName}".`,
            })
          : null;

    // 1. Date control (DD/MM/YYYY with calendar button)
    const defaultDate = toIsoDateString(initialData?.transaction_date) || getTodayIsoDate();
    const dateControl = createDateInput({
      value: defaultDate,
      required: true,
      ariaLabel: "التاريخ",
      onChange: (iso) => {
        if (!isEdit && txModeSelect.getValue() === "__auto__" && iso) {
          transactionNumberInput.value = generateNextTransactionNumber(state.records, iso);
          syncInvoiceLinkBar();
        }
        recalculateTotalsUI();
      },
      onInput: (val) => {
        if (parseDateToIso(val)) {
          recalculateTotalsUI();
        }
      },
    });

    // 2. Transaction number (auto-generated or pick from previous operations for shared invoice)
    const recentGroups = getRecentTransactionGroups(state.records);
    const initialTxNumber =
      normalizeText(initialData?.transaction_number) ||
      generateNextTransactionNumber(state.records, defaultDate);
    const matchedGroupInitial = recentGroups.find(
      (g) => g.transaction_number === initialTxNumber
    );

    const txPickerOptions = [
      {
        value: "__auto__",
        label: "توليد رقم عملية جديد آلياً",
        subLabel: "أحدث رقم متسلسل لليوم المحدد",
      },
      ...recentGroups.map((g) => ({
        value: g.transaction_number,
        label: g.transaction_number,
        subLabel: `${g.transaction_type || "بدون نوع"} • ${formatNumber(g.count, 0)} بنود • ${formatDateDmy(g.transaction_date)}`,
      })),
    ];

    if (
      (isSameInvoice || isEdit) &&
      initialTxNumber &&
      !txPickerOptions.some((o) => o.value === initialTxNumber)
    ) {
      txPickerOptions.push({
        value: initialTxNumber,
        label: initialTxNumber,
        subLabel: isEdit ? "رقم العملية الحالية" : "الفاتورة الحالية",
      });
    }

    const txModeSelect = createSearchableSelect({
      options: txPickerOptions,
      value: !isSameInvoice && !matchedGroupInitial ? "__auto__" : initialTxNumber,
      placeholder: "اختر رقم عملية سابقة أو ولّد رقماً جديداً",
      searchPlaceholder: "ابحث برقم العملية أو النوع أو التاريخ...",
      ariaLabel: "رقم العملية (الفاتورة)",
      required: true,
      className: "tx-number-picker",
      minPopoverWidth: 380,
      onChange: (val) => {
        if (val === "__auto__") {
          transactionNumberInput.value = generateNextTransactionNumber(
            state.records,
            dateControl.getIsoValue()
          );
        } else {
          transactionNumberInput.value = val;
        }
        syncInvoiceLinkBar();
        recalculateTotalsUI();
      },
    });

    const transactionNumberInput = el("input", {
      className: "input ltr-num",
      type: "text",
      maxLength: 60,
      placeholder: "OP-YYYYMMDD-001",
      value: initialTxNumber,
      required: true,
    });

    const invoiceLinkText = el("span");
    const applyInvoiceHeaderBtn = el("button", {
      type: "button",
      className: "btn btn-secondary btn-sm",
      text: "نسخ بيانات الفاتورة (التاريخ والنوع والحسابات)",
    });
    const invoiceLinkBar = el("div", { className: "tx-invoice-link-bar", hidden: true }, [
      invoiceLinkText,
      applyInvoiceHeaderBtn,
    ]);

    function syncInvoiceLinkBar() {
      const currentNum = normalizeText(transactionNumberInput.value);
      const group = recentGroups.find((g) => g.transaction_number === currentNum);
      if (group && !isEdit) {
        invoiceLinkText.textContent = `مرتبط بالفاتورة ${group.transaction_number} (${formatNumber(group.count, 0)} بنود مسجلة — ${group.transaction_type})`;
        invoiceLinkBar.hidden = false;
      } else {
        invoiceLinkBar.hidden = true;
      }
    }

    // 3. Transaction type & Status
    const modalTypeOptions = getTransactionTypeOptions(
      state.operationTypes,
      initialData?.transaction_type || ""
    );
    const defaultTypeVal = initialData?.transaction_type || modalTypeOptions[0]?.value || "شراء";
    const transactionTypeSelect = el("select", { className: "select", required: true, hidden: true }, [
      el("option", { value: "", text: "اختر نوع العملية..." }),
      ...modalTypeOptions.map((t) =>
        el("option", {
          value: t.value,
          text: t.label,
          selected: t.value === defaultTypeVal,
        })
      ),
    ]);

    const buildOpTypeComboOptions = () =>
      [...transactionTypeSelect.options]
        .filter((o) => o.value !== "")
        .map((o) => ({ value: o.value, label: o.text }));

    const opTypeCombo = createSearchableSelect({
      options: buildOpTypeComboOptions(),
      value: defaultTypeVal,
      placeholder: "اختر نوع العملية...",
      searchPlaceholder: "ابحث عن نوع العملية...",
      required: true,
      ariaLabel: "نوع العملية",
      inlineCreate: createInlineCreateConfig({
        entity: "operationType",
        label: "إضافة نوع عملية جديد",
        getContext: () => ({
          operationTypes: state.operationTypes,
          accountSets: state.accountSets,
          accounts: state.accounts,
          onMasterDataChanged: handleMasterDataChanged,
        }),
        onCreated: ({ record, select }) => {
          if (!record?.id) return;
          mergeMasterById(state.operationTypes, record);
          syncOptions();
          const nextName = normalizeText(record.name);
          if (nextName && ![...transactionTypeSelect.options].some((o) => o.value === nextName)) {
            transactionTypeSelect.appendChild(
              el("option", { value: nextName, text: nextName })
            );
          }
          select?.setOptions(buildOpTypeComboOptions(), { value: nextName || "" });
          if (nextName) {
            transactionTypeSelect.value = nextName;
            transactionTypeSelect.dispatchEvent(new Event("change", { bubbles: true }));
          }
          syncAllSegPills();
        },
      }),
      onChange: (nextVal) => {
        if (transactionTypeSelect.value !== nextVal) {
          transactionTypeSelect.value = nextVal;
          transactionTypeSelect.dispatchEvent(new Event("change", { bubbles: true }));
        }
      },
    });

    const statusChoices = TRANSACTION_STATUSES.filter((s) => s.value !== "ملغى");
    const statusSelect = el("select", { className: "select", required: true }, [
      ...statusChoices.map((s) =>
        el("option", {
          value: s.value,
          text: s.value === "معتمد" ? "معتمد (يؤثر فوراً في الأرصدة)" : "مسودة (للمراجعة قبل الاعتماد)",
          selected: s.value === (initialData?.status || "معتمد"),
        })
      ),
    ]);

    // 4. From account & To account (searchable combobox + dynamic filtering + smart auto-fill)
    let currentValidFrom = [];
    let currentValidTo = [];

    function maybeApplyTransferReorderSuggestion() {
      if (isEdit) return;
      const txType = transactionTypeSelect.value;
      const opRec = findOperationTypeRecord(state.operationTypes, txType);
      const isTransferOp = normalizeText(txType) === "نقل مخزني" || opRec?.tone === "transfer";
      if (!isTransferOp) return;

      const destId = toAccountCombo.getValue();
      const itemId = itemCombo?.getValue?.() || "";
      const suggested = findReorderSourceWarehouse({
        reorderLevels: state.reorderLevels,
        toAccount: destId,
        item: itemId,
      });

      if (suggested && currentValidFrom.some((a) => a.id === suggested) && suggested !== destId) {
        if (fromAccountCombo.getValue() !== suggested) {
          fromAccountCombo.setValue(suggested);
          const accName = getAccountName(suggested);
          smartFillHintBanner.textContent = `تعبئة تلقائية: تم تحديد "${accName}" كمصدر افتراضي حسب قاعدة السحب في جدول حد الطلب.`;
          smartFillHintBanner.hidden = false;
        }
      }
    }

    const makeAccountInlineCreate = (side, getCombo) =>
      createInlineCreateConfig({
        entity: "account",
        label: side === "from" ? "إضافة حساب مصدر" : "إضافة حساب وجهة",
        getContext: () => ({
          accounts: state.accounts,
          accountSets: state.accountSets,
          allowedSetIds: getAllowedAccountSetIdsForTransaction(transactionTypeSelect.value, side, {
            operationTypes: state.operationTypes,
          }),
          sideLabel: side === "from" ? "من حساب" : "إلى حساب",
          onMasterDataChanged: handleMasterDataChanged,
        }),
        onCreated: ({ record, select }) => {
          if (!record?.id) return;
          mergeMasterById(state.accounts, record);
          syncOptions();
          const curFrom = fromAccountCombo.getValue();
          const curTo = toAccountCombo.getValue();
          populateAccountSelects(transactionTypeSelect.value, {
            preferredFrom: side === "from" ? record.id : curFrom,
            preferredTo: side === "to" ? record.id : curTo,
            applySmartDefaults: false,
          });
          const targetCombo = select || getCombo();
          if (targetCombo.getValue() === record.id) {
            targetCombo.setValue(record.id, { emit: true });
          } else {
            showToast(`تمت إضافة "${record.name}" لكنه غير مسموح لهذا الطرف حسب قواعد العملية.`, "warning", 3200);
          }
          recalculateTotalsUI();
        },
      });

    const fromAccountCombo = createSearchableSelect({
      placeholder: "اختر حساب المصدر (من حساب)...",
      searchPlaceholder: "ابحث عن الحساب أو الفئة...",
      required: true,
      ariaLabel: "من حساب (المصدر)",
      inlineCreate: makeAccountInlineCreate("from", () => fromAccountCombo),
      onChange: () => {
        if (typeof updateLiveSummaryUI === "function") recalculateTotalsUI();
      },
    });

    const toAccountCombo = createSearchableSelect({
      placeholder: "اختر حساب الوجهة (إلى حساب)...",
      searchPlaceholder: "ابحث عن الحساب أو الفئة...",
      required: true,
      ariaLabel: "إلى حساب (الوجهة)",
      inlineCreate: makeAccountInlineCreate("to", () => toAccountCombo),
      onChange: () => {
        maybeApplyTransferReorderSuggestion();
        if (typeof updateLiveSummaryUI === "function") recalculateTotalsUI();
      },
    });

    function toAccountComboOptions(list) {
      return list.map((acc) => ({
        value: acc.id,
        label: acc.name,
        subLabel: acc.expand?.account_set?.name || (acc.is_active === false ? "معطل" : ""),
      }));
    }

    function populateAccountSelects(
      txType,
      { preferredFrom = "", preferredTo = "", applySmartDefaults = false, resetExisting = false } = {}
    ) {
      const curFrom = preferredFrom || (resetExisting ? "" : fromAccountCombo.getValue());
      const curTo = preferredTo || (resetExisting ? "" : toAccountCombo.getValue());

      if (!txType) {
        currentValidFrom = [];
        currentValidTo = [];
        fromAccountCombo.setOptions([], { value: "", placeholder: "اختر نوع العملية أولاً..." });
        toAccountCombo.setOptions([], { value: "", placeholder: "اختر نوع العملية أولاً..." });
        fromAccountCombo.setDisabled(true);
        toAccountCombo.setDisabled(true);
        smartFillHintBanner.hidden = true;
        return;
      }

      const validFrom = filterAccountsForTransaction(state.accounts, state.accountSets, txType, "from", {
        includeAccountId: initialData?.from_account || "",
        operationTypes: state.operationTypes,
      });
      const validTo = filterAccountsForTransaction(state.accounts, state.accountSets, txType, "to", {
        includeAccountId: initialData?.to_account || "",
        operationTypes: state.operationTypes,
      });
      currentValidFrom = validFrom;
      currentValidTo = validTo;

      fromAccountCombo.setOptions(toAccountComboOptions(validFrom), {
        placeholder: validFrom.length > 0 ? "اختر حساب المصدر (من حساب)..." : "لا توجد حسابات مصدر متاحة",
      });
      toAccountCombo.setOptions(toAccountComboOptions(validTo), {
        placeholder: validTo.length > 0 ? "اختر حساب الوجهة (إلى حساب)..." : "لا توجد حسابات وجهة متاحة",
      });
      fromAccountCombo.setDisabled(false);
      toAccountCombo.setDisabled(false);

      let nextFrom = curFrom && validFrom.some((a) => a.id === curFrom) ? curFrom : "";
      let nextTo = curTo && validTo.some((a) => a.id === curTo) ? curTo : "";
      let hintText = "";

      if (applySmartDefaults && !isEdit) {
        const smart = resolveSmartAccountDefaults({
          transactionType: txType,
          accounts: state.accounts,
          accountSets: state.accountSets,
          operationTypes: state.operationTypes,
          reorderLevels: state.reorderLevels,
          toAccount: nextTo,
          item: initialData?.item || "",
          includeFromId: initialData?.from_account || "",
          includeToId: initialData?.to_account || "",
        });
        if (!nextTo && smart.to_account) nextTo = smart.to_account;
        if (!nextFrom && smart.from_account && smart.from_account !== nextTo) {
          nextFrom = smart.from_account;
        }

        const notes = [];
        if (smart.fromSource === "reorder_rule" && nextFrom) {
          notes.push(`المصدر (${getAccountName(nextFrom)}) من قاعدة حد الطلب`);
        } else if (smart.fromSource === "single_option" && nextFrom) {
          notes.push(`المصدر (${getAccountName(nextFrom)}) لعدم وجود بديل آخر`);
        } else if (smart.fromSource === "op_default" && nextFrom) {
          notes.push(`المصدر الافتراضي (${getAccountName(nextFrom)})`);
        } else if (smart.fromSource === "mru" && nextFrom) {
          notes.push(`آخر مصدر مستخدم (${getAccountName(nextFrom)})`);
        }
        if (smart.toSource === "single_option" && nextTo) {
          notes.push(`الوجهة (${getAccountName(nextTo)}) تلقائياً`);
        } else if (smart.toSource === "op_default" && nextTo) {
          notes.push(`الوجهة الافتراضية (${getAccountName(nextTo)})`);
        } else if (smart.toSource === "mru" && nextTo) {
          notes.push(`آخر وجهة مستخدمة (${getAccountName(nextTo)})`);
        }
        if (notes.length > 0) {
          hintText = `تعبئة تلقائية ذكية: ${notes.join(" • ")}.`;
        }
      }

      fromAccountCombo.setValue(nextFrom);
      toAccountCombo.setValue(nextTo);
      if (hintText) {
        smartFillHintBanner.textContent = hintText;
        smartFillHintBanner.hidden = false;
      } else {
        smartFillHintBanner.hidden = true;
      }
    }

    const swapAccountsBtn = el(
      "button",
      {
        type: "button",
        className: "form-flow-swap-btn modal-skip-enter",
        tabIndex: -1,
        "aria-label": "عكس الحسابين",
        onClick: () => {
          const fromVal = fromAccountCombo.getValue();
          const toVal = toAccountCombo.getValue();
          const fromCanTakeTo = !toVal || currentValidFrom.some((a) => a.id === toVal);
          const toCanTakeFrom = !fromVal || currentValidTo.some((a) => a.id === fromVal);
          if (!fromCanTakeTo || !toCanTakeFrom) {
            showToast("تعذر عكس الحسابين لأن الفئات المسموحة للمصدر والوجهة تختلف في نوع العملية الحالي.", "warning", 3000);
            return;
          }
          fromAccountCombo.setValue(toVal);
          toAccountCombo.setValue(fromVal);
          recalculateTotalsUI();
        },
      },
      [createIcon("swap", { size: 14 }), el("span", { className: "form-flow-swap-label", text: "عكس الحسابين" })]
    );
    setTooltip(swapAccountsBtn, "تبديل حساب المصدر مع حساب الوجهة");

    // 5. Item & Unit (searchable item combobox + STRICTLY linked units only)
    const getItemComboOptions = (keepId = "") =>
      state.items
        .filter((i) => i.is_active !== false || i.id === keepId)
        .map((i) => ({
          value: i.id,
          label: i.is_active === false ? `${i.name} (معطل)` : i.name,
          subLabel: i.expand?.item_set?.name || "",
        }));

    const getPreferredPriceFieldForOp = () => {
      const opRec = findOperationTypeRecord(state.operationTypes, transactionTypeSelect.value);
      const tone = opRec?.tone || "";
      if (tone === "sale" || tone === "return-sale") return "wholesale_price";
      return "purchase_price";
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
          preferredPriceField: getPreferredPriceFieldForOp(),
          items: state.items,
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          units: state.units,
          uomGroups: state.uomGroups,
          relations: state.itemUnitsRelations,
          onMasterDataChanged: handleMasterDataChanged,
        }),
        onCreated: ({ record, meta, select }) => {
          mergeItemBundle(record, meta);
          itemCombo.setOptions(getItemComboOptions(record?.id || ""), {
            value: itemCombo.getValue(),
          });
          if (record?.id) {
            priceTouchedManually = false;
            (select || itemCombo).setValue(record.id, { emit: true, advance: false });
            if (unitCombo.getValue()) {
              quantityInput.focus({ preventScroll: true });
            } else {
              unitCombo.focus({ preventScroll: true });
            }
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
              itemSets: state.itemSets,
              itemFamilies: state.itemFamilies,
              units: state.units,
              uomGroups: state.uomGroups,
              relations: state.itemUnitsRelations,
              onMasterDataChanged: handleMasterDataChanged,
            },
            onResult: ({ record, meta }) => {
              mergeItemBundle(record, meta);
              itemCombo.setOptions(getItemComboOptions(record?.id || value), {
                value: record?.id || value,
              });
              populateUnitOptions(itemCombo.getValue(), unitCombo.getValue(), { preservePrice: record?.id === value });
            },
          });
        },
      }),
      onChange: (nextItemVal) => {
        priceTouchedManually = false;
        populateUnitOptions(nextItemVal, "", { initialInit: false });
        maybeApplyTransferReorderSuggestion();
        // الاقتراح قد غيّر حساب المصدر بعد تحديث populateUnitOptions؛
        // حدّث الإيصال ليعكس المصدر المختار قبل الحفظ.
        recalculateTotalsUI();
      },
    });

    populateAccountSelects(transactionTypeSelect.value, {
      preferredFrom: initialData?.from_account || "",
      preferredTo: initialData?.to_account || "",
      applySmartDefaults: !isEdit && !isDuplicate && !isSameInvoice && !adjustmentPreset,
    });

    const unitCombo = createSearchableSelect({
      placeholder: "اختر الصنف أولاً...",
      searchPlaceholder: "ابحث باسم الوحدة...",
      required: true,
      ariaLabel: "الوحدة (المرتبطة بالصنف فقط)",
      inlineCreate: {
        label: "إضافة / تعيين وحدة للصنف",
        shortcut: "Alt+C",
        onCreate: ({ query = "", select, trigger }) => {
          const curItemId = itemCombo.getValue();
          if (!curItemId) {
            showToast("اختر الصنف أولاً لإضافة وحدة له.", "info", 2600);
            itemCombo.focus({ preventScroll: true });
            return;
          }
          openInlineCreate("itemUnitRelation", {
            query,
            initialRestoreFocus: trigger || null,
            context: {
              itemId: curItemId,
              item: state.items.find((i) => i.id === curItemId) || null,
              units: state.units,
              relations: state.itemUnitsRelations,
              onMasterDataChanged: handleMasterDataChanged,
            },
            onResult: ({ record }) => {
              if (!record?.id) return;
              mergeMasterById(state.itemUnitsRelations, record);
              syncOptions();
              populateUnitOptions(curItemId, record.unit || "", { initialInit: false });
              if (record.unit) {
                (select || unitCombo).setValue(record.unit, { emit: true });
              }
            },
          });
        },
      },
      onChange: () => {
        priceTouchedManually = false;
        populatePriceListOptions({ clearManualIfSwitched: true });
      },
    });

    const assignUnitNowBtn = el("button", {
      type: "button",
      className: "btn btn-secondary btn-sm modal-skip-enter tx-missing-unit-btn",
      text: "تعيين وحدة لهذا الصنف الآن",
      onClick: () => {
        const curItemId = itemCombo.getValue();
        if (!curItemId) return;
        openInlineCreate("itemUnitRelation", {
          initialRestoreFocus: assignUnitNowBtn,
          context: {
            itemId: curItemId,
            item: state.items.find((i) => i.id === curItemId) || null,
            units: state.units,
            relations: state.itemUnitsRelations,
            onMasterDataChanged: handleMasterDataChanged,
          },
          onResult: ({ record }) => {
            if (!record?.id) return;
            mergeMasterById(state.itemUnitsRelations, record);
            syncOptions();
            populateUnitOptions(curItemId, record.unit || "", { initialInit: false });
            if (record.unit) {
              unitCombo.setValue(record.unit, { emit: true });
            }
            quantityInput.focus({ preventScroll: true });
          },
        });
      },
    });

    const assignUnitNowBanner = el("div", { className: "tx-missing-unit-banner", hidden: true }, [
      el("span", { text: "هذا الصنف ليس له وحدة قياس مرتبطة بعد." }),
      assignUnitNowBtn,
    ]);

    // 6. Conversion factor & Quantity & Total quantity
    const conversionFactorInput = el("input", {
      className: "input ltr-num input-readonly-auto",
      type: "text",
      readOnly: true,
      tabIndex: -1,
      value: "",
      placeholder: "يُحسب آلياً من الوحدة",
    });

    const quantityInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0.000001",
      placeholder: "مثال: 10",
      value:
        initialData?.quantity !== undefined && initialData?.quantity !== null && initialData?.quantity !== ""
          ? String(initialData.quantity)
          : "",
      required: true,
    });

    const totalQuantityInput = el("input", {
      className: "input input-readonly-auto qty-readonly-input",
      type: "text",
      readOnly: true,
      tabIndex: -1,
      value: "",
      placeholder: "0",
    });
    const totalQuantityHelp = el("span", {
      className: "form-help",
      text: "معامل التحويل × الكمية المدخلة",
    });

    // 7. Price list, Unit price, Total price
    const priceListSelect = el("select", { className: "select", required: true });
    const unitPriceInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "أدخل سعر الوحدة",
      value:
        initialData?.unit_price !== undefined && initialData?.unit_price !== null && initialData?.unit_price !== ""
          ? String(initialData.unit_price)
          : "",
    });
    const unitPriceHelp = el("span", { className: "form-help", text: "" });

    const totalPriceInput = el("input", {
      className: "input ltr-num input-readonly-auto",
      type: "text",
      readOnly: true,
      tabIndex: -1,
      value: "",
      placeholder: "0",
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 2,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول الحركة اليومية",
    });
    notesInput.value = initialData?.notes || "";

    function getActiveRelation() {
      return findItemUnitRelation(state.itemUnitsRelations, itemCombo.getValue(), unitCombo.getValue());
    }

    // When editing a draft, the server freezes the economics captured at
    // entry time as long as item/unit (and the price list, for the price)
    // still match the saved record. Mirror that here so the form never
    // displays repriced values that will not actually be saved.
    function matchesInitialItemUnit() {
      return Boolean(
        isEdit &&
        initialData?.item &&
        initialData?.unit &&
        normalizeText(itemCombo.getValue()) === normalizeText(initialData.item) &&
        normalizeText(unitCombo.getValue()) === normalizeText(initialData.unit)
      );
    }

    function getSnapshotUnitPriceForSelectedList() {
      if (!matchesInitialItemUnit()) return null;
      if (normalizeText(priceListSelect.value) !== normalizeText(initialData?.price_list)) return null;
      const snapshotPrice = Number(initialData?.unit_price);
      return Number.isFinite(snapshotPrice) && snapshotPrice > 0 ? snapshotPrice : null;
    }

    function renderSelectPills(selectEl, containerEl, { getLabel = null } = {}) {
      if (!selectEl || !containerEl) return;
      const options = [...selectEl.options].filter((o) => o.value !== "");
      containerEl.replaceChildren(
        ...options.map((opt) => {
          const isActive = opt.value === selectEl.value;
          const btn = el("button", {
            type: "button",
            // Roving tabindex: الزر النشط فقط في مسار Tab، وبقية الأزرار
            // تُبلغ بالأسهم. بدونه تضيع لوحة المفاتيح تمامًا إذ تُخفى القائمة الأصلية.
            tabIndex: isActive ? 0 : -1,
            "aria-pressed": String(isActive),
            className: `wb-seg-btn modal-skip-enter${isActive ? " is-active" : ""}`,
            disabled: Boolean(selectEl.disabled || opt.disabled),
            dataset: { pillValue: opt.value },
            text: typeof getLabel === "function" ? getLabel(opt) : opt.text,
            onClick: (e) => {
              if (selectEl.disabled || opt.disabled) return;
              const restoreFocusToPill = document.activeElement === btn || e?.detail === 0;
              if (selectEl.value !== opt.value) {
                selectEl.value = opt.value;
                selectEl.dispatchEvent(new Event("change", { bubbles: true }));
              }
              syncAllSegPills();
              // إعادة البناء تستبدل الزر المركّز؛ أعده لنظيره الجديد.
              if (restoreFocusToPill) {
                const replacement = [...containerEl.querySelectorAll(".wb-seg-btn")].find(
                  (node) => node.dataset.pillValue === opt.value && !node.disabled
                );
                replacement?.focus({ preventScroll: true });
              }
            },
            onKeyDown: (e) => {
              const pills = [...containerEl.querySelectorAll(".wb-seg-btn:not(:disabled)")];
              const idx = pills.indexOf(btn);
              if (idx === -1 || pills.length === 0) return;
              let targetIndex = null;
              if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                // في واجهة RTL السهم الأيسر يتقدّم بصريًا.
                targetIndex = (idx + 1) % pills.length;
              } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                targetIndex = (idx - 1 + pills.length) % pills.length;
              } else if (e.key === "Home") {
                targetIndex = 0;
              } else if (e.key === "End") {
                targetIndex = pills.length - 1;
              }
              if (targetIndex === null) return;
              e.preventDefault();
              pills.forEach((node) => {
                node.tabIndex = -1;
              });
              pills[targetIndex].tabIndex = 0;
              pills[targetIndex].focus({ preventScroll: true });
            },
          });
          return btn;
        })
      );
    }

    const typeSegGroup = el("div", { className: "wb-seg-group", role: "group", "aria-label": "نوع العملية" });
    typeSegGroup.addEventListener("keydown", (e) => {
      if (matchesShortcutEvent(e, "Alt+C")) {
        e.preventDefault();
        e.stopPropagation();
        openInlineCreate("operationType", {
          context: {
            operationTypes: state.operationTypes,
            accountSets: state.accountSets,
            accounts: state.accounts,
            onMasterDataChanged: handleMasterDataChanged,
          },
          onResult: ({ record }) => {
            if (!record?.id) return;
            mergeMasterById(state.operationTypes, record);
            syncOptions();
            const nextName = normalizeText(record.name);
            if (nextName && ![...transactionTypeSelect.options].some((o) => o.value === nextName)) {
              transactionTypeSelect.appendChild(el("option", { value: nextName, text: nextName }));
            }
            opTypeCombo.setOptions(buildOpTypeComboOptions(), { value: nextName || "" });
            if (nextName) {
              transactionTypeSelect.value = nextName;
              transactionTypeSelect.dispatchEvent(new Event("change", { bubbles: true }));
            }
            syncAllSegPills();
          },
        });
      }
    });
    const priceSegGroup = el("div", { className: "wb-seg-group", role: "group", "aria-label": "قائمة الأسعار" });
    const statusSegGroup = el("div", { className: "wb-seg-group", role: "group", "aria-label": "حالة الاعتماد" });

    function syncAllSegPills() {
      renderSelectPills(transactionTypeSelect, typeSegGroup);
      renderSelectPills(priceListSelect, priceSegGroup, {
        getLabel: (opt) => opt.value || opt.text,
      });
      renderSelectPills(statusSelect, statusSegGroup, {
        getLabel: (opt) => opt.value || opt.text,
      });
    }

    // Live Summary Widget (adapts across all 4 styles via modals.css)
    const liveFactorVal = el("strong", { className: "tx-live-metric__value", text: "— (تلقائي)" });
    const liveTotalQtyVal = el("strong", { className: "tx-live-metric__value", text: "0" });
    const liveTotalPriceVal = renderCurrency(0, { strong: true, className: "tx-live-metric__value" });
    const liveStatusBadge = el("span", { className: "tx-status-pill tx-status-pill--approved", text: statusSelect.value || "معتمد" });

    const receiptTxNoVal = el("strong", { className: "ltr-num", text: initialTxNumber });
    const receiptTypeVal = el("strong", { text: transactionTypeSelect.value || "—" });
    const receiptItemVal = el("strong", { text: "لم يُختر بعد" });
    const receiptFromVal = el("strong", { text: "—" });
    const receiptToVal = el("strong", { text: "—" });
    const receiptMathVal = el("strong", { className: "ltr-num", text: "—" });
    const liveDiffBar = el("div", { className: "tx-live-diff", hidden: true });

    const liveSummaryEl = el("div", { className: "tx-live-summary" }, [
      el("div", { className: "tx-live-summary__head" }, [
        el("span", { text: isEdit ? "مقارنة ومعاينة المسودة" : "معاينة السند الحية" }),
        liveStatusBadge,
      ]),
      el("div", { className: "tx-live-summary__metrics" }, [
        el("div", { className: "tx-live-metric" }, [
          el("span", { className: "tx-live-metric__label", text: "معامل التحويل" }),
          liveFactorVal,
        ]),
        el("div", { className: "tx-live-metric" }, [
          el("span", { className: "tx-live-metric__label", text: "إجمالي الكمية" }),
          liveTotalQtyVal,
        ]),
        el("div", { className: "tx-live-metric tx-live-metric--total" }, [
          el("span", { className: "tx-live-metric__label", text: "إجمالي السعر" }),
          liveTotalPriceVal,
        ]),
      ]),
      el("div", { className: "tx-live-summary__receipt-rows" }, [
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "رقم العملية" }), receiptTxNoVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "نوع العملية" }), receiptTypeVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "الصنف" }), receiptItemVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "من حساب" }), receiptFromVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "إلى حساب" }), receiptToVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "تفصيل السعر" }), receiptMathVal]),
      ]),
      liveDiffBar,
    ]);

    function updateLiveSummaryUI(factor, qty, unitPrice, totalQuantity, totalPrice) {
      const baseUnitName = getBaseUnitNameForItem(itemCombo.getValue());
      const hasFactor = Number.isFinite(factor) && factor > 0;
      liveFactorVal.classList.toggle("ltr-num", hasFactor);
      liveFactorVal.textContent = hasFactor ? `×${formatNumber(factor, 4)}` : "— (تلقائي)";
      liveTotalQtyVal.textContent =
        Number.isFinite(totalQuantity) && totalQuantity > 0
          ? baseUnitName
            ? `${formatNumber(totalQuantity, 4)} ${baseUnitName}`
            : formatNumber(totalQuantity, 4)
          : "0";
      const hasValidTotal = Number.isFinite(totalPrice) && totalPrice >= 0 && Number.isFinite(qty) && qty > 0;
      liveTotalPriceVal.replaceChildren(
        ...renderCurrency(hasValidTotal ? totalPrice : 0).childNodes
      );

      const curStatus = statusSelect.value || "معتمد";
      liveStatusBadge.className = `tx-status-pill ${curStatus === "مسودة" ? "tx-status-pill--draft" : "tx-status-pill--approved"}`;
      liveStatusBadge.textContent = curStatus;

      receiptTxNoVal.textContent = normalizeText(transactionNumberInput.value) || "—";
      receiptTypeVal.textContent = transactionTypeSelect.value || "—";
      const curItemId = itemCombo.getValue();
      const curItemObj = curItemId ? state.items.find((i) => i.id === curItemId) : null;
      receiptItemVal.textContent = curItemObj ? curItemObj.name : "لم يُختر بعد";
      receiptFromVal.textContent = fromAccountCombo.getValue() ? getAccountName(fromAccountCombo.getValue()) : "—";
      receiptToVal.textContent = toAccountCombo.getValue() ? getAccountName(toAccountCombo.getValue()) : "—";
      receiptMathVal.textContent =
        Number.isFinite(qty) && qty > 0 && Number.isFinite(unitPrice) && unitPrice >= 0
          ? `${formatNumber(qty, 4)} × ${formatNumber(unitPrice, 2)}`
          : "—";

      if (isEdit) {
        const oldTotal = Number(existingRecord?.total_price);
        if (Number.isFinite(oldTotal) && Number.isFinite(totalPrice) && Number.isFinite(qty) && qty > 0) {
          const delta = totalPrice - oldTotal;
          if (Math.abs(delta) > 0.004) {
            liveDiffBar.className = "tx-live-diff";
            liveDiffBar.textContent = `السابق: ${formatCurrency(oldTotal)} • الفرق: ${delta > 0 ? "+" : ""}${formatCurrency(delta)}`;
            liveDiffBar.hidden = false;
          } else {
            liveDiffBar.className = "tx-live-diff tx-live-diff--neutral";
            liveDiffBar.textContent = `دون تغيير عن الإجمالي السابق (${formatCurrency(oldTotal)})`;
            liveDiffBar.hidden = false;
          }
        } else {
          liveDiffBar.hidden = true;
        }
      } else {
        liveDiffBar.hidden = true;
      }
    }

    function computeSingleTxNegativeWarning({
      fromAccId,
      itemId,
      unitId,
      qtyNum,
      factorNum,
      statusVal,
      transactionDate,
      skipId = "",
    } = {}) {
      if (normalizeText(statusVal) !== "معتمد") return null;
      if (!Number.isFinite(qtyNum) || qtyNum <= 0) return null;
      const factor = Number.isFinite(factorNum) && factorNum > 0 ? factorNum : 1;
      const warning = computeDatedStockWarning({
        records: state.records,
        accounts: state.accounts,
        accountSets: state.accountSets,
        fromAccountId: fromAccId,
        itemId,
        neededBase: qtyNum * factor,
        transactionDate,
        skipId,
        factor,
      });
      if (!warning) return null;

      const unitName = getUnitNameById(unitId) || "";
      const baseUnitName = getBaseUnitNameForItem(itemId) || "";
      const displayUnit = unitName || baseUnitName;
      const itemName = getItemName({ item: itemId });
      return {
        message: `تنبيه رصيد سالب: المتاح من "${itemName}" في "${warning.accountName}" هو ${formatNumber(warning.availableBeforeInUnit, 3)} ${displayUnit}، وسيصبح الرصيد سالباً (${formatNumber(warning.balanceInUnit, 3)} ${displayUnit}) بتاريخ ${formatDateDmy(warning.date)}. سيُسمح بالتسجيل مع تنبيه.`,
      };
    }

    const stockWarningBanner = el("div", { className: "stock-warning-banner", role: "status", hidden: true });
    let lastLiveStockWarning = null;

    function recalculateTotalsUI() {
      const rel = getActiveRelation();
      const snapshotFactor = matchesInitialItemUnit() ? Number(initialData?.conversion_factor) : NaN;
      const factor =
        Number.isFinite(snapshotFactor) && snapshotFactor > 0
          ? snapshotFactor
          : rel
            ? Number(rel.conversion_factor)
            : NaN;
      const qty = parseTransactionNumberValue(quantityInput.value);
      const unitPrice = parseTransactionNumberValue(unitPriceInput.value);

      conversionFactorInput.value = Number.isFinite(factor) && factor > 0 ? formatNumber(factor, 6) : "";

      let computedTotalQty = NaN;
      if (Number.isFinite(qty) && qty > 0 && Number.isFinite(factor) && factor > 0) {
        const { total_quantity } = computeTransactionTotals({
          quantity: qty,
          conversionFactor: factor,
          unitPrice: 0,
        });
        computedTotalQty = total_quantity;
        const baseUnitName = getBaseUnitNameForItem(itemCombo.getValue());
        totalQuantityInput.value = baseUnitName
          ? `${formatNumber(total_quantity, 6)} ${baseUnitName}`
          : formatNumber(total_quantity, 6);
      } else {
        totalQuantityInput.value = "";
      }

      let computedTotalPrice = NaN;
      if (Number.isFinite(qty) && qty > 0 && Number.isFinite(unitPrice) && unitPrice >= 0) {
        const { total_price } = computeTransactionTotals({
          quantity: qty,
          conversionFactor: 1,
          unitPrice,
        });
        computedTotalPrice = total_price;
        totalPriceInput.value = formatNumber(total_price, 2);
      } else {
        totalPriceInput.value = "";
      }

      lastLiveStockWarning = computeSingleTxNegativeWarning({
        fromAccId: fromAccountCombo.getValue(),
        itemId: itemCombo.getValue(),
        unitId: unitCombo.getValue(),
        qtyNum: qty,
        factorNum: factor,
        statusVal: statusSelect.value || "معتمد",
        transactionDate: dateControl.getIsoValue() || defaultDate,
        skipId: existingRecord?.id || "",
      });
      if (lastLiveStockWarning) {
        stockWarningBanner.hidden = false;
        stockWarningBanner.replaceChildren(
          createIcon("alert", { size: 16 }),
          el("span", { text: lastLiveStockWarning.message })
        );
      } else {
        stockWarningBanner.hidden = true;
      }

      updateLiveSummaryUI(factor, qty, unitPrice, computedTotalQty, computedTotalPrice);
    }

    function syncUnitPriceLockAndValue({ clearManualOnSwitch = false } = {}) {
      const rel = getActiveRelation();
      const selectedPriceList = priceListSelect.value;

      if (!selectedPriceList || selectedPriceList === "يدوي") {
        unitPriceInput.readOnly = false;
        unitPriceInput.classList.remove("input-readonly-auto");
        unitPriceInput.required = true;
        if (clearManualOnSwitch) {
          unitPriceInput.value = "";
        }
        unitPriceHelp.textContent = "أدخل سعر الوحدة يدوياً";
      } else {
        const snapshotPrice = getSnapshotUnitPriceForSelectedList();
        const indicative = snapshotPrice !== null ? snapshotPrice : resolvePriceFromRelation(rel, selectedPriceList);
        unitPriceInput.readOnly = true;
        unitPriceInput.classList.add("input-readonly-auto");
        unitPriceInput.required = false;
        unitPriceInput.value = indicative !== null ? String(indicative) : "";
        unitPriceHelp.textContent = "سعر استرشادي تلقائي من وحدة الصنف (غير قابل للتعديل)";
      }

      recalculateTotalsUI();
    }

    function populatePriceListOptions({ preferredPriceList = "", clearManualIfSwitched = false } = {}) {
      const rel = getActiveRelation();
      const availableOptions = getAvailablePriceOptionsForRelation(rel);

      // A draft whose saved indicative list disappeared from the relation
      // (price cleared to zero afterwards) must stay selectable: the
      // server freezes the saved price while item/unit are unchanged.
      // New movements and changed item/unit keep unavailable lists hidden.
      const initialPriceListValue = normalizeText(initialData?.price_list);
      const initialIndicativeOption = PRICE_LIST_OPTIONS.find(
        (o) => !o.isManual && normalizeText(o.value) === initialPriceListValue
      );
      const initialUnitPrice = Number(initialData?.unit_price);
      if (
        initialIndicativeOption &&
        matchesInitialItemUnit() &&
        Number.isFinite(initialUnitPrice) &&
        initialUnitPrice > 0 &&
        !availableOptions.some((o) => o.value === initialIndicativeOption.value)
      ) {
        const manualIndex = availableOptions.findIndex((o) => o.isManual);
        availableOptions.splice(manualIndex === -1 ? availableOptions.length : manualIndex, 0, {
          value: initialIndicativeOption.value,
          label: initialIndicativeOption.label,
          fieldKey: initialIndicativeOption.fieldKey,
          price: initialUnitPrice,
          isManual: false,
        });
      }

      priceListSelect.replaceChildren(
        ...availableOptions.map((opt) => {
          const displayPrice =
            !opt.isManual &&
            matchesInitialItemUnit() &&
            normalizeText(opt.value) === normalizeText(initialData?.price_list) &&
            Number.isFinite(Number(initialData?.unit_price)) &&
            Number(initialData.unit_price) > 0
              ? Number(initialData.unit_price)
              : opt.price;
          return el("option", {
            value: opt.value,
            text: opt.isManual ? opt.label : `${opt.label} (${formatNumber(displayPrice, 2)})`,
          });
        })
      );

      const hasPreferred = preferredPriceList && availableOptions.some((o) => o.value === preferredPriceList);
      let nextPriceList = "";
      if (hasPreferred) {
        nextPriceList = preferredPriceList;
      } else if (preferredPriceList && !hasPreferred) {
        nextPriceList = "يدوي";
      } else {
        nextPriceList = suggestDefaultPriceList(
          transactionTypeSelect.value,
          availableOptions,
          state.operationTypes
        );
      }

      priceListSelect.value = nextPriceList;
      syncUnitPriceLockAndValue({
        clearManualOnSwitch: clearManualIfSwitched && nextPriceList === "يدوي",
      });
      syncAllSegPills();
    }

    function populateUnitOptions(selectedItemId, preferredUnitId = "", { initialInit = false, preservePrice = false } = {}) {
      const linkedRelations = getItemLinkedUnitRelations(state.itemUnitsRelations, selectedItemId, {
        includeUnitId: initialData?.unit || "",
      });

      if (!selectedItemId) {
        unitCombo.setOptions([], { value: "", placeholder: "اختر الصنف أولاً..." });
        unitCombo.setDisabled(true);
        assignUnitNowBanner.hidden = true;
        conversionFactorInput.value = "";
        populatePriceListOptions({ preferredPriceList: initialInit ? initialData?.price_list || "" : "" });
        return;
      }

      if (linkedRelations.length === 0) {
        unitCombo.setOptions([], { value: "", placeholder: "لا توجد وحدات مرتبطة" });
        unitCombo.setDisabled(false);
        assignUnitNowBanner.hidden = false;
        conversionFactorInput.value = "";
        populatePriceListOptions({ preferredPriceList: "يدوي" });
        return;
      }

      assignUnitNowBanner.hidden = true;

      const opts = linkedRelations.map((rel) => {
        const unitName = getUnitNameById(rel.unit, rel.expand?.unit);
        const factorLabel = formatNumber(rel.conversion_factor, 4);
        const baseSuffix = rel.is_base ? " — الأساسية" : "";
        return {
          value: rel.unit,
          label: `${unitName} (× ${factorLabel}${baseSuffix})`,
        };
      });

      const validPreferred =
        preferredUnitId && linkedRelations.some((r) => r.unit === preferredUnitId) ? preferredUnitId : "";
      const defaultRel = linkedRelations.find((r) => Boolean(r.is_base)) || linkedRelations[0];
      const chosenUnit = validPreferred || (defaultRel ? defaultRel.unit : "");

      unitCombo.setOptions(opts, { value: chosenUnit, placeholder: "اختر الوحدة..." });
      unitCombo.setDisabled(false);

      if (preservePrice && validPreferred) {
        populatePriceListOptions({ preferredPriceList: priceListSelect.value });
        return;
      }
      const initialPriceList = initialInit ? initialData?.price_list || "" : "";
      populatePriceListOptions({
        preferredPriceList: initialPriceList,
        clearManualIfSwitched: !initialInit,
      });
    }

    transactionNumberInput.addEventListener("input", () => {
      const val = normalizeText(transactionNumberInput.value);
      const group = recentGroups.find((g) => g.transaction_number === val);
      txModeSelect.setValue(group ? group.transaction_number : "__auto__", { emit: false });
      syncInvoiceLinkBar();
      recalculateTotalsUI();
    });

    applyInvoiceHeaderBtn.addEventListener("click", () => {
      const val = normalizeText(transactionNumberInput.value);
      const group = recentGroups.find((g) => g.transaction_number === val);
      if (!group) return;
      if (group.transaction_date) dateControl.setIsoValue(group.transaction_date);
      if (group.transaction_type) {
        transactionTypeSelect.value = group.transaction_type;
        opTypeCombo.setValue(transactionTypeSelect.value);
      }
      populateAccountSelects(transactionTypeSelect.value, {
        preferredFrom: group.from_account || "",
        preferredTo: group.to_account || "",
      });
      if (!priceTouchedManually) {
        populatePriceListOptions({ clearManualIfSwitched: false });
      }
      syncAllSegPills();
      recalculateTotalsUI();
      showToast("تم تطبيق بيانات الفاتورة (التاريخ والنوع والحسابات) بنجاح.", "info", 2200);
    });

    transactionTypeSelect.addEventListener("change", () => {
      opTypeCombo.setValue(transactionTypeSelect.value, { emit: false });
      populateAccountSelects(transactionTypeSelect.value, {
        applySmartDefaults: !isEdit,
        resetExisting: !isEdit,
      });
      if (!priceTouchedManually && !isEdit && unitCombo.getValue()) {
        populatePriceListOptions({ clearManualIfSwitched: true });
      }
      syncAllSegPills();
      recalculateTotalsUI();
    });

    statusSelect.addEventListener("change", () => {
      syncAllSegPills();
      recalculateTotalsUI();
    });

    priceListSelect.addEventListener("change", () => {
      priceTouchedManually = true;
      syncUnitPriceLockAndValue({ clearManualOnSwitch: true });
      syncAllSegPills();
      if (priceListSelect.value === "يدوي") {
        unitPriceInput.focus({ preventScroll: true });
      }
    });

    quantityInput.addEventListener("input", recalculateTotalsUI);
    unitPriceInput.addEventListener("input", recalculateTotalsUI);

    populateUnitOptions(initialData?.item || "", initialData?.unit || "", { initialInit: true });
    syncInvoiceLinkBar();
    syncAllSegPills();
    recalculateTotalsUI();

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ المسودة الجديدة"
        : "تسجيل الحركة";

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
    }, [
      createIcon("save", { size: 15 }),
      el("span", { text: submitLabel }),
      el("kbd", { className: "modal-kbd", text: "Ctrl+↵" }),
    ]);
    setTooltip(saveBtn, submitLabel, "Ctrl+Enter");

    const saveSameInvoiceBtn = !isEdit
      ? el("button", {
          type: "button",
          className: "btn btn-secondary",
          text: "حفظ وإضافة صنف للفاتورة",
        })
      : null;
    if (saveSameInvoiceBtn) {
      setTooltip(saveSameInvoiceBtn, "حفظ هذا البند وإضافة صنف آخر بنفس رقم العملية");
    }

    const saveAndAnotherBtn = !isEdit
      ? el("button", {
          type: "button",
          className: "btn btn-secondary",
        }, [
          el("span", { text: "حفظ وحركة جديدة" }),
          el("kbd", { className: "modal-kbd", text: "Ctrl+⇧+↵" }),
        ])
      : null;
    if (saveAndAnotherBtn) {
      setTooltip(saveAndAnotherBtn, "حفظ الحركة وتوليد رقم عملية جديد لحركة أخرى", "Ctrl+Shift+Enter");
    }

    const setSaveBusy = (busy) => {
      submitting = busy;
      saveBtn.disabled = busy;
      if (saveSameInvoiceBtn) saveSameInvoiceBtn.disabled = busy;
      if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = busy;
      const lbl = saveBtn.querySelector("span");
      if (lbl) lbl.textContent = busy ? "جاري الحفظ..." : submitLabel;
    };

    const form = el(
      "form",
      {
        className: "form-stack",
        onSubmit: async (e) => {
          e.preventDefault();
          if (submitting) return;

          const payload = {
            transaction_date: dateControl.getIsoValue() || dateControl.input.value,
            transaction_number: transactionNumberInput.value,
            transaction_type: transactionTypeSelect.value,
            from_account: fromAccountCombo.getValue(),
            to_account: toAccountCombo.getValue(),
            item: itemCombo.getValue(),
            unit: unitCombo.getValue(),
            quantity: quantityInput.value,
            price_list: priceListSelect.value,
            unit_price: unitPriceInput.value,
            status: statusSelect.value,
            notes: notesInput.value,
            // Preserve audit links when editing a draft (e.g. a draft reversal)
            cancel_reason: existingRecord?.cancel_reason || "",
            reversed_transaction: existingRecord?.reversed_transaction || "",
          };

          const validationError = validateDailyTransactionPayload(
            payload,
            state.itemUnitsRelations,
            existingRecord?.id || null,
            existingRecord,
            {
              accounts: state.accounts,
              accountSets: state.accountSets,
              operationTypes: state.operationTypes,
              records: state.records,
              items: state.items,
            }
          );
          if (validationError) {
            errorBanner.textContent = validationError;
            errorBanner.hidden = false;
            return;
          }

          errorBanner.hidden = true;
          const submittedFactor =
            matchesInitialItemUnit() && Number.isFinite(Number(initialData?.conversion_factor)) && Number(initialData.conversion_factor) > 0
              ? Number(initialData.conversion_factor)
              : Number(getActiveRelation()?.conversion_factor) || 1;
          const submittedWarning = payload.status === "معتمد"
            ? computeSingleTxNegativeWarning({
                fromAccId: payload.from_account,
                itemId: payload.item,
                unitId: payload.unit,
                qtyNum: Number(payload.quantity),
                factorNum: submittedFactor,
                statusVal: payload.status,
                transactionDate: payload.transaction_date,
                skipId: existingRecord?.id || "",
              })
            : null;
          setSaveBusy(true);

          try {
            if (isEdit) {
              await dailyTransactionsService.update(existingRecord.id, payload, state.itemUnitsRelations, existingRecord);
              saveMruAccountsForType(payload.transaction_type, {
                from_account: payload.from_account,
                to_account: payload.to_account,
              });
              showToast("تم تحديث المسودة بنجاح.", "success");
              if (payload.status === "معتمد" && submittedWarning) {
                showToast(submittedWarning.message, "warning", 6000);
              }
              close();
            } else {
              const created = await dailyTransactionsService.create(payload, state.itemUnitsRelations);
              saveMruAccountsForType(payload.transaction_type, {
                from_account: payload.from_account,
                to_account: payload.to_account,
              });
              showToast(
                isDuplicate
                  ? "تم إنشاء المسودة الجديدة بنجاح."
                  : payload.status === "معتمد"
                    ? "تم تسجيل واعتماد الحركة وتحديث الأرصدة آلياً."
                    : "تم حفظ الحركة كمسودة بنجاح.",
                "success"
              );
              if (payload.status === "معتمد" && submittedWarning) {
                showToast(submittedWarning.message, "warning", 6000);
              }

              if (saveFollowUpMode === "same_invoice" || saveFollowUpMode === "new") {
                const mode = saveFollowUpMode;
                saveFollowUpMode = "close";
                setSaveBusy(false);

                await loadData();

                if (mode === "same_invoice") {
                  const keptTxNo = created?.transaction_number || transactionNumberInput.value;
                  transactionNumberInput.value = keptTxNo;
                  if (!txPickerOptions.some((o) => o.value === keptTxNo)) {
                    txPickerOptions.unshift({
                      value: keptTxNo,
                      label: keptTxNo,
                      subLabel: "الفاتورة الحالية",
                    });
                    txModeSelect.setOptions(txPickerOptions, { value: keptTxNo });
                  } else {
                    txModeSelect.setValue(keptTxNo, { emit: false });
                  }
                } else {
                  txModeSelect.setValue("__auto__", { emit: false });
                  transactionNumberInput.value = generateNextTransactionNumber(
                    state.records,
                    dateControl.getIsoValue()
                  );
                  notesInput.value = "";
                }

                itemCombo.setValue("");
                quantityInput.value = "";
                unitPriceInput.value = "";
                priceTouchedManually = false;
                populateUnitOptions("", "", { initialInit: false });
                syncInvoiceLinkBar();
                itemCombo.focus({ preventScroll: true });
                return;
              }
              close();
            }
            await loadData();
          } catch (err) {
            saveFollowUpMode = "close";
            errorBanner.textContent = err.message || "تعذر حفظ الحركة اليومية.";
            errorBanner.hidden = false;
            setSaveBusy(false);
          }
        },
      },
      [
        modeInfoBanner,
        smartFillHintBanner,
        errorBanner,

        // Section 1: Basic Info & Account Route
        el("section", { className: "form-section" }, [
          el("div", { className: "form-section-head" }, [
            el("div", { className: "form-section-title" }, [
              el("span", { className: "form-section-num", text: "1" }),
              el("span", { text: "البيانات الأساسية ومسار الحركة" }),
            ]),
            el("span", { className: "modal-enter-hint", text: "اضغط Enter للتنقل السريع بين الحقول" }),
          ]),
          el("div", { className: "form-row-2" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "التاريخ (يوم/شهر/سنة)",
                el("span", { className: "form-required", text: "*" }),
              ]),
              dateControl.element,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "نوع العملية",
                el("span", { className: "form-required", text: "*" }),
              ]),
              el("div", { className: "wb-seg-replaces" }, [transactionTypeSelect, opTypeCombo.element]),
              typeSegGroup,
            ]),
          ]),
          el("div", { className: "form-flow-box" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "من حساب (المصدر)",
                el("span", { className: "form-required", text: "*" }),
              ]),
              fromAccountCombo.element,
            ]),
            el("div", { className: "form-flow-swap-wrap" }, [swapAccountsBtn]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "إلى حساب (الوجهة)",
                el("span", { className: "form-required", text: "*" }),
              ]),
              toAccountCombo.element,
            ]),
          ]),
        ]),

        // Section 2: Item, Quantity & Pricing
        el("section", { className: "form-section" }, [
          el("div", { className: "form-section-head" }, [
            el("div", { className: "form-section-title" }, [
              el("span", { className: "form-section-num", text: "2" }),
              el("span", { text: "تفاصيل الصنف والكمية والتسعير" }),
            ]),
          ]),
          el("div", { className: "form-row-2" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "الصنف",
                el("span", { className: "form-required", text: "*" }),
              ]),
              itemCombo.element,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "الوحدة (المرتبطة بالصنف فقط)",
                el("span", { className: "form-required", text: "*" }),
              ]),
              unitCombo.element,
              assignUnitNowBanner,
            ]),
          ]),
          el("div", { className: "form-row-3" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "الكمية",
                el("span", { className: "form-required", text: "*" }),
              ]),
              quantityInput,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "قائمة الأسعار",
                el("span", { className: "form-required", text: "*" }),
              ]),
              el("div", { className: "wb-seg-replaces" }, [priceListSelect]),
              priceSegGroup,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "سعر الوحدة",
                el("span", { className: "form-required", text: "*" }),
              ]),
              unitPriceInput,
              unitPriceHelp,
            ]),
          ]),
          stockWarningBanner,
        ]),

        // Section 3: Approval, Invoice Number & Notes
        el("section", { className: "form-section" }, [
          el("div", { className: "form-section-head" }, [
            el("div", { className: "form-section-title" }, [
              el("span", { className: "form-section-num", text: "3" }),
              el("span", { text: "الاعتماد والفاتورة والملاحظات" }),
            ]),
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              "حالة الاعتماد",
              el("span", { className: "form-required", text: "*" }),
            ]),
            el("div", { className: "wb-seg-replaces" }, [statusSelect]),
            statusSegGroup,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              "رقم العملية (الفاتورة)",
              el("span", { className: "form-required", text: "*" }),
            ]),
            el("div", { className: "tx-number-controls" }, [
              el("div", { className: "tx-number-row" }, [txModeSelect.element, transactionNumberInput]),
              invoiceLinkBar,
            ]),
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
            notesInput,
          ]),
        ]),
      ]
    );

    applyFieldLabels(form, { prefix: "dtx-field" });

    saveBtn.addEventListener("click", () => {
      saveFollowUpMode = "close";
      form.requestSubmit();
    });
    if (saveSameInvoiceBtn) {
      saveSameInvoiceBtn.addEventListener("click", () => {
        saveFollowUpMode = "same_invoice";
        form.requestSubmit();
      });
    }
    if (saveAndAnotherBtn) {
      saveAndAnotherBtn.addEventListener("click", () => {
        saveFollowUpMode = "new";
        form.requestSubmit();
      });
    }

    form.addEventListener("keydown", (e) => {
      if (!isEdit && matchesShortcutEvent(e, "Ctrl+Shift+Enter")) {
        e.preventDefault();
        saveFollowUpMode = "new";
        form.requestSubmit();
      }
    });

    const presetTitle = isQuickPreset
      ? findOperationTypeRecord(state.operationTypes, quickPresetType)?.preset_label || quickPresetType
      : "";

    const close = openModal({
      title: isEdit
        ? `تعديل مسودة الحركة: ${getItemName(existingRecord)}`
        : isSameInvoice
          ? `إضافة صنف للفاتورة: ${sameInvoiceFrom.transaction_number}`
          : isDuplicate
            ? `نسخ الحركة كمسودة: ${duplicateFrom.transaction_number}`
            : presetTitle || "تسجيل حركة يومية جديدة",
      variant: "form",
      accentTone: isEdit ? "warning" : "default",
      eyebrow: isEdit
        ? "تعديل مسودة"
        : isSameInvoice
          ? "بند جديد ضمن فاتورة قائمة"
          : "دفتر الحركات اليومية",
      badges: isEdit
        ? [renderTransactionTypeBadge(existingRecord.transaction_type), renderStatusBadge("مسودة")]
        : null,
      body: [form],
      summary: liveSummaryEl,
      footerEnd: [saveBtn, saveSameInvoiceBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => {
        opTypeCombo.destroy();
        fromAccountCombo.destroy();
        toAccountCombo.destroy();
        itemCombo.destroy();
        unitCombo.destroy();
      },
    });

    if (isSameInvoice || adjustmentPreset) {
      itemCombo.focus({ preventScroll: true });
    } else if (isQuickPreset) {
      if (!fromAccountCombo.getValue()) {
        fromAccountCombo.focus({ preventScroll: true });
      } else if (!toAccountCombo.getValue()) {
        toAccountCombo.focus({ preventScroll: true });
      } else {
        itemCombo.focus({ preventScroll: true });
      }
    } else if (opTypeCombo.trigger.offsetParent !== null) {
      opTypeCombo.focus({ preventScroll: true });
    } else if (!fromAccountCombo.getValue()) {
      fromAccountCombo.focus({ preventScroll: true });
    } else if (!toAccountCombo.getValue()) {
      toAccountCombo.focus({ preventScroll: true });
    } else if (!itemCombo.getValue()) {
      itemCombo.focus({ preventScroll: true });
    } else {
      quantityInput.focus({ preventScroll: true });
    }
  }

  async function handleApproveDraft(rec) {
    // Full client revalidation before approving (the server revalidates
    // authoritatively as well): a draft whose operation type, item or
    // accounts were deactivated or reconfigured after entry must not
    // slip through on status alone.
    const approvalError = validateDailyTransactionPayload(
      { ...rec, status: "معتمد" },
      state.itemUnitsRelations,
      rec.id,
      rec,
      {
        accounts: state.accounts,
        accountSets: state.accountSets,
        operationTypes: state.operationTypes,
        records: state.records,
        items: state.items,
      }
    );
    if (approvalError) {
      showToast(approvalError, "error");
      return;
    }

    const datedNeg = computeDatedStockWarning({
      records: state.records,
      accounts: state.accounts,
      accountSets: state.accountSets,
      fromAccountId: rec.from_account,
      itemId: rec.item,
      neededBase: Number(rec.total_quantity) || 0,
      transactionDate: rec.transaction_date,
      skipId: rec.id,
      factor: 1,
    });
    let draftNegNote = "";
    if (datedNeg) {
      const baseUnitName = getBaseUnitNameForItem(rec.item);
      draftNegNote = `\nتنبيه: سيصبح رصيد "${getItemName(rec)}" في "${datedNeg.accountName}" سالباً (${formatNumber(datedNeg.balanceBase, 3)} ${baseUnitName}) بتاريخ ${formatDateDmy(datedNeg.date)} بعد الاعتماد.`;
    }

    const confirmed = await confirmDialog({
      title: "اعتماد الحركة اليومية",
      message: `هل تريد اعتماد الحركة "${rec.transaction_number}" للصنف "${getItemName(rec)}"؟ بعد الاعتماد ستؤثر في الأرصدة ولا يمكن تعديلها مباشرة.${draftNegNote}`,
      confirmText: "نعم، اعتمد الحركة",
      cancelText: "تراجع",
    });
    if (!confirmed) return;

    try {
      await dailyTransactionsService.approve(rec);
      showToast("تم اعتماد الحركة وتحديث الأرصدة بنجاح.", "success");
      if (draftNegNote) {
        showToast(draftNegNote.trim(), "warning", 6000);
      }
      await loadData();
    } catch (err) {
      showToast(err.message || "تعذر اعتماد الحركة.", "error");
    }
  }

  function openDocumentedCancelModal(rec) {
    let submitting = false;
    const errorBanner = el("div", { className: "form-error", hidden: true });
    const reasonInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      required: true,
      placeholder: "اذكر سبب الإلغاء بوضوح للحفاظ على مسار المراجعة (مثال: خطأ في الكمية أو إلغاء الفاتورة)...",
    });

    const confirmBtn = el("button", {
      type: "button",
      className: "btn btn-danger",
      text: "تأكيد الإلغاء الموثق",
    });
    const form = el(
      "form",
      {
        className: "form-grid",
        onSubmit: async (e) => {
          e.preventDefault();
          if (submitting) return;
          const reason = normalizeText(reasonInput.value);
          if (!reason) {
            errorBanner.textContent = "يجب إدخال سبب الإلغاء الموثق.";
            errorBanner.hidden = false;
            return;
          }
          errorBanner.hidden = true;
          submitting = true;
          confirmBtn.disabled = true;
          confirmBtn.textContent = "جاري الإلغاء...";
          try {
            await dailyTransactionsService.cancelDocumented(rec, reason);
            showToast("تم إلغاء الحركة وتوثيق السبب بنجاح.", "success");
            close();
            await loadData();
          } catch (err) {
            errorBanner.textContent = err.message || "تعذر إلغاء الحركة.";
            errorBanner.hidden = false;
            submitting = false;
            confirmBtn.disabled = false;
            confirmBtn.textContent = "تأكيد الإلغاء الموثق";
          }
        },
      },
      [
        el("div", { className: "form-field form-field--full" }, [
          el("div", {
            className: "bulk-info-banner",
            text: `إلغاء موثق للحركة "${rec.transaction_number}" (${getItemName(rec)} — ${formatNumber(rec.quantity, 4)} ${getUnitName(rec)}). سيبقى السجل محفوظاً في الدفتر لأغراض المراجعة دون أن يؤثر على الأرصدة.`,
          }),
        ]),
        el("div", { className: "form-field form-field--full" }, [errorBanner]),
        el("div", { className: "form-field form-field--full" }, [
          el("label", { className: "form-label" }, [
            "سبب الإلغاء الموثق",
            el("span", { className: "form-required", text: "*" }),
          ]),
          reasonInput,
        ]),
      ]
    );

    applyFieldLabels(form, { prefix: "dtx-field" });

    confirmBtn.addEventListener("click", () => form.requestSubmit());
    const close = openModal({
      title: `إلغاء موثق للحركة: ${rec.transaction_number}`,
      variant: "form",
      accentTone: "danger",
      eyebrow: `إجراء رقابي موثق • ${getItemName(rec)}`,
      badges: [renderTransactionTypeBadge(rec.transaction_type), renderStatusBadge(rec.status)],
      body: [form],
      footerEnd: [confirmBtn],
    });
    reasonInput.focus({ preventScroll: true });
  }

  function openReversalModal(rec) {
    let submitting = false;
    const errorBanner = el("div", { className: "form-error", hidden: true });
    const dateControl = createDateInput({
      value: getTodayIsoDate(),
      required: true,
      ariaLabel: "تاريخ الحركة العكسية",
    });
    const reasonInput = el("textarea", {
      className: "textarea",
      rows: 2,
      maxLength: 300,
      required: true,
      placeholder: "سبب إنشاء الحركة العكسية (مثال: تصحيح صرف بالخطأ)...",
    });
    const reversalStatusSelect = el(
      "select",
      { className: "select", required: true },
      [
        el("option", { value: "مسودة", text: "مسودة (للمراجعة قبل الاعتماد)", selected: true }),
        el("option", { value: "معتمد", text: "معتمد (يؤثر فوراً في الأرصدة)" }),
      ]
    );

    const confirmBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      text: "إنشاء الحركة العكسية",
    });
    const form = el(
      "form",
      {
        className: "form-grid",
        onSubmit: async (e) => {
          e.preventDefault();
          if (submitting) return;
          const isoDate = dateControl.getIsoValue();
          if (!isoDate) {
            errorBanner.textContent = "يرجى إدخال تاريخ صالح للحركة العكسية.";
            errorBanner.hidden = false;
            return;
          }
          if (!normalizeText(reasonInput.value)) {
            errorBanner.textContent = "سبب إنشاء الحركة العكسية مطلوب.";
            errorBanner.hidden = false;
            return;
          }
          const originalIsoDate = toIsoDateString(rec.transaction_date);
          if (originalIsoDate && isoDate < originalIsoDate) {
            errorBanner.textContent = "لا يمكن أن يسبق تاريخ الحركة العكسية تاريخ الحركة الأصلية.";
            errorBanner.hidden = false;
            return;
          }
          errorBanner.hidden = true;
          submitting = true;
          confirmBtn.disabled = true;
          confirmBtn.textContent = "جاري التنفيذ...";
          try {
            const submittedStatus = reversalStatusSelect.value;
            const createdReversal = await dailyTransactionsService.createReversal(rec, {
              relations: state.itemUnitsRelations,
              records: state.records,
              transactionDate: isoDate,
              reason: reasonInput.value,
              status: submittedStatus,
            });
            const savedStatus = normalizeText(createdReversal?.status) || submittedStatus;
            showToast(
              savedStatus === "معتمد"
                ? "تم إنشاء واعتماد الحركة العكسية وعكس الأرصدة بنجاح."
                : "تم إنشاء الحركة العكسية كمسودة؛ اعتمدها لتطبيق أثرها على الأرصدة.",
              "success"
            );
            close();
            await loadData();
          } catch (err) {
            errorBanner.textContent = err.message || "تعذر إنشاء الحركة العكسية.";
            errorBanner.hidden = false;
            submitting = false;
            confirmBtn.disabled = false;
            confirmBtn.textContent = "إنشاء الحركة العكسية";
          }
        },
      },
      [
        el("div", { className: "form-field form-field--full" }, [
          el("div", {
            className: "bulk-info-banner",
            text: `سيتم إنشاء حركة عكسية جديدة تعكس الحسابين ("${getAccountName(rec.to_account, rec.expand?.to_account)}" ← "${getAccountName(rec.from_account, rec.expand?.from_account)}") بنفس النوع والصنف والكمية والقيمة المحفوظة (${formatNumber(rec.quantity, 4)} ${getUnitName(rec)}) لإبطال أثر الحركة ${rec.transaction_number} مع حفظ مسار المراجعة.`,
          }),
        ]),
        el("div", { className: "form-field form-field--full" }, [errorBanner]),
        el("div", { className: "form-field form-field--full" }, [
          el("label", { className: "form-label" }, [
            "تاريخ الحركة العكسية (يوم/شهر/سنة)",
            el("span", { className: "form-required", text: "*" }),
          ]),
          dateControl.element,
        ]),
        el("div", { className: "form-field form-field--full" }, [
          el("label", { className: "form-label" }, [
            "سبب العكس",
            el("span", { className: "form-required", text: "*" }),
          ]),
          reasonInput,
        ]),
        el("div", { className: "form-field form-field--full" }, [
          el("label", { className: "form-label", text: "حالة الحركة العكسية" }),
          reversalStatusSelect,
        ]),
      ]
    );

    applyFieldLabels(form, { prefix: "dtx-field" });

    confirmBtn.addEventListener("click", () => form.requestSubmit());
    const close = openModal({
      title: `حركة عكسية للحركة: ${rec.transaction_number}`,
      variant: "form",
      accentTone: "warning",
      eyebrow: `عكس قيد معتمد • ${getItemName(rec)}`,
      badges: [renderTransactionTypeBadge(rec.transaction_type), renderStatusBadge(rec.status)],
      body: [form],
      footerEnd: [confirmBtn],
    });
    reasonInput.focus({ preventScroll: true });
  }

  async function handleDeleteRecord(rec) {
    if (rec.status !== "مسودة") {
      showToast(
        "لا يمكن حذف حركة معتمدة أو ملغاة؛ لتصحيح الحركة المعتمدة أنشئ حركة عكسية للحفاظ على مسار المراجعة.",
        "warning"
      );
      return;
    }

    const confirmed = await confirmDialog({
      title: "تأكيد حذف المسودة",
      message: `هل أنت متأكد من حذف مسودة الحركة "${rec.transaction_number}" للصنف "${getItemName(rec)}" نهائياً؟`,
      confirmText: "نعم، احذف المسودة",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await dailyTransactionsService.remove(rec.id);
      showToast("تم حذف المسودة بنجاح.", "success");
      await loadData();
    } catch (err) {
      showToast(err.message || "تعذر حذف الحركة اليومية.", "error");
    }
  }

  function renderKpis() {
    const approvedRecords = state.records.filter((r) => r.status === "معتمد");
    const draftCount = state.records.filter((r) => r.status === "مسودة").length;
    const today = getTodayIsoDate();

    const uniqueOps = new Set(
      approvedRecords.map((r) => normalizeText(r.transaction_number)).filter(Boolean)
    ).size;

    // Buckets follow the dynamic operation types (tone sale/purchase) and
    // reversals subtract from their bucket instead of adding to it.
    const {
      todayCount,
      todayValue,
      salesCount,
      salesValue,
      purchasesCount,
      purchasesValue,
      saleTypeNames,
      purchaseTypeNames,
    } = computeDailyTransactionKpis({
      records: state.records,
      operationTypes: state.operationTypes,
      today,
    });

    const negativeCount = state.stockBalances.filter((b) => b.is_negative).length;

    return renderKpiGrid(
      [
        {
          label: "الحركات المعتمدة",
          value: formatNumber(approvedRecords.length, 0),
          hint: `${formatNumber(uniqueOps, 0)} فاتورة/عملية • ${formatNumber(draftCount, 0)} مسودة`,
          icon: "swap",
          tone: "teal",
          title: "اضغط لإلغاء الفلاتر وعرض جميع الحركات",
          onClick: () => {
            state.activeTab = "ledger";
            dataTable.clearAllFilters();
            render();
          },
        },
        {
          label: "حركات اليوم المعتمدة",
          value: formatNumber(todayCount, 0),
          hint: todayCount > 0 ? `بقيمة إجمالية ${formatCurrency(todayValue)}` : "لم تُعتمد حركات بتاريخ اليوم بعد",
          icon: "clipboardList",
          tone: "amber",
          title: "اضغط لتصفية الجدول وعرض حركات اليوم فقط",
          onClick: () => {
            state.activeTab = "ledger";
            dataTable.setColumnFilter("transaction_date", {
              operator: "eq",
              value: today,
            });
            render();
          },
        },
        {
          label: "إجمالي المبيعات المعتمدة",
          value: renderCurrency(salesValue),
          hint: `${formatNumber(salesCount, 0)} حركة بيع معتمدة`,
          icon: "trendingUp",
          tone: "green",
          title: "اضغط لتصفية الجدول وعرض حركات البيع فقط",
          onClick: () => {
            state.activeTab = "ledger";
            dataTable.setColumnFilter("transaction_type", {
              operator: "in",
              values: saleTypeNames,
            });
            render();
          },
        },
        {
          label: negativeCount > 0 ? "أرصدة سالبة (تنبيه خطأ)" : "إجمالي المشتريات المعتمدة",
          value: negativeCount > 0 ? formatNumber(negativeCount, 0) : renderCurrency(purchasesValue),
          hint:
            negativeCount > 0
              ? "أصناف بالمخازن رصيدها سالب — اضغط للمراجعة"
              : `${formatNumber(purchasesCount, 0)} حركة شراء معتمدة`,
          icon: negativeCount > 0 ? "alert" : "calculator",
          tone: negativeCount > 0 ? "danger" : "teal",
          title: negativeCount > 0 ? "اضغط لعرض الأرصدة السالبة" : "اضغط لتصفية حركات الشراء",
          onClick: () => {
            if (negativeCount > 0) {
              state.activeTab = "balances";
              balancesTable.setColumnFilter("health", { operator: "in", values: ["negative_error"] });
              render();
            } else {
              state.activeTab = "ledger";
              dataTable.setColumnFilter("transaction_type", { operator: "in", values: purchaseTypeNames });
              render();
            }
          },
        },
      ],
      { ariaLabel: "ملخص مؤشرات الحركات اليومية" }
    );
  }

  // Quick-Entry field schema matching 100% of Form Modal rules & dynamic filtering
  const quickEntryFields = [
    {
      key: "transaction_date",
      label: "التاريخ",
      type: "date",
      required: true,
      defaultValue: () => getTodayIsoDate(),
      carryOver: true,
    },
    {
      key: "transaction_type",
      label: "نوع العملية",
      type: "enum",
      valueType: "name",
      required: true,
      options: operationTypeSelectOptions,
      defaultValue: () => operationTypeSelectOptions[0]?.value || "شراء",
      placeholder: "اختر النوع...",
      carryOver: true,
      inlineCreate: createInlineCreateConfig({
        entity: "operationType",
        label: "إضافة نوع عملية",
        getContext: () => ({
          operationTypes: state.operationTypes,
          accountSets: state.accountSets,
          accounts: state.accounts,
          onMasterDataChanged: pageHandleMasterDataChanged,
        }),
        onCreated: ({ record, select }) => {
          if (!record?.id) return;
          if (!state.operationTypes.some((op) => op.id === record.id)) state.operationTypes.push(record);
          syncOptions();
          select?.setValue(normalizeText(record.name), { emit: true });
        },
      }),
    },
    {
      key: "from_account",
      label: "من حساب",
      type: "enum",
      required: true,
      defaultValue: () => {
        const defType = operationTypeSelectOptions[0]?.value || "شراء";
        return resolveSmartAccountDefaults({
          transactionType: defType,
          accounts: state.accounts,
          accountSets: state.accountSets,
          operationTypes: state.operationTypes,
          reorderLevels: state.reorderLevels,
        }).from_account;
      },
      getOptions: (row) =>
        filterAccountsForTransaction(state.accounts, state.accountSets, row?.transaction_type, "from", {
          operationTypes: state.operationTypes,
        }).map((acc) => ({
          value: acc.id,
          label: acc.name,
        })),
      getPlaceholder: (row) => (row?.transaction_type ? "اختر من حساب..." : "اختر نوع العملية أولاً..."),
      isReadOnly: (row) => !row?.transaction_type,
      carryOver: true,
      inlineCreate: createInlineCreateConfig({
        entity: "account",
        label: "إضافة حساب مصدر",
        getContext: ({ rowData }) => ({
          accounts: state.accounts,
          accountSets: state.accountSets,
          allowedSetIds: getAllowedAccountSetIdsForTransaction(rowData?.transaction_type, "from", {
            operationTypes: state.operationTypes,
          }),
          sideLabel: "من حساب",
          onMasterDataChanged: pageHandleMasterDataChanged,
        }),
        onCreated: ({ record, select, rowData }) => {
          if (!record?.id) return;
          if (!state.accounts.some((a) => a.id === record.id)) state.accounts.push(record);
          syncOptions();
          const allowed = getAllowedAccountSetIdsForTransaction(rowData?.transaction_type, "from", {
            operationTypes: state.operationTypes,
          });
          if (!allowed || allowed.includes(record.account_set)) {
            select?.setValue(record.id, { emit: true });
          }
        },
      }),
    },
    {
      key: "to_account",
      label: "إلى حساب",
      type: "enum",
      required: true,
      defaultValue: () => {
        const defType = operationTypeSelectOptions[0]?.value || "شراء";
        return resolveSmartAccountDefaults({
          transactionType: defType,
          accounts: state.accounts,
          accountSets: state.accountSets,
          operationTypes: state.operationTypes,
          reorderLevels: state.reorderLevels,
        }).to_account;
      },
      getOptions: (row) =>
        filterAccountsForTransaction(state.accounts, state.accountSets, row?.transaction_type, "to", {
          operationTypes: state.operationTypes,
        }).map((acc) => ({
          value: acc.id,
          label: acc.name,
        })),
      getPlaceholder: (row) => (row?.transaction_type ? "اختر إلى حساب..." : "اختر نوع العملية أولاً..."),
      isReadOnly: (row) => !row?.transaction_type,
      carryOver: true,
      inlineCreate: createInlineCreateConfig({
        entity: "account",
        label: "إضافة حساب وجهة",
        getContext: ({ rowData }) => ({
          accounts: state.accounts,
          accountSets: state.accountSets,
          allowedSetIds: getAllowedAccountSetIdsForTransaction(rowData?.transaction_type, "to", {
            operationTypes: state.operationTypes,
          }),
          sideLabel: "إلى حساب",
          onMasterDataChanged: pageHandleMasterDataChanged,
        }),
        onCreated: ({ record, select, rowData }) => {
          if (!record?.id) return;
          if (!state.accounts.some((a) => a.id === record.id)) state.accounts.push(record);
          syncOptions();
          const allowed = getAllowedAccountSetIdsForTransaction(rowData?.transaction_type, "to", {
            operationTypes: state.operationTypes,
          });
          if (!allowed || allowed.includes(record.account_set)) {
            select?.setValue(record.id, { emit: true });
          }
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
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          units: state.units,
          uomGroups: state.uomGroups,
          relations: state.itemUnitsRelations,
          onMasterDataChanged: pageHandleMasterDataChanged,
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
      getOptions: (row) => {
        const linked = getItemLinkedUnitRelations(state.itemUnitsRelations, row?.item);
        return linked.map((r) => ({
          value: r.unit,
          label: `${getUnitNameById(r.unit, r.expand?.unit)} (×${formatNumber(r.conversion_factor, 4)})`,
        }));
      },
      getPlaceholder: (row) => {
        if (!row?.item) return "اختر الصنف أولاً...";
        const linked = getItemLinkedUnitRelations(state.itemUnitsRelations, row.item);
        return linked.length === 0 ? "لا توجد وحدات مرتبطة" : "اختر الوحدة...";
      },
      isReadOnly: (row) => !row?.item,
      carryOver: false,
      inlineCreate: createInlineCreateConfig({
        entity: "itemUnitRelation",
        label: "إضافة / تعيين وحدة للصنف",
        getContext: ({ rowData }) => ({
          itemId: rowData?.item || "",
          item: state.items.find((i) => i.id === rowData?.item) || null,
          units: state.units,
          relations: state.itemUnitsRelations,
          onMasterDataChanged: pageHandleMasterDataChanged,
        }),
        onCreated: ({ record, select }) => {
          if (!record?.id) return;
          if (!state.itemUnitsRelations.some((r) => r.id === record.id)) {
            state.itemUnitsRelations.push(record);
          }
          syncOptions();
          if (record.unit) select?.setValue(record.unit, { emit: true });
        },
      }),
    },
    {
      key: "quantity",
      label: "الكمية",
      type: "number",
      required: true,
      placeholder: "10",
    },
    {
      key: "conversion_factor",
      label: "معامل التحويل",
      type: "number",
      readOnly: true,
      isCalculated: true,
      placeholder: "آلي",
    },
    {
      key: "total_quantity",
      label: "إجمالي الكمية",
      type: "number",
      readOnly: true,
      isCalculated: true,
      placeholder: "آلي",
    },
    {
      key: "price_list",
      label: "قائمة الأسعار",
      type: "enum",
      required: true,
      getOptions: (row) => {
        const rel = findItemUnitRelation(state.itemUnitsRelations, row?.item, row?.unit);
        return getAvailablePriceOptionsForRelation(rel).map((o) => ({
          value: o.value,
          label: o.isManual ? o.label : `${o.label} (${formatNumber(o.price, 2)})`,
        }));
      },
      defaultValue: "يدوي",
      placeholder: "قائمة الأسعار...",
      carryOver: true,
    },
    {
      key: "unit_price",
      label: "سعر الوحدة",
      type: "number",
      required: false,
      isReadOnly: (row) => Boolean(row?.price_list && row.price_list !== "يدوي"),
      placeholder: "يدوي / آلي",
    },
    {
      key: "total_price",
      label: "إجمالي السعر",
      type: "number",
      readOnly: true,
      isCalculated: true,
      placeholder: "آلي",
    },
    {
      key: "status",
      label: "الحالة",
      type: "enum",
      required: true,
      options: TRANSACTION_STATUSES.filter((s) => s.value !== "ملغى"),
      defaultValue: "معتمد",
      placeholder: "الحالة...",
      carryOver: true,
    },
    {
      key: "transaction_number",
      label: "رقم العملية",
      type: "text",
      required: false,
      maxLength: 60,
      placeholder: "آلي إذا تُرك فارغاً",
      carryOver: true,
    },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      maxLength: 500,
      placeholder: "ملاحظات اختيارية",
      carryOver: true,
    },
  ];

  const dataTable = createDataTable({
    id: "daily-transactions",
    title: "دفتر الحركات اليومية",
    icon: "swap",
    itemLabel: "حركة",
    searchPlaceholder: "ابحث برقم العملية أو الصنف أو الحساب أو الملاحظات... (اضغط /)",
    searchInputId: "daily-transactions-search-input",
    defaultSort: { key: "transaction_date", direction: "desc" },
    columns: transactionColumns,
    isRowInactive: (rec) => rec.status === "ملغى",
    detailShowStatusBadge: false,
    detailTitle: (rec) => getItemName(rec) || rec.transaction_number || "تفاصيل الحركة",
    detailMeta: (rec) => {
      const counts = getInvoiceLineCounts();
      const lineCount = counts.get(normalizeText(rec.transaction_number)) || 1;
      return el("span", { className: "invoice-no-with-count" }, [
        el("span", { text: "رقم العملية:" }),
        el("strong", { className: "ltr-num", text: rec.transaction_number || "—" }),
        el("span", { text: "•" }),
        el("span", { className: "ltr-num", text: formatDateDmy(rec.transaction_date) || "—" }),
        lineCount > 1
          ? el("span", { className: "tx-invoice-badge", text: `${formatNumber(lineCount, 0)} بنود بالفاتورة` })
          : null,
      ]);
    },
    detailBadges: (rec) => [
      renderTransactionTypeBadge(rec.transaction_type),
      renderStatusBadge(rec.status),
      rec.reversed_transaction
        ? el("span", { className: "tx-invoice-badge", text: "حركة عكسية" })
        : null,
    ].filter(Boolean),
    detailAccentTone: (rec) =>
      rec.status === "ملغى" ? "danger" : rec.status === "مسودة" ? "warning" : "success",
    detailHero: (rec) => {
      const baseUnit = getBaseUnitNameForItem(rec.item);
      return {
        label: "إجمالي قيمة الحركة",
        value: renderCurrency(rec.total_price ?? 0),
        sub: `${formatNumber(rec.quantity ?? 0, 4)} ${getUnitName(rec)} × ${formatCurrency(rec.unit_price ?? 0)} (${rec.price_list || "يدوي"})`,
        asideLabel: "إجمالي الكمية الأساسية",
        asideValue: el("span", { className: "qty-with-unit" }, [
          el("span", { className: "ltr-num", text: formatNumber(rec.total_quantity ?? 0, 4) }),
          baseUnit ? el("span", { className: "qty-unit-name", text: baseUnit }) : null,
        ]),
        asideSub: `معامل التحويل: ${formatNumber(rec.conversion_factor ?? 1, 4)}`,
        tone: rec.status === "ملغى" ? "danger" : rec.status === "مسودة" ? "warning" : "default",
      };
    },
    detailSections: (rec) => {
      const baseUnit = getBaseUnitNameForItem(rec.item);
      return [
        {
          type: "route",
          title: "مسار الحركة",
          fromLabel: "من حساب (المصدر)",
          fromValue: getAccountName(rec.from_account, rec.expand?.from_account),
          toLabel: "إلى حساب (الوجهة)",
          toValue: getAccountName(rec.to_account, rec.expand?.to_account),
        },
        {
          type: "metrics",
          title: "الكميات والتسعير",
          items: [
            {
              label: "الكمية المدخلة",
              value: `${formatNumber(rec.quantity ?? 0, 4)} ${getUnitName(rec)}`,
              sub: `معامل التحويل: ${formatNumber(rec.conversion_factor ?? 1, 4)}`,
            },
            {
              label: "إجمالي الكمية",
              value: baseUnit ? `${formatNumber(rec.total_quantity ?? 0, 4)} ${baseUnit}` : formatNumber(rec.total_quantity ?? 0, 4),
              sub: `الوحدة: ${getUnitName(rec)}`,
            },
            {
              label: "سعر الوحدة",
              value: renderCurrency(rec.unit_price ?? 0),
              sub: `قائمة الأسعار: ${rec.price_list || "—"}`,
            },
            {
              label: "إجمالي السعر",
              value: renderCurrency(rec.total_price ?? 0),
              accent: true,
            },
          ],
        },
        rec.cancel_reason
          ? { type: "notes", title: "سبب الإلغاء الموثق", tone: "danger", value: rec.cancel_reason }
          : null,
        rec.reversed_transaction
          ? {
              type: "grid",
              title: "المرجع المحاسبي",
              fields: [
                {
                  label: "مرجع الحركة المعكوسة",
                  value: el("span", { className: "ltr-num", text: rec.reversed_transaction }),
                  fullWidth: true,
                },
              ],
            }
          : null,
        {
          type: "notes",
          title: "الملاحظات",
          value: rec.notes || "لا توجد ملاحظات مسجلة.",
        },
        {
          type: "audit",
          items: [
            { icon: "clock", label: "تاريخ الإضافة", value: formatDateTime(rec.created) },
            { icon: "clock", label: "آخر تحديث", value: formatDateTime(rec.updated) },
          ],
        },
      ].filter(Boolean);
    },
    detailFields: (rec) => {
      const counts = getInvoiceLineCounts();
      const lineCount = counts.get(normalizeText(rec.transaction_number)) || 1;
      const baseUnit = getBaseUnitNameForItem(rec.item);
      return [
        {
          label: "رقم العملية",
          value: el("span", { className: "invoice-no-with-count" }, [
            el("strong", { className: "ltr-num", text: rec.transaction_number || "—" }),
            lineCount > 1
              ? el("span", {
                  className: "invoice-lines-count",
                  text: ` (${formatNumber(lineCount, 0)} بنود في الفاتورة)`,
                })
              : null,
          ]),
        },
        { label: "التاريخ", value: el("span", { className: "ltr-num", text: formatDateDmy(rec.transaction_date) || "—" }) },
        { label: "نوع العملية", value: renderTransactionTypeBadge(rec.transaction_type) },
        { label: "الحالة", value: renderStatusBadge(rec.status) },
        {
          label: "من حساب (المصدر)",
          value: el("strong", { text: getAccountName(rec.from_account, rec.expand?.from_account) }),
        },
        {
          label: "إلى حساب (الوجهة)",
          value: el("strong", { text: getAccountName(rec.to_account, rec.expand?.to_account) }),
        },
        { label: "الصنف", value: el("strong", { text: getItemName(rec) }) },
        { label: "الوحدة", value: getUnitName(rec) },
        {
          label: "الكمية المدخلة",
          value: el("span", { className: "qty-with-unit" }, [
            el("span", { className: "ltr-num", text: formatNumber(rec.quantity ?? 0, 4) }),
            el("span", { className: "qty-unit-name", text: getUnitName(rec) }),
          ]),
        },
        {
          label: "معامل التحويل",
          value: el("span", { className: "ltr-num", text: formatNumber(rec.conversion_factor ?? 1, 6) }),
        },
        {
          label: "إجمالي الكمية",
          value: el("strong", { className: "qty-with-unit" }, [
            el("span", { className: "ltr-num", text: formatNumber(rec.total_quantity ?? 0, 6) }),
            baseUnit ? el("span", { className: "qty-unit-name", text: baseUnit }) : null,
          ]),
        },
        { label: "قائمة الأسعار", value: rec.price_list || "—" },
        {
          label: "سعر الوحدة",
          value: renderCurrency(rec.unit_price ?? 0),
        },
        {
          label: "إجمالي السعر",
          value: renderCurrency(rec.total_price ?? 0, { strong: true }),
        },
        rec.cancel_reason ? { label: "سبب الإلغاء الموثق", value: rec.cancel_reason, fullWidth: true } : null,
        rec.reversed_transaction
          ? { label: "مرجع الحركة المعكوسة", value: el("span", { className: "ltr-num", text: rec.reversed_transaction }) }
          : null,
        { label: "الملاحظات", value: rec.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
        { label: "تاريخ التسجيل", value: formatDateTime(rec.created) },
        { label: "آخر تحديث", value: formatDateTime(rec.updated) },
      ].filter(Boolean);
    },
    getRowActions: (rec) => {
      const actions = [];
      if (rec.status === "مسودة") {
        actions.push(
          {
            id: "approve",
            label: "اعتماد الحركة",
            icon: "checkCircle",
            onSelect: () => handleApproveDraft(rec),
          },
          {
            id: "edit",
            label: "تعديل المسودة",
            icon: "edit",
            onSelect: () => openTransactionFormModal(rec),
          },
          {
            id: "cancelDoc",
            label: "إلغاء موثق (مع سبب)",
            icon: "close",
            danger: true,
            onSelect: () => openDocumentedCancelModal(rec),
          }
        );
      }

      if (rec.status !== "ملغى") {
        actions.push({
          id: "addSameInvoice",
          label: "إضافة صنف لنفس الفاتورة",
          icon: "plus",
          onSelect: () => openTransactionFormModal(null, { sameInvoiceFrom: rec }),
        });
      }

      if (rec.transaction_number && typeof navigate === "function") {
        actions.push({
          id: "openFullVoucher",
          label: "فتح الفاتورة كاملة",
          icon: "receipt",
          onSelect: () => {
            try {
              sessionStorage.setItem(
                PENDING_VOUCHER_ACTION_KEY,
                JSON.stringify({ transactionNumber: rec.transaction_number, mode: "view" })
              );
            } catch (_) {
              // ignore storage errors
            }
            navigate("vouchers");
          },
        });
      }

      if (rec.status === "معتمد") {
        if (!hasActiveReversal(rec.id)) {
          actions.push({
            id: "reverse",
            label: "إنشاء حركة عكسية (Reversal)",
            icon: "swap",
            overflow: true,
            onSelect: () => openReversalModal(rec),
          });
        }
      }

      actions.push({
        id: "duplicate",
        label: "نسخ كمسودة جديدة",
        icon: "copy",
        onSelect: () => openTransactionFormModal(null, { duplicateFrom: rec }),
      });

      if (rec.status === "مسودة") {
        actions.push({
          id: "delete",
          label: "حذف المسودة",
          icon: "trash",
          danger: true,
          dividerBefore: true,
          onSelect: () => handleDeleteRecord(rec),
        });
      }
      return actions;
    },
    renderCard: (rec, { actionMenuButton, cardCheckbox, isInactive, isSelected }) => {
      const counts = getInvoiceLineCounts();
      const lineCount = counts.get(normalizeText(rec.transaction_number)) || 1;
      const fromName = getAccountName(rec.from_account, rec.expand?.from_account);
      const toName = getAccountName(rec.to_account, rec.expand?.to_account);
      const baseUnit = getBaseUnitNameForItem(rec.item);
      const showBaseTotal = Number(rec.conversion_factor) !== 1;
      const statusToneClass =
        rec.status === "مسودة"
          ? "tx-card--draft"
          : rec.status === "ملغى"
            ? "tx-card--cancelled"
            : "tx-card--approved";

      return el(
        "article",
        {
          className: `data-card tx-card ${statusToneClass} ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
          title: "اضغط لعرض التفاصيل والإجراءات",
        },
        [
          el("div", { className: "data-card-head" }, [
            el("div", { className: "data-card-head-main" }, [
              cardCheckbox,
              el("div", { className: "data-card-title-block" }, [
                el("div", { className: "data-card-title-row" }, [
                  el("strong", { className: "data-card-title", text: getItemName(rec) }),
                  lineCount > 1
                    ? el("span", { className: "tx-invoice-badge", text: `${formatNumber(lineCount, 0)} بنود` })
                    : null,
                  rec.reversed_transaction
                    ? el("span", { className: "tx-invoice-badge", text: "عكسية" })
                    : null,
                ]),
                el("div", { className: "tx-card-subtitle-row" }, [
                  el("span", { className: "ltr-num tx-card-doc-no", text: rec.transaction_number || "—" }),
                  el("span", { className: "tx-card-dot", text: "•" }),
                  el("span", { className: "ltr-num", text: formatDateDmy(rec.transaction_date) || "—" }),
                ]),
              ]),
            ]),
            el("div", { className: "data-card-menu" }, [actionMenuButton]),
          ]),
          el("div", { className: "data-card-body tx-card-body" }, [
            el("div", { className: "tx-card-badges-row" }, [
              renderTransactionTypeBadge(rec.transaction_type),
              renderStatusBadge(rec.status),
            ]),
            el("div", { className: "tx-card-flow-box" }, [
              el("div", { className: "tx-card-account-col" }, [
                el("span", { className: "tx-card-account-label", text: "من" }),
                el("span", { className: "tx-card-account-name", text: fromName }),
              ]),
              el("span", { className: "tx-card-flow-sep", text: "←" }),
              el("div", { className: "tx-card-account-col" }, [
                el("span", { className: "tx-card-account-label", text: "إلى" }),
                el("strong", { className: "tx-card-account-name", text: toName }),
              ]),
            ]),
            el("div", { className: "tx-card-metrics-grid" }, [
              el("div", { className: "tx-card-metric" }, [
                el("span", { className: "tx-card-metric-label", text: "الكمية" }),
                el("strong", { className: "tx-card-metric-val qty-with-unit" }, [
                  el("span", { className: "ltr-num", text: formatNumber(rec.quantity ?? 0, 4) }),
                  el("span", { className: "qty-unit-name", text: getUnitName(rec) }),
                ]),
                showBaseTotal
                  ? el("span", { className: "tx-card-metric-sub" }, [
                      el("span", { text: "الإجمالي: " }),
                      el("span", { className: "ltr-num", text: formatNumber(rec.total_quantity ?? 0, 4) }),
                      baseUnit ? el("span", { text: ` ${baseUnit}` }) : null,
                    ])
                  : null,
              ]),
              el("div", { className: "tx-card-metric" }, [
                el("span", { className: "tx-card-metric-label", text: "سعر الوحدة" }),
                el("strong", {
                  className: "tx-card-metric-val ltr-num",
                  text: formatNumber(rec.unit_price ?? 0, 2),
                }),
                el("span", { className: "tx-card-metric-sub", text: rec.price_list || "—" }),
              ]),
              el("div", { className: "tx-card-metric tx-card-metric--highlight" }, [
                el("span", { className: "tx-card-metric-label", text: "الإجمالي" }),
                renderCurrency(rec.total_price ?? 0, { strong: true, className: "tx-card-metric-val" }),
              ]),
            ]),
            rec.cancel_reason
              ? el("p", { className: "tx-card-note tx-card-note--danger", text: `سبب الإلغاء: ${rec.cancel_reason}` })
              : rec.notes
                ? el("p", { className: "tx-card-note", text: rec.notes })
                : null,
          ]),
          el("div", { className: "data-card-footer" }, [
            el("span", { className: "item-set-notes-text", text: `معامل التحويل: ${formatNumber(rec.conversion_factor ?? 1, 4)}` }),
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
      canEdit: (selectedRows) => getDailyTransactionsBulkEditGuard(selectedRows),
      fields: [
        { key: "transaction_date", label: "التاريخ", type: "date" },
        { key: "transaction_type", label: "نوع العملية", type: "enum", options: operationTypeSelectOptions },
        {
          key: "from_account",
          label: "من حساب",
          type: "enum",
          getOptions: (selectedRows, draft) => {
            const types = new Set(
              draft?.transaction_type
                ? [draft.transaction_type]
                : selectedRows.map((r) => r.transaction_type).filter(Boolean)
            );
            let candidates = state.accounts.filter((a) => a.is_active !== false);
            for (const txType of types) {
              const allowed = new Set(
                filterAccountsForTransaction(state.accounts, state.accountSets, txType, "from", {
                  operationTypes: state.operationTypes,
                }).map((a) => a.id)
              );
              candidates = candidates.filter((a) => allowed.has(a.id));
            }
            return candidates.map((a) => ({ value: a.id, label: getAccountOptionLabel(a) }));
          },
        },
        {
          key: "to_account",
          label: "إلى حساب",
          type: "enum",
          getOptions: (selectedRows, draft) => {
            const types = new Set(
              draft?.transaction_type
                ? [draft.transaction_type]
                : selectedRows.map((r) => r.transaction_type).filter(Boolean)
            );
            let candidates = state.accounts.filter((a) => a.is_active !== false);
            for (const txType of types) {
              const allowed = new Set(
                filterAccountsForTransaction(state.accounts, state.accountSets, txType, "to", {
                  operationTypes: state.operationTypes,
                }).map((a) => a.id)
              );
              candidates = candidates.filter((a) => allowed.has(a.id));
            }
            return candidates.map((a) => ({ value: a.id, label: getAccountOptionLabel(a) }));
          },
        },
        {
          key: "status",
          label: "حالة الاعتماد",
          type: "enum",
          options: TRANSACTION_STATUSES.filter((s) => s.value !== "ملغى"),
        },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
      ],
      validate: (patch, selectedRows) =>
        validateDailyTransactionsBulkEdit(patch, selectedRows, {
          relations: state.itemUnitsRelations,
          accounts: state.accounts,
          accountSets: state.accountSets,
          operationTypes: state.operationTypes,
          records: state.records,
          items: state.items,
        }),
      onSave: async ({ selectedRows, patch }) => {
        const guard = getDailyTransactionsBulkEditGuard(selectedRows);
        if (guard) {
          throw new Error(guard);
        }
        let updated = 0;
        let failed = 0;
        // Apply in date order so a batch containing a receipt and a later
        // issue from it validates against the server ledger correctly.
        // Within one date, apply the earliest-created line first so a
        // uniform invoice-header change (date/type/accounts) moves the
        // group's canonical line before its siblings are checked against it.
        const orderedRows = [...selectedRows].sort(
          (a, b) =>
            (toIsoDateString(a.transaction_date) || "").localeCompare(toIsoDateString(b.transaction_date) || "") ||
            String(a.created || "").localeCompare(String(b.created || ""))
        );
        for (const rec of orderedRows) {
          if (rec.status !== "مسودة") {
            failed++;
            continue;
          }
          try {
            await dailyTransactionsService.update(
              rec.id,
              {
                transaction_date: "transaction_date" in patch ? patch.transaction_date : rec.transaction_date,
                transaction_number: rec.transaction_number,
                transaction_type: "transaction_type" in patch ? patch.transaction_type : rec.transaction_type,
                from_account: "from_account" in patch ? patch.from_account : rec.from_account,
                to_account: "to_account" in patch ? patch.to_account : rec.to_account,
                item: rec.item,
                unit: rec.unit,
                quantity: rec.quantity,
                price_list: rec.price_list,
                unit_price: rec.unit_price,
                status: "status" in patch ? patch.status : rec.status,
                notes: "notes" in patch ? patch.notes : rec.notes || "",
                cancel_reason: rec.cancel_reason || "",
                reversed_transaction: rec.reversed_transaction || "",
              },
              state.itemUnitsRelations,
              rec
            );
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
            ? `تم تحديث ${formatNumber(updated, 0)} حركة وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} حركة بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    canBulkDelete: (selectedRows) => getDailyTransactionsBulkDeleteGuard(selectedRows),
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let skippedLocked = 0;
      let failed = 0;
      for (const rec of selectedRows) {
        if (rec.status !== "مسودة") {
          skippedLocked++;
          continue;
        }
        try {
          await dailyTransactionsService.remove(rec.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadData();
      if (skippedLocked > 0 && deleted === 0) {
        showToast("الحركات المعتمدة والملغاة لا يمكن حذفها مباشرة؛ يمكن حذف المسودات فقط.", "warning");
        return;
      }
      showToast(
        skippedLocked > 0 || failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} مسودة، وتُرك ${formatNumber(skippedLocked + failed, 0)} سجل محمي/تعذر حذفه.`
          : `تم حذف ${formatNumber(deleted, 0)} مسودة بنجاح.`,
        skippedLocked > 0 || failed > 0 ? "warning" : "success"
      );
    },
    excel: {
      filePrefix: "daily-transactions",
      sheetName: "الحركات اليومية",
      importTitle: "استيراد الحركات اليومية من Excel",
      columns: excelColumns,
      templateRows: [
        {
          transaction_date: formatDateDmy(getTodayIsoDate()),
          from_account: state.accounts[2]?.id || state.accounts[0]?.id || "",
          to_account: state.accounts[0]?.id || "",
          item: state.items[0]?.id || "",
          unit: state.itemUnitsRelations[0]?.unit || state.units[0]?.id || "",
          quantity: 10,
          price_list: "سعر شراء",
          unit_price: "",
          status: "معتمد",
          notes: "اترك رقم العملية فارغاً للتوليد الآلي أو كرره لربط الفاتورة",
          transaction_type: "شراء",
          transaction_number: "",
        },
      ],
      // Matching order: the stable record id when the sheet carries it
      // (exported sheets include the id column), otherwise the composite
      // fallback key (number + date + type + accounts + item + unit,
      // excluding mutable quantity) — this is what enables update mode.
      findExisting: (record, list) => findMatchingTransactionRecord(record, list),
      validateRecord: (record, _list, editingId, importContext) => {
        const existing = editingId ? state.records.find((r) => r.id === editingId) || null : null;
        // A sheet id is authoritative identity: if it matches no stored
        // record the row refers to a deleted/foreign record, so reject it
        // instead of creating a duplicate or matching a different record
        // by composite fallback.
        const sheetId = normalizeText(record?.id);
        if (
          !existing &&
          sheetId &&
          !sheetId.startsWith("__pending_") &&
          !state.records.some((r) => r && normalizeText(r.id) === sheetId)
        ) {
          return "المعرّف في هذا الصف لا يطابق أي حركة موجودة (ربما حُذفت)؛ لم يتم إنشاء الصف كحركة جديدة.";
        }
        // Restore stored fields the sheet cannot carry:
        // - reversed_transaction has no Excel column at all, so a row that
        //   does not carry it keeps the stored link;
        // - cancel_reason is restored only when its column was omitted
        //   from the import mapping — a mapped column left blank in the
        //   sheet stays blank (intentional), it is never overridden.
        const effectiveRecord = existing ? { ...record } : record;
        if (existing && !Object.prototype.hasOwnProperty.call(record, "reversed_transaction")) {
          effectiveRecord.reversed_transaction = existing.reversed_transaction || "";
        }
        if (
          existing &&
          importContext?.mapping &&
          importContext.mapping.cancel_reason === undefined
        ) {
          effectiveRecord.cancel_reason = existing.cancel_reason || "";
        }
        // Ambiguous composite key: several stored records match this row,
        // so writing to any one of them could corrupt the wrong record.
        if (existing && findMatchingTransactionRecords(effectiveRecord, state.records).length > 1) {
          return "تعذر تحديد الحركة المقصودة من هذا الصف: توجد أكثر من حركة مطابقة لنفس رقم العملية والتاريخ والحسابات والصنف والوحدة، فلم يتم التحديث.";
        }
        // Unchanged locked (approved/cancelled) rows round-tripping through
        // Excel are skipped instead of being rejected as edits
        if (existing && isUnchangedLockedTransactionRecord(effectiveRecord, existing)) return null;
        return validateDailyTransactionPayload(effectiveRecord, state.itemUnitsRelations, editingId, existing, {
          accounts: state.accounts,
          accountSets: state.accountSets,
          operationTypes: state.operationTypes,
          records: state.records,
          items: state.items,
        });
      },
      onCreateRow: (record) => dailyTransactionsService.create(record, state.itemUnitsRelations),
      onUpdateRow: (id, record, importContext) => {
        const existing = state.records.find((r) => r.id === id) || null;
        const effectiveRecord = existing ? { ...record } : record;
        if (existing && !Object.prototype.hasOwnProperty.call(record, "reversed_transaction")) {
          effectiveRecord.reversed_transaction = existing.reversed_transaction || "";
        }
        if (
          existing &&
          importContext?.mapping &&
          importContext.mapping.cancel_reason === undefined
        ) {
          effectiveRecord.cancel_reason = existing.cancel_reason || "";
        }
        // Returning null signals "no-op skip" to the importer (see
        // excelModal): the row is reported as skipped, not updated.
        if (existing && isUnchangedLockedTransactionRecord(effectiveRecord, existing)) return null;
        return dailyTransactionsService.update(id, effectiveRecord, state.itemUnitsRelations, existing);
      },
      onImportComplete: () => loadData(),
      missingEntities: {
        getSources: () => ({
          operationTypes: state.operationTypes,
          accounts: state.accounts,
          accountSets: state.accountSets,
          items: state.items,
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          uomGroups: state.uomGroups,
          units: state.units,
          itemUnitsRelations: state.itemUnitsRelations,
        }),
        fields: [
          { key: "transaction_type", label: "نوع العملية", entity: "operationType", valueType: "name" },
          {
            key: "from_account",
            label: "من حساب",
            entity: "account",
            getAllowedSetIds: (rowValues) =>
              getAllowedAccountSetIdsForTransaction(rowValues?.transaction_type, "from", {
                operationTypes: state.operationTypes,
              }),
          },
          {
            key: "to_account",
            label: "إلى حساب",
            entity: "account",
            getAllowedSetIds: (rowValues) =>
              getAllowedAccountSetIdsForTransaction(rowValues?.transaction_type, "to", {
                operationTypes: state.operationTypes,
              }),
          },
          { key: "item", label: "الصنف", entity: "item", unitFieldKey: "unit" },
          { key: "unit", label: "الوحدة", entity: "unit" },
        ],
        relationPairs: [
          {
            itemFieldKey: "item",
            unitFieldKey: "unit",
            priceFieldKey: "unit_price",
            priceListKey: "price_list",
            label: "علاقة الصنف بالوحدة",
          },
        ],
        onEntitiesResolved: () => syncOptions(),
      },
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — الحركات اليومية",
      fields: quickEntryFields,
      concurrency: 1,
      missingEntities: {
        getSources: () => ({
          operationTypes: state.operationTypes,
          accounts: state.accounts,
          accountSets: state.accountSets,
          items: state.items,
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          uomGroups: state.uomGroups,
          units: state.units,
          itemUnitsRelations: state.itemUnitsRelations,
        }),
        fields: [
          { key: "transaction_type", label: "نوع العملية", entity: "operationType", valueType: "name" },
          {
            key: "from_account",
            label: "من حساب",
            entity: "account",
            getAllowedSetIds: (rowValues) =>
              getAllowedAccountSetIdsForTransaction(rowValues?.transaction_type, "from", {
                operationTypes: state.operationTypes,
              }),
          },
          {
            key: "to_account",
            label: "إلى حساب",
            entity: "account",
            getAllowedSetIds: (rowValues) =>
              getAllowedAccountSetIdsForTransaction(rowValues?.transaction_type, "to", {
                operationTypes: state.operationTypes,
              }),
          },
          { key: "item", label: "الصنف", entity: "item", unitFieldKey: "unit" },
          { key: "unit", label: "الوحدة", entity: "unit" },
        ],
        relationPairs: [
          {
            itemFieldKey: "item",
            unitFieldKey: "unit",
            priceFieldKey: "unit_price",
            priceListKey: "price_list",
            label: "علاقة الصنف بالوحدة",
          },
        ],
        onEntitiesResolved: () => syncOptions(),
      },
      onFieldChange: (rowData, changedKey) => {
        syncQuickEntryTransactionRow(rowData, changedKey, state.itemUnitsRelations, {
          accounts: state.accounts,
          accountSets: state.accountSets,
          operationTypes: state.operationTypes,
          reorderLevels: state.reorderLevels,
          applySmartDefaults: true,
        });
      },
      validate: (record) =>
        validateDailyTransactionPayload(record, state.itemUnitsRelations, null, null, {
          accounts: state.accounts,
          accountSets: state.accountSets,
          operationTypes: state.operationTypes,
          records: state.records,
          items: state.items,
        }),
      onCreateRow: (record) => dailyTransactionsService.create(record, state.itemUnitsRelations),
      onComplete: () => loadData(),
    },
    primaryAction: {
      label: "تسجيل حركة يومية",
      icon: "plus",
      onClick: () => openTransactionFormModal(null),
    },
    onRefresh: () => loadData(),
    emptyTitle: "لا توجد حركات يومية مسجلة حتى الآن. ابدأ بتسجيل أول حركة شراء أو بيع أو إنتاج.",
    emptyFilteredTitle: "لا توجد حركات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "تسجيل أول حركة يومية",
    onCreateEmpty: () => openTransactionFormModal(null),
    onRetry: () => loadData(),
  });

  const balanceHealthOptions = [
    { value: "negative_error", label: "خطأ: رصيد سالب" },
    { value: "critical", label: "حرج / نفاد" },
    { value: "warning", label: "تحت حد الطلب" },
    { value: "ok", label: "رصيد سليم" },
  ];

  const balancesColumns = [
    {
      key: "warehouse_name",
      label: "المخزن",
      type: "enum",
      primary: true,
      filterValue: (b) => b.warehouse,
      filterOptions: warehouseFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (b) => el("strong", { text: b.warehouse_name }),
    },
    {
      key: "item_name",
      label: "الصنف",
      type: "enum",
      filterValue: (b) => b.item,
      filterOptions: itemFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (b) => el("strong", { text: b.item_name }),
    },
    {
      key: "base_unit_name",
      label: "الوحدة الأساسية",
      type: "text",
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (b) => el("span", { className: "item-type-pill", text: b.base_unit_name }),
    },
    {
      key: "incoming_base",
      label: "إجمالي الوارد (أساسي)",
      type: "number",
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (b) => el("span", { className: "ltr-num", text: formatNumber(b.incoming_base, 4) }),
    },
    {
      key: "outgoing_base",
      label: "إجمالي المنصرف (أساسي)",
      type: "number",
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (b) => el("span", { className: "ltr-num", text: formatNumber(b.outgoing_base, 4) }),
    },
    {
      key: "net_balance_base",
      label: "الرصيد الصافي (أساسي)",
      type: "number",
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (b) =>
        el("strong", {
          className: `ltr-num ${b.is_negative ? "badge-alert-critical" : "tx-total-value"}`,
          style: b.is_negative ? "padding: 0.12rem 0.45rem; border-radius: 999px;" : "",
          text: formatNumber(b.net_balance_base, 4),
        }),
    },
    {
      key: "reorder_point_base",
      label: "حد الطلب (أساسي)",
      type: "number",
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (b) =>
        b.reorder_point_base !== null
          ? el("span", { className: "ltr-num", text: formatNumber(b.reorder_point_base, 2) })
          : el("span", { className: "item-set-notes-empty", text: "غير معيّن" }),
    },
    {
      key: "health",
      label: "حالة الرصيد",
      type: "enum",
      quickFilter: true,
      quickFilterAllLabel: "كل حالات الرصيد",
      filterOptions: balanceHealthOptions,
      accessor: (b) => b.health_label,
      filterValue: (b) => b.health,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (b) => {
        const cls =
          b.health === "negative_error" || b.health === "critical"
            ? "badge-alert-critical"
            : b.health === "warning"
              ? "badge-alert-warning"
              : "badge-alert-ok";
        return el("span", { className: `badge ${cls}` }, [
          el("span", { className: "badge-alert-dot", "aria-hidden": "true" }),
          el("span", { text: b.health_label }),
        ]);
      },
    },
  ];

  const balancesTable = createDataTable({
    id: "daily-transactions-balances",
    title: "أرصدة المخازن والجرد (بالوحدة الأساسية)",
    icon: "warehouse",
    itemLabel: "رصيد صنف",
    searchPlaceholder: "ابحث باسم المخزن أو الصنف... (اضغط /)",
    columns: balancesColumns,
    getRowClassName: (b) =>
      b.is_negative || b.health === "critical"
        ? "row-alert-critical"
        : b.health === "warning"
          ? "row-alert-warning"
          : "",
    detailTitle: (b) => `${b.item_name} — ${b.warehouse_name}`,
    detailMeta: (b) => `${b.warehouse_name} • الوحدة الأساسية: ${b.base_unit_name}`,
    detailBadges: (b) => {
      const cls =
        b.health === "negative_error" || b.health === "critical"
          ? "badge-alert-critical"
          : b.health === "warning"
            ? "badge-alert-warning"
            : "badge-alert-ok";
      return [
        el("span", { className: `badge ${cls}` }, [
          el("span", { className: "badge-alert-dot", "aria-hidden": "true" }),
          el("span", { text: b.health_label }),
        ]),
      ];
    },
    detailAccentTone: (b) =>
      b.is_negative || b.health === "critical" ? "danger" : b.health === "warning" ? "warning" : "success",
    detailHero: (b) => ({
      label: "الرصيد الصافي (الوارد − المنصرف)",
      value: `${formatNumber(b.net_balance_base, 4)} ${b.base_unit_name}`,
      sub: `${formatNumber(b.approved_tx_count, 0)} حركة معتمدة على هذا المخزن`,
      asideLabel: "حد الطلب",
      asideValue: b.reorder_point_base !== null ? `${formatNumber(b.reorder_point_base, 2)} ${b.base_unit_name}` : "غير معيّن",
      tone: b.is_negative || b.health === "critical" ? "danger" : b.health === "warning" ? "warning" : "default",
    }),
    detailSections: (b) => [
      {
        type: "metrics",
        title: "تحليل الرصيد المخزني",
        items: [
          { label: "إجمالي الوارد المعتمد", value: formatNumber(b.incoming_base, 4), sub: b.base_unit_name },
          { label: "إجمالي المنصرف المعتمد", value: formatNumber(b.outgoing_base, 4), sub: b.base_unit_name },
          { label: "الرصيد الصافي", value: formatNumber(b.net_balance_base, 4), sub: b.base_unit_name, accent: true },
          {
            label: "الرصيد بحدود الطلب",
            value: b.synced_current_stock !== null ? formatNumber(b.synced_current_stock, 4) : "غير مرتبط",
          },
        ],
      },
      b.is_negative
        ? {
            type: "notes",
            title: "تشخيص الخطأ والإجراء المقترح",
            tone: "danger",
            value: "الرصيد بالسالب لأن المنصرف يتجاوز الوارد المعتمد. راجع حركات الصرف من هذا المخزن أو قم بعمل حركة تسوية جردية.",
          }
        : null,
    ].filter(Boolean),
    detailFields: (b) => [
      { label: "المخزن", value: el("strong", { text: b.warehouse_name }) },
      { label: "الصنف", value: el("strong", { text: b.item_name }) },
      { label: "الوحدة الأساسية", value: b.base_unit_name },
      { label: "حالة الرصيد", value: b.health_label },
      { label: "إجمالي الوارد المعتمد", value: el("span", { className: "ltr-num", text: formatNumber(b.incoming_base, 4) }) },
      { label: "إجمالي المنصرف المعتمد", value: el("span", { className: "ltr-num", text: formatNumber(b.outgoing_base, 4) }) },
      { label: "الرصيد الصافي (الوارد - المنصرف)", value: el("strong", { className: "ltr-num", text: formatNumber(b.net_balance_base, 4) }) },
      { label: "الرصيد المسجل بحدود الطلب", value: b.synced_current_stock !== null ? el("span", { className: "ltr-num", text: formatNumber(b.synced_current_stock, 4) }) : "غير مرتبط بحد طلب" },
      { label: "عدد الحركات المعتمدة", value: el("span", { className: "ltr-num", text: formatNumber(b.approved_tx_count, 0) }) },
      b.is_negative
        ? {
            label: "تشخيص الخطأ والإجراء المقترح",
            value: "الرصيد بالسالب لأن المنصرف يتجاوز الوارد المعتمد. راجع حركات الصرف من هذا المخزن أو قم بعمل حركة تسوية جردية.",
            fullWidth: true,
          }
        : null,
    ].filter(Boolean),
    getRowActions: (b) => [
      {
        id: "inspectTx",
        label: "مراجعة حركات الصنف والمخزن",
        icon: "search",
        onSelect: () => {
          state.activeTab = "ledger";
          dataTable.clearAllFilters();
          dataTable.setColumnFilter("item", { operator: "in", values: [b.item] });
          dataTable.setSearch(b.warehouse_name);
          render();
          showToast(`تم عرض حركات "${b.item_name}" المرتبطة بمخزن "${b.warehouse_name}".`, "info", 2500);
        },
      },
      {
        id: "adjust",
        label: b.is_negative ? "عمل تسوية جردية للعجز" : "تسجيل تسوية جردية",
        icon: "edit",
        onSelect: () =>
          openTransactionFormModal(null, {
            adjustmentPreset: {
              warehouse: b.warehouse,
              warehouseName: b.warehouse_name,
              item: b.item,
              itemName: b.item_name,
              deficitQty: b.is_negative ? Math.abs(b.net_balance_base) : 0,
            },
          }),
      },
    ],
    renderCard: (b, { actionMenuButton }) => {
      const cls =
        b.health === "negative_error" || b.health === "critical"
          ? "badge-alert-critical"
          : b.health === "warning"
            ? "badge-alert-warning"
            : "badge-alert-ok";
      const cardAlertCls =
        b.is_negative || b.health === "critical"
          ? "data-card--alert-critical"
          : b.health === "warning"
            ? "data-card--alert-warning"
            : "data-card--alert-ok";
      return el("article", { className: `data-card tx-card ${cardAlertCls}` }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            el("div", { className: "data-card-title-block" }, [
              el("strong", { className: "data-card-title", text: b.item_name }),
              el("div", { className: "tx-card-subtitle-row" }, [
                el("span", { text: b.warehouse_name }),
                el("span", { className: "tx-card-dot", text: "•" }),
                el("span", { text: b.base_unit_name }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body tx-card-body" }, [
          el("div", { className: "tx-card-badges-row" }, [
            el("span", { className: `badge ${cls}` }, [
              el("span", { className: "badge-alert-dot", "aria-hidden": "true" }),
              el("span", { text: b.health_label }),
            ]),
          ]),
          el("div", { className: "tx-card-metrics-grid" }, [
            el("div", { className: "tx-card-metric" }, [
              el("span", { className: "tx-card-metric-label", text: "الوارد المعتمد" }),
              el("strong", { className: "tx-card-metric-val ltr-num", text: formatNumber(b.incoming_base, 4) }),
            ]),
            el("div", { className: "tx-card-metric" }, [
              el("span", { className: "tx-card-metric-label", text: "المنصرف المعتمد" }),
              el("strong", { className: "tx-card-metric-val ltr-num", text: formatNumber(b.outgoing_base, 4) }),
            ]),
            el("div", { className: `tx-card-metric ${b.is_negative ? "tx-card-metric--danger" : "tx-card-metric--highlight"}` }, [
              el("span", { className: "tx-card-metric-label", text: "الرصيد الصافي" }),
              el("strong", { className: "tx-card-metric-val ltr-num", text: formatNumber(b.net_balance_base, 4) }),
            ]),
          ]),
        ]),
        el("div", { className: "data-card-footer" }, [
          el("span", {
            className: "item-set-notes-text",
            text: b.reorder_point_base !== null ? `حد الطلب: ${formatNumber(b.reorder_point_base, 2)}` : "حد الطلب: غير معيّن",
          }),
          el("span", { className: "data-card-details-hint" }, [
            el("span", { text: "التفاصيل" }),
            createIcon("chevronLeft", { size: 13 }),
          ]),
        ]),
      ]);
    },
    excel: {
      filePrefix: "warehouse-stock-balances",
      sheetName: "أرصدة المخازن والجرد",
      columns: balancesColumns,
    },
    pagination: {
      enabled: true,
      pageSize: 10,
      pageSizeOptions: [10, 25, 50, 100],
    },
    onRefresh: () => loadData(),
    emptyTitle: "لا توجد أرصدة مخزنية محتسبة بعد. تُحسب الأرصدة آلياً عند اعتماد حركات على المخازن.",
    emptyFilteredTitle: "لا توجد أرصدة مطابقة للبحث أو التصفية الحالية.",
    onRetry: () => loadData(),
  });

  const kpiSlot = el("div", { className: "page-kpi-slot" });
  const alertSlot = el("div");
  const presetsSlot = el("div");
  const tabsSlot = el("div");
  const contentSlot = el("div");
  let slotsMounted = false;

  function ensureSlots() {
    if (slotsMounted) return;
    container.replaceChildren(kpiSlot, alertSlot, presetsSlot, tabsSlot, contentSlot);
    slotsMounted = true;
  }

  function renderQuickPresetsBar() {
    if (state.activeTab !== "ledger") return null;

    const presets = (state.operationTypes || [])
      .filter((op) => op.is_active !== false && Boolean(op.is_quick_preset))
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ar"));

    if (presets.length === 0 && !state.loading && state.operationTypes.length === 0) {
      return null;
    }

    return el("section", { className: "tx-presets-bar", "aria-label": "اختصارات المستندات السريعة" }, [
      el("span", { className: "tx-presets-bar__label" }, [
        createIcon("spark", { size: 15 }),
        el("span", { text: "اختصارات سريعة:" }),
      ]),
      el("div", { className: "tx-presets-bar__buttons" }, [
        ...presets.map((op) => {
          const tone = op.tone || "adjustment";
          return el(
            "button",
            {
              type: "button",
              className: `tx-preset-btn tx-preset-btn--${tone}`,
              title: op.notes || `فتح مستند ${op.name} مع التعبئة التلقائية للحسابات والتسعير`,
              onClick: () => openTransactionFormModal(null, { quickPresetType: op.name }),
            },
            [
              el("span", { className: "tx-preset-dot", "aria-hidden": "true" }),
              el("span", { text: op.preset_label || op.name }),
            ]
          );
        }),
        el(
          "a",
          {
            href: "#vouchers",
            className: "btn btn-primary btn-sm",
            title: "فتح شاشة الفواتير متعددة البنود فائقة السرعة",
            onClick: (e) => {
              if (typeof navigate === "function") {
                e.preventDefault();
                navigate("vouchers");
              }
            },
          },
          [createIcon("receipt", { size: 14 }), el("span", { text: "فاتورة متعددة البنود" })]
        ),
        el(
          "a",
          {
            href: "#operation-types",
            className: "btn btn-ghost btn-sm tx-presets-bar__manage",
            title: "تخصيص أنواع العمليات والحسابات الافتراضية والاختصارات السريعة",
          },
          [createIcon("slidersHorizontal", { size: 14 }), el("span", { text: "إدارة القواعد" })]
        ),
      ]),
    ]);
  }

  function renderTabsBar() {
    const negativeCount = state.stockBalances.filter((b) => b.is_negative).length;

    return el("div", { className: "tx-workspace-bar" }, [
      el("div", { className: "tx-segmented-tabs", role: "tablist", "aria-label": "عرض الحركات أو الأرصدة" }, [
        el(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(state.activeTab === "ledger"),
            className: `tx-tab-btn ${state.activeTab === "ledger" ? "is-active" : ""}`.trim(),
            onClick: () => {
              state.activeTab = "ledger";
              render();
            },
          },
          [
            createIcon("swap", { size: 15 }),
            el("span", { text: "دفتر الحركات اليومية" }),
            el("span", { className: "tx-tab-count ltr-num", text: formatNumber(state.records.length, 0) }),
          ]
        ),
        el(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(state.activeTab === "balances"),
            className: `tx-tab-btn ${state.activeTab === "balances" ? "is-active" : ""}`.trim(),
            onClick: () => {
              state.activeTab = "balances";
              render();
            },
          },
          [
            createIcon("warehouse", { size: 15 }),
            el("span", { text: "أرصدة المخازن والجرد" }),
            el("span", { className: "tx-tab-count ltr-num", text: formatNumber(state.stockBalances.length, 0) }),
            negativeCount > 0
              ? el("span", { className: "tx-tab-badge ltr-num", text: formatNumber(negativeCount, 0) })
              : null,
          ]
        ),
      ]),
      el("div", { className: "tx-workspace-meta" }, [
        el("span", {
          className: "tx-workspace-hint",
          text:
            state.activeTab === "balances"
              ? "الأرصدة محسوبة آلياً بالوحدة الأساسية من صافي الحركات المعتمدة فقط"
              : "الحركات المعتمدة فقط تؤثر على الأرصدة والتكاليف وتُحدث حدود الطلب لحظياً",
        }),
      ]),
    ]);
  }

  function renderNegativeAlertBanner() {
    const negatives = state.stockBalances.filter((b) => b.is_negative);
    if (negatives.length === 0) return null;

    return el("section", { className: "stock-anomaly-card", role: "alert" }, [
      el("div", { className: "stock-anomaly-head" }, [
        el("div", { className: "stock-anomaly-title-wrap" }, [
          el("span", { className: "stock-anomaly-icon" }, [createIcon("alert", { size: 18 })]),
          el("div", {}, [
            el("div", { className: "stock-anomaly-title" }, [
              el("span", { text: "تنبيه خطأ مخزني: رصد أرصدة سالبة" }),
              el("span", { className: "badge badge-alert-critical inline-count-with-word" }, [
                el("span", { className: "ltr-num", text: formatNumber(negatives.length, 0) }),
                el("span", { text: "حالة" }),
              ]),
            ]),
            el("p", {
              className: "stock-anomaly-subtitle",
              text: "إجمالي المنصرف المعتمد يتجاوز الوارد المعتمد لهذه الأصناف. اضغط على أي صنف لمراجعة حركاته أو تسجيل تسوية جردية.",
            }),
          ]),
        ]),
        el("div", { className: "stock-anomaly-actions" }, [
          el("button", {
            type: "button",
            className: "btn btn-secondary btn-sm",
            text: "عرض جدول الأرصدة السالبة",
            onClick: () => {
              state.activeTab = "balances";
              balancesTable.setColumnFilter("health", { operator: "in", values: ["negative_error"] });
              render();
            },
          }),
          el("button", {
            type: "button",
            className: "btn btn-action-danger btn-sm",
            text: "تسوية جردية لأول عجز",
            onClick: () => {
              const first = negatives[0];
              openTransactionFormModal(null, {
                adjustmentPreset: {
                  warehouse: first.warehouse,
                  warehouseName: first.warehouse_name,
                  item: first.item,
                  itemName: first.item_name,
                  deficitQty: Math.abs(first.net_balance_base),
                },
              });
            },
          }),
        ]),
      ]),
      el("div", { className: "stock-anomaly-chips" }, [
        ...negatives.slice(0, 6).map((b) =>
          el(
            "button",
            {
              type: "button",
              className: "stock-anomaly-chip",
              title: "اضغط لمراجعة حركات هذا الصنف بالمخزن",
              onClick: () => {
                state.activeTab = "ledger";
                dataTable.clearAllFilters();
                dataTable.setColumnFilter("item", { operator: "in", values: [b.item] });
                dataTable.setSearch(b.warehouse_name);
                render();
              },
            },
            [
              el("span", { text: `${b.item_name} — ${b.warehouse_name}` }),
              el("span", { className: "stock-anomaly-chip-qty qty-with-unit" }, [
                el("span", { className: "ltr-num", text: formatNumber(b.net_balance_base, 2) }),
                el("span", { className: "qty-unit-name", text: b.base_unit_name }),
              ]),
            ]
          )
        ),
        negatives.length > 6
          ? el("span", {
              className: "tx-workspace-hint",
              text: `+${formatNumber(negatives.length - 6, 0)} حالات أخرى`,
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
      const banner = renderNegativeAlertBanner();
      if (banner) alertSlot.replaceChildren(banner);
      else alertSlot.replaceChildren();

      const presetsBar = renderQuickPresetsBar();
      if (presetsBar) presetsSlot.replaceChildren(presetsBar);
      else presetsSlot.replaceChildren();

      tabsSlot.replaceChildren(renderTabsBar());

      if (state.activeTab === "balances") {
        if (contentSlot.firstChild !== balancesTable.element) {
          contentSlot.replaceChildren(balancesTable.element);
        }
        balancesTable.setData(state.stockBalances, {
          loading: state.loading,
          error: state.error,
        });
      } else {
        if (contentSlot.firstChild !== dataTable.element) {
          contentSlot.replaceChildren(dataTable.element);
        }
        dataTable.setData(state.records, {
          loading: state.loading,
          error: state.error,
        });
      }
    });
  }

  let destroyed = false;

  return {
    mount() {
      ensureSlots();
      loadData().then(() => {
        if (destroyed || !container.isConnected) return;
        try {
          const pendingTx = sessionStorage.getItem(PENDING_TX_FILTER_KEY);
          if (pendingTx) {
            sessionStorage.removeItem(PENDING_TX_FILTER_KEY);
            state.activeTab = "ledger";
            dataTable.clearAllFilters();
            dataTable.setSearch(pendingTx);
            render();
          }
        } catch (_) {
          // ignore storage errors
        }
      });
    },
    destroy() {
      destroyed = true;
      dataTable.destroy();
      balancesTable.destroy();
    },
  };
}
