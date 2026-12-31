import { pbClient } from "../api/pbClient.js";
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

function encodeNoteTagField(value) {
  return String(value ?? "")
    .replace(/%/g, "%25")
    .replace(/\|/g, "%7C")
    .replace(/\[/g, "%5B")
    .replace(/\]/g, "%5D");
}

function decodeNoteTagField(value) {
  return String(value ?? "").replace(
    /%(25|5B|5D|7C)/gi,
    (_, code) => ({ "25": "%", "5b": "[", "5d": "]", "7c": "|" })[code.toLowerCase()]
  );
}

export function formatProductionNote({ recipeName = "", sectionLabel = "", userNotes = "" } = {}) {
  const cleanRecipe = encodeNoteTagField(normalizeText(recipeName) || "وصفة غير محددة");
  const cleanSection = encodeNoteTagField(normalizeText(sectionLabel) || "إنتاج");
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
    recipeName: normalizeText(decodeNoteTagField(match[1])),
    sectionLabel: normalizeText(decodeNoteTagField(match[2])),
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
      ? roundRecipeMetric(Number(overrides.linked_output_quantity), 6)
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
  const outputUnitsByItem = new Map();

  for (const out of Array.isArray(outputs) ? outputs : []) {
    if (!out) continue;
    const itemId = normalizeText(out.item);
    const unitId = normalizeText(out.unit);
    const cleaned = toWesternDigits(String(out.quantity ?? "")).replace(/,/g, "").trim();
    const rawQty = cleaned === "" ? 0 : Number(cleaned);
    const safeQty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
    const targetKey = getOutputTargetKey(itemId, unitId);
    if (targetKey) {
      outputQtyByTarget.set(targetKey, roundRecipeMetric((outputQtyByTarget.get(targetKey) || 0) + safeQty, 6));
    }
    if (itemId) {
      outputQtyByItem.set(itemId, roundRecipeMetric((outputQtyByItem.get(itemId) || 0) + safeQty, 6));
      if (!outputUnitsByItem.has(itemId)) outputUnitsByItem.set(itemId, new Set());
      if (unitId) outputUnitsByItem.get(itemId).add(unitId);
    }
  }

  return (Array.isArray(packaging) ? packaging : []).map((pkg) => {
    const targetKey = getOutputTargetKey(pkg.target_output_item, pkg.target_output_unit);
    const targetItemId = normalizeText(pkg.target_output_item);
    let linkedQty = 0;
    if (pkg.target_output_item && pkg.target_output_unit && outputQtyByTarget.has(targetKey)) {
      linkedQty = outputQtyByTarget.get(targetKey);
    } else if (
      targetItemId
      && !normalizeText(pkg.target_output_unit)
      && outputQtyByItem.has(targetItemId)
      // Never sum quantities across different units for a unit-less target:
      // that yields a meaningless number (e.g. 10 kg + 100 pcs = 110).
      && (outputUnitsByItem.get(targetItemId)?.size || 0) <= 1
    ) {
      linkedQty = outputQtyByItem.get(targetItemId);
    }

    const perUnit = Number(pkg.per_unit_quantity ?? pkg.default_quantity);
    const safePerUnit = Number.isFinite(perUnit) && perUnit > 0 ? perUnit : 0;
    const calculatedQty = roundRecipeMetric(safePerUnit * linkedQty, 6);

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
      6
    );

  const safeInputs = Array.isArray(inputs) ? inputs : [];
  const safePackaging = Array.isArray(packaging) ? packaging : [];
  const safeOutputs = Array.isArray(outputs) ? outputs : [];

  // Counts describe lines that actually carry a positive quantity; empty
  // draft rows (quantity 0/blank) are not counted as real lines.
  const hasPositiveQty = (line) => {
    const cleaned = toWesternDigits(String(line?.quantity ?? "")).replace(/,/g, "").trim();
    const q = cleaned === "" ? 0 : Number(cleaned);
    return Number.isFinite(q) && q > 0;
  };
  const countedInputs = safeInputs.filter(hasPositiveQty);
  const countedPackaging = safePackaging.filter(hasPositiveQty);
  const countedOutputs = safeOutputs.filter(hasPositiveQty);

  const mainOutputCount = countedOutputs.filter(
    (line) => (normalizeText(line?.output_type) || "منتج أساسي") === "منتج أساسي"
  ).length;
  const subOutputCount = countedOutputs.filter(
    (line) => normalizeText(line?.output_type) === "منتج فرعي"
  ).length;

  return {
    inputCount: countedInputs.length,
    inputQty: safeSum(safeInputs),
    packagingCount: countedPackaging.length,
    packagingQty: safeSum(safePackaging),
    outputCount: countedOutputs.length,
    mainOutputCount,
    subOutputCount,
    outputQty: safeSum(safeOutputs),
    totalLines: countedInputs.length + countedPackaging.length + countedOutputs.length,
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
  const safeMult = Number.isFinite(multNum) && multNum >= 0 ? roundRecipeMetric(multNum, 6) : 0;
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
      quantity: roundRecipeMetric(defQty * safeMult, 6),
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
      quantity: roundRecipeMetric(defQty * safeMult, 6),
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
      // Fill the target unit only when the item has exactly one output unit;
      // with several units the target stays ambiguous and validation will
      // surface it instead of silently picking the first output.
      target_output_unit:
        line.target_output_unit
        || (() => {
          const units = new Set(
            outputs.filter((o) => o.item === line.target_output_item).map((o) => o.unit)
          );
          return units.size === 1 ? [...units][0] : "";
        })(),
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

  const applyDelta = (baseMap, unitMap, accountId, itemId, unitId, deltaQty, explicitBaseDelta = null) => {
    if (!accountId || !itemId || !Number.isFinite(deltaQty)) return;
    const factor = resolveConversionFactor(itemUnitsRelations, itemId, unitId);
    const baseDelta = explicitBaseDelta !== null && Number.isFinite(explicitBaseDelta)
      ? explicitBaseDelta
      : deltaQty * factor;
    const baseKey = `${accountId}::${itemId}`;
    baseMap.set(baseKey, roundMetric((baseMap.get(baseKey) || 0) + baseDelta, 6));

    if (unitId) {
      const unitKey = `${accountId}::${itemId}::${unitId}`;
      unitMap.set(unitKey, roundMetric((unitMap.get(unitKey) || 0) + deltaQty, 6));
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

    if (fromId) applyDelta(baseBalances, unitBalances, fromId, itemId, unitId, -effectiveQty, hasExplicitBase ? -totalQty : null);
    if (toId) applyDelta(baseBalances, unitBalances, toId, itemId, unitId, effectiveQty, hasExplicitBase ? totalQty : null);
  }

  const createLookupView = (baseMap, unitMap) => ({
    getBaseBalance(accountId, itemId) {
      return roundMetric(baseMap.get(`${normalizeText(accountId)}::${normalizeText(itemId)}`) || 0, 6);
    },
    getAvailableInUnit(accountId, itemId, unitId) {
      const baseBal = baseMap.get(`${normalizeText(accountId)}::${normalizeText(itemId)}`) || 0;
      const factor = resolveConversionFactor(itemUnitsRelations, itemId, unitId);
      if (factor <= 0) {
        return roundMetric(
          unitMap.get(`${normalizeText(accountId)}::${normalizeText(itemId)}::${normalizeText(unitId)}`) || 0,
          4
        );
      }
      return roundMetric(baseBal / factor, 6);
    },
    consumeSimulated(accountId, itemId, unitId, qty) {
      applyDelta(baseMap, unitMap, normalizeText(accountId), normalizeText(itemId), normalizeText(unitId), -qty);
    },
    creditSimulated(accountId, itemId, unitId, qty) {
      applyDelta(baseMap, unitMap, normalizeText(accountId), normalizeText(itemId), normalizeText(unitId), qty);
    },
    isWarehouseAccount(accountId) {
      const acc = accountsMap.get(normalizeText(accountId));
      if (!acc) return false;
      const accSet = setById.get(normalizeText(acc.account_set)) || acc.expand?.account_set || null;
      return isStockHoldingAccountSet(accSet);
    },
    clone() {
      return createLookupView(new Map(baseMap), new Map(unitMap));
    },
  });

  return createLookupView(baseBalances, unitBalances);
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
  const cleanDate = toIsoDateString(transactionDate);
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
  const itemsMap = new Map(
    (Array.isArray(items) ? items : []).map((it) => [normalizeText(it?.id), it])
  );
  const warnings = [];
  const stockLookup = buildStockAvailabilityLookup({
    accounts,
    accountSets,
    dailyTransactions,
    itemUnitsRelations,
  });

  const payloadLines = [];
  const pendingShortages = [];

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
      if (lineNotes.length > 500) {
        errors.push(
          `${rowLabel} (${itemName}): الملاحظات مع وسم الوصفة تتجاوز 500 حرف (${lineNotes.length})؛ اختصر اسم الوصفة أو الملاحظة.`
        );
        return;
      }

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
          pendingShortages.push({
            rowLabel,
            itemName,
            fromAccount: txBody.from_account,
            item: txBody.item,
            unit: txBody.unit,
            qty,
            availableInUnit,
          });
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

  // Physical order: inputs are consumed, outputs are produced (credited),
  // then packaging draws — packaging may draw from the just-produced stock.
  checkSectionLines(safeInputs, "input", PRODUCTION_SECTION_META.input);
  checkSectionLines(safeOutputs, "output", PRODUCTION_SECTION_META.output);
  checkSectionLines(safePackaging, "packaging", PRODUCTION_SECTION_META.packaging);

  // Build warnings after the full batch simulation so items credited later in
  // the same batch are not falsely reported as ending with a negative balance.
  for (const s of pendingShortages) {
    const finalBase = stockLookup.getBaseBalance(s.fromAccount, s.item);
    if (finalBase < -1e-6) {
      const finalInUnit = stockLookup.getAvailableInUnit(s.fromAccount, s.item, s.unit);
      warnings.push(
        `${s.rowLabel} (${s.itemName}): تنبيه رصيد سالب — المتاح قبل السطر (${s.availableInUnit}) أقل من المطلوب (${s.qty})، وسيصبح الرصيد بعد اكتمال الدفعة (${finalInUnit}). سيُسمح بالترحيل مع التنبيه.`
      );
    } else {
      warnings.push(
        `${s.rowLabel} (${s.itemName}): نقص رصيد حالي وقت السطر (${s.availableInUnit}) قبل إضافة مخرجات الدفعة لنفس الصنف.`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    recalculatedPackaging: safePackaging,
    payloadLines,
    summary: computeProductionSummaryCounts({
      inputs: safeInputs,
      packaging: safePackaging,
      outputs: safeOutputs,
    }),
  };
}

export function generateIdempotencyKey() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `pbr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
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
  idempotencyKey = "",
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

  const attachPartial = (err, createdRecords, transactionNumbers) => {
    err.createdRecords = createdRecords;
    err.transactionNumbers = transactionNumbers;
    err.partial = createdRecords.length > 0;
    return err;
  };

  // Preferred path (real backend): one atomic request — the server wraps
  // the whole batch in a DB transaction, so the batch either posts fully
  // or rolls back completely. A 404 means the running backend predates the
  // endpoint (nothing was created), so only then do we fall back to the
  // sequential path below. Any other error (incl. network timeouts after
  // the request was sent) must NOT fall back, or a committed batch could
  // be posted twice.
  if (typeof createRecordFn !== "function") {
    const batchKey = normalizeText(idempotencyKey) || generateIdempotencyKey();
    try {
      const lines = validation.payloadLines.map((entry) => entry.body);
      const result = await pbClient.createProductionBatch(lines, { idempotencyKey: batchKey });
      return {
        createdRecords: Array.isArray(result?.createdRecords) ? result.createdRecords : [],
        transactionNumbers: Array.isArray(result?.transactionNumbers) ? result.transactionNumbers : [],
        groupCount: result?.groupCount ?? (result?.transactionNumbers?.length || 0),
        summary: validation.summary,
        warnings: Array.isArray(result?.warnings) ? result.warnings : validation.warnings,
        atomic: true,
        idempotencyKey: result?.idempotencyKey || batchKey,
        replayed: Boolean(result?.replayed),
      };
    } catch (err) {
      err.idempotencyKey = batchKey;
      if (err?.status !== 404) throw attachPartial(err, [], []);
      // 404: endpoint absent on this backend — fall through to sequential.
    }
  }

  const createFn = typeof createRecordFn === "function"
    ? createRecordFn
    : (body) => dailyTransactionsService.create(body, itemUnitsRelations);

  // Preserve original line order (inputs -> outputs -> packaging) so later
  // lines can draw from stock credited by earlier lines, while assigning one
  // shared OP-YYYYMMDD-NNN per unique header tuple.
  const txNumberByHeader = new Map();
  const createdRecords = [];
  const transactionNumbers = [];
  let attemptedCount = 0;

  try {
    for (const entry of validation.payloadLines) {
      const b = entry.body;
      const headerKey = [
        b.transaction_date,
        b.transaction_type,
        b.from_account,
        b.to_account,
      ].join("::");
      const existingTxNumber = txNumberByHeader.get(headerKey);
      const isFirstForHeader = !existingTxNumber;
      const payload = {
        ...b,
        transaction_number: isFirstForHeader ? "AUTO" : existingTxNumber,
      };
      attemptedCount += 1;
      const created = await createFn(payload);
      createdRecords.push(created);
      if (isFirstForHeader && created?.transaction_number) {
        txNumberByHeader.set(headerKey, created.transaction_number);
        transactionNumbers.push(created.transaction_number);
      }
    }
  } catch (err) {
    // Sequential path is not atomic: surface both acknowledged records AND
    // whether an attempted line had an ambiguous outcome (e.g. lost response
    // or server 5xx on the very first line) so the caller locks the draft
    // instead of inviting a duplicate retry.
    const isAmbiguousStatus =
      err?.status === 0
      || err?.status === undefined
      || err?.status === null
      || Number(err?.status) >= 500;
    err.sequentialFallback = true;
    err.attemptedCount = attemptedCount;
    err.ambiguousCommit = attemptedCount > 0 && isAmbiguousStatus;
    throw attachPartial(err, createdRecords, transactionNumbers);
  }

  return {
    createdRecords,
    transactionNumbers,
    groupCount: txNumberByHeader.size,
    summary: validation.summary,
    warnings: validation.warnings,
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
  generateIdempotencyKey,
  postProductionBatch,
};
