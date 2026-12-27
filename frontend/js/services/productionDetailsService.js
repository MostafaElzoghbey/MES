import { pbClient } from "../api/pbClient.js";
import { normalizeText, toWesternDigits } from "../utils/format.js";
import { OPERATION_TONES } from "./operationTypesService.js";
import {
  filterAccountsForTransaction,
  findItemUnitRelation,
  getTransactionTypeOptions,
  roundMetric,
} from "./dailyTransactionsService.js";

const COLLECTION = "productionDetails";

export const OUTPUT_PRODUCT_TYPES = ["منتج أساسي", "منتج فرعي"];

export const PRODUCTION_DETAIL_TONES = OPERATION_TONES.map((t) => t.value);

const RECIPE_ROLE_DEFAULT_NAMES = {
  input: "صرف خامات للإنتاج",
  packaging: "صرف خامات للإنتاج",
  output: "إنتاج",
};

const RECIPE_ROLE_TONES = {
  input: "issue",
  packaging: "issue",
  output: "production",
};

export function roundRecipeMetric(value, decimals = 6) {
  return roundMetric(value, decimals);
}

export function parsePositiveRecipeQuantity(value) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }
  const cleaned = toWesternDigits(String(value)).replace(/,/g, "").trim();
  const num = Number(cleaned);
  if (!cleaned || !Number.isFinite(num) || num <= 0) {
    return null;
  }
  const rounded = roundRecipeMetric(num, 6);
  return rounded > 0 ? rounded : null;
}

export function getOutputTargetKey(itemId, unitId) {
  const item = normalizeText(itemId);
  const unit = normalizeText(unitId);
  if (!item) return "";
  return `${item}::${unit}`;
}

export function parseRecipeLines(rawLines, { role = "input" } = {}) {
  let list = rawLines;
  if (typeof list === "string") {
    const trimmed = list.trim();
    if (!trimmed) return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];

  return list
    .filter((entry) => entry && typeof entry === "object")
    .map((entry) => {
      const cleanedQty = toWesternDigits(String(entry.default_quantity ?? "")).replace(/,/g, "").trim();
      const qtyNum = Number(cleanedQty);
      const base = {
        item: normalizeText(entry.item),
        unit: normalizeText(entry.unit),
        default_quantity:
          cleanedQty !== "" && Number.isFinite(qtyNum) && qtyNum > 0
            ? roundRecipeMetric(qtyNum, 6)
            : (entry.default_quantity ?? ""),
        from_account: normalizeText(entry.from_account),
        to_account: normalizeText(entry.to_account),
      };

      if (role === "output" || entry.output_type !== undefined) {
        const rawType = normalizeText(entry.output_type);
        base.output_type = rawType || "منتج أساسي";
      }

      if (
        role === "packaging"
        || entry.target_output_item !== undefined
        || entry.target_output_unit !== undefined
      ) {
        base.target_output_item = normalizeText(entry.target_output_item);
        base.target_output_unit = normalizeText(entry.target_output_unit);
      }

      return base;
    });
}

function findOperationTypeForRole(operationTypes = [], role = "input", preferredIdOrName = "") {
  const list = Array.isArray(operationTypes) ? operationTypes : [];
  const preferred = normalizeText(preferredIdOrName);
  if (preferred) {
    const byIdOrName =
      list.find((op) => normalizeText(op?.id) === preferred)
      || list.find((op) => normalizeText(op?.name) === preferred);
    if (byIdOrName) return byIdOrName;
  }

  const options = getTransactionTypeOptions(list);
  const activeOnly = options.filter((op) => op.record?.is_active !== false);
  const pool = activeOnly.length ? activeOnly : options;

  const preferredName = RECIPE_ROLE_DEFAULT_NAMES[role] || RECIPE_ROLE_DEFAULT_NAMES.input;
  const preferredTone = RECIPE_ROLE_TONES[role] || RECIPE_ROLE_TONES.input;

  const found =
    pool.find((op) => normalizeText(op.value) === preferredName)
    || pool.find((op) => normalizeText(op.tone) === preferredTone)
    || null;
  return found?.record || null;
}

