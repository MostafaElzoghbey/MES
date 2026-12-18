import { normalizeText, toWesternDigits } from "../utils/format.js";
import { isStockHoldingAccountSet } from "./accountsSetsService.js";
import {
  TRANSACTION_STATUSES,
  dailyTransactionsService,
  findItemUnitRelation,
  getTodayIsoDate,
  roundMetric,
  toIsoDateString,
  validateDailyTransactionPayload,
} from "./dailyTransactionsService.js";
import {
  OUTPUT_PRODUCT_TYPES,
  getOutputTargetKey,
  parsePositiveRecipeQuantity,
  parseRecipeLines,
  resolveProductionOperationRoles,
  roundRecipeMetric,
} from "./productionDetailsService.js";

export const PRODUCTION_SECTION_META = {
  input: {
    key: "input",
    title: "الأصناف المدخلة (المواد الخام)",
    badgeLabel: "مدخلات",
    tone: "issue",
  },
  packaging: {
    key: "packaging",
    title: "التعبئة والتغليف",
    badgeLabel: "تعبئة",
    tone: "issue",
  },
  output: {
    key: "output",
    title: "الأصناف المخرجة (المنتجات)",
    badgeLabel: "مخرجات",
    tone: "production",
  },
};

const NOTE_TAG_REGEX = /^\[(?:تشغيلة:\s*[^|\]]+\s*\|\s*)?وصفة:\s*([^|\]]+?)\s*\|\s*([^\]]+?)\]\s*(.*)$/s;
const VALID_STATUS_VALUES = TRANSACTION_STATUSES.map((s) => s.value);

export function formatProductionNote({ recipeName = "", sectionLabel = "", userNotes = "" } = {}) {
  const cleanRecipe = normalizeText(recipeName) || "وصفة غير محددة";
  const cleanSection = normalizeText(sectionLabel) || "إنتاج";
  const cleanNotes = normalizeText(userNotes);
  const tag = `[وصفة: ${cleanRecipe} | ${cleanSection}]`;
  return cleanNotes ? `${tag} ${cleanNotes}` : tag;
}

export function extractProductionMeta(notes = "") {
  const raw = String(notes ?? "").trim();
  const match = raw.match(NOTE_TAG_REGEX);
  if (!match) {
    return {
      hasTag: false,
      recipeName: "",
      sectionLabel: "",
      userNotes: raw,
    };
  }
  return {
    hasTag: true,
    recipeName: normalizeText(match[1]),
    sectionLabel: normalizeText(match[2]),
    userNotes: normalizeText(match[3]),
  };
}

export function isProductionTransaction(record, operationTypes = [], recipes = []) {
  if (!record || typeof record !== "object") return false;
  const txType = normalizeText(record.transaction_type);
  const opMatch = (Array.isArray(operationTypes) ? operationTypes : []).find(
    (op) => normalizeText(op?.name) === txType
  );
  if (opMatch) {
    const tone = normalizeText(opMatch.tone);
    if (tone === "scrap") return false;
  }

  const meta = extractProductionMeta(record.notes);
  if (meta.hasTag) return true;

  if (opMatch) {
    const tone = normalizeText(opMatch.tone);
    if (tone === "production") return true;
    if (Array.isArray(recipes) && recipes.length > 0) {
      const usedInRecipe = recipes.some(
        (r) =>
          r?.input_operation_type === opMatch.id
          || r?.output_operation_type === opMatch.id
          || r?.packaging_operation_type === opMatch.id
      );
      if (usedInRecipe) return true;
    }
    if (tone === "issue" && txType.includes("إنتاج")) return true;
  }

  return txType === "إنتاج" || txType === "صرف خامات للإنتاج";
}

