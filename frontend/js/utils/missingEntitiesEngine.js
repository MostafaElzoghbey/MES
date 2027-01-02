import { normalizeSearchText, normalizeText, toWesternDigits } from "./format.js";
import { findSimilarRecords, normalizeBarcodeValue } from "./fuzzyArabic.js";

/**
 * محرك كشف ومعالجة النواقص العلائقية الذكي (Pure Missing Entities Engine)
 * — خالٍ تماماً من DOM ليعمل في الواجهة الأمامية واختبارات Node مباشرةً.
 *
 * المزايا الأساسية:
 * 1. الترتيب الطوبولوجي (Topological Order):
 *    - المستوى 0: كيانات مستقلة (unit, itemSet, itemFamily, uomGroup, productionLine, accountSet)
 *    - المستوى 1: كيانات رئيسية (item, account) + كيانات حساسة (operationType)
 *    - المستوى 2: علاقات صنف-وحدة ناقصة (itemUnitRelation)
 * 2. كشف التشابه العربي (fuzzyArabic.js) لاقتراح الربط بالسجل الموجود بدل التكرار.
 * 3. استنتاج الوحدة والفئة والسعر والكود/الباركود من نفس صف اللصق أو Excel.
 * 4. قواعد أمان محاسبية صارمة:
 *    - لا يُنشأ `operationType` بصمت أبداً (يتطلب تحديد فئات الحسابات صراحةً).
 *    - لا يُخفى تصنيف `is_stock_holding` في `accountSet` (يُطلب تأكيده صراحةً).
 *    - لا يُفترض `معامل التحويل = 1` لوحدة فرعية أبداً (يُطلب إدخاله صراحةً).
 * 5. تنفيذ ذرّي لكل عنصر مع حفظ الجزئي الآمن عند فشل بعض العناصر.
 */

export const MISSING_ENTITY_TIERS = {
  unit: 0,
  itemSet: 0,
  itemFamily: 0,
  uomGroup: 0,
  productionLine: 0,
  accountSet: 0,
  item: 1,
  account: 1,
  operationType: 1,
  itemUnitRelation: 2,
};

export const MISSING_ENTITY_LABELS = {
  unit: { singular: "وحدة قياس", plural: "وحدات القياس" },
  itemSet: { singular: "فئة صنف", plural: "فئات الأصناف" },
  itemFamily: { singular: "عائلة صنف", plural: "عائلات الأصناف" },
  uomGroup: { singular: "قالب وحدات", plural: "قوالب الوحدات" },
  productionLine: { singular: "خط إنتاج", plural: "خطوط الإنتاج" },
  accountSet: { singular: "فئة حساب", plural: "فئات الحسابات" },
  item: { singular: "صنف", plural: "الأصناف" },
  account: { singular: "حساب", plural: "الحسابات" },
  operationType: { singular: "نوع عملية", plural: "أنواع العمليات" },
  itemUnitRelation: { singular: "علاقة صنف-وحدة", plural: "علاقات الأصناف بالوحدات" },
};

export const TIER_META = [
  { tier: 0, title: "المستوى 1 — كيانات مستقلة", subtitle: "وحدات، فئات، عائلات، خطوط إنتاج" },
  { tier: 1, title: "المستوى 2 — أصناف وحسابات رئيسية", subtitle: "تعتمد على الكيانات المستقلة أعلاه" },
  { tier: 2, title: "المستوى 3 — علاقات صنف-وحدة", subtitle: "ربط الأصناف بوحداتها مع معامل التحويل" },
];

const PRICE_LIST_TO_FIELD = {
  "سعر شراء": "purchase_price",
  "سعر الشراء": "purchase_price",
  "شراء": "purchase_price",
  "سعر البيع قطاعي": "retail_price",
  "سعر قطاعي": "retail_price",
  "قطاعي": "retail_price",
  "سعر البيع جملة": "wholesale_price",
  "سعر جملة": "wholesale_price",
  "جملة": "wholesale_price",
  "سعر خاص": "special_price",
  "خاص": "special_price",
};

const SOURCE_KEY_BY_ENTITY = {
  unit: "units",
  itemSet: "itemSets",
  itemFamily: "itemFamilies",
  uomGroup: "uomGroups",
  productionLine: "productionLines",
  accountSet: "accountSets",
  item: "items",
  account: "accounts",
  operationType: "operationTypes",
  itemUnitRelation: "itemUnitsRelations",
};

export function getEntitySourceList(lookupSources = {}, entity = "") {
  const srcKey = SOURCE_KEY_BY_ENTITY[entity];
  if (!srcKey) return [];
  const list = lookupSources?.[srcKey];
  return Array.isArray(list) ? list : [];
}

export function normalizeMissingLookupKey(rawValue) {
  return normalizeSearchText(toWesternDigits(String(rawValue ?? ""))).replace(/\s+/g, " ").trim();
}

export function makeMissingEntryKey(entity, rawValue) {
  return `${entity}::${normalizeMissingLookupKey(rawValue)}`;
}

export function makeRelationEntryKey(itemRefKey, unitRefKey) {
  return `itemUnitRelation::${itemRefKey}=>${unitRefKey}`;
}

export function makeAliasLookupKey(entity, rawValue) {
  return `${entity}::${normalizeMissingLookupKey(rawValue)}`;
}