export function resolveProductionOperationRoles(operationTypes = [], recipe = null) {
  const inputOp = findOperationTypeForRole(
    operationTypes,
    "input",
    recipe?.input_operation_type || ""
  );
  const packagingOp = findOperationTypeForRole(
    operationTypes,
    "packaging",
    recipe?.packaging_operation_type || recipe?.input_operation_type || ""
  );
  const outputOp = findOperationTypeForRole(
    operationTypes,
    "output",
    recipe?.output_operation_type || ""
  );

  return {
    input: {
      role: "input",
      operationType: inputOp,
      id: normalizeText(inputOp?.id),
      name: normalizeText(inputOp?.name) || RECIPE_ROLE_DEFAULT_NAMES.input,
      tone: normalizeText(inputOp?.tone) || RECIPE_ROLE_TONES.input,
    },
    packaging: {
      role: "packaging",
      operationType: packagingOp,
      id: normalizeText(packagingOp?.id),
      name: normalizeText(packagingOp?.name) || RECIPE_ROLE_DEFAULT_NAMES.packaging,
      tone: normalizeText(packagingOp?.tone) || RECIPE_ROLE_TONES.packaging,
    },
    output: {
      role: "output",
      operationType: outputOp,
      id: normalizeText(outputOp?.id),
      name: normalizeText(outputOp?.name) || RECIPE_ROLE_DEFAULT_NAMES.output,
      tone: normalizeText(outputOp?.tone) || RECIPE_ROLE_TONES.output,
    },
  };
}

export function getAllowedAccountsForRecipeRole(
  accounts = [],
  accountSets = [],
  operationTypes = [],
  role = "input",
  { operationTypeId = "", includeFromIds = [], includeToIds = [] } = {}
) {
  const roles = resolveProductionOperationRoles(
    operationTypes,
    operationTypeId ? { [`${role}_operation_type`]: operationTypeId } : null
  );
  const roleInfo = roles[role] || roles.input;
  const list = Array.isArray(accounts) ? accounts : [];
  const hasOpRules = Array.isArray(operationTypes) && operationTypes.length > 0 && roleInfo.operationType;

  if (!hasOpRules) {
    // Fail closed (mirroring dailyTransactions): without a configured
    // operation type for this role we must not offer every account. Only
    // accounts already stored on the record being edited stay selectable
    // so legacy recipes remain viewable/editable in place.
    const keepFrom = new Set(includeFromIds.map(normalizeText).filter(Boolean));
    const keepTo = new Set(includeToIds.map(normalizeText).filter(Boolean));
    return {
      fromAccounts: list.filter((acc) => keepFrom.has(normalizeText(acc?.id))),
      toAccounts: list.filter((acc) => keepTo.has(normalizeText(acc?.id))),
      operationType: roleInfo.operationType,
      transactionType: roleInfo.name,
    };
  }

  const baseFrom = filterAccountsForTransaction(list, accountSets, roleInfo.name, "from", {
    operationTypes,
  });
  const baseTo = filterAccountsForTransaction(list, accountSets, roleInfo.name, "to", {
    operationTypes,
  });

  const keepFromSet = new Set(includeFromIds.map(normalizeText).filter(Boolean));
  const keepToSet = new Set(includeToIds.map(normalizeText).filter(Boolean));
  const baseFromIds = new Set(baseFrom.map((a) => a.id));
  const baseToIds = new Set(baseTo.map((a) => a.id));

  for (const acc of list) {
    if (keepFromSet.has(normalizeText(acc?.id)) && !baseFromIds.has(acc.id)) {
      baseFrom.push(acc);
      baseFromIds.add(acc.id);
    }
    if (keepToSet.has(normalizeText(acc?.id)) && !baseToIds.has(acc.id)) {
      baseTo.push(acc);
      baseToIds.add(acc.id);
    }
  }

  return {
    fromAccounts: baseFrom,
    toAccounts: baseTo,
    operationType: roleInfo.operationType,
    transactionType: roleInfo.name,
  };
}