export function createProductionLineDraft(overrides = {}) {
  return {
    uid: normalizeText(overrides.uid) || `line_${Math.random().toString(36).slice(2, 10)}`,
    section: normalizeText(overrides.section) || "input",
    item: normalizeText(overrides.item),
    unit: normalizeText(overrides.unit),
    default_quantity: overrides.default_quantity ?? 0,
    per_unit_quantity: overrides.per_unit_quantity ?? 0,
    quantity: overrides.quantity ?? 0,
    output_type: normalizeText(overrides.output_type) || "منتج أساسي",
    target_output_item: normalizeText(overrides.target_output_item),
    target_output_unit: normalizeText(overrides.target_output_unit),
    linked_output_quantity: Number.isFinite(Number(overrides.linked_output_quantity))
      ? roundRecipeMetric(Number(overrides.linked_output_quantity), 4)
      : 0,
    from_account: normalizeText(overrides.from_account),
    to_account: normalizeText(overrides.to_account),
    transaction_type: normalizeText(overrides.transaction_type),
    price_list: "يدوي",
    unit_price: 0,
    is_quantity_readonly: Boolean(overrides.is_quantity_readonly),
  };
}

export function recalculatePackagingFromOutputs({ outputs = [], packaging = [] } = {}) {
  const outputQtyByTarget = new Map();
  const outputQtyByItem = new Map();

  for (const out of Array.isArray(outputs) ? outputs : []) {
    if (!out) continue;
    const itemId = normalizeText(out.item);
    const unitId = normalizeText(out.unit);
    const cleaned = toWesternDigits(String(out.quantity ?? "")).replace(/,/g, "").trim();
    const rawQty = cleaned === "" ? 0 : Number(cleaned);
    const safeQty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
    const targetKey = getOutputTargetKey(itemId, unitId);
    if (targetKey) {
      outputQtyByTarget.set(targetKey, roundRecipeMetric((outputQtyByTarget.get(targetKey) || 0) + safeQty, 4));
    }
    if (itemId) {
      outputQtyByItem.set(itemId, roundRecipeMetric((outputQtyByItem.get(itemId) || 0) + safeQty, 4));
    }
  }

  return (Array.isArray(packaging) ? packaging : []).map((pkg) => {
    const targetKey = getOutputTargetKey(pkg.target_output_item, pkg.target_output_unit);
    let linkedQty = 0;
    if (pkg.target_output_item && pkg.target_output_unit && outputQtyByTarget.has(targetKey)) {
      linkedQty = outputQtyByTarget.get(targetKey);
    } else if (pkg.target_output_item && !pkg.target_output_unit && outputQtyByItem.has(normalizeText(pkg.target_output_item))) {
      linkedQty = outputQtyByItem.get(normalizeText(pkg.target_output_item));
    }

    const perUnit = Number(pkg.per_unit_quantity ?? pkg.default_quantity);
    const safePerUnit = Number.isFinite(perUnit) && perUnit > 0 ? perUnit : 0;
    const calculatedQty = roundRecipeMetric(safePerUnit * linkedQty, 4);

    return {
      ...pkg,
      linked_output_quantity: linkedQty,
      quantity: calculatedQty,
      price_list: "يدوي",
      unit_price: 0,
      is_quantity_readonly: true,
    };
  });
}

export function computeProductionSummaryCounts({ inputs = [], packaging = [], outputs = [] } = {}) {
  const safeSum = (list) =>
    roundRecipeMetric(
      (Array.isArray(list) ? list : []).reduce((acc, line) => {
        const cleaned = toWesternDigits(String(line?.quantity ?? "")).replace(/,/g, "").trim();
        const q = cleaned === "" ? 0 : Number(cleaned);
        return Number.isFinite(q) && q > 0 ? acc + q : acc;
      }, 0),
      4
    );

  const safeInputs = Array.isArray(inputs) ? inputs : [];
  const safePackaging = Array.isArray(packaging) ? packaging : [];
  const safeOutputs = Array.isArray(outputs) ? outputs : [];

  const mainOutputCount = safeOutputs.filter(
    (line) => (normalizeText(line?.output_type) || "منتج أساسي") === "منتج أساسي"
  ).length;
  const subOutputCount = safeOutputs.filter(
    (line) => normalizeText(line?.output_type) === "منتج فرعي"
  ).length;

  return {
    inputCount: safeInputs.length,
    inputQty: safeSum(safeInputs),
    packagingCount: safePackaging.length,
    packagingQty: safeSum(safePackaging),
    outputCount: safeOutputs.length,
    mainOutputCount,
    subOutputCount,
    outputQty: safeSum(safeOutputs),
    totalLines: safeInputs.length + safePackaging.length + safeOutputs.length,
  };
}