function parsePositiveNumber(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parseNonNegativeNumber(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

/**
 * فهرس بحث حتمي (يرفض الأسماء الملتبسة المكررة لتجنب الربط الخاطئ).
 */
export function resolveExistingRecord(entity, rawValue, lookupSources = {}, aliasMap = null) {
  const clean = normalizeText(rawValue);
  if (!clean) return null;

  const list = getEntitySourceList(lookupSources, entity);
  if (list.length === 0 && (!aliasMap || aliasMap.size === 0)) return null;

  // 1) Check exact ID first (always authoritative)
  const byId = list.find((rec) => rec && normalizeText(rec.id) === clean);
  if (byId) return byId;

  // 2) Check session alias map (e.g. user previously linked "كيلو" -> existing unit ID)
  if (aliasMap && aliasMap.size > 0) {
    const aliasKey = makeAliasLookupKey(entity, clean);
    const mapped = aliasMap.get(aliasKey);
    if (mapped?.id) {
      const aliasedRec = list.find((rec) => rec && rec.id === mapped.id);
      if (aliasedRec) return aliasedRec;
      return { id: mapped.id, name: mapped.label || clean, _aliased: true };
    }
  }

  // 3) Check item_code / barcode for items
  if (entity === "item") {
    const westernCode = normalizeText(toWesternDigits(clean));
    const bc = normalizeBarcodeValue(clean);
    const byCode = list.find(
      (rec) =>
        rec
        && ((westernCode && normalizeText(toWesternDigits(rec.item_code || "")) === westernCode)
          || (bc && normalizeBarcodeValue(rec.barcode || "") === bc))
    );
    if (byCode) return byCode;
  }

  // 4) Check exact normalized text (reject if ambiguous)
  const exactMatches = list.filter((rec) => rec && normalizeText(rec.name) === clean);
  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length > 1) return null;

  // 5) Check case-insensitive match (for English names / units)
  const lower = clean.toLowerCase();
  const ciMatches = list.filter((rec) => rec && normalizeText(rec.name).toLowerCase() === lower);
  if (ciMatches.length === 1) return ciMatches[0];
  if (ciMatches.length > 1) return null;

  // 6) Check search-normalized Arabic text (only if unambiguous and no conflict)
  const normKey = normalizeMissingLookupKey(clean);
  if (normKey) {
    const normMatches = list.filter((rec) => rec && normalizeMissingLookupKey(rec.name) === normKey);
    if (normMatches.length === 1) return normMatches[0];
  }

  return null;
}

function getFieldPriceKey(rowValues = {}, fallbackPriceField = "purchase_price") {
  const plRaw = normalizeText(rowValues?.price_list);
  if (plRaw && PRICE_LIST_TO_FIELD[plRaw]) {
    return PRICE_LIST_TO_FIELD[plRaw];
  }
  const txType = normalizeText(rowValues?.transaction_type);
  if (txType.includes("بيع") || txType.includes("مبيع")) return "wholesale_price";
  if (txType.includes("شراء") || txType.includes("توريد")) return "purchase_price";
  return fallbackPriceField || "purchase_price";
}

function pickMostFrequent(countsMap) {
  if (!countsMap || countsMap.size === 0) return "";
  let bestVal = "";
  let bestCount = -1;
  for (const [val, count] of countsMap.entries()) {
    if (count > bestCount) {
      bestVal = val;
      bestCount = count;
    }
  }
  return bestVal;
}

function bumpFrequency(map, value) {
  const clean = normalizeText(value);
  if (!clean) return;
  map.set(clean, (map.get(clean) || 0) + 1);
}

function intersectIdArrays(existing, next) {
  if (!Array.isArray(next) || next.length === 0) return existing;
  const nextSet = new Set(next.map((id) => normalizeText(id)).filter(Boolean));
  if (nextSet.size === 0) return existing;
  if (existing === null) return [...nextSet];
  return existing.filter((id) => nextSet.has(id));
}

function getExistingRelationBetween(itemId, unitId, relations = []) {
  const iId = normalizeText(itemId);
  const uId = normalizeText(unitId);
  if (!iId || !uId) return null;
  return (relations || []).find(
    (r) => r && normalizeText(r.item) === iId && normalizeText(r.unit) === uId
  ) || null;
}

function getItemEmptyBaseRelation(itemId, relations = []) {
  const iId = normalizeText(itemId);
  if (!iId) return null;
  return (relations || []).find(
    (r) => r && normalizeText(r.item) === iId && Boolean(r.is_base) && !normalizeText(r.unit)
  ) || null;
}

function getItemAssignedBaseRelation(itemId, relations = []) {
  const iId = normalizeText(itemId);
  if (!iId) return null;
  return (relations || []).find(
    (r) => r && normalizeText(r.item) === iId && Boolean(r.is_base) && Boolean(normalizeText(r.unit))
  ) || null;
}

function addOccurrence(entry, rowNumber, fieldLabel) {
  if (!entry.rowNumbers.includes(rowNumber)) {
    entry.rowNumbers.push(rowNumber);
  }
  entry.occurrences += 1;
  if (fieldLabel && !entry.fieldLabels.includes(fieldLabel)) {
    entry.fieldLabels.push(fieldLabel);
  }
}

/**
 * فحص صفوف اللصق أو استيراد Excel واستخراج كل النواقص العلائقية مرتبة طوبولوجياً.
 *
 * @param {object} params
 * @param {Array<{rowNumber: number, values: object, rawValues?: object}>} params.rows
 * @param {Array<object>} params.fields - توصيف الحقول العلائقية:
 *   { key, label, entity, getAllowedSetIds?: (rowValues, ctx) => string[]|null, onlyStockHolding?: boolean, suggestStockHolding?: boolean, itemKey?: string, unitKey?: string, defaultPriceField?: string, extractEntries?: (rowValues, ctx) => Array<object> }
 * @param {object} params.lookupSources - { items, units, itemSets, itemFamilies, uomGroups, productionLines, accountSets, accounts, operationTypes, itemUnitsRelations }
 * @param {Map} [params.aliasMap] - خريطة اختصارات/ربط سابقة للجلسة
 * @param {object} [params.fuzzyOptions] - { threshold, autoLinkThreshold, enabled }
 * @param {Array<{itemFieldKey: string, unitFieldKey: string, priceFieldKey?: string, priceListKey?: string}>} [params.relationPairs]
 */
export function scanMissingEntities({
  rows = [],
  fields = [],
  lookupSources = {},
  aliasMap = null,
  fuzzyOptions = {},
  relationPairs = [],
} = {}) {
  const fuzzyEnabled = fuzzyOptions.enabled !== false;
  const fuzzyThreshold = Number.isFinite(fuzzyOptions.threshold) ? fuzzyOptions.threshold : 0.72;
  const autoLinkThreshold = Number.isFinite(fuzzyOptions.autoLinkThreshold) ? fuzzyOptions.autoLinkThreshold : 0.88;

  const entryMap = new Map();
  const itemInferenceMap = new Map(); // itemEntryKey -> { units: Map, itemSets: Map, itemFamilies: Map, uomGroups: Map, prices: {}, codes: Map, barcodes: Map }
  const accountConstraintMap = new Map(); // accountEntryKey -> { allowedSetIds: string[]|null, conflict: boolean, onlyStockHolding: boolean, sideLabels: Set }
  const accountSetStockHints = new Map(); // accountSetEntryKey -> { stockTrueCount, stockFalseCount }
  const rowRelationCandidates = []; // { rowNumber, itemRef, unitRef, priceInfo, fieldLabel }

  function ensureEntry(entity, rawValue, { rowNumber, fieldLabel = "" } = {}) {
    const clean = normalizeText(rawValue);
    if (!clean) return null;
    const key = makeMissingEntryKey(entity, clean);
    let entry = entryMap.get(key);
    if (!entry) {
      const existingList = getEntitySourceList(lookupSources, entity);
      const suggestions = fuzzyEnabled
        ? findSimilarRecords(clean, existingList, {
            useUnitSynonyms: entity === "unit",
            threshold: fuzzyThreshold,
            limit: 4,
          })
        : [];
      const top = suggestions[0] || null;
      const isSensitive = entity === "operationType";
      const isAccountSet = entity === "accountSet";

      let defaultAction = "create";
      let defaultTargetId = "";
      if (top && top.score >= autoLinkThreshold) {
        defaultAction = "link";
        defaultTargetId = top.id;
      } else if (isSensitive) {
        // Strict accounting rule: NEVER auto-create operation types silently.
        defaultAction = "skip";
      }

      entry = {
        key,
        entity,
        tier: MISSING_ENTITY_TIERS[entity] ?? 1,
        rawValue: clean,
        displayName: clean,
        rowNumbers: [],
        occurrences: 0,
        fieldLabels: [],
        suggestions,
        sensitive: isSensitive,
        requiresExplicitStockFlag: isAccountSet,
        defaultAction,
        action: defaultAction,
        targetId: defaultTargetId,
        draft: {
          name: clean,
          notes: "",
        },
        inferred: null,
        constraints: null,
      };
      entryMap.set(key, entry);
    }
    if (Number.isFinite(rowNumber)) {
      addOccurrence(entry, rowNumber, fieldLabel);
    }
    return entry;
  }

  function ensureInferenceBucket(itemKey) {
    let b = itemInferenceMap.get(itemKey);
    if (!b) {
      b = {
        units: new Map(),
        unitRefMap: new Map(), // unitRaw -> { kind: "existing"|"missing", id?, entryKey?, label }
        itemSets: new Map(),
        itemFamilies: new Map(),
        uomGroups: new Map(),
        itemCodes: new Map(),
        barcodes: new Map(),
        prices: {},
      };
      itemInferenceMap.set(itemKey, b);
    }
    return b;
  }

  function ensureAccountConstraints(accKey) {
    let c = accountConstraintMap.get(accKey);
    if (!c) {
      c = {
        allowedSetIds: null,
        conflict: false,
        onlyStockHolding: false,
        sideLabels: new Set(),
      };
      accountConstraintMap.set(accKey, c);
    }
    return c;
  }

  function recordMissingRef({
    entity,
    rawValue,
    rowNumber,
    fieldLabel,
    field,
    rowValues,
  }) {
    const clean = normalizeText(rawValue);
    if (!clean) return null;

    const existing = resolveExistingRecord(entity, clean, lookupSources, aliasMap);
    if (existing) {
      return { kind: "existing", id: existing.id, label: existing.name || clean, record: existing };
    }

    const entry = ensureEntry(entity, clean, { rowNumber, fieldLabel });
    if (!entry) return null;

    if (entity === "account" && field) {
      const c = ensureAccountConstraints(entry.key);
      if (field.onlyStockHolding) c.onlyStockHolding = true;
      if (fieldLabel) c.sideLabels.add(fieldLabel);
      if (typeof field.getAllowedSetIds === "function") {
        const allowed = field.getAllowedSetIds(rowValues, { lookupSources, aliasMap });
        if (Array.isArray(allowed) && allowed.length > 0) {
          const prev = c.allowedSetIds;
          const next = intersectIdArrays(prev, allowed);
          if (prev !== null && next.length === 0) {
            c.conflict = true;
          } else {
            c.allowedSetIds = next;
          }
        }
      }
    }

    if (entity === "accountSet" && field && typeof field.suggestStockHolding === "boolean") {
      let hint = accountSetStockHints.get(entry.key);
      if (!hint) {
        hint = { stockTrueCount: 0, stockFalseCount: 0 };
        accountSetStockHints.set(entry.key, hint);
      }
      if (field.suggestStockHolding) hint.stockTrueCount += 1;
      else hint.stockFalseCount += 1;
    }

    return { kind: "missing", entryKey: entry.key, label: clean, entry };
  }

  // Pass 1: scan all fields and collect missing Tier 0 / Tier 1 entries + row relation candidates
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const rowObj = rows[rIdx] || {};
    const rowNumber = Number.isFinite(rowObj.rowNumber) ? rowObj.rowNumber : rIdx + 1;
    const rowValues = rowObj.values || {};
    const rawValues = rowObj.rawValues || rowValues;
    const fieldResolvedRefs = new Map();

    for (const field of fields) {
      if (typeof field.extractEntries === "function") {
        const extracted = field.extractEntries(rawValues[field.key] ?? rowValues[field.key], {
          rowValues,
          rawValues,
          rowNumber,
          lookupSources,
          aliasMap,
        });
        for (const ext of Array.isArray(extracted) ? extracted : []) {
          if (!ext?.entity || !normalizeText(ext.rawValue)) continue;
          const ref = recordMissingRef({
            entity: ext.entity,
            rawValue: ext.rawValue,
            rowNumber,
            fieldLabel: ext.fieldLabel || field.label,
            field: ext,
            rowValues: ext.rowValues || rowValues,
          });
          if (ext.relationPairId && ref) {
            rowRelationCandidates.push({
              pairId: `${rIdx}::${field.key}::${ext.relationPairId}`,
              role: ext.relationRole, // "item" | "unit"
              ref,
              rowNumber,
              fieldLabel: ext.fieldLabel || field.label,
              priceInfo: ext.priceInfo || null,
              itemInference: ext.itemInference || null,
            });
          }
        }
        continue;
      }

      if (!field.entity) continue;
      const rawVal = rawValues[field.key] !== undefined && rawValues[field.key] !== ""
        ? rawValues[field.key]
        : rowValues[field.key];
      const cleanVal = normalizeText(rawVal);
      if (!cleanVal) continue;

      const ref = recordMissingRef({
        entity: field.entity,
        rawValue: cleanVal,
        rowNumber,
        fieldLabel: field.label,
        field,
        rowValues,
      });
      if (ref) {
        fieldResolvedRefs.set(field.key, ref);
      }
    }

    // Collect inference signals from tabular row when an item is missing
    for (const field of fields) {
      if (field.entity !== "item") continue;
      const itemRef = fieldResolvedRefs.get(field.key);
      if (!itemRef || itemRef.kind !== "missing") continue;

      const bucket = ensureInferenceBucket(itemRef.entryKey);
      const unitFieldKey = field.unitFieldKey || "unit";
      const unitRef = fieldResolvedRefs.get(unitFieldKey) || fieldResolvedRefs.get("base_unit");
      if (unitRef) {
        bumpFrequency(bucket.units, unitRef.label);
        bucket.unitRefMap.set(normalizeText(unitRef.label), unitRef);
      }
      const setRef = fieldResolvedRefs.get("item_set");
      if (setRef) bumpFrequency(bucket.itemSets, setRef.kind === "existing" ? setRef.id : setRef.entryKey);
      const famRef = fieldResolvedRefs.get("item_family");
      if (famRef) bumpFrequency(bucket.itemFamilies, famRef.kind === "existing" ? famRef.id : famRef.entryKey);
      const grpRef = fieldResolvedRefs.get("uom_group");
      if (grpRef) bumpFrequency(bucket.uomGroups, grpRef.kind === "existing" ? grpRef.id : grpRef.entryKey);

      const codeVal = normalizeText(toWesternDigits(rowValues.item_code || ""));
      if (codeVal) bumpFrequency(bucket.itemCodes, codeVal);
      const bcVal = normalizeBarcodeValue(rowValues.barcode || "");
      if (bcVal) bumpFrequency(bucket.barcodes, bcVal);

      // Infer prices from explicit columns or unit_price + price_list
      for (const pk of ["purchase_price", "retail_price", "wholesale_price", "special_price"]) {
        const p = parseNonNegativeNumber(rowValues[pk]);
        if (p !== null && p > 0 && bucket.prices[pk] === undefined) {
          bucket.prices[pk] = p;
        }
      }
      const unitPrice = parseNonNegativeNumber(rowValues.unit_price);
      if (unitPrice !== null && unitPrice > 0) {
        const priceKey = getFieldPriceKey(rowValues, field.defaultPriceField || "purchase_price");
        if (bucket.prices[priceKey] === undefined) {
          bucket.prices[priceKey] = unitPrice;
        }
      }
    }

    // Collect tabular relationPairs (item + unit combinations)
    for (const pair of relationPairs) {
      const iRef = fieldResolvedRefs.get(pair.itemFieldKey);
      const uRef = fieldResolvedRefs.get(pair.unitFieldKey);
      if (!iRef || !uRef) continue;
      const unitPrice = pair.priceFieldKey ? parseNonNegativeNumber(rowValues[pair.priceFieldKey]) : null;
      const priceKey = pair.priceListKey
        ? getFieldPriceKey(rowValues, pair.defaultPriceField || "purchase_price")
        : (pair.defaultPriceField || "purchase_price");
      rowRelationCandidates.push({
        direct: true,
        itemRef: iRef,
        unitRef: uRef,
        rowNumber,
        fieldLabel: pair.label || "علاقة صنف-وحدة",
        priceInfo: unitPrice !== null && unitPrice > 0 ? { [priceKey]: unitPrice } : null,
      });
    }
  }

  // Merge grouped extracted relation candidates (from multi-line recipe cells)
  const groupedExtracted = new Map();
  const directCandidates = [];
  for (const cand of rowRelationCandidates) {
    if (cand.direct) {
      directCandidates.push(cand);
      continue;
    }
    let grp = groupedExtracted.get(cand.pairId);
    if (!grp) {
      grp = { rowNumber: cand.rowNumber, fieldLabel: cand.fieldLabel, itemRef: null, unitRef: null, priceInfo: null };
      groupedExtracted.set(cand.pairId, grp);
    }
    if (cand.role === "item") grp.itemRef = cand.ref;
    if (cand.role === "unit") grp.unitRef = cand.ref;
    if (cand.priceInfo) grp.priceInfo = { ...(grp.priceInfo || {}), ...cand.priceInfo };
  }
  for (const grp of groupedExtracted.values()) {
    if (grp.itemRef && grp.unitRef) {
      directCandidates.push(grp);
      if (grp.itemRef.kind === "missing") {
        const bucket = ensureInferenceBucket(grp.itemRef.entryKey);
        bumpFrequency(bucket.units, grp.unitRef.label);
        bucket.unitRefMap.set(normalizeText(grp.unitRef.label), grp.unitRef);
      }
    }
  }

  // Hydrate inferred defaults on Tier-1 items and constraints on accounts & accountSets
  for (const entry of entryMap.values()) {
    if (entry.entity === "item") {
      const b = itemInferenceMap.get(entry.key);
      if (b) {
        const topUnitLabel = pickMostFrequent(b.units);
        const topUnitRef = topUnitLabel ? b.unitRefMap.get(topUnitLabel) : null;
        const inferredItemSet = pickMostFrequent(b.itemSets);
        const inferredFamily = pickMostFrequent(b.itemFamilies);
        const inferredGroup = pickMostFrequent(b.uomGroups);
        const inferredCode = pickMostFrequent(b.itemCodes);
        const inferredBarcode = pickMostFrequent(b.barcodes);
        entry.inferred = {
          baseUnitRef: topUnitRef || null,
          item_set: inferredItemSet || "",
          item_family: inferredFamily || "",
          uom_group: inferredGroup || "",
          item_code: inferredCode || "",
          barcode: inferredBarcode || "",
          prices: { ...b.prices },
        };
        entry.draft = {
          ...entry.draft,
          base_unit: topUnitRef
            ? (topUnitRef.kind === "existing" ? topUnitRef.id : `__ref:${topUnitRef.entryKey}`)
            : "",
          item_set: inferredItemSet
            ? (inferredItemSet.includes("::") ? `__ref:${inferredItemSet}` : inferredItemSet)
            : "",
          item_family: inferredFamily
            ? (inferredFamily.includes("::") ? `__ref:${inferredFamily}` : inferredFamily)
            : "",
          uom_group: inferredGroup
            ? (inferredGroup.includes("::") ? `__ref:${inferredGroup}` : inferredGroup)
            : "",
          item_code: inferredCode || "",
          barcode: inferredBarcode || "",
          net_weight: "",
          purchase_price: b.prices.purchase_price ?? "",
          retail_price: b.prices.retail_price ?? "",
          wholesale_price: b.prices.wholesale_price ?? "",
          special_price: b.prices.special_price ?? "",
          notes: entry.draft.notes || "",
        };
      } else {
        entry.draft = {
          ...entry.draft,
          base_unit: "",
          item_set: "",
          item_family: "",
          uom_group: "",
          item_code: "",
          barcode: "",
          net_weight: "",
          purchase_price: "",
          retail_price: "",
          wholesale_price: "",
          special_price: "",
          notes: entry.draft.notes || "",
        };
      }
    } else if (entry.entity === "account") {
      const c = accountConstraintMap.get(entry.key);
      entry.constraints = {
        allowedSetIds: c?.allowedSetIds ?? null,
        conflict: Boolean(c?.conflict),
        onlyStockHolding: Boolean(c?.onlyStockHolding),
        sideLabels: c ? [...c.sideLabels] : [],
      };
      // Auto-select account_set ONLY when there is a single unambiguous allowed set
      let defaultSetId = "";
      if (entry.constraints.allowedSetIds?.length === 1 && !entry.constraints.conflict) {
        defaultSetId = entry.constraints.allowedSetIds[0];
      }
      entry.draft = {
        ...entry.draft,
        account_set: defaultSetId,
        contact_name: "",
        phone: "",
        address: "",
      };
    } else if (entry.entity === "accountSet") {
      const hint = accountSetStockHints.get(entry.key);
      const suggested = hint && hint.stockTrueCount > hint.stockFalseCount
        ? true
        : hint && hint.stockFalseCount > hint.stockTrueCount
          ? false
          : null; // null forces explicit confirmation!
      entry.draft = {
        ...entry.draft,
        is_stock_holding: suggested,
      };
    } else if (entry.entity === "operationType") {
      entry.draft = {
        ...entry.draft,
        createdRecordId: "",
      };
    }
  }

  // Pass 2: detect Tier-2 missing itemUnitRelation pairs
  const relations = getEntitySourceList(lookupSources, "itemUnitRelation");
  for (const cand of directCandidates) {
    const { itemRef, unitRef, rowNumber, fieldLabel, priceInfo } = cand;
    const itemRefKey = itemRef.kind === "existing" ? `id:${itemRef.id}` : `ref:${itemRef.entryKey}`;
    const unitRefKey = unitRef.kind === "existing" ? `id:${unitRef.id}` : `ref:${unitRef.entryKey}`;

    if (itemRef.kind === "existing" && unitRef.kind === "existing") {
      if (getExistingRelationBetween(itemRef.id, unitRef.id, relations)) {
        continue; // Already linked!
      }
    } else if (itemRef.kind === "missing") {
      const itemEntry = entryMap.get(itemRef.entryKey);
      const chosenBase = itemEntry?.draft?.base_unit || "";
      const unitToken = unitRef.kind === "existing" ? unitRef.id : `__ref:${unitRef.entryKey}`;
      // Skip creating a duplicate Tier-2 relation for the unit already selected as the new item's base unit!
      if (chosenBase && chosenBase === unitToken) {
        continue;
      }
    }

    const relKey = makeRelationEntryKey(itemRefKey, unitRefKey);
    let relEntry = entryMap.get(relKey);
    if (!relEntry) {
      const emptyBase = itemRef.kind === "existing"
        ? getItemEmptyBaseRelation(itemRef.id, relations)
        : null;
      const hasAssignedBase = itemRef.kind === "existing"
        ? Boolean(getItemAssignedBaseRelation(itemRef.id, relations))
        : true; // New items get their base unit in Tier 1
      const relationMode = emptyBase ? "assign_base" : hasAssignedBase ? "add_sub" : "assign_base";
      const displayLabel = `${itemRef.label} ↔ ${unitRef.label}`;

      relEntry = {
        key: relKey,
        entity: "itemUnitRelation",
        tier: 2,
        rawValue: displayLabel,
        displayName: displayLabel,
        rowNumbers: [],
        occurrences: 0,
        fieldLabels: [],
        suggestions: [],
        sensitive: false,
        requiresExplicitStockFlag: false,
        defaultAction: "create",
        action: "create",
        targetId: "",
        relationMeta: {
          itemRef,
          unitRef,
          relationMode,
          existingBaseRelationId: emptyBase?.id || "",
        },
        draft: {
          conversion_factor: relationMode === "assign_base" ? "1" : "",
          purchase_price: priceInfo?.purchase_price ?? "",
          retail_price: priceInfo?.retail_price ?? "",
          wholesale_price: priceInfo?.wholesale_price ?? "",
          special_price: priceInfo?.special_price ?? "",
          barcode: "",
          notes: "",
        },
        inferred: priceInfo ? { prices: { ...priceInfo } } : null,
        constraints: null,
      };
      entryMap.set(relKey, relEntry);
    }
    addOccurrence(relEntry, rowNumber, fieldLabel);
  }

  const entries = [...entryMap.values()].sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.sensitive !== b.sensitive) return a.sensitive ? 1 : -1;
    if (a.entity !== b.entity) return a.entity.localeCompare(b.entity);
    const rA = a.rowNumbers[0] ?? 999999;
    const rB = b.rowNumbers[0] ?? 999999;
    return rA - rB;
  });

  const summary = {
    total: entries.length,
    tier0: entries.filter((e) => e.tier === 0).length,
    tier1: entries.filter((e) => e.tier === 1).length,
    tier2: entries.filter((e) => e.tier === 2).length,
    sensitive: entries.filter((e) => e.sensitive).length,
    autoLinked: entries.filter((e) => e.action === "link").length,
    affectedRows: new Set(entries.flatMap((e) => e.rowNumbers)).size,
  };

  return { entries, summary };
}

