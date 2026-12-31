import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateDmy, formatDateTime, formatNumber, normalizeText, parseDateToIso } from "../utils/format.js";
import { itemsService } from "../services/itemsService.js";
import { unitsService } from "../services/unitsService.js";
import { itemUnitsRelationsService } from "../services/itemUnitsRelationsService.js";
import { accountsService } from "../services/accountsService.js";
import { accountsSetsService } from "../services/accountsSetsService.js";
import { operationTypesService } from "../services/operationTypesService.js";
import { productionDetailsService, resolveProductionOperationRoles } from "../services/productionDetailsService.js";
import {
  TRANSACTION_STATUSES,
  dailyTransactionsService,
  getDailyTransactionsBulkDeleteGuard,
  getTodayIsoDate,
} from "../services/dailyTransactionsService.js";
import {
  PRODUCTION_SECTION_META,
  buildProductionDraftFromRecipe,
  buildStockAvailabilityLookup,
  computeProductionSummaryCounts,
  extractProductionMeta,
  formatProductionNote,
  generateIdempotencyKey,
  isProductionTransaction,
  postProductionBatch,
  recalculatePackagingFromOutputs,
  validateProductionBatchLines,
} from "../services/productionService.js";
import { createDateInput } from "../components/dateInput.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { createInlineCreateConfig, onEntityCreated } from "../services/inlineCreateRegistry.js";
import { createDataTable } from "../components/dataTable.js";
import { confirmDialog } from "../components/modal.js";
import { showToast } from "../components/toast.js";
import { renderKpiGrid } from "../components/kpiGrid.js";

const LEDGER_STATUS_CLASS_MAP = {
  "معتمد": "tx-status-pill--approved",
  "مسودة": "tx-status-pill--draft",
  "ملغى": "tx-status-pill--cancelled",
};

export const PENDING_PRODUCTION_RECIPE_KEY = "mes_pending_production_recipe";