export function buildProductionDraftFromRecipe(recipe, { multiplier = 1, operationTypes = [] } = {}) {
  if (!recipe || typeof recipe !== "object") {
    return {
      recipeId: "",
      recipeName: "",
      multiplier: 1,
      inputs: [],
      outputs: [],
      packaging: [],
    };
  }

  const multCleaned = toWesternDigits(String(multiplier ?? "")).replace(/,/g, "").trim();
  const multNum = multCleaned === "" ? 0 : Number(multCleaned);
  const safeMult = Number.isFinite(multNum) && multNum >= 0 ? roundRecipeMetric(multNum, 4) : 0;
  const roles = resolveProductionOperationRoles(operationTypes, recipe);

  const rawInputs = parseRecipeLines(recipe.input_items, { role: "input" });
  const rawOutputs = parseRecipeLines(recipe.output_items, { role: "output" });
  const rawPackaging = parseRecipeLines(recipe.packaging_items, { role: "packaging" });

  const inputs = rawInputs.map((line, idx) => {
    const defQty = Number(line.default_quantity) || 0;
    return createProductionLineDraft({
      uid: `input_${idx + 1}`,
      section: "input",
      item: line.item,
      unit: line.unit,
      default_quantity: defQty,
      per_unit_quantity: defQty,
      quantity: roundRecipeMetric(defQty * safeMult, 4),
      from_account: line.from_account,
      to_account: line.to_account,
      transaction_type: roles.input.name,
      is_quantity_readonly: false,
    });
  });

  const outputs = rawOutputs.map((line, idx) => {
    const defQty = Number(line.default_quantity) || 0;
    const outType = OUTPUT_PRODUCT_TYPES.includes(line.output_type) ? line.output_type : "منتج أساسي";
    return createProductionLineDraft({
      uid: `output_${idx + 1}`,
      section: "output",
      item: line.item,
      unit: line.unit,
      default_quantity: defQty,
      per_unit_quantity: defQty,
      quantity: roundRecipeMetric(defQty * safeMult, 4),
      output_type: outType,
      from_account: line.from_account,
      to_account: line.to_account,
      transaction_type: roles.output.name,
      is_quantity_readonly: false,
    });
  });

  const initialPackaging = rawPackaging.map((line, idx) => {
    const perUnit = Number(line.default_quantity) || 0;
    return createProductionLineDraft({
      uid: `packaging_${idx + 1}`,
      section: "packaging",
      item: line.item,
      unit: line.unit,
      default_quantity: perUnit,
      per_unit_quantity: perUnit,
      target_output_item: line.target_output_item,
      target_output_unit:
        line.target_output_unit || (outputs.find((o) => o.item === line.target_output_item)?.unit || ""),
      from_account: line.from_account,
      to_account: line.to_account,
      transaction_type: roles.packaging.name,
      is_quantity_readonly: true,
    });
  });

  const packaging = recalculatePackagingFromOutputs({ outputs, packaging: initialPackaging });

  return {
    recipeId: normalizeText(recipe.id),
    recipeName: normalizeText(recipe.name),
    multiplier: safeMult,
    inputs,
    outputs,
    packaging,
  };
}

function resolveConversionFactor(itemUnitsRelations = [], itemId = "", unitId = "") {
  const rel = findItemUnitRelation(itemUnitsRelations, itemId, unitId);
  const factor = rel ? Number(rel.conversion_factor) : NaN;
  if (Number.isFinite(factor) && factor > 0) {
    return factor;
  }
  return 1;
}