/**
 * استرجاع المعرّف الفعلي لقيمة قد تكون ID حقيقي أو مرجع مؤقت `__ref:<entryKey>`.
 */
export function resolveDraftRefId(rawVal, resolvedByEntryKey = new Map()) {
  const s = normalizeText(rawVal);
  if (!s) return "";
  if (s.startsWith("__ref:")) {
    const refKey = s.slice(6);
    const resolved = resolvedByEntryKey.get(refKey);
    return resolved?.id || "";
  }
  return s;
}

/**
 * التحقق من صلاحية مسودة إنشاء/ربط عنصر واحد داخل المعالج قبل التنفيذ.
 */
export function validateMissingEntityDraft(entry, resolvedByEntryKey = new Map(), lookupSources = {}) {
  if (!entry) return "عنصر غير صالح.";
  const action = entry.action || "skip";
  if (action === "skip") return null;

  if (action === "link") {
    if (!normalizeText(entry.targetId)) {
      return "يرجى اختيار سجل موجود للربط به.";
    }
    return null;
  }

  // action === "create"
  const draft = entry.draft || {};
  if (entry.entity === "operationType") {
    if (!normalizeText(draft.createdRecordId)) {
      return "لا يمكن إنشاء نوع عملية بقيم افتراضية صامتة؛ افتح نموذج نوع العملية الكامل وحدد فئات الحسابات المسموحة أو اختر الربط/التخطي.";
    }
    return null;
  }

  if (entry.entity === "itemUnitRelation") {
    const meta = entry.relationMeta || {};
    const itemId = meta.itemRef?.kind === "existing"
      ? meta.itemRef.id
      : resolvedByEntryKey.get(meta.itemRef?.entryKey)?.id || "";
    const unitId = meta.unitRef?.kind === "existing"
      ? meta.unitRef.id
      : resolvedByEntryKey.get(meta.unitRef?.entryKey)?.id || "";
    if (!itemId) return "تعذر الربط: الصنف المرتبط لم يُنشأ أو يُربط بعد.";
    if (!unitId) return "تعذر الربط: الوحدة المرتبطة لم تُنشأ أو تُربط بعد.";
    if (meta.relationMode !== "assign_base") {
      const factor = parsePositiveNumber(draft.conversion_factor);
      if (factor === null) {
        return "يرجى إدخال معامل تحويل موجب أكبر من صفر للوحدة الفرعية.";
      }
    }
    for (const [pk, label] of [
      ["purchase_price", "سعر الشراء"],
      ["retail_price", "سعر البيع قطاعي"],
      ["wholesale_price", "سعر البيع جملة"],
      ["special_price", "سعر خاص"],
    ]) {
      if (draft[pk] !== "" && draft[pk] !== undefined && draft[pk] !== null) {
        if (parseNonNegativeNumber(draft[pk]) === null) {
          return `${label} يجب أن يكون رقماً موجباً أو صفراً.`;
        }
      }
    }
    return null;
  }

  const name = normalizeText(draft.name);
  if (!name) return `يرجى إدخال اسم ${MISSING_ENTITY_LABELS[entry.entity]?.singular || "السجل"}.`;

  if (entry.entity === "accountSet") {
    if (typeof draft.is_stock_holding !== "boolean") {
      return "يرجى تحديد صراحةً ما إذا كانت فئة الحساب تحمل مخزوناً أم لا.";
    }
    return null;
  }

  if (entry.entity === "account") {
    const setId = resolveDraftRefId(draft.account_set, resolvedByEntryKey);
    if (!setId) return "يرجى اختيار فئة الحساب.";
    const allowed = entry.constraints?.allowedSetIds;
    if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(setId)) {
      return "فئة الحساب المختارة غير مسموحة لقواعد نوع العملية.";
    }
    if (entry.constraints?.onlyStockHolding) {
      const sets = getEntitySourceList(lookupSources, "accountSet");
      const foundSet = sets.find((s) => s.id === setId);
      if (foundSet && !foundSet.is_stock_holding) {
        return "هذا الحقل يتطلب اختيار فئة حساب تحمل مخزوناً (مخزن/منفذ/سيارة).";
      }
    }
    return null;
  }

  if (entry.entity === "item") {
    if (normalizeText(draft.createdRecordId)) {
      return null;
    }
    const itemCode = normalizeText(toWesternDigits(draft.item_code || ""));
    if (itemCode.length > 60) return "كود الصنف (SKU) يجب ألا يتجاوز 60 حرفاً.";
    const barcode = normalizeBarcodeValue(draft.barcode || "");
    if (barcode.length > 80) return "الباركود يجب ألا يتجاوز 80 حرفاً.";
    const notes = normalizeText(draft.notes || "");
    if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";
    if (draft.net_weight !== "" && draft.net_weight !== undefined && draft.net_weight !== null) {
      if (parseNonNegativeNumber(draft.net_weight) === null) {
        return "الوزن الصافي يجب أن يكون رقماً موجباً أو صفراً.";
      }
    }
    const unitVal = normalizeText(draft.base_unit);
    if (unitVal && unitVal.startsWith("__ref:")) {
      const resolvedUnitId = resolveDraftRefId(unitVal, resolvedByEntryKey);
      if (!resolvedUnitId) {
        return "الوحدة الأساسية المختارة لم تُنشأ أو تُربط بعد.";
      }
    }
    for (const [pk, label] of [
      ["purchase_price", "سعر الشراء"],
      ["retail_price", "سعر البيع قطاعي"],
      ["wholesale_price", "سعر البيع جملة"],
      ["special_price", "سعر خاص"],
    ]) {
      if (draft[pk] !== "" && draft[pk] !== undefined && draft[pk] !== null) {
        if (parseNonNegativeNumber(draft[pk]) === null) {
          return `${label} يجب أن يكون رقماً موجباً أو صفراً.`;
        }
      }
    }
    return null;
  }

  return null;
}