export function createProductionPage(container) {
  const state = {
    activeTab: "workbench",
    recipes: [],
    items: [],
    units: [],
    itemUnitsRelations: [],
    accounts: [],
    accountSets: [],
    operationTypes: [],
    dailyTransactions: [],
    productionRecords: [],
    loading: true,
    error: null,
    submitting: false,
    partialPost: null,
  };

  function syncMasterRecord(evt) {
    const upsert = (arr, item) => {
      if (!item?.id || !Array.isArray(arr)) return;
      const idx = arr.findIndex((x) => x.id === item.id);
      if (idx >= 0) arr[idx] = item;
      else arr.push(item);
    };
    const type = evt?.type || evt?.entity;
    const rec = evt?.record;
    if (["unit", "item", "account", "accountSet", "itemUnitRelation"].includes(type)) {
      cachedStockLookup = null;
    }
    if (rec?.id) {
      if (["unit", "item", "account"].includes(type)) cachedNameMaps = null;
      if (type === "unit") upsert(state.units, rec);
      if (type === "item") upsert(state.items, rec);
      if (type === "itemUnitRelation") upsert(state.itemUnitsRelations, rec);
      if (type === "accountSet") upsert(state.accountSets, rec);
      if (type === "account") upsert(state.accounts, rec);
      if (type === "operationType") upsert(state.operationTypes, rec);
      if (type === "productionRecipe") upsert(state.recipes, rec);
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
    for (const rel of rels || []) {
      upsert(state.itemUnitsRelations, rel);
    }
  }

  const unsubEntityCreated = onEntityCreated((evt) => {
    if (!container.isConnected) {
      unsubEntityCreated();
      return;
    }
    syncMasterRecord(evt);
  });

  const batch = {
    recipeId: "",
    transactionDate: getTodayIsoDate(),
    multiplier: "1",
    status: "معتمد",
    notes: "",
    inputs: [],
    outputs: [],
    packaging: [],
    partiallyPosted: false,
    unresolvedSubmission: false,
    draftGeneration: 0,
    idempotencyKey: generateIdempotencyKey(),
  };

  function rotateBatchIdempotencyKey() {
    batch.draftGeneration += 1;
    batch.unresolvedSubmission = false;
    batch.idempotencyKey = generateIdempotencyKey();
  }

  let workbenchCleanups = [];
  let packagingDomBindings = [];
  let inputDomBindings = [];
  let activeDateControl = null;
  let footerRefs = null;
  let workbenchErrorEl = null;
  let stockWarningBannerEl = null;

  // Inline changes invalidate the maps; loadData replaces the arrays.
  let cachedNameMaps = null;
  function getNameMaps() {
    if (
      cachedNameMaps
      && cachedNameMaps.itemsRef === state.items
      && cachedNameMaps.unitsRef === state.units
      && cachedNameMaps.accountsRef === state.accounts
    ) {
      return cachedNameMaps;
    }
    cachedNameMaps = {
      itemsRef: state.items,
      unitsRef: state.units,
      accountsRef: state.accounts,
      items: new Map((state.items || []).map((it) => [it.id, it])),
      units: new Map((state.units || []).map((u) => [u.id, u])),
      accounts: new Map((state.accounts || []).map((acc) => [acc.id, acc])),
    };
    return cachedNameMaps;
  }

  function getItemMap() {
    return getNameMaps().items;
  }

  function getUnitMap() {
    return getNameMaps().units;
  }

  function getAccountMap() {
    return getNameMaps().accounts;
  }

  // Stock lookup is rebuilt only when its inputs are replaced, not on
  // every keystroke in the quantity cells.
  let cachedStockLookup = null;
  function getStockLookup() {
    if (
      cachedStockLookup
      && cachedStockLookup.txRef === state.dailyTransactions
      && cachedStockLookup.accountsRef === state.accounts
      && cachedStockLookup.setsRef === state.accountSets
      && cachedStockLookup.relsRef === state.itemUnitsRelations
    ) {
      return cachedStockLookup.lookup;
    }
    const lookup = buildStockAvailabilityLookup({
      accounts: state.accounts,
      accountSets: state.accountSets,
      dailyTransactions: state.dailyTransactions,
      itemUnitsRelations: state.itemUnitsRelations,
    });
    cachedStockLookup = {
      txRef: state.dailyTransactions,
      accountsRef: state.accounts,
      setsRef: state.accountSets,
      relsRef: state.itemUnitsRelations,
      lookup,
    };
    return lookup;
  }

  function getOpTypeTone(typeName) {
    const match = (state.operationTypes || []).find(
      (op) => normalizeText(op?.name) === normalizeText(typeName)
    );
    return match?.tone || (normalizeText(typeName) === "إنتاج" ? "production" : "issue");
  }

  function getItemName(id, expanded = null) {
    if (expanded?.name) return expanded.name;
    if (!id) return "—";
    return getItemMap().get(id)?.name || "صنف غير معروف";
  }

  function getUnitName(id, expanded = null) {
    if (expanded?.name) return expanded.name;
    if (!id) return "—";
    return getUnitMap().get(id)?.name || "وحدة غير معروفة";
  }

  // كمية + وحدة بترتيب قراءة عربي صحيح: الرقم أولًا ثم الوحدة.
  // النص العادي "4 كيلو" داخل صندوق LTR يجعل الوحدة يمين الرقم فتُقرأ قبله (نمط qty-with-unit في base.css).
  function renderQtyWithUnit(quantity, unitName) {
    return el("span", { className: "qty-with-unit" }, [
      el("span", { className: "ltr-num", text: formatNumber(quantity, 6) }),
      el("span", { className: "qty-unit-name", text: unitName }),
    ]);
  }

  function getAccountName(id, expanded = null) {
    if (expanded?.name) return expanded.name;
    if (!id) return "—";
    return getAccountMap().get(id)?.name || "حساب غير معروف";
  }

  function getActiveRecipes() {
    return (state.recipes || []).filter((r) => r.is_active !== false);
  }

  function getSelectedRecipe() {
    return (state.recipes || []).find((r) => r.id === batch.recipeId) || null;
  }

  let cachedGroupCounts = null;
  function getTransactionGroupCountMap() {
    if (cachedGroupCounts && cachedGroupCounts.recordsRef === state.productionRecords) {
      return cachedGroupCounts.counts;
    }
    const counts = new Map();
    for (const rec of state.productionRecords || []) {
      const txNum = normalizeText(rec?.transaction_number);
      if (!txNum) continue;
      counts.set(txNum, (counts.get(txNum) || 0) + 1);
    }
    cachedGroupCounts = { recordsRef: state.productionRecords, counts };
    return counts;
  }

  function loadRecipeIntoBatch(recipeId, { multiplier = "1" } = {}) {
    batch.recipeId = normalizeText(recipeId);
    batch.multiplier = String(multiplier ?? "1");
    batch.draftGeneration += 1;
    batch.partiallyPosted = false;
    batch.unresolvedSubmission = false;
    batch.idempotencyKey = generateIdempotencyKey();
    state.partialPost = null;
    const recipe = getSelectedRecipe();
    if (!recipe) {
      batch.inputs = [];
      batch.outputs = [];
      batch.packaging = [];
      return;
    }
    const multNum = Number(batch.multiplier);
    const safeMult = Number.isFinite(multNum) && multNum >= 0 ? multNum : 0;
    const draft = buildProductionDraftFromRecipe(recipe, {
      multiplier: safeMult,
      operationTypes: state.operationTypes,
    });
    batch.inputs = draft.inputs;
    batch.outputs = draft.outputs;
    batch.packaging = draft.packaging;
  }

  function cleanupWorkbenchControls() {
    while (workbenchCleanups.length > 0) {
      try {
        workbenchCleanups.pop()?.();
      } catch {
        // ignore cleanup errors
      }
    }
    packagingDomBindings = [];
    inputDomBindings = [];
    outputQtyInputRefs = [];
    activeDateControl = null;
    footerRefs = null;
    workbenchErrorEl = null;
    stockWarningBannerEl = null;
  }

  function createStockStatusNode(available, line, isShort) {
    if (available === null) {
      return el("span", { className: "muted-cell", text: "حساب تشغيل / غير مخزني" });
    }
    return el("div", { className: "prod-stock-cell" }, [
      el("span", {
        className: `ltr-num ${isShort ? "prod-stock-num--short" : "prod-stock-num--ok"}`,
        text: `${formatNumber(available, 3)} ${getUnitName(line.unit)}`,
      }),
      isShort
        ? el("span", {
            className: "prod-stock-short-tag",
            title: "سيُسمح بالترحيل مع تنبيه برصيد سالب",
            text: "سيصبح سالباً",
          })
        : null,
    ]);
  }

  function refreshLiveStockIndicators() {
    // Use a fresh simulation following the exact submission order
    // (inputs -> outputs -> packaging) so combined consumption and output
    // credits before packaging match validation and backend checks.
    const simLookup = buildStockAvailabilityLookup({
      accounts: state.accounts,
      accountSets: state.accountSets,
      dailyTransactions: state.dailyTransactions,
      itemUnitsRelations: state.itemUnitsRelations,
    });
    const isApproved = batch.status === "معتمد";
    let shortCount = 0;

    const evaluateBinding = (binding) => {
      const line = binding.line;
      const isWh = simLookup.isWarehouseAccount(line.from_account);
      const qty = Number(line.quantity) || 0;
      let available = null;
      let isShort = false;
      if (isWh) {
        available = simLookup.getAvailableInUnit(line.from_account, line.item, line.unit);
        isShort = isApproved && qty > 0 && qty > available + 1e-6;
        if (isShort) shortCount += 1;
      }
      if (isApproved && qty > 0) {
        simLookup.consumeSimulated(line.from_account, line.item, line.unit, qty);
        simLookup.creditSimulated(line.to_account, line.item, line.unit, qty);
      }
      binding.stockSlot.replaceChildren(createStockStatusNode(available, line, isShort));
    };

    for (const binding of inputDomBindings) {
      evaluateBinding(binding);
    }

    if (isApproved) {
      for (const outLine of batch.outputs || []) {
        const qty = Number(outLine.quantity) || 0;
        if (qty > 0) {
          simLookup.consumeSimulated(outLine.from_account, outLine.item, outLine.unit, qty);
          simLookup.creditSimulated(outLine.to_account, outLine.item, outLine.unit, qty);
        }
      }
    }

    for (const binding of packagingDomBindings) {
      evaluateBinding(binding);
    }

    if (stockWarningBannerEl) {
      if (shortCount > 0) {
        stockWarningBannerEl.hidden = false;
        stockWarningBannerEl.replaceChildren(
          createIcon("alert", { size: 16 }),
          el("span", {
            text: `تنبيه رصيد سالب: يوجد (${formatNumber(shortCount, 0)}) بند خامات/تعبئة كميته المطلوبة تتجاوز الرصيد المتاح بعد احتساب باقي سطور الدفعة. سيُسمح بترحيل عملية الإنتاج مع تسجيل تنبيه للمراجعة.`,
          })
        );
      } else {
        stockWarningBannerEl.hidden = true;
      }
    }
  }

  function refreshSummaryFooter() {
    if (!footerRefs) return;
    const counts = computeProductionSummaryCounts({
      inputs: batch.inputs,
      packaging: batch.packaging,
      outputs: batch.outputs,
    });
    footerRefs.inputsBadge.textContent = `${formatNumber(counts.inputCount, 0)} مدخلات`;
    footerRefs.outputsBadge.textContent = `${formatNumber(counts.outputCount, 0)} مخرجات (${formatNumber(counts.mainOutputCount, 0)} أساسي / ${formatNumber(counts.subOutputCount, 0)} فرعي)`;
    footerRefs.packagingBadge.textContent = `${formatNumber(counts.packagingCount, 0)} تعبئة (آلي)`;
    footerRefs.totalBadge.textContent = `${formatNumber(counts.totalLines, 0)} إجمالي السطور`;
  }

  function syncPackagingDomFromOutputs() {
    batch.packaging = recalculatePackagingFromOutputs({
      outputs: batch.outputs,
      packaging: batch.packaging,
    });

    batch.packaging.forEach((pkgLine, idx) => {
      const binding = packagingDomBindings[idx];
      if (!binding) return;
      binding.line = pkgLine;
      binding.qtyInput.value = String(pkgLine.quantity ?? 0);
      const targetName = getItemName(pkgLine.target_output_item);
      binding.formulaEl.textContent = `${formatNumber(pkgLine.per_unit_quantity, 3)} × ${formatNumber(pkgLine.linked_output_quantity, 3)} ← ${targetName}`;
    });

    refreshLiveStockIndicators();
    refreshSummaryFooter();
  }

  function syncBatchFromMultiplierInput(rawValue) {
    batch.multiplier = String(rawValue ?? "");
    rotateBatchIdempotencyKey();
    const num = Number(rawValue);
    const safeMult = Number.isFinite(num) && num >= 0 ? num : 0;
    const recipe = getSelectedRecipe();
    if (!recipe) return;

    const scaled = buildProductionDraftFromRecipe(recipe, {
      multiplier: safeMult,
      operationTypes: state.operationTypes,
    });

    batch.inputs.forEach((line, idx) => {
      const nextQty = scaled.inputs[idx]?.quantity ?? 0;
      line.quantity = nextQty;
      if (inputDomBindings[idx]?.qtyInput) {
        inputDomBindings[idx].qtyInput.value = String(nextQty);
      }
    });

    batch.outputs.forEach((line, idx) => {
      const nextQty = scaled.outputs[idx]?.quantity ?? 0;
      line.quantity = nextQty;
      if (outputQtyInputRefs[idx]) {
        outputQtyInputRefs[idx].value = String(nextQty);
      }
    });

    syncPackagingDomFromOutputs();
  }

  let outputQtyInputRefs = [];

  function renderWorkbench(hostEl) {
    cleanupWorkbenchControls();
    clearChildren(hostEl);
    outputQtyInputRefs = [];

    const activeRecipes = getActiveRecipes();

    if (state.loading && state.recipes.length === 0) {
      hostEl.appendChild(
        el("div", { className: "prod-empty-card" }, [
          el("span", { className: "muted-cell", text: "جاري تحميل بيانات الإنتاج والوصفات..." }),
        ])
      );
      return;
    }

    if (state.error && state.recipes.length === 0) {
      hostEl.appendChild(
        el("div", { className: "prod-empty-card" }, [
          createIcon("alert", { size: 32 }),
          el("h3", { text: "تعذر تحميل بيانات الإنتاج" }),
          el("p", {
            className: "muted-cell",
            text: state.error,
          }),
          el("button", {
            type: "button",
            className: "btn btn-primary",
            onClick: () => loadData(),
          }, [
            createIcon("refresh", { size: 15 }),
            el("span", { text: "إعادة المحاولة" }),
          ]),
        ])
      );
      return;
    }

    if (activeRecipes.length === 0) {
      hostEl.appendChild(
        el("div", { className: "prod-empty-card" }, [
          createIcon("layers", { size: 32 }),
          el("h3", { text: "لا توجد وصفات تصنيع نشطة" }),
          el("p", {
            className: "muted-cell",
            text: "أنشئ وصفة تصنيع مباشرة الآن أو انتقل إلى شاشة وصفات التصنيع لتفعيل وصفة موجودة.",
          }),
          el("div", { style: "display:flex;gap:0.5rem;flex-wrap:wrap;justify-content:center;" }, [
            el("button", {
              type: "button",
              className: "btn btn-primary",
              onClick: () => {
                const cfg = createInlineCreateConfig({
                  entity: "productionRecipe",
                  getContext: () => ({
                    recipes: state.recipes,
                    items: state.items,
                    units: state.units,
                    itemUnitsRelations: state.itemUnitsRelations,
                    accounts: state.accounts,
                    accountSets: state.accountSets,
                    operationTypes: state.operationTypes,
                    onMasterDataChanged: syncMasterRecord,
                  }),
                  onCreated: async ({ record }) => {
                    if (!record?.id) return;
                    await loadData();
                    loadRecipeIntoBatch(record.id, { multiplier: "1" });
                    render();
                  },
                });
                cfg.onCreate({});
              },
            }, [createIcon("plus", { size: 15 }), el("span", { text: "إنشاء وصفة تصنيع الآن" })]),
            el("a", { href: "#boms", className: "btn btn-secondary" }, [
              el("span", { text: "الانتقال إلى وصفات التصنيع" }),
            ]),
          ]),
        ])
      );
      return;
    }

    if (batch.recipeId && !activeRecipes.some((r) => r.id === batch.recipeId)) {
      loadRecipeIntoBatch("");
    }

    const errorEl = el("div", { className: "form-error prod-workbench-error", hidden: true });
    workbenchErrorEl = errorEl;

    const recipeSelect = createSearchableSelect({
      options: activeRecipes.map((r) => ({
        value: r.id,
        label: r.name,
        meta: `${(r.output_items || []).length} مخرجات • ${(r.input_items || []).length} خامات`,
      })),
      value: batch.recipeId || "",
      placeholder: "اختر وصفة التصنيع...",
      searchPlaceholder: "ابحث باسم الوصفة...",
      ariaLabel: "وصفة التصنيع",
      minPopoverWidth: 320,
      inlineCreate: createInlineCreateConfig({
        entity: "productionRecipe",
        label: "إنشاء وصفة تصنيع جديدة",
        shortcut: "Alt+C",
        getContext: () => ({
          recipes: state.recipes,
          items: state.items,
          units: state.units,
          itemUnitsRelations: state.itemUnitsRelations,
          accounts: state.accounts,
          accountSets: state.accountSets,
          operationTypes: state.operationTypes,
          onMasterDataChanged: syncMasterRecord,
        }),
        onCreated: async ({ record }) => {
          if (!record?.id) return;
          await loadData();
          loadRecipeIntoBatch(record.id, { multiplier: "1" });
          render();
        },
      }),
      onChange: (nextId) => {
        loadRecipeIntoBatch(nextId, { multiplier: "1" });
        renderWorkbench(hostEl);
      },
    });
    workbenchCleanups.push(() => recipeSelect.destroy());

    const dateControl = createDateInput({
      value: batch.transactionDate,
      required: true,
      ariaLabel: "تاريخ العملية",
      onInput: (val) => {
        const nextDate = val ? (parseDateToIso(val) || val) : "";
        if (nextDate !== batch.transactionDate) rotateBatchIdempotencyKey();
        batch.transactionDate = nextDate;
      },
      onChange: (iso) => {
        const nextDate = iso || "";
        if (nextDate !== batch.transactionDate) rotateBatchIdempotencyKey();
        batch.transactionDate = nextDate;
      },
    });
    activeDateControl = dateControl;

    const multInput = el("input", {
      type: "number",
      step: "any",
      min: "0",
      dir: "ltr",
      className: "input ltr-num prod-multiplier-input",
      value: batch.multiplier,
      placeholder: "1",
      disabled: !batch.recipeId,
      "aria-label": "معامل التشغيلة (المضاعف)",
      onInput: () => {
        syncBatchFromMultiplierInput(multInput.value);
      },
    });

    const statusSelect = el("select", {
      className: "select",
      "aria-label": "حالة العملية",
      onChange: () => {
        batch.status = statusSelect.value || "معتمد";
        rotateBatchIdempotencyKey();
        refreshLiveStockIndicators();
      },
    }, TRANSACTION_STATUSES.filter((s) => s.value !== "ملغى").map((st) =>
      el("option", { value: st.value, text: st.label, selected: st.value === batch.status })
    ));

    // The hidden recipe tag ([وصفة: ... | قسم]) counts toward the server's
    // 500-char notes limit, so the input limit shrinks with the recipe name.
    const selectedRecipeForNotes = (state.recipes || []).find((r) => r.id === batch.recipeId) || null;
    const longestTagLength = Math.max(
      ...["مدخلات", "تعبئة", "مخرجات"].map(
        (sectionLabel) =>
          formatProductionNote({
            recipeName: selectedRecipeForNotes?.name || "",
            sectionLabel,
            userNotes: "x",
          }).length - 1
      ),
      0
    );
    const maxNotesLength = Math.max(0, 500 - longestTagLength);
    if (batch.notes.length > maxNotesLength) batch.notes = batch.notes.slice(0, maxNotesLength);

    const notesInput = el("input", {
      type: "text",
      className: "input",
      maxLength: maxNotesLength,
      value: batch.notes,
      placeholder: "ملاحظات اختيارية حول التشغيلة أو الوردية...",
      onInput: () => {
        batch.notes = notesInput.value;
        rotateBatchIdempotencyKey();
      },
    });

    const headerCard = el("section", { className: "prod-workbench-card prod-workbench-card--header" }, [
      el("div", { className: "prod-header-grid" }, [
        el("div", { className: "form-field prod-header-field prod-header-field--recipe" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "وصفة التصنيع" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          recipeSelect.element,
        ]),
        el("div", { className: "form-field prod-header-field" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "تاريخ الإنتاج" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          dateControl.element,
        ]),
        el("div", { className: "form-field prod-header-field prod-header-field--mult" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "معامل التشغيلة (المضاعف)" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          multInput,
        ]),
        el("div", { className: "form-field prod-header-field" }, [
          el("label", { className: "form-label", text: "الحالة" }),
          statusSelect,
        ]),
        el("div", { className: "form-field prod-header-field prod-header-field--notes" }, [
          el("label", { className: "form-label", text: "ملاحظات" }),
          notesInput,
        ]),
      ]),
    ]);

    hostEl.appendChild(headerCard);

    const recipe = getSelectedRecipe();
    if (!recipe) {
      hostEl.appendChild(
        el("div", { className: "prod-empty-card prod-empty-card--subtle" }, [
          createIcon("factory", { size: 28 }),
          el("p", {
            className: "muted-cell",
            text: "اختر وصفة التصنيع من القائمة أعلاه لعرض المواد الخام والمخرجات والتعبئة والبدء بتسجيل الكميات الفعلية.",
          }),
        ])
      );
      return;
    }

    hostEl.appendChild(
      el("div", { className: "bulk-info-banner prod-policy-banner" }, [
        createIcon("spark", { size: 15 }),
        el("span", {
          text: "يمكنك تعديل كمية المدخلات وكمية المخرجات فقط؛ أما كمية التعبئة والتغليف فتُحسب تلقائياً لحظياً حسب كميات المخرجات. الأصناف والوحدات والمخازن متاحة للعرض فقط ولا تُعدّل إلا من وصفات التصنيع.",
        }),
      ])
    );

    if (batch.partiallyPosted && state.partialPost) {
      hostEl.appendChild(
        el("div", { className: "form-error prod-workbench-error", role: "alert" }, [
          el("strong", { text: "تنبيه: تم حفظ هذه الدفعة جزئياً!" }),
          el("p", {
            text: state.partialPost.message,
          }),
          el("div", { className: "prod-footer-actions", style: "margin-top: 8px;" }, [
            el("button", {
              type: "button",
              className: "btn btn-secondary btn-sm",
              onClick: () => {
                state.activeTab = "ledger";
                render();
              },
            }, [el("span", { text: "مراجعة سجل الإنتاج" })]),
            el("button", {
              type: "button",
              className: "btn btn-primary btn-sm",
              onClick: () => {
                loadRecipeIntoBatch(batch.recipeId, { multiplier: "1" });
                renderWorkbench(hostEl);
              },
            }, [el("span", { text: "تأكيد المراجعة وبدء دفعة جديدة" })]),
          ]),
        ])
      );
    }

    hostEl.appendChild(errorEl);

    const stockLookup = getStockLookup();

    const opRoles = resolveProductionOperationRoles(state.operationTypes, recipe);

    // 1. Inputs Section (only quantity editable)
    const inputsRowsEl = el(
      "div",
      { className: "prod-lines-list" },
      batch.inputs.map((line, idx) => {
        const stockSlot = el("div", { className: "prod-line-stock-slot" }, [
          createStockStatusNode(stockLookup, line),
        ]);
        const qtyInput = el("input", {
          type: "number",
          step: "any",
          min: "0",
          dir: "ltr",
          className: "input ltr-num prod-qty-editable",
          value: String(line.quantity ?? 0),
          "aria-label": `كمية ${getItemName(line.item)}`,
          onInput: () => {
            line.quantity = qtyInput.value;
            rotateBatchIdempotencyKey();
            refreshLiveStockIndicators();
            refreshSummaryFooter();
          },
        });
        inputDomBindings.push({ line, qtyInput, stockSlot });

        return el("div", { className: "prod-line-row prod-line-row--input" }, [
          el("div", { className: "prod-line-idx ltr-num", text: `#${idx + 1}` }),
          el("div", { className: "prod-line-ro" }, [
            el("span", { className: "prod-ro-label", text: "الصنف" }),
            el("strong", { className: "prod-ro-value", text: getItemName(line.item) }),
          ]),
          el("div", { className: "prod-line-ro" }, [
            el("span", { className: "prod-ro-label", text: "الوحدة" }),
            el("span", { className: "prod-ro-value", text: getUnitName(line.unit) }),
          ]),
          el("div", { className: "prod-line-ro" }, [
            el("span", { className: "prod-ro-label", text: "الرصيد المتاح" }),
            stockSlot,
          ]),
          el("div", { className: "prod-line-qty-field" }, [
            el("span", { className: "prod-ro-label", text: "الكمية الفعلية *" }),
            qtyInput,
          ]),
          el("div", { className: "prod-line-ro prod-line-ro--route" }, [
            el("span", { className: "prod-ro-label", text: "المسار المخزني (للعرض)" }),
            el("span", {
              className: "prod-ro-value",
              text: `${getAccountName(line.from_account)} ← ${getAccountName(line.to_account)}`,
            }),
          ]),
        ]);
      })
    );

    hostEl.appendChild(
      el("section", { className: "prod-workbench-card prod-workbench-card--input" }, [
        el("div", { className: "prod-section-head" }, [
          el("div", { className: "prod-section-title-group" }, [
            el("h3", { className: "prod-section-title", text: PRODUCTION_SECTION_META.input.title }),
            el("span", {
              className: `tx-type-pill tx-type-pill--${opRoles.input.tone}`,
              text: opRoles.input.name,
            }),
          ]),
          el("span", { className: "muted-cell ltr-num", text: `${formatNumber(batch.inputs.length, 0)} بنود` }),
        ]),
        inputsRowsEl,
      ])
    );

    // 2. Outputs Section (only quantity editable; editing recalculates packaging live)
    const outputsRowsEl = el(
      "div",
      { className: "prod-lines-list" },
      batch.outputs.map((line, idx) => {
        const isMain = (line.output_type || "منتج أساسي") === "منتج أساسي";
        const qtyInput = el("input", {
          type: "number",
          step: "any",
          min: "0",
          dir: "ltr",
          className: "input ltr-num prod-qty-editable",
          value: String(line.quantity ?? 0),
          "aria-label": `كمية مخرج ${getItemName(line.item)}`,
          onInput: () => {
            line.quantity = qtyInput.value;
            rotateBatchIdempotencyKey();
            syncPackagingDomFromOutputs();
          },
        });
        outputQtyInputRefs.push(qtyInput);

        return el("div", { className: "prod-line-row prod-line-row--output" }, [
          el("div", { className: "prod-line-idx ltr-num", text: `#${idx + 1}` }),
          el("div", { className: "prod-line-ro" }, [
            el("span", { className: "prod-ro-label", text: "المنتج المخرج" }),
            el("div", { className: "prod-ro-item-with-tag" }, [
              el("strong", { className: "prod-ro-value", text: getItemName(line.item) }),
              el("span", {
                className: `pd-output-type-badge ${isMain ? "pd-output-type-badge--main" : "pd-output-type-badge--sub"}`,
                text: line.output_type || "منتج أساسي",
              }),
            ]),
          ]),
          el("div", { className: "prod-line-ro" }, [
            el("span", { className: "prod-ro-label", text: "الوحدة" }),
            el("span", { className: "prod-ro-value", text: getUnitName(line.unit) }),
          ]),
          el("div", { className: "prod-line-qty-field" }, [
            el("span", { className: "prod-ro-label", text: "الكمية المنتجة الفعلية *" }),
            qtyInput,
          ]),
          el("div", { className: "prod-line-ro prod-line-ro--route" }, [
            el("span", { className: "prod-ro-label", text: "المسار المخزني (للعرض)" }),
            el("span", {
              className: "prod-ro-value",
              text: `${getAccountName(line.from_account)} ← ${getAccountName(line.to_account)}`,
            }),
          ]),
        ]);
      })
    );

    hostEl.appendChild(
      el("section", { className: "prod-workbench-card prod-workbench-card--output" }, [
        el("div", { className: "prod-section-head" }, [
          el("div", { className: "prod-section-title-group" }, [
            el("h3", { className: "prod-section-title", text: PRODUCTION_SECTION_META.output.title }),
            el("span", {
              className: `tx-type-pill tx-type-pill--${opRoles.output.tone}`,
              text: opRoles.output.name,
            }),
          ]),
          el("span", { className: "muted-cell ltr-num", text: `${formatNumber(batch.outputs.length, 0)} منتجات` }),
        ]),
        outputsRowsEl,
      ])
    );

    // 3. Packaging Section (100% auto-calculated and strictly read-only)
    const packagingBody = batch.packaging.length === 0
      ? el("div", { className: "prod-empty-pkg-note" }, [
          el("span", { className: "muted-cell", text: "لا توجد مواد تعبئة وتغليف مرتبطة بهذه الوصفة." }),
        ])
      : el(
          "div",
          { className: "prod-lines-list" },
          batch.packaging.map((line, idx) => {
            const stockSlot = el("div", { className: "prod-line-stock-slot" }, [
              createStockStatusNode(stockLookup, line),
            ]);
            const targetName = getItemName(line.target_output_item);
            const formulaEl = el("span", {
              className: "prod-ro-value prod-pkg-formula ltr-num",
              text: `${formatNumber(line.per_unit_quantity, 3)} × ${formatNumber(line.linked_output_quantity, 3)} ← ${targetName}`,
            });
            const qtyInput = el("input", {
              type: "number",
              readOnly: true,
              disabled: true,
              dir: "ltr",
              className: "input input-readonly-auto ltr-num prod-qty-readonly",
              value: String(line.quantity ?? 0),
              "aria-label": `كمية تعبئة ${getItemName(line.item)} (محسوبة آلياً)`,
            });
            packagingDomBindings.push({ line, qtyInput, formulaEl, stockSlot });

            return el("div", { className: "prod-line-row prod-line-row--packaging" }, [
              el("div", { className: "prod-line-idx ltr-num", text: `#${idx + 1}` }),
              el("div", { className: "prod-line-ro" }, [
                el("span", { className: "prod-ro-label", text: "صنف التعبئة" }),
                el("strong", { className: "prod-ro-value", text: getItemName(line.item) }),
              ]),
              el("div", { className: "prod-line-ro" }, [
                el("span", { className: "prod-ro-label", text: "الوحدة" }),
                el("span", { className: "prod-ro-value", text: getUnitName(line.unit) }),
              ]),
              el("div", { className: "prod-line-ro" }, [
                el("span", { className: "prod-ro-label", text: "الرصيد المتاح" }),
                stockSlot,
              ]),
              el("div", { className: "prod-line-ro prod-line-ro--formula" }, [
                el("span", { className: "prod-ro-label", text: "ربط المخرج (للوحدة × كمية المخرج)" }),
                formulaEl,
              ]),
              el("div", { className: "prod-line-qty-field" }, [
                el("span", { className: "prod-ro-label", text: "الكمية المحسوبة آلياً" }),
                qtyInput,
              ]),
              el("div", { className: "prod-line-ro prod-line-ro--route" }, [
                el("span", { className: "prod-ro-label", text: "المسار المخزني (للعرض)" }),
                el("span", {
                  className: "prod-ro-value",
                  text: `${getAccountName(line.from_account)} ← ${getAccountName(line.to_account)}`,
                }),
              ]),
            ]);
          })
        );

    hostEl.appendChild(
      el("section", { className: "prod-workbench-card prod-workbench-card--packaging" }, [
        el("div", { className: "prod-section-head" }, [
          el("div", { className: "prod-section-title-group" }, [
            el("h3", { className: "prod-section-title", text: PRODUCTION_SECTION_META.packaging.title }),
            el("span", {
              className: `tx-type-pill tx-type-pill--${opRoles.packaging.tone}`,
              text: opRoles.packaging.name,
            }),
            el("span", { className: "prod-section-badge prod-section-badge--auto", text: "حساب آلي للقراءة فقط" }),
          ]),
          el("span", { className: "muted-cell ltr-num", text: `${formatNumber(batch.packaging.length, 0)} بنود` }),
        ]),
        packagingBody,
      ])
    );

    // 4. Footer Summary & Actions (No prices/costing)
    const inputsBadge = el("span", { className: "prod-summary-pill" });
    const outputsBadge = el("span", { className: "prod-summary-pill" });
    const packagingBadge = el("span", { className: "prod-summary-pill" });
    const totalBadge = el("span", { className: "prod-summary-pill prod-summary-pill--total" });
    footerRefs = { inputsBadge, outputsBadge, packagingBadge, totalBadge };
    refreshSummaryFooter();

    const resetBtn = el("button", {
      type: "button",
      className: "btn btn-secondary",
      onClick: () => {
        loadRecipeIntoBatch(batch.recipeId, { multiplier: "1" });
        renderWorkbench(hostEl);
      },
    }, [createIcon("refresh", { size: 15 }), el("span", { text: "إعادة ضبط المضاعف (1)" })]);

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      disabled: state.submitting || batch.partiallyPosted,
      onClick: () => handleSubmitProductionBatch(hostEl, saveBtn),
    }, [
      createIcon("check", { size: 15 }),
      el("span", {
        text: batch.partiallyPosted
          ? "الحفظ موقوف (دفعة محفوظة جزئياً)"
          : state.submitting
            ? "جاري الحفظ والترحيل..."
            : "حفظ وترحيل عملية الإنتاج",
      }),
    ]);

    stockWarningBannerEl = el("div", { className: "stock-warning-banner", role: "status", hidden: true });
    hostEl.appendChild(stockWarningBannerEl);
    refreshLiveStockIndicators();

    hostEl.appendChild(
      el("section", { className: "prod-workbench-footer" }, [
        el("div", { className: "prod-summary-pills" }, [
          inputsBadge,
          outputsBadge,
          packagingBadge,
          totalBadge,
        ]),
        el("div", { className: "prod-footer-actions" }, [resetBtn, saveBtn]),
      ])
    );
  }

  async function handleSubmitProductionBatch(hostEl, saveBtn) {
    if (state.submitting) return;
    if (batch.partiallyPosted) {
      showToast(
        "هذه الدفعة محفوظة جزئياً؛ راجع السجل ثم اضغط «تأكيد المراجعة وبدء دفعة جديدة» قبل التسجيل مرة أخرى.",
        "warning",
        6000
      );
      return;
    }
    const recipe = getSelectedRecipe();

    const rawDateVal = activeDateControl?.input
      ? activeDateControl.input.value.trim()
      : String(batch.transactionDate || "").trim();
    const resolvedDate = rawDateVal ? parseDateToIso(rawDateVal) : "";
    batch.transactionDate = resolvedDate;

    const validation = validateProductionBatchLines({
      recipe,
      transactionDate: resolvedDate,
      status: batch.status,
      multiplier: batch.multiplier,
      inputs: batch.inputs,
      outputs: batch.outputs,
      packaging: batch.packaging,
      notes: batch.notes,
      accounts: state.accounts,
      accountSets: state.accountSets,
      items: state.items,
      itemUnitsRelations: state.itemUnitsRelations,
      operationTypes: state.operationTypes,
      dailyTransactions: state.dailyTransactions,
      enforceStockCheck: true,
    });

    if (!validation.valid) {
      if (workbenchErrorEl) {
        workbenchErrorEl.replaceChildren(
          el("strong", { text: "تعذر حفظ عملية الإنتاج:" }),
          el("ul", { className: "pd-error-list" }, validation.errors.map((msg) => el("li", { text: msg })))
        );
        workbenchErrorEl.hidden = false;
        workbenchErrorEl.scrollIntoView?.({ block: "nearest" });
      } else {
        showToast(validation.errors[0], "error");
      }
      return;
    }

    if (workbenchErrorEl) {
      workbenchErrorEl.hidden = true;
    }

    state.submitting = true;
    const saveBtnLabelEl = saveBtn?.querySelector("span") || null;
    if (saveBtn) saveBtn.disabled = true;
    if (saveBtnLabelEl) saveBtnLabelEl.textContent = "جاري الحفظ والترحيل...";

    if (!batch.idempotencyKey) {
      batch.idempotencyKey = generateIdempotencyKey();
    }
    const submittedGeneration = batch.draftGeneration;
    const submittedKey = batch.idempotencyKey;

    try {
      const result = await postProductionBatch({
        recipe,
        transactionDate: batch.transactionDate,
        status: batch.status,
        multiplier: batch.multiplier,
        inputs: batch.inputs,
        outputs: batch.outputs,
        packaging: batch.packaging,
        notes: batch.notes,
        accounts: state.accounts,
        accountSets: state.accountSets,
        items: state.items,
        itemUnitsRelations: state.itemUnitsRelations,
        operationTypes: state.operationTypes,
        dailyTransactions: state.dailyTransactions,
        enforceStockCheck: true,
        idempotencyKey: submittedKey,
      });

      const opsText = result.transactionNumbers.length > 0
        ? ` (${result.transactionNumbers.join("، ")})`
        : "";
      showToast(
        result.replayed
          ? `تم استرداد نتيجة عملية الإنتاج المسجلة مسبقاً لوصفة "${recipe.name}" دون إنشاء تكرار${opsText}.`
          : `تم تسجيل عملية الإنتاج لوصفة "${recipe.name}" بعدد ${formatNumber(result.createdRecords.length, 0)} سطر حركة${opsText}.`,
        "success",
        4500
      );

      const serverWarnings = Array.isArray(result?.warnings) ? result.warnings : [];
      const fallbackWarnings = Array.isArray(validation?.warnings) ? validation.warnings : [];
      const combinedWarnings = serverWarnings.length > 0
        ? serverWarnings.map((w) => w?.message || String(w))
        : fallbackWarnings;
      if (combinedWarnings.length > 0) {
        showToast(
          combinedWarnings.length === 1
            ? combinedWarnings[0]
            : `${combinedWarnings[0]} (+${formatNumber(combinedWarnings.length - 1, 0)} تنبيهات أخرى)`,
          "warning",
          6500
        );
      }

      const draftWasEditedDuringSubmit = batch.draftGeneration !== submittedGeneration;
      if (!draftWasEditedDuringSubmit) {
        batch.notes = "";
        loadRecipeIntoBatch(recipe.id, { multiplier: "1" });
      }
      state.submitting = false;
      state.activeTab = "ledger";
      await loadData({ preserveDraft: draftWasEditedDuringSubmit });
      window.scrollTo?.({ top: 0, behavior: "smooth" });
    } catch (err) {
      const sameDraft = batch.draftGeneration === submittedGeneration;
      if (sameDraft && err?.idempotencyKey) {
        // Keep the same key across retries ONLY if the user has not modified
        // the draft while this request was in flight.
        batch.idempotencyKey = err.idempotencyKey;
      }
      const isAmbiguousAtomic =
        !err?.sequentialFallback
        && (err?.status === 0 || Number(err?.status) >= 500);
      if (sameDraft && isAmbiguousAtomic) {
        batch.unresolvedSubmission = true;
      }
      const partialCount = Array.isArray(err?.createdRecords) ? err.createdRecords.length : 0;
      if (partialCount > 0 || err?.ambiguousCommit) {
        // Sequential fallback committed part of the batch OR lost the response
        // to an attempted line without a durable receipt. Merge any acknowledged
        // rows into local state immediately, lock this draft against duplicate
        // resubmission, and tell the user to reconcile before starting again.
        if (partialCount > 0) {
          const existingIds = new Set((state.dailyTransactions || []).map((r) => r?.id).filter(Boolean));
          const newCommitted = err.createdRecords.filter((r) => r && (!r.id || !existingIds.has(r.id)));
          if (newCommitted.length > 0) {
            state.dailyTransactions = [...newCommitted, ...(state.dailyTransactions || [])];
            state.productionRecords = state.dailyTransactions.filter((rec) =>
              isProductionTransaction(rec, state.operationTypes, state.recipes)
            );
          }
        }
        const ops = Array.isArray(err.transactionNumbers) && err.transactionNumbers.length
          ? err.transactionNumbers.join("، ")
          : "—";
        const partialMsg = partialCount > 0
          ? `حفظ جزئي: تم ترحيل ${formatNumber(partialCount, 0)} سطر ضمن (${ops}) قبل الفشل (${err?.message || "خطأ"}). تم إيقاف إعادة الحفظ لمنع تكرار الأسطر؛ راجع هذه العمليات في السجل وصحّح أو اعكس الحركة من شاشة الحركات اليومية ثم اضغط «تأكيد المراجعة وبدء دفعة جديدة».`
          : `تعذر تأكيد نتيجة حفظ السطر الأول عبر المسار التسلسلي (${err?.message || "فقدان الاستجابة"}). تم إيقاف إعادة الحفظ احترازياً لمنع تكرار الحركة؛ راجع سجل الإنتاج/الحركات اليومية أولاً ثم اضغط «تأكيد المراجعة وبدء دفعة جديدة».`;
        batch.partiallyPosted = true;
        batch.unresolvedSubmission = true;
        state.partialPost = {
          count: partialCount,
          transactionNumbers: Array.isArray(err.transactionNumbers) ? [...err.transactionNumbers] : [],
          message: partialMsg,
          recipeId: recipe.id,
        };
        showToast(partialMsg, "error", 12000);
        state.activeTab = "ledger";
        render();
        await loadData().catch(() => {});
      } else if (workbenchErrorEl) {
        const list = Array.isArray(err?.validationErrors) && err.validationErrors.length > 0
          ? err.validationErrors
          : [err?.message || "تعذر حفظ عملية الإنتاج."];
        workbenchErrorEl.replaceChildren(
          el("strong", { text: "تعذر حفظ عملية الإنتاج:" }),
          el("ul", { className: "pd-error-list" }, list.map((msg) => el("li", { text: msg })))
        );
        workbenchErrorEl.hidden = false;
      } else {
        showToast(err?.message || "تعذر حفظ عملية الإنتاج.", "error");
      }
    } finally {
      state.submitting = false;
      if (saveBtn && saveBtn.isConnected) {
        saveBtn.disabled = batch.partiallyPosted;
        if (saveBtnLabelEl) {
          saveBtnLabelEl.textContent = batch.partiallyPosted
            ? "الحفظ موقوف (دفعة محفوظة جزئياً)"
            : "حفظ وترحيل عملية الإنتاج";
        }
      }
    }
  }

  async function handleDeleteLedgerRow(record) {
    if (record.status !== "مسودة") {
      showToast("لا يمكن حذف حركة معتمدة أو ملغاة؛ يمكن حذف المسودات فقط.", "warning");
      return;
    }
    const groupCount = getTransactionGroupCountMap().get(normalizeText(record.transaction_number)) || 1;
    const confirmed = await confirmDialog({
      title: "حذف سطر حركة إنتاج (مسودة)",
      message: groupCount > 1
        ? `هذا السطر جزء من دفعة إنتاج متعددة الأسطر (${formatNumber(groupCount, 0)} سطور ضمن ${record.transaction_number}). حذف هذا السطر وحده يترك بقية الدفعة بلا رابطه. هل تريد حذفه على أي حال؟`
        : `هل تريد حذف السطر "${getItemName(record.item, record.expand?.item)}" من العملية (${record.transaction_number})؟`,
      confirmText: "حذف السطر",
      danger: true,
    });
    if (!confirmed) return;

    try {
      await dailyTransactionsService.remove(record.id);
      showToast("تم حذف سطر الحركة بنجاح.", "success");
      await loadData();
    } catch (err) {
      showToast(err?.message || "تعذر حذف سطر الحركة.", "error");
    }
  }

  const ledgerColumns = [
    {
      key: "transaction_date",
      label: "التاريخ",
      type: "date",
      sortable: true,
      renderCell: (r) => el("span", { className: "ltr-num", text: formatDateDmy(r.transaction_date) }),
    },
    {
      key: "transaction_number",
      label: "رقم العملية",
      sortable: true,
      renderCell: (r) => {
        const groupMap = getTransactionGroupCountMap();
        const groupCount = groupMap.get(normalizeText(r.transaction_number)) || 1;
        return el("div", { className: "prod-tx-num-cell" }, [
          el("span", { className: "ltr-num prod-tx-num-code", text: r.transaction_number || "—" }),
          groupCount > 1
            ? el("span", {
                className: "prod-multiline-badge ltr-num",
                title: "عملية واحدة متعددة السطور",
                text: `${formatNumber(groupCount, 0)} سطور`,
              })
            : null,
        ]);
      },
    },
    {
      key: "recipe_name",
      label: "الوصفة",
      sortable: true,
      filterable: false,
      accessor: (r) => extractProductionMeta(r.notes).recipeName || "",
      filterValue: (r) => extractProductionMeta(r.notes).recipeName || "",
      sortValue: (r) => extractProductionMeta(r.notes).recipeName || "",
      renderCell: (r) => {
        const meta = extractProductionMeta(r.notes);
        if (!meta.recipeName) {
          return el("span", { className: "muted-cell", text: "—" });
        }
        return el("div", { className: "prod-recipe-cell" }, [
          el("span", { className: "prod-recipe-pill", text: meta.recipeName }),
          meta.sectionLabel
            ? el("span", { className: "prod-recipe-section-tag", text: meta.sectionLabel })
            : null,
        ]);
      },
    },
    {
      key: "transaction_type",
      label: "نوع الحركة",
      sortable: true,
      renderCell: (r) => {
        const tone = getOpTypeTone(r.transaction_type);
        return el("span", { className: `tx-type-pill tx-type-pill--${tone}`, text: r.transaction_type || "—" });
      },
    },
    {
      key: "from_account",
      label: "من مخزن / حساب",
      sortable: true,
      filterable: false,
      accessor: (r) => getAccountName(r.from_account, r.expand?.from_account),
      filterValue: (r) => getAccountName(r.from_account, r.expand?.from_account),
      sortValue: (r) => getAccountName(r.from_account, r.expand?.from_account),
      renderCell: (r) =>
        el("span", { text: getAccountName(r.from_account, r.expand?.from_account) }),
    },
    {
      key: "to_account",
      label: "إلى مخزن / حساب",
      sortable: true,
      filterable: false,
      accessor: (r) => getAccountName(r.to_account, r.expand?.to_account),
      filterValue: (r) => getAccountName(r.to_account, r.expand?.to_account),
      sortValue: (r) => getAccountName(r.to_account, r.expand?.to_account),
      renderCell: (r) =>
        el("span", { text: getAccountName(r.to_account, r.expand?.to_account) }),
    },
    {
      key: "item",
      label: "الصنف",
      sortable: true,
      filterable: false,
      accessor: (r) => getItemName(r.item, r.expand?.item),
      filterValue: (r) => getItemName(r.item, r.expand?.item),
      sortValue: (r) => getItemName(r.item, r.expand?.item),
      renderCell: (r) => el("strong", { text: getItemName(r.item, r.expand?.item) }),
    },
    {
      key: "quantity",
      label: "الكمية والوحدة",
      type: "number",
      sortable: true,
      // الطباعة تعكس الشاشة تمامًا: الكمية بدقة العرض (6) ومعها الوحدة كأجزاء
      // مهيكلة، حتى لو احتوت الوحدة على أرقام (مثل "شيكارة25ك").
      printQtyUnit: (r) => ({
        quantity: formatNumber(r.quantity, 6),
        unit: getUnitName(r.unit, r.expand?.unit),
      }),
      renderCell: (r) => renderQtyWithUnit(r.quantity, getUnitName(r.unit, r.expand?.unit)),
    },
    {
      key: "status",
      label: "الحالة",
      sortable: true,
      renderCell: (r) => {
        const cls = LEDGER_STATUS_CLASS_MAP[r.status] || "tx-status-pill--draft";
        return el("span", { className: `tx-status-pill ${cls}`, text: r.status || "—" });
      },
    },
    {
      key: "notes",
      label: "الملاحظات",
      sortable: false,
      hideByDefault: true,
      accessor: (r) => extractProductionMeta(r.notes).userNotes || "",
      filterValue: (r) => extractProductionMeta(r.notes).userNotes || "",
      renderCell: (r) => el("span", { className: "muted-cell", text: extractProductionMeta(r.notes).userNotes || "—" }),
    },
  ];

  const ledgerExcelColumns = [
    { key: "transaction_date", label: "التاريخ", type: "date" },
    { key: "transaction_number", label: "رقم العملية", type: "text" },
    {
      key: "recipe_name",
      label: "الوصفة",
      type: "text",
      exportValue: (r) => extractProductionMeta(r.notes).recipeName || "",
    },
    {
      key: "section_label",
      label: "البند",
      type: "text",
      exportValue: (r) => extractProductionMeta(r.notes).sectionLabel || "",
    },
    { key: "transaction_type", label: "نوع الحركة", type: "text" },
    {
      key: "from_account",
      label: "من مخزن / حساب",
      type: "text",
      exportValue: (r) => getAccountName(r.from_account, r.expand?.from_account),
    },
    {
      key: "to_account",
      label: "إلى مخزن / حساب",
      type: "text",
      exportValue: (r) => getAccountName(r.to_account, r.expand?.to_account),
    },
    {
      key: "item",
      label: "الصنف",
      type: "text",
      exportValue: (r) => getItemName(r.item, r.expand?.item),
    },
    {
      key: "unit",
      label: "الوحدة",
      type: "text",
      exportValue: (r) => getUnitName(r.unit, r.expand?.unit),
    },
    { key: "quantity", label: "الكمية", type: "number" },
    { key: "status", label: "الحالة", type: "text" },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      exportValue: (r) => extractProductionMeta(r.notes).userNotes || "",
    },
  ];

  const ledgerTable = createDataTable({
    id: "productionLedger",
    title: "سجل الإنتاج",
    icon: "factory",
    itemLabel: "حركة إنتاج",
    searchPlaceholder: "ابحث برقم العملية أو الوصفة أو الصنف أو المخزن... (اضغط /)",
    searchInputId: "production-ledger-search-input",
    defaultSort: { key: "transaction_date", direction: "desc" },
    columns: ledgerColumns,
    isRowInactive: (r) => r.status === "ملغى",
    detailShowStatusBadge: false,
    detailTitle: (r) => getItemName(r.item, r.expand?.item) || r.transaction_number || "حركة إنتاج",
    detailMeta: (r) => {
      const groupCount = getTransactionGroupCountMap().get(normalizeText(r.transaction_number)) || 1;
      return `عملية الإنتاج • ${r.transaction_number || "—"} • ${formatDateDmy(r.transaction_date)}${groupCount > 1 ? ` (${formatNumber(groupCount, 0)} سطور)` : ""}`;
    },
    detailBadges: (r) => [
      r.transaction_type ? el("span", { className: `tx-type-pill tx-type-pill--${getOpTypeTone(r.transaction_type)}`, text: r.transaction_type }) : null,
      el("span", {
        className: `tx-status-pill ${r.status === "ملغى" ? "tx-status-pill--cancelled" : r.status === "مسودة" ? "tx-status-pill--draft" : "tx-status-pill--approved"}`,
        text: r.status || "معتمد",
      }),
    ].filter(Boolean),
    detailAccentTone: (r) => (r.status === "ملغى" ? "danger" : r.status === "مسودة" ? "warning" : "success"),
    detailHero: (r) => {
      const meta = extractProductionMeta(r.notes);
      return {
        label: "الكمية المنفّذة",
        value: renderQtyWithUnit(r.quantity, getUnitName(r.unit, r.expand?.unit)),
        sub: meta.recipeName ? `الوصفة: ${meta.recipeName} (${meta.sectionLabel})` : "حركة إنتاج فعلية",
        tone: r.status === "ملغى" ? "danger" : r.status === "مسودة" ? "warning" : "default",
      };
    },
    detailSections: (r) => {
      const meta = extractProductionMeta(r.notes);
      return [
        {
          type: "route",
          title: "مسار حركة الإنتاج",
          fromLabel: "من مخزن / حساب",
          fromValue: getAccountName(r.from_account, r.expand?.from_account),
          toLabel: "إلى مخزن / حساب",
          toValue: getAccountName(r.to_account, r.expand?.to_account),
        },
        {
          type: "metrics",
          title: "بيانات البند والتشغيل",
          items: [
            { label: "الصنف", value: getItemName(r.item, r.expand?.item) },
            { label: "الكمية", value: renderQtyWithUnit(r.quantity, getUnitName(r.unit, r.expand?.unit)), accent: true },
            { label: "نوع الحركة", value: r.transaction_type || "—" },
            { label: "الوصفة", value: meta.recipeName || "—" },
          ],
        },
        { type: "notes", title: "الملاحظات", value: meta.userNotes || "لا توجد ملاحظات." },
        {
          type: "audit",
          items: [
            { icon: "clock", label: "تاريخ الإضافة", value: formatDateTime(r.created) },
            { icon: "clock", label: "آخر تحديث", value: formatDateTime(r.updated) },
          ],
        },
      ];
    },
    detailFields: (r) => {
      const meta = extractProductionMeta(r.notes);
      const groupCount = getTransactionGroupCountMap().get(normalizeText(r.transaction_number)) || 1;
      return [
        {
          label: "رقم العملية",
          value: groupCount > 1
            ? `${r.transaction_number} (${formatNumber(groupCount, 0)} سطور ضمن نفس العملية)`
            : (r.transaction_number || "—"),
        },
        { label: "التاريخ", value: formatDateDmy(r.transaction_date) },
        { label: "نوع الحركة", value: r.transaction_type || "—" },
        { label: "الوصفة", value: meta.recipeName ? `${meta.recipeName} (${meta.sectionLabel})` : "—" },
        { label: "من مخزن / حساب", value: getAccountName(r.from_account, r.expand?.from_account) },
        { label: "إلى مخزن / حساب", value: getAccountName(r.to_account, r.expand?.to_account) },
        { label: "الصنف", value: el("strong", { text: getItemName(r.item, r.expand?.item) }) },
        {
          label: "الكمية والوحدة",
          value: renderQtyWithUnit(r.quantity, getUnitName(r.unit, r.expand?.unit)),
        },
        { label: "الحالة", value: r.status || "—" },
        { label: "الملاحظات", fullWidth: true, value: meta.userNotes || "—" },
        { label: "تاريخ التسجيل", value: formatDateTime(r.created) },
      ];
    },
    getRowActions: (r) => {
      const isDraft = r.status === "مسودة";
      return [
        {
          id: "delete",
          label: isDraft ? "حذف سطر المسودة" : "الحذف متاح للمسودات فقط",
          icon: "trash",
          danger: true,
          disabled: !isDraft,
          onSelect: () => handleDeleteLedgerRow(r),
        },
      ];
    },
    renderCard: (r, { actionMenuButton, cardCheckbox, isInactive, isSelected }) => {
      const meta = extractProductionMeta(r.notes);
      const tone = getOpTypeTone(r.transaction_type);
      const groupCount = getTransactionGroupCountMap().get(normalizeText(r.transaction_number)) || 1;
      const statusCls = LEDGER_STATUS_CLASS_MAP[r.status] || "tx-status-pill--draft";

      return el(
        "article",
        {
          className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        },
        [
          el("div", { className: "data-card-head" }, [
            el("div", { className: "data-card-head-main" }, [
              cardCheckbox,
              el("span", { className: `tx-type-pill tx-type-pill--${tone}`, text: r.transaction_type }),
              meta.recipeName
                ? el("span", { className: "prod-recipe-pill", text: meta.recipeName })
                : null,
            ]),
            el("div", { className: "data-card-menu" }, [actionMenuButton]),
          ]),
          el("div", { className: "data-card-body" }, [
            el("div", { className: "tx-card-flow" }, [
              el("strong", { text: getItemName(r.item, r.expand?.item) }),
              renderQtyWithUnit(r.quantity, getUnitName(r.unit, r.expand?.unit)),
            ]),
            el("div", { className: "tx-card-flow" }, [
              el("span", { text: getAccountName(r.from_account, r.expand?.from_account) }),
              el("span", { className: "tx-card-arrow", text: "←" }),
              el("span", { text: getAccountName(r.to_account, r.expand?.to_account) }),
            ]),
            el("div", { className: "prod-card-meta muted-cell ltr-num" }, [
              el("span", {
                text: `${r.transaction_number || "—"} • ${formatDateDmy(r.transaction_date)}${groupCount > 1 ? ` • ${formatNumber(groupCount, 0)} سطور` : ""}`,
              }),
            ]),
          ]),
          el("div", { className: "data-card-footer" }, [
            el("span", { className: `tx-status-pill ${statusCls}`, text: r.status || "—" }),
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
      pageSize: 15,
      pageSizeOptions: [15, 30, 50, 100],
    },
    excel: {
      filePrefix: "production-ledger",
      sheetName: "سجل الإنتاج",
      columns: ledgerExcelColumns,
    },
    canBulkDelete: (selectedRows) => getDailyTransactionsBulkDeleteGuard(selectedRows),
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let skippedLocked = 0;
      let failed = 0;
      for (const r of selectedRows) {
        if (r.status !== "مسودة") {
          skippedLocked++;
          continue;
        }
        try {
          await dailyTransactionsService.remove(r.id);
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
          ? `تم حذف ${formatNumber(deleted, 0)} مسودة وتُرك ${formatNumber(skippedLocked + failed, 0)} سجل محمي/تعذر حذفه.`
          : `تم حذف ${formatNumber(deleted, 0)} مسودة بنجاح.`,
        skippedLocked > 0 || failed > 0 ? "warning" : "success"
      );
    },
    primaryAction: {
      label: "تسجيل عملية إنتاج",
      icon: "plus",
      onClick: () => {
        state.activeTab = "workbench";
        render();
      },
    },
    onRefresh: () => loadData(),
    emptyTitle: "لا توجد عمليات إنتاج مسجلة في السجل بعد.",
    emptyFilteredTitle: "لا توجد نتائج مطابقة للبحث في سجل الإنتاج.",
    emptyActionLabel: "تسجيل عملية إنتاج",
    onCreateEmpty: () => {
      state.activeTab = "workbench";
      render();
    },
  });

  function renderKpis() {
    const activeRecipesCount = getActiveRecipes().length;
    const totalRecipesCount = (state.recipes || []).length;
    const records = state.productionRecords || [];
    const todayIso = getTodayIsoDate();

    const confirmed = records.filter((r) => r.status === "معتمد");
    const confirmedOps = new Set(confirmed.map((r) => normalizeText(r.transaction_number)).filter(Boolean));
    const todayRows = confirmed.filter((r) => String(r.transaction_date || "").slice(0, 10) === todayIso);
    const todayOps = new Set(todayRows.map((r) => normalizeText(r.transaction_number)).filter(Boolean));
    const draftRows = records.filter((r) => r.status === "مسودة");

    return renderKpiGrid([
      {
        label: "وصفات التصنيع النشطة",
        value: formatNumber(activeRecipesCount, 0),
        hint: `من إجمالي ${formatNumber(totalRecipesCount, 0)} وصفة معرفة`,
        icon: "layers",
        tone: "teal",
      },
      {
        label: "عمليات الإنتاج المعتمدة",
        value: formatNumber(confirmedOps.size, 0),
        hint: `بإجمالي ${formatNumber(confirmed.length, 0)} سطر حركة`,
        icon: "checkCircle",
        tone: "green",
      },
      {
        label: "عمليات اليوم المعتمدة",
        value: formatNumber(todayOps.size, 0),
        hint: `سطور اليوم المعتمدة: ${formatNumber(todayRows.length, 0)}`,
        icon: "calendar",
        tone: "blue",
      },
      {
        label: "حركات إنتاج مسودة",
        value: formatNumber(draftRows.length, 0),
        hint: "مسودات بانتظار الاعتماد",
        icon: "alert",
        tone: "amber",
      },
    ]);
  }

  async function loadData({ preserveDraft = false } = {}) {
    state.loading = true;
    state.error = null;
    render();

    try {
      const [
        recipes,
        items,
        units,
        itemUnitsRelations,
        accounts,
        accountSets,
        operationTypes,
        dailyTransactions,
      ] = await Promise.all([
        productionDetailsService.list(),
        itemsService.list(),
        unitsService.list(),
        itemUnitsRelationsService.list(),
        accountsService.list(),
        accountsSetsService.list(),
        operationTypesService.list(),
        dailyTransactionsService.list(),
      ]);

      state.recipes = recipes || [];
      state.items = items || [];
      state.units = units || [];
      state.itemUnitsRelations = itemUnitsRelations || [];
      state.accounts = accounts || [];
      state.accountSets = accountSets || [];
      state.operationTypes = operationTypes || [];
      state.dailyTransactions = dailyTransactions || [];
      state.productionRecords = (state.dailyTransactions || []).filter((rec) =>
        isProductionTransaction(rec, state.operationTypes, state.recipes)
      );

      // "Start production from recipe" hand-off from the recipes page:
      // consume the pending recipe id once and pre-select it.
      let pendingRecipeId = "";
      try {
        pendingRecipeId = sessionStorage.getItem(PENDING_PRODUCTION_RECIPE_KEY) || "";
        if (pendingRecipeId) sessionStorage.removeItem(PENDING_PRODUCTION_RECIPE_KEY);
      } catch (_) {
        // ignore storage errors
      }
      if (pendingRecipeId) {
        const pendingRecipe = state.recipes.find(
          (r) => r.id === pendingRecipeId && r.is_active !== false
        );
        if (pendingRecipe) {
          state.activeTab = "workbench";
          loadRecipeIntoBatch(pendingRecipe.id, { multiplier: "1" });
        }
      }

      if (batch.recipeId && !preserveDraft && !batch.partiallyPosted && !batch.unresolvedSubmission) {
        const currentRecipe = state.recipes.find((r) => r.id === batch.recipeId && r.is_active !== false);
        if (!currentRecipe) {
          loadRecipeIntoBatch("");
        } else {
          loadRecipeIntoBatch(currentRecipe.id, { multiplier: batch.multiplier || "1" });
        }
      }
    } catch (err) {
      state.error = err?.message || "تعذر تحميل بيانات شاشة الإنتاج.";
    } finally {
      state.loading = false;
      render();
    }
  }

  const kpiSlot = el("div", { className: "page-kpi-slot" });
  const tabsSlot = el("div", { className: "prod-tabs-slot" });
  const workbenchSlot = el("div", { className: "prod-workbench-slot" });
  const ledgerSlot = el("div", { className: "prod-ledger-slot" });
  let slotsMounted = false;

  function ensureSlots() {
    if (slotsMounted) return;
    ledgerSlot.replaceChildren(ledgerTable.element);
    container.replaceChildren(kpiSlot, tabsSlot, workbenchSlot, ledgerSlot);
    slotsMounted = true;
  }

  function renderTabsBar() {
    const switchTab = (tabId) => {
      if (state.activeTab === tabId) return;
      state.activeTab = tabId;
      render();
    };

    tabsSlot.replaceChildren(
      el("div", { className: "prod-tabs" }, [
        el("button", {
          type: "button",
          className: `prod-tab-btn ${state.activeTab === "workbench" ? "is-active" : ""}`.trim(),
          onClick: () => switchTab("workbench"),
        }, [
          createIcon("factory", { size: 15 }),
          el("span", { text: "تسجيل عملية إنتاج" }),
        ]),
        el("button", {
          type: "button",
          className: `prod-tab-btn ${state.activeTab === "ledger" ? "is-active" : ""}`.trim(),
          onClick: () => switchTab("ledger"),
        }, [
          createIcon("history", { size: 15 }),
          el("span", { text: "سجل الإنتاج" }),
          el("span", {
            className: "prod-tab-count ltr-num",
            text: formatNumber((state.productionRecords || []).length, 0),
          }),
        ]),
      ])
    );
  }

  function render() {
    ensureSlots();
    kpiSlot.replaceChildren(renderKpis());
    renderTabsBar();

    const isWorkbench = state.activeTab === "workbench";
    workbenchSlot.hidden = !isWorkbench;
    ledgerSlot.hidden = isWorkbench;

    if (isWorkbench) {
      renderWorkbench(workbenchSlot);
    } else {
      cleanupWorkbenchControls();
      clearChildren(workbenchSlot);
      ledgerTable.setData(state.productionRecords, {
        loading: state.loading,
        error: state.error,
      });
    }
  }

  return {
    mount() {
      ensureSlots();
      loadData();
    },
    destroy() {
      cleanupWorkbenchControls();
      ledgerTable.destroy();
    },
  };
}