export function buildStockAvailabilityLookup({
  accounts = [],
  accountSets = [],
  dailyTransactions = [],
  itemUnitsRelations = [],
} = {}) {
  const baseBalances = new Map();
  const unitBalances = new Map();
  const setById = new Map((Array.isArray(accountSets) ? accountSets : []).map((s) => [normalizeText(s?.id), s]));
  const accountsMap = new Map(
    (Array.isArray(accounts) ? accounts : []).map((acc) => [normalizeText(acc?.id), acc])
  );

  const adjustBalance = (accountId, itemId, unitId, deltaQty, explicitBaseDelta = null) => {
    if (!accountId || !itemId || !Number.isFinite(deltaQty)) return;
    const factor = resolveConversionFactor(itemUnitsRelations, itemId, unitId);
    const baseDelta = explicitBaseDelta !== null && Number.isFinite(explicitBaseDelta)
      ? explicitBaseDelta
      : deltaQty * factor;
    const baseKey = `${accountId}::${itemId}`;
    baseBalances.set(baseKey, roundMetric((baseBalances.get(baseKey) || 0) + baseDelta, 6));

    if (unitId) {
      const unitKey = `${accountId}::${itemId}::${unitId}`;
      unitBalances.set(unitKey, roundMetric((unitBalances.get(unitKey) || 0) + deltaQty, 6));
    }
  };

  for (const tx of Array.isArray(dailyTransactions) ? dailyTransactions : []) {
    if (!tx || normalizeText(tx.status) !== "معتمد") continue;
    const itemId = normalizeText(tx.item);
    const unitId = normalizeText(tx.unit);
    const fromId = normalizeText(tx.from_account);
    const toId = normalizeText(tx.to_account);

    const totalQty = Number(tx.total_quantity);
    const rawQty = Number(tx.quantity);
    const hasExplicitBase = Number.isFinite(totalQty) && totalQty > 0;
    const effectiveQty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : (hasExplicitBase ? totalQty : 0);
    if (effectiveQty <= 0 && !hasExplicitBase) continue;

    if (fromId) adjustBalance(fromId, itemId, unitId, -effectiveQty, hasExplicitBase ? -totalQty : null);
    if (toId) adjustBalance(toId, itemId, unitId, effectiveQty, hasExplicitBase ? totalQty : null);
  }

  return {
    getBaseBalance(accountId, itemId) {
      return roundMetric(baseBalances.get(`${normalizeText(accountId)}::${normalizeText(itemId)}`) || 0, 4);
    },
    getAvailableInUnit(accountId, itemId, unitId) {
      const baseBal = baseBalances.get(`${normalizeText(accountId)}::${normalizeText(itemId)}`) || 0;
      const factor = resolveConversionFactor(itemUnitsRelations, itemId, unitId);
      if (factor <= 0) {
        return roundMetric(
          unitBalances.get(`${normalizeText(accountId)}::${normalizeText(itemId)}::${normalizeText(unitId)}`) || 0,
          4
        );
      }
      return roundMetric(baseBal / factor, 4);
    },
    consumeSimulated(accountId, itemId, unitId, qty) {
      adjustBalance(normalizeText(accountId), normalizeText(itemId), normalizeText(unitId), -qty);
    },
    creditSimulated(accountId, itemId, unitId, qty) {
      adjustBalance(normalizeText(accountId), normalizeText(itemId), normalizeText(unitId), qty);
    },
    isWarehouseAccount(accountId) {
      const acc = accountsMap.get(normalizeText(accountId));
      if (!acc) return false;
      const accSet = setById.get(normalizeText(acc.account_set)) || acc.expand?.account_set || null;
      return isStockHoldingAccountSet(accSet);
    },
  };
}