/**
 * تنفيذ خطة المعالج بالترتيب الطوبولوجي الصارم (0 -> 1 -> 2) مع دعم الحفظ الجزئي الآمن.
 */
export async function executeMissingEntitiesPlan({
  entries = [],
  services = {},
  lookupSources = {},
  onProgress = null,
  onItemResolved = null,
} = {}) {
  const ordered = [...entries].sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.sensitive !== b.sensitive) return a.sensitive ? 1 : -1;
    return 0;
  });

  const resolvedByEntryKey = new Map();
  const aliasMap = new Map();
  const createdRecords = [];
  const linkedEntries = [];
  const skippedEntries = [];
  const failedEntries = [];

  const actionableTotal = ordered.filter((e) => e.action !== "skip").length;
  let processed = 0;

  const recordResolution = (entry, record, action, extra = null) => {
    const info = {
      entryKey: entry.key,
      entity: entry.entity,
      rawValue: entry.rawValue,
      id: record.id,
      label: record.name || entry.rawValue,
      record,
      action,
      meta: extra,
    };
    resolvedByEntryKey.set(entry.key, info);
    if (entry.entity !== "itemUnitRelation") {
      aliasMap.set(makeAliasLookupKey(entry.entity, entry.rawValue), {
        entity: entry.entity,
        id: record.id,
        label: record.name || entry.rawValue,
      });
    }
    if (typeof onItemResolved === "function") {
      onItemResolved(entry, info);
    }
    return info;
  };

  for (const entry of ordered) {
    if (entry.action === "skip") {
      skippedEntries.push(entry);
      continue;
    }

    const report = () => {
      processed += 1;
      if (typeof onProgress === "function") {
        onProgress({ completed: processed, total: actionableTotal, entry });
      }
    };

    try {
      const errMsg = validateMissingEntityDraft(entry, resolvedByEntryKey, lookupSources);
      if (errMsg) {
        throw new Error(errMsg);
      }

      if (entry.action === "link") {
        const list = getEntitySourceList(lookupSources, entry.entity);
        const existingRec = list.find((r) => r && r.id === entry.targetId);
        if (!existingRec) {
          throw new Error("السجل المختار للربط لم يعد متاحاً.");
        }
        linkedEntries.push(recordResolution(entry, existingRec, "link"));
        report();
        continue;
      }

      // action === "create"
      const draft = entry.draft || {};
      let createdRec = null;
      let extraMeta = null;

      if (entry.entity === "operationType") {
        const opList = getEntitySourceList(lookupSources, "operationType");
        const opRec = opList.find((r) => r && r.id === draft.createdRecordId);
        if (!opRec) throw new Error("لم يتم إنشاء نوع العملية عبر النموذج الكامل بعد.");
        createdRecords.push(recordResolution(entry, opRec, "create"));
        report();
        continue;
      }

      if (entry.entity === "unit") {
        if (typeof services.createUnit !== "function") throw new Error("خدمة إنشاء الوحدات غير متوفرة.");
        createdRec = await services.createUnit({
          name: normalizeText(draft.name),
          notes: normalizeText(draft.notes),
          is_active: true,
        });
      } else if (entry.entity === "itemSet") {
        if (typeof services.createItemSet !== "function") throw new Error("خدمة إنشاء فئات الأصناف غير متوفرة.");
        createdRec = await services.createItemSet({
          name: normalizeText(draft.name),
          notes: normalizeText(draft.notes),
          is_active: true,
        });
      } else if (entry.entity === "itemFamily") {
        if (typeof services.createItemFamily !== "function") throw new Error("خدمة إنشاء عائلات الأصناف غير متوفرة.");
        createdRec = await services.createItemFamily({
          name: normalizeText(draft.name),
          notes: normalizeText(draft.notes),
          is_active: true,
        });
      } else if (entry.entity === "productionLine") {
        if (typeof services.createProductionLine !== "function") throw new Error("خدمة إنشاء خطوط الإنتاج غير متوفرة.");
        createdRec = await services.createProductionLine({
          name: normalizeText(draft.name),
          notes: normalizeText(draft.notes),
          is_active: true,
        });
      } else if (entry.entity === "accountSet") {
        if (typeof services.createAccountSet !== "function") throw new Error("خدمة إنشاء فئات الحسابات غير متوفرة.");
        createdRec = await services.createAccountSet({
          name: normalizeText(draft.name),
          is_stock_holding: Boolean(draft.is_stock_holding),
          notes: normalizeText(draft.notes),
          is_active: true,
        });
      } else if (entry.entity === "uomGroup") {
        if (typeof services.createUomGroup !== "function") throw new Error("خدمة إنشاء قوالب الوحدات غير متوفرة.");
        const baseUnitId = resolveDraftRefId(draft.base_unit, resolvedByEntryKey);
        createdRec = await services.createUomGroup({
          name: normalizeText(draft.name),
          base_unit: baseUnitId,
          sub_units: Array.isArray(draft.sub_units) ? draft.sub_units : [],
          notes: normalizeText(draft.notes),
          is_active: true,
        });
      } else if (entry.entity === "account") {
        if (typeof services.createAccount !== "function") throw new Error("خدمة إنشاء الحسابات غير متوفرة.");
        const accountSetId = resolveDraftRefId(draft.account_set, resolvedByEntryKey);
        createdRec = await services.createAccount({
          name: normalizeText(draft.name),
          account_set: accountSetId,
          contact_name: normalizeText(draft.contact_name),
          phone: normalizeText(draft.phone),
          address: normalizeText(draft.address),
          notes: normalizeText(draft.notes),
          is_active: true,
        });
      } else if (entry.entity === "item") {
        if (normalizeText(draft.createdRecordId)) {
          const itemList = getEntitySourceList(lookupSources, "item");
          const existingItem = itemList.find((it) => it && it.id === draft.createdRecordId);
          if (!existingItem) throw new Error("لم يتم العثور على الصنف المُنشأ من البطاقة الكاملة.");
          createdRecords.push(recordResolution(entry, existingItem, "create"));
          report();
          continue;
        }
        const baseUnitId = resolveDraftRefId(draft.base_unit, resolvedByEntryKey);
        const itemSetId = resolveDraftRefId(draft.item_set, resolvedByEntryKey);
        const itemFamilyId = resolveDraftRefId(draft.item_family, resolvedByEntryKey);
        const uomGroupId = resolveDraftRefId(draft.uom_group, resolvedByEntryKey);
        const parsedNetWeight = draft.net_weight !== "" && draft.net_weight !== undefined && draft.net_weight !== null
          ? parseNonNegativeNumber(draft.net_weight)
          : 0;

        const itemPayload = {
          name: normalizeText(draft.name),
          item_set: itemSetId,
          item_family: itemFamilyId,
          uom_group: uomGroupId,
          item_code: normalizeText(toWesternDigits(draft.item_code || "")),
          barcode: normalizeBarcodeValue(draft.barcode || ""),
          net_weight: parsedNetWeight === null ? 0 : parsedNetWeight,
          notes: normalizeText(draft.notes),
          is_active: true,
        };

        if (baseUnitId && typeof services.createItemWithUnits === "function") {
          const uomGroups = getEntitySourceList(lookupSources, "uomGroup");
          const selectedGroup = uomGroupId ? uomGroups.find((g) => g.id === uomGroupId) : null;
          let rawSubUnits = selectedGroup?.sub_units;
          if (typeof rawSubUnits === "string" && rawSubUnits.trim()) {
            try { rawSubUnits = JSON.parse(rawSubUnits); } catch { rawSubUnits = []; }
          }
          const subUnits = Array.isArray(rawSubUnits)
            ? rawSubUnits
                .filter((s) => s?.unit && s.unit !== baseUnitId && Number(s.conversion_factor) > 0)
                .map((s) => ({
                  unit: s.unit,
                  conversion_factor: s.conversion_factor,
                  notes: s.notes || "",
                }))
            : [];

          const bundle = await services.createItemWithUnits({
            item: itemPayload,
            baseUnit: {
              unit: baseUnitId,
              purchase_price: draft.purchase_price !== "" ? draft.purchase_price : 0,
              retail_price: draft.retail_price !== "" ? draft.retail_price : 0,
              wholesale_price: draft.wholesale_price !== "" ? draft.wholesale_price : 0,
              special_price: draft.special_price !== "" ? draft.special_price : 0,
            },
            subUnits,
          });
          createdRec = bundle?.item || bundle;
          extraMeta = bundle;
        } else {
          if (typeof services.createItem !== "function") throw new Error("خدمة إنشاء الأصناف غير متوفرة.");
          createdRec = await services.createItem(itemPayload);
        }
      } else if (entry.entity === "itemUnitRelation") {
        const meta = entry.relationMeta || {};
        const itemId = meta.itemRef?.kind === "existing"
          ? meta.itemRef.id
          : resolvedByEntryKey.get(meta.itemRef?.entryKey)?.id || "";
        const unitId = meta.unitRef?.kind === "existing"
          ? meta.unitRef.id
          : resolvedByEntryKey.get(meta.unitRef?.entryKey)?.id || "";

        // Guard: if Tier-1 item creation (with base unit or UoM group) already linked this pair, reuse it!
        const liveRelations = getEntitySourceList(lookupSources, "itemUnitRelation");
        const alreadyLinked = getExistingRelationBetween(itemId, unitId, liveRelations);
        if (alreadyLinked) {
          linkedEntries.push(recordResolution(entry, alreadyLinked, "link"));
          report();
          continue;
        }

        const liveEmptyBase = getItemEmptyBaseRelation(itemId, liveRelations);
        if ((meta.relationMode === "assign_base" && meta.existingBaseRelationId) || liveEmptyBase?.id) {
          if (typeof services.updateItemUnitRelation !== "function") {
            throw new Error("خدمة تحديث الوحدة الأساسية غير متوفرة.");
          }
          const targetBaseId = liveEmptyBase?.id || meta.existingBaseRelationId;
          createdRec = await services.updateItemUnitRelation(targetBaseId, {
            item: itemId,
            unit: unitId,
            is_base: true,
            conversion_factor: 1,
            purchase_price: draft.purchase_price !== "" ? draft.purchase_price : null,
            retail_price: draft.retail_price !== "" ? draft.retail_price : null,
            wholesale_price: draft.wholesale_price !== "" ? draft.wholesale_price : null,
            special_price: draft.special_price !== "" ? draft.special_price : null,
            barcode: normalizeBarcodeValue(draft.barcode || ""),
            notes: normalizeText(draft.notes),
          });
        } else {
          if (typeof services.createItemUnitRelation !== "function") {
            throw new Error("خدمة ربط الوحدة بالصنف غير متوفرة.");
          }
          createdRec = await services.createItemUnitRelation({
            item: itemId,
            unit: unitId,
            is_base: false,
            conversion_factor: parsePositiveNumber(draft.conversion_factor),
            purchase_price: draft.purchase_price !== "" ? draft.purchase_price : null,
            retail_price: draft.retail_price !== "" ? draft.retail_price : null,
            wholesale_price: draft.wholesale_price !== "" ? draft.wholesale_price : null,
            special_price: draft.special_price !== "" ? draft.special_price : null,
            barcode: normalizeBarcodeValue(draft.barcode || ""),
            notes: normalizeText(draft.notes),
          });
        }
      }

      if (!createdRec?.id) {
        throw new Error("لم يرجع الخادم معرّف السجل المُنشأ.");
      }

      createdRecords.push(recordResolution(entry, createdRec, "create", extraMeta));
      report();
    } catch (err) {
      failedEntries.push({
        entry,
        message: err?.message || "تعذر إنشاء أو ربط هذا العنصر.",
      });
      report();
    }
  }

  return {
    resolvedByEntryKey,
    aliasMap,
    created: createdRecords,
    linked: linkedEntries,
    skipped: skippedEntries,
    failed: failedEntries,
  };
}