export function getDefaultAccountsForRecipeRole(
  accounts = [],
  accountSets = [],
  operationTypes = [],
  role = "input",
  { operationTypeId = "" } = {}
) {
  const { fromAccounts, toAccounts, operationType } = getAllowedAccountsForRecipeRole(
    accounts,
    accountSets,
    operationTypes,
    role,
    { operationTypeId }
  );

  const pickAccount = (allowedList, preferredId) => {
    const pref = normalizeText(preferredId);
    if (pref && allowedList.some((acc) => acc.id === pref)) {
      return pref;
    }
    if (allowedList.length === 1) {
      return allowedList[0].id;
    }
    return "";
  };

  return {
    from_account: pickAccount(fromAccounts, operationType?.default_from_account),
    to_account: pickAccount(toAccounts, operationType?.default_to_account),
  };
}

function resolveLineRelationValid(itemId, unitId, itemUnitsRelations = []) {
  // Fail closed like the server hook: without a matching relation the line
  // is invalid (an empty relations list means "not loaded/matched", not
  // "everything is allowed").
  return Boolean(
    Array.isArray(itemUnitsRelations)
    && findItemUnitRelation(itemUnitsRelations, itemId, unitId)
  );
}

export function formatRecipeLinesForExcel(
  rawLines,
  role = "input",
  { items = [], units = [], accounts = [] } = {}
) {
  const parsed = parseRecipeLines(rawLines, { role });
  if (parsed.length === 0) return "";

  const itemById = new Map((items || []).map((i) => [normalizeText(i?.id), i.name]));
  const unitById = new Map((units || []).map((u) => [normalizeText(u?.id), u.name]));
  const accById = new Map((accounts || []).map((a) => [normalizeText(a?.id), a.name]));

  const nameOrId = (map, id) => map.get(normalizeText(id)) || normalizeText(id);

  return parsed
    .map((line) => {
      const itemLabel = nameOrId(itemById, line.item);
      const unitLabel = nameOrId(unitById, line.unit);
      const qtyLabel = String(line.default_quantity ?? "");
      const routeLabel = `${nameOrId(accById, line.from_account)} -> ${nameOrId(accById, line.to_account)}`;

      if (role === "output") {
        const outType = line.output_type || "منتج أساسي";
        return `${itemLabel} | ${unitLabel} | ${qtyLabel} | ${outType} | ${routeLabel}`;
      }
      if (role === "packaging") {
        const targetItem = nameOrId(itemById, line.target_output_item);
        const targetUnit = line.target_output_unit ? nameOrId(unitById, line.target_output_unit) : "";
        const targetLabel = targetUnit ? `${targetItem} (${targetUnit})` : targetItem;
        return `${itemLabel} | ${unitLabel} | ${qtyLabel} | ${targetLabel} | ${routeLabel}`;
      }
      return `${itemLabel} | ${unitLabel} | ${qtyLabel} | ${routeLabel}`;
    })
    .join("\n");
}