export function validateProductionBatchLines({
  recipe = null,
  transactionDate = "",
  status = "معتمد",
  multiplier = 1,
  inputs = [],
  outputs = [],
  packaging = [],
  notes = "",
  accounts = [],
  accountSets = [],
  items = [],
  itemSets = [],
  itemUnitsRelations = [],
  operationTypes = [],
  dailyTransactions = [],
  enforceStockCheck = true,
} = {}) {
  const errors = [];
  const cleanDate = toIsoDateString(transactionDate || getTodayIsoDate());
  if (!cleanDate) {
    errors.push("يرجى تحديد تاريخ عملية إنتاج صحيح.");
  }

  const normalizedStatus = normalizeText(status) || "معتمد";
  if (!VALID_STATUS_VALUES.includes(normalizedStatus) || normalizedStatus === "ملغى") {
    errors.push("حالة العملية يجب أن تكون معتمد أو مسودة.");
  }

  if (!recipe || !normalizeText(recipe.id)) {
    errors.push("يرجى اختيار وصفة التصنيع أولاً.");
  } else if (recipe.is_active === false) {
    errors.push("الوصفة المحددة غير نشطة ولا يمكن التسجيل عليها.");
  }

  const multValid = parsePositiveRecipeQuantity(multiplier);
  if (multValid === null) {
    errors.push("معامل التشغيلة (المضاعف) يجب أن يكون رقماً أكبر من صفر.");
  }

  const safeInputs = Array.isArray(inputs) ? inputs : [];
  const safeOutputs = Array.isArray(outputs) ? outputs : [];
  const safePackaging = recalculatePackagingFromOutputs({
    outputs: safeOutputs,
    packaging: Array.isArray(packaging) ? packaging : [],
  });

  if (safeInputs.length === 0) {
    errors.push("الوصفة لا تحتوي على مواد خام مدخلة.");
  }
  if (safeOutputs.length === 0) {
    errors.push("الوصفة لا تحتوي على منتجات مخرجة.");
  }

  const roles = resolveProductionOperationRoles(operationTypes, recipe);
  const itemsMap = new Map((Array.isArray(items) ? items : []).map((it) => [it.id, it]));
  const stockLookup = buildStockAvailabilityLookup({
    accounts,
    accountSets,
    dailyTransactions,
    itemUnitsRelations,
  });

  const payloadLines = [];

  const checkSectionLines = (lines, sectionKey, sectionMeta) => {
    lines.forEach((line, idx) => {
      const rowLabel = `${sectionMeta.badgeLabel} (صف ${idx + 1})`;
      const itemObj = itemsMap.get(normalizeText(line.item));
      const itemName = itemObj?.name || `#${idx + 1}`;
      const qty = parsePositiveRecipeQuantity(line.quantity);

      if (qty === null) {
        if (sectionKey === "packaging") {
          errors.push(
            `${rowLabel} (${itemName}): الكمية المحسوبة للتعبئة تساوي صفر لأن المنتج المخرج المرتبط كميته صفر أو غير صالحة.`
          );
        } else {
          errors.push(`${rowLabel} (${itemName}): يجب إدخال كمية أكبر من صفر.`);
        }
        return;
      }

      const txType = normalizeText(line.transaction_type) || roles[sectionKey].name;
      const lineNotes = formatProductionNote({
        recipeName: recipe?.name || "",
        sectionLabel: sectionMeta.badgeLabel,
        userNotes: notes,
      });

      const txBody = {
        transaction_date: cleanDate,
        transaction_number: "AUTO",
        transaction_type: txType,
        from_account: normalizeText(line.from_account),
        to_account: normalizeText(line.to_account),
        item: normalizeText(line.item),
        unit: normalizeText(line.unit),
        quantity: qty,
        price_list: "يدوي",
        unit_price: 0,
        status: normalizedStatus,
        notes: lineNotes,
      };

      const txError = validateDailyTransactionPayload(txBody, itemUnitsRelations, null, null, {
        accounts,
        accountSets,
        operationTypes,
        records: dailyTransactions,
        items,
        itemSets,
      });

      if (txError) {
        errors.push(`${rowLabel} (${itemName}): ${txError}`);
        return;
      }

      if (
        enforceStockCheck
        && normalizedStatus === "معتمد"
        && stockLookup.isWarehouseAccount(txBody.from_account)
      ) {
        const factor = resolveConversionFactor(itemUnitsRelations, txBody.item, txBody.unit);
        const neededBase = roundMetric(qty * factor, 6);
        const currentBase = stockLookup.getBaseBalance(txBody.from_account, txBody.item);
        if (currentBase + 1e-6 < neededBase) {
          const availableInUnit = stockLookup.getAvailableInUnit(txBody.from_account, txBody.item, txBody.unit);
          errors.push(
            `${rowLabel} (${itemName}): الرصيد المتاح في المخزن المصدر (${availableInUnit}) غير كافٍ للكمية المطلوبة (${qty}).`
          );
          return;
        }
      }

      if (normalizedStatus === "معتمد") {
        stockLookup.consumeSimulated(txBody.from_account, txBody.item, txBody.unit, qty);
        stockLookup.creditSimulated(txBody.to_account, txBody.item, txBody.unit, qty);
      }

      payloadLines.push({
        section: sectionKey,
        body: txBody,
      });
    });
  };

  checkSectionLines(safeInputs, "input", PRODUCTION_SECTION_META.input);
  checkSectionLines(safePackaging, "packaging", PRODUCTION_SECTION_META.packaging);
  checkSectionLines(safeOutputs, "output", PRODUCTION_SECTION_META.output);

  return {
    valid: errors.length === 0,
    errors,
    recalculatedPackaging: safePackaging,
    payloadLines,
    summary: computeProductionSummaryCounts({
      inputs: safeInputs,
      packaging: safePackaging,
      outputs: safeOutputs,
    }),
  };
}