/**
 * تحليل نص منسوخ من Excel / Google Sheets لإضافة بنود مباشرة في شاشة الفواتير (#vouchers).
 * يدعم الصيغ الشائعة بمرونة تامة:
 * - سطر عناوين اختياري يُتخطى تلقائياً (الصنف / الوحدة / الكمية / السعر / ملاحظة)
 * - 5 أعمدة: الصنف | الوحدة | الكمية | السعر | ملاحظة
 * - 4 أعمدة: الصنف | الوحدة | الكمية | السعر (أو ملاحظة إذا لم تكن رقماً)
 * - 3 أعمدة: الصنف | الوحدة | الكمية (أو الصنف | الكمية | السعر إذا كان العمود الثاني رقماً!)
 * - 2 عمود:  الصنف أو الباركود | الكمية
 * - 1 عمود:  الصنف أو الباركود (الكمية = 1)
 */
const VOUCHER_HEADER_TOKENS = new Set([
  "الصنف", "اسم الصنف", "item", "product", "الباركود", "barcode", "الكود", "code",
  "الوحدة", "unit", "الكمية", "qty", "quantity", "السعر", "سعر الوحدة", "price", "ملاحظة", "ملاحظات", "notes",
]);

export function parseVoucherPasteText(rawText) {
  const clean = String(rawText ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!clean.trim()) return [];
  const rawLines = clean
    .split("\n")
    .map((line) => line.split("\t").map((cell) => normalizeText(cell)))
    .filter((cells) => cells.some(Boolean));

  if (rawLines.length === 0) return [];

  let startIdx = 0;
  const firstRowMatches = rawLines[0].filter((cell) =>
    VOUCHER_HEADER_TOKENS.has(normalizeSearchText(cell)) || VOUCHER_HEADER_TOKENS.has(cell.toLowerCase())
  ).length;
  if (firstRowMatches >= 2 || (rawLines[0].length === 1 && VOUCHER_HEADER_TOKENS.has(normalizeSearchText(rawLines[0][0])))) {
    startIdx = 1;
  }

  const parsed = [];
  for (let i = startIdx; i < rawLines.length; i++) {
    const c = rawLines[i];
    const rowNumber = i + 1;
    const itemRaw = c[0] || "";
    if (!itemRaw) continue;

    let unitRaw = "";
    let quantityRaw = "1";
    let priceRaw = "";
    let notes = "";

    if (c.length === 1) {
      quantityRaw = "1";
    } else if (c.length === 2) {
      const asNum = parsePositiveNumber(c[1]);
      if (asNum !== null) {
        quantityRaw = String(asNum);
      } else {
        unitRaw = c[1];
        quantityRaw = "1";
      }
    } else if (c.length === 3) {
      const secondNum = parsePositiveNumber(c[1]);
      if (secondNum !== null) {
        // Format: Item | Qty | Price
        quantityRaw = String(secondNum);
        const thirdNum = parseNonNegativeNumber(c[2]);
        if (thirdNum !== null) priceRaw = String(thirdNum);
        else notes = c[2];
      } else {
        // Format: Item | Unit | Qty
        unitRaw = c[1];
        const qNum = parsePositiveNumber(c[2]);
        quantityRaw = qNum !== null ? String(qNum) : (c[2] || "1");
      }
    } else if (c.length === 4) {
      // Format: Item | Unit | Qty | Price (or Notes)
      unitRaw = c[1];
      const qNum = parsePositiveNumber(c[2]);
      quantityRaw = qNum !== null ? String(qNum) : (c[2] || "1");
      const fourthNum = parseNonNegativeNumber(c[3]);
      if (fourthNum !== null) priceRaw = String(fourthNum);
      else notes = c[3];
    } else {
      // 5+ cols: Item | Unit | Qty | Price | Notes
      unitRaw = c[1];
      const qNum = parsePositiveNumber(c[2]);
      quantityRaw = qNum !== null ? String(qNum) : (c[2] || "1");
      const fourthNum = parseNonNegativeNumber(c[3]);
      priceRaw = fourthNum !== null ? String(fourthNum) : "";
      notes = c.slice(4).filter(Boolean).join(" - ");
    }

    parsed.push({
      rowNumber,
      values: {
        item: itemRaw,
        unit: unitRaw,
        quantity: quantityRaw,
        unit_price: priceRaw,
        notes,
      },
      rawValues: {
        item: itemRaw,
        unit: unitRaw,
        quantity: quantityRaw,
        unit_price: priceRaw,
        notes,
      },
    });
  }

  return parsed;
}