export function parseRecipeLinesFromExcel(
  rawValue,
  role = "input",
  { items = [], units = [], accounts = [] } = {}
) {
  if (Array.isArray(rawValue)) return parseRecipeLines(rawValue, { role });
  const text = String(rawValue ?? "").trim();
  if (!text) return [];

  // Name keys that map to more than one record are ambiguous: drop the
  // name key so resolution falls back to the raw text, which validation
  // then rejects as unknown instead of silently picking an arbitrary one.
  const buildKeyMap = (records) => {
    const map = new Map();
    const ambiguousNames = new Set();
    for (const rec of records || []) {
      if (!rec) continue;
      map.set(normalizeText(rec.id), rec.id);
      const nameKey = normalizeText(rec.name);
      if (!nameKey) continue;
      if (ambiguousNames.has(nameKey)) continue;
      if (map.has(nameKey) && map.get(nameKey) !== rec.id) {
        ambiguousNames.add(nameKey);
        map.delete(nameKey);
      } else {
        map.set(nameKey, rec.id);
      }
    }
    return map;
  };
  const itemByKey = buildKeyMap(items);
  const unitByKey = buildKeyMap(units);
  const accByKey = buildKeyMap(accounts);

  const resolveKey = (map, val) => {
    const norm = normalizeText(val);
    return map.get(norm) || norm;
  };

  if (text.startsWith("[")) {
    return parseRecipeLines(text, { role }).map((entry) => {
      const mapped = {
        ...entry,
        item: resolveKey(itemByKey, entry.item),
        unit: resolveKey(unitByKey, entry.unit),
        from_account: resolveKey(accByKey, entry.from_account),
        to_account: resolveKey(accByKey, entry.to_account),
      };
      if (role === "packaging") {
        mapped.target_output_item = resolveKey(itemByKey, entry.target_output_item);
        mapped.target_output_unit = resolveKey(unitByKey, entry.target_output_unit);
      }
      return mapped;
    });
  }

  const rowStrings = text
    .split(/\r?\n|؛/)
    .map((s) => s.trim())
    .filter(Boolean);

  return rowStrings.map((rowStr) => {
    const parts = rowStr.split("|").map((p) => p.trim());
    const itemId = resolveKey(itemByKey, parts[0] || "");
    const unitId = resolveKey(unitByKey, parts[1] || "");
    const qtyRaw = parts[2] || "";

    let fromAccount = "";
    let toAccount = "";
    const parseRoute = (routeStr) => {
      const arrowParts = String(routeStr || "").split(/->|←|=>/).map((p) => p.trim());
      if (arrowParts.length >= 2) {
        fromAccount = resolveKey(accByKey, arrowParts[0]);
        toAccount = resolveKey(accByKey, arrowParts[1]);
      }
    };

    const line = {
      item: itemId,
      unit: unitId,
      default_quantity: qtyRaw,
      from_account: "",
      to_account: "",
    };

    if (role === "output") {
      const fourth = normalizeText(parts[3] || "");
      if (OUTPUT_PRODUCT_TYPES.includes(fourth)) {
        line.output_type = fourth;
        parseRoute(parts[4] || "");
      } else {
        line.output_type = "منتج أساسي";
        parseRoute(parts[3] || "");
      }
    } else if (role === "packaging") {
      const targetRaw = parts[3] || "";
      const targetMatch = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(targetRaw);
      if (targetMatch) {
        line.target_output_item = resolveKey(itemByKey, targetMatch[1]);
        line.target_output_unit = resolveKey(unitByKey, targetMatch[2]);
      } else {
        line.target_output_item = resolveKey(itemByKey, targetRaw);
        line.target_output_unit = "";
      }
      parseRoute(parts[4] || "");
    } else {
      parseRoute(parts[3] || "");
    }

    line.from_account = fromAccount;
    line.to_account = toAccount;
    return line;
  });
}