export async function postProductionBatch({
  recipe,
  transactionDate,
  status = "معتمد",
  multiplier = 1,
  inputs = [],
  outputs = [],
  packaging = [],
  notes = "",
  accounts = [],
  accountSets = [],
  items = [],
  itemSets = [],
  itemUnitsRelations = [],
  operationTypes = [],
  dailyTransactions = [],
  enforceStockCheck = true,
  createRecordFn = null,
} = {}) {
  const validation = validateProductionBatchLines({
    recipe,
    transactionDate,
    status,
    multiplier,
    inputs,
    outputs,
    packaging,
    notes,
    accounts,
    accountSets,
    items,
    itemSets,
    itemUnitsRelations,
    operationTypes,
    dailyTransactions,
    enforceStockCheck,
  });

  if (!validation.valid) {
    const err = new Error(validation.errors[0] || "تعذر حفظ عملية الإنتاج بسبب أخطاء في البيانات.");
    err.validationErrors = validation.errors;
    throw err;
  }

  const createFn = typeof createRecordFn === "function"
    ? createRecordFn
    : (body) => dailyTransactionsService.create(body, itemUnitsRelations);

  // Group lines that share identical header fields so each group shares one OP-YYYYMMDD-NNN
  const headerGroups = new Map();
  for (const entry of validation.payloadLines) {
    const b = entry.body;
    const headerKey = [
      b.transaction_date,
      b.transaction_type,
      b.from_account,
      b.to_account,
    ].join("::");
    if (!headerGroups.has(headerKey)) {
      headerGroups.set(headerKey, []);
    }
    headerGroups.get(headerKey).push(b);
  }

  const createdRecords = [];
  const transactionNumbers = [];

  for (const groupLines of headerGroups.values()) {
    let groupTxNumber = "AUTO";
    for (let i = 0; i < groupLines.length; i += 1) {
      const payload = {
        ...groupLines[i],
        transaction_number: groupTxNumber,
      };
      const created = await createFn(payload);
      createdRecords.push(created);
      if (i === 0 && created?.transaction_number) {
        groupTxNumber = created.transaction_number;
        transactionNumbers.push(groupTxNumber);
      }
    }
  }

  return {
    createdRecords,
    transactionNumbers,
    groupCount: headerGroups.size,
    summary: validation.summary,
  };
}

export const productionService = {
  formatProductionNote,
  extractProductionMeta,
  isProductionTransaction,
  createProductionLineDraft,
  recalculatePackagingFromOutputs,
  computeProductionSummaryCounts,
  buildProductionDraftFromRecipe,
  buildStockAvailabilityLookup,
  validateProductionBatchLines,
  postProductionBatch,
};