export function validateProductionDetailPayload(
  payload = {},
  {
    operationTypes = [],
    items = [],
    accounts = [],
    accountSets = [],
    itemUnitsRelations = [],
    existingRecords = [],
    currentId = "",
  } = {}
) {
  const errors = [];
  const fieldErrors = {};

  const name = normalizeText(payload.name);
  if (!name) {
    const msg = "يرجى إدخال اسم وصفة التصنيع.";
    errors.push(msg);
    fieldErrors.name = msg;
  } else if (name.length > 120) {
    const msg = "اسم وصفة التصنيع يجب ألا يتجاوز 120 حرفاً.";
    errors.push(msg);
    fieldErrors.name = msg;
  } else if (Array.isArray(existingRecords) && existingRecords.length > 0) {
    const duplicateName = existingRecords.some(
      (rec) => rec && rec.id !== currentId && normalizeText(rec.name).toLowerCase() === name.toLowerCase()
    );
    if (duplicateName) {
      const msg = "اسم وصفة التصنيع مستخدم بالفعل، يرجى اختيار اسم مختلف.";
      errors.push(msg);
      fieldErrors.name = msg;
    }
  }

  const rawTone = normalizeText(payload.tone);
  const tone = rawTone || "production";
  if (rawTone && !PRODUCTION_DETAIL_TONES.includes(rawTone)) {
    const msg = "لون الوصفة غير مدعوم.";
    errors.push(msg);
    fieldErrors.tone = msg;
  }

  const is_active = payload.is_active !== false;
  const notes = normalizeText(payload.notes);
  if (notes.length > 500) {
    const msg = "الملاحظات يجب ألا تتجاوز 500 حرف.";
    errors.push(msg);
    fieldErrors.notes = msg;
  }

  const resolvedRoles = resolveProductionOperationRoles(operationTypes, payload);
  // A disabled operation type may stay on an unchanged existing recipe
  // (grandfathered), but must not be newly selected/saved.
  const currentRecord = Array.isArray(existingRecords)
    ? existingRecords.find((rec) => rec && normalizeText(rec.id) === normalizeText(currentId))
    : null;
  for (const role of ["input", "output", "packaging"]) {
    const op = resolvedRoles[role]?.operationType;
    const fieldKey = `${role}_operation_type`;
    if (op && op.is_active === false && (!currentRecord || normalizeText(currentRecord[fieldKey]) !== normalizeText(op.id))) {
      const msg = `نوع عملية قسم ${role === "output" ? "المخرجات" : role === "packaging" ? "التعبئة" : "المدخلات"} معطّل حالياً.`;
      errors.push(msg);
      fieldErrors[fieldKey] = msg;
    }
  }
  const input_operation_type = resolvedRoles.input.id || normalizeText(payload.input_operation_type);
  const output_operation_type = resolvedRoles.output.id || normalizeText(payload.output_operation_type);
  const packaging_operation_type = resolvedRoles.packaging.id || normalizeText(payload.packaging_operation_type) || input_operation_type;

  const itemsMap = new Map(
    (Array.isArray(items) ? items : []).map((it) => [normalizeText(it.id), it])
  );

  const buildLineKey = (line) =>
    `${normalizeText(line?.item)}::${normalizeText(line?.unit)}::${normalizeText(line?.from_account)}::${normalizeText(line?.to_account)}`;

  const validateSectionLines = (rawLines, role, sectionLabel, opTypeId, { required = false } = {}) => {
    const parsed = parseRecipeLines(rawLines, { role });
    if (required && parsed.length === 0) {
      const msg = `يجب إضافة بند واحد على الأقل في قسم ${sectionLabel}.`;
      errors.push(msg);
      fieldErrors[`${role}_items`] = msg;
      return [];
    }

    const opFieldKey = `${role}_operation_type`;
    const origSectionLines = currentRecord
      ? parseRecipeLines(currentRecord[`${role}_items`], { role })
      : [];
    const origLineKeys = new Set(origSectionLines.map(buildLineKey));
    const sectionOpChanged =
      !currentRecord
      || normalizeText(opTypeId) !== normalizeText(currentRecord[opFieldKey]);

    const { fromAccounts, toAccounts } = getAllowedAccountsForRecipeRole(
      accounts,
      accountSets,
      operationTypes,
      role,
      {
        operationTypeId: opTypeId,
      }
    );
    const hasAccountFilter = Array.isArray(accounts) && accounts.length > 0;
    const fromSet = new Set(fromAccounts.map((acc) => acc.id));
    const toSet = new Set(toAccounts.map((acc) => acc.id));
    const seenKeys = new Set();
    const normalized = [];

    parsed.forEach((line, idx) => {
      const rowNum = idx + 1;
      const prefix = `${sectionLabel} (صف ${rowNum})`;
      const lineChanged = !currentRecord || !origLineKeys.has(buildLineKey(line));
      const checkAccountSets = lineChanged || sectionOpChanged;

      if (!line.item) {
        errors.push(`${prefix}: يرجى اختيار الصنف.`);
      } else if (itemsMap.size > 0 && !itemsMap.has(line.item)) {
        errors.push(`${prefix}: الصنف المحدد غير موجود.`);
      }

      if (!line.unit) {
        errors.push(`${prefix}: يرجى اختيار الوحدة.`);
      } else if (line.item && !resolveLineRelationValid(line.item, line.unit, itemUnitsRelations)) {
        errors.push(`${prefix}: الوحدة المحددة غير مرتبطة بهذا الصنف.`);
      }

      const qty = parsePositiveRecipeQuantity(line.default_quantity);
      if (qty === null) {
        errors.push(`${prefix}: يجب إدخال كمية افتراضية أكبر من صفر.`);
      }

      if (!line.from_account) {
        errors.push(`${prefix}: يرجى اختيار المخزن / الحساب المحول منه.`);
      } else if (hasAccountFilter && checkAccountSets && !fromSet.has(line.from_account)) {
        errors.push(`${prefix}: الحساب المحول منه غير متاح لدور ${sectionLabel}.`);
      }

      if (!line.to_account) {
        errors.push(`${prefix}: يرجى اختيار المخزن / الحساب المحول إليه.`);
      } else if (hasAccountFilter && checkAccountSets && !toSet.has(line.to_account)) {
        errors.push(`${prefix}: الحساب المحول إليه غير متاح لدور ${sectionLabel}.`);
      }

      if (line.from_account && line.to_account && line.from_account === line.to_account) {
        errors.push(`${prefix}: لا يمكن أن يكون الحساب المحول منه هو نفسه المحول إليه.`);
      }

      const cleanLine = {
        item: line.item,
        unit: line.unit,
        default_quantity: qty ?? 0,
        from_account: line.from_account,
        to_account: line.to_account,
      };

      if (role === "output") {
        const outType = normalizeText(line.output_type) || "منتج أساسي";
        if (!OUTPUT_PRODUCT_TYPES.includes(outType)) {
          errors.push(`${prefix}: تصنيف المنتج يجب أن يكون منتج أساسي أو منتج فرعي.`);
        }
        cleanLine.output_type = outType;
      }

      if (role === "packaging") {
        cleanLine.target_output_item = normalizeText(line.target_output_item);
        cleanLine.target_output_unit = normalizeText(line.target_output_unit);
      } else {
        const dupKey = `${cleanLine.item}::${cleanLine.unit}::${cleanLine.from_account}::${cleanLine.to_account}`;
        if (cleanLine.item && cleanLine.unit && cleanLine.from_account && cleanLine.to_account) {
          if (seenKeys.has(dupKey)) {
            errors.push(`${prefix}: هذا البند مكرر بنفس الصنف والوحدة والحسابات داخل ${sectionLabel}.`);
          }
          seenKeys.add(dupKey);
        }
      }

      normalized.push(cleanLine);
    });

    return normalized;
  };

  const normalizedInputs = validateSectionLines(
    payload.input_items,
    "input",
    "الأصناف المدخلة (المواد الخام)",
    input_operation_type,
    { required: true }
  );

  const normalizedOutputs = validateSectionLines(
    payload.output_items,
    "output",
    "الأصناف المخرجة (المنتجات)",
    output_operation_type,
    { required: true }
  );

  const normalizedPackaging = validateSectionLines(
    payload.packaging_items,
    "packaging",
    "التعبئة والتغليف",
    packaging_operation_type,
    { required: false }
  );

  const seenPkgKeys = new Set();
  normalizedPackaging.forEach((pkg, idx) => {
    const rowNum = idx + 1;
    const prefix = `التعبئة والتغليف (صف ${rowNum})`;

    if (!pkg.target_output_item) {
      errors.push(`${prefix}: يرجى اختيار المنتج المخرج المرتبط بالتعبئة.`);
      return;
    }

    const matchingOutputs = normalizedOutputs.filter(
      (out) => out.item === pkg.target_output_item
    );

    if (matchingOutputs.length === 0) {
      errors.push(`${prefix}: المنتج المخرج المرتبط غير موجود ضمن المخرجات.`);
      return;
    }

    if (!pkg.target_output_unit) {
      if (matchingOutputs.length === 1) {
        pkg.target_output_unit = matchingOutputs[0].unit;
      } else {
        errors.push(`${prefix}: يرجى تحديد وحدة المنتج المخرج المرتبط بالتعبئة.`);
        return;
      }
    } else {
      const exactMatch = matchingOutputs.some(
        (out) => out.unit === pkg.target_output_unit
      );
      if (!exactMatch) {
        errors.push(`${prefix}: وحدة المنتج المخرج المرتبطة غير مطابقة لما هو مسجل في المخرجات.`);
        return;
      }
    }

    const dupKey = [
      pkg.item,
      pkg.unit,
      pkg.from_account,
      pkg.to_account,
      pkg.target_output_item,
      pkg.target_output_unit,
    ].join("::");

    if (pkg.item && pkg.unit && pkg.from_account && pkg.to_account) {
      if (seenPkgKeys.has(dupKey)) {
        errors.push(`${prefix}: بند التعبئة مكرر لنفس المنتج المخرج والحسابات.`);
      }
      seenPkgKeys.add(dupKey);
    }
  });

  if (errors.length > 0 && !fieldErrors.packaging_items && normalizedPackaging.length > 0) {
    const pkgErr = errors.find((msg) => msg.startsWith("التعبئة والتغليف"));
    if (pkgErr) fieldErrors.packaging_items = pkgErr;
  }

  return {
    valid: errors.length === 0,
    errors,
    fieldErrors,
    normalized: {
      name,
      tone,
      is_active,
      notes,
      input_operation_type,
      output_operation_type,
      packaging_operation_type,
      input_items: normalizedInputs,
      output_items: normalizedOutputs,
      packaging_items: normalizedPackaging,
    },
  };
}

export function isPopulatedRecipeLine(line) {
  if (!line || typeof line !== "object") return false;
  return Boolean(
    normalizeText(line.item)
    && normalizeText(line.unit)
    && parsePositiveRecipeQuantity(line.default_quantity) !== null
  );
}

export function countPopulatedRecipeLines(lines) {
  if (!Array.isArray(lines)) return 0;
  return lines.filter(isPopulatedRecipeLine).length;
}

export function buildProductionDetailBody(payload = {}, context = {}) {
  const result = validateProductionDetailPayload(payload, context);
  if (!result.valid) {
    // Never silently zero-out invalid quantities (the old behavior this
    // replaces): callers must surface the field errors instead of posting
    // a corrupted body — e.g. toggling is_active on a legacy recipe.
    const err = new Error(result.errors[0] || "بيانات وصفة التصنيع غير صالحة.");
    err.validationErrors = result.errors;
    err.fieldErrors = result.fieldErrors;
    throw err;
  }
  return {
    name: result.normalized.name,
    tone: result.normalized.tone,
    is_active: result.normalized.is_active,
    notes: result.normalized.notes,
    input_operation_type: result.normalized.input_operation_type,
    output_operation_type: result.normalized.output_operation_type,
    packaging_operation_type: result.normalized.packaging_operation_type,
    input_items: result.normalized.input_items,
    output_items: result.normalized.output_items,
    packaging_items: result.normalized.packaging_items,
  };
}

/**
 * Shared save-body builder used by both the Add/Edit modal and quick-entry create path.
 * - On create (form or quick-entry): defaults `is_active` to `true` when omitted,
 *   while preserving explicit `false` (e.g., duplicating an inactive recipe).
 * - On edit: strips `is_active` so status changes stay strictly controlled by the
 *   activate/deactivate toggle action.
 */
export function prepareProductionDetailSaveBody(
  payload = {},
  context = {},
  { isEdit = false } = {}
) {
  const body = buildProductionDetailBody(payload, context);
  if (isEdit) {
    delete body.is_active;
  } else {
    body.is_active = payload.is_active !== false;
  }
  return body;
}

export const productionDetailsService = {
  async list(options = {}) {
    return pbClient.listAll(COLLECTION, {
      sort: "name",
      ...options,
    });
  },

  async create(payload = {}) {
    return pbClient.create(COLLECTION, payload);
  },

  async update(id, payload = {}) {
    return pbClient.update(COLLECTION, id, payload);
  },

  async remove(id) {
    return pbClient.remove(COLLECTION, id);
  },
};
