/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side validation & referential integrity rules for `productionDetails`
 * (تفاصيل الإنتاج والتعبئة / وصفات التصنيع).
 */

onRecordCreateRequest((e) => {
  const record = e.record;
  if (record) {
    const requestInfo = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
    const body = (requestInfo && requestInfo.body) || {};
    if (!Object.prototype.hasOwnProperty.call(body, "is_active") || body.is_active === null || body.is_active === undefined || body.is_active === "") {
      record.set("is_active", true);
    }
  }
  return e.next();
}, "productionDetails");

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");
  const toWesternDigits = (val) =>
    String(val || "")
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  const round6 = (val) => Math.round(Number(val) * 1e6) / 1e6;

  // Per-request record cache: a recipe with many lines referencing the same
  // item/account/unit/set is fetched once instead of once per line.
  const recordCache = new Map();
  const findCachedRecord = (collection, id) => {
    const key = `${collection}::${id}`;
    if (recordCache.has(key)) return recordCache.get(key);
    const rec = $app.findRecordById(collection, id);
    recordCache.set(key, rec);
    return rec;
  };
  const opTypesCache = { loaded: false, records: [] };
  const loadAllOperationTypes = () => {
    if (opTypesCache.loaded) return opTypesCache.records;
    opTypesCache.loaded = true;
    try {
      const opCol = $app.findCollectionByNameOrId("operationTypes");
      opTypesCache.records = opCol ? $app.findAllRecords(opCol) : [];
    } catch (_) {
      opTypesCache.records = [];
    }
    return opTypesCache.records;
  };

  const parsePositiveNumber = (raw, label) => {
    if (raw === null || raw === undefined || String(raw).trim() === "") {
      throw new BadRequestError(`${label} مطلوب ولا يمكن أن يكون فارغاً.`);
    }
    const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
    const num = Number(cleaned);
    if (!cleaned || !Number.isFinite(num) || num <= 0) {
      throw new BadRequestError(`${label} يجب أن يكون رقماً موجباً أكبر من الصفر.`);
    }
    const rounded = round6(num);
    if (!(rounded > 0)) {
      throw new BadRequestError(`${label} صغير جداً بحيث يصبح صفراً بعد التقريب؛ أدخل قيمة أكبر.`);
    }
    return rounded;
  };

  const parseJsonArray = (fieldName) => {
    const rawStr = String(record.getString(fieldName) || "").trim();
    if (rawStr) {
      try {
        const parsed = JSON.parse(rawStr);
        if (Array.isArray(parsed)) return parsed;
        throw new BadRequestError(`صيغة حقل "${fieldName}" غير صالحة؛ يجب أن تكون مصفوفة.`);
      } catch (err) {
        if (err instanceof BadRequestError) throw err;
        throw new BadRequestError(`صيغة JSON لحقل "${fieldName}" غير صالحة.`);
      }
    }
    const rawVal = record.get(fieldName);
    if (Array.isArray(rawVal)) return rawVal;
    if (rawVal === null || rawVal === undefined || rawVal === "") return [];
    throw new BadRequestError(`صيغة حقل "${fieldName}" غير صالحة.`);
  };

  const name = normalizeText(record.getString("name"));
  const notes = normalizeText(record.getString("notes"));
  let tone = normalizeText(record.getString("tone")) || "production";

  if (!name) {
    throw new BadRequestError("اسم الإنتاج / الوصفة مطلوب ولا يمكن أن يكون فارغاً.");
  }
  if (name.length > 120) {
    throw new BadRequestError("اسم الإنتاج / الوصفة يجب ألا يتجاوز 120 حرفاً.");
  }
  if (notes.length > 500) {
    throw new BadRequestError("الملاحظات يجب ألا تتجاوز 500 حرف.");
  }

  const allowedTones = [
    "purchase",
    "sale",
    "production",
    "issue",
    "transfer",
    "return-purchase",
    "return-sale",
    "adjustment",
    "scrap",
    "opening",
  ];
  if (allowedTones.indexOf(tone) === -1) {
    throw new BadRequestError("لون الشارة المحدد غير صالح.");
  }

  // Unique name check
  const existingWithSameName = $app.findRecordsByFilter(
    "productionDetails",
    "name = {:name}",
    "",
    5,
    0,
    { name }
  );
  for (const rec of existingWithSameName) {
    if (rec.id !== record.id) {
      throw new BadRequestError(`توجد وصفة تصنيع مسجلة بنفس الاسم (${name}) مسبقاً.`);
    }
  }

  const origRecord = record.isNew() ? null : record.original();
  const extractOrigPairs = (fieldName) => {
    if (!origRecord) return [];
    const rawStr = String(origRecord.getString(fieldName) || "").trim();
    if (!rawStr) return [];
    try {
      const parsed = JSON.parse(rawStr);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  };
  // "Introduced/changed" checks are scoped per section: a line moved between
  // sections is a new introduction in its destination section and must be
  // re-checked against that section's operation rules and active flags.
  const buildOrigSectionSets = (fieldName) => {
    const lines = extractOrigPairs(fieldName);
    return {
      itemIds: new Set(lines.map((l) => normalizeText(l && l.item)).filter(Boolean)),
      fromIds: new Set(lines.map((l) => normalizeText(l && l.from_account)).filter(Boolean)),
      toIds: new Set(lines.map((l) => normalizeText(l && l.to_account)).filter(Boolean)),
      lineKeys: new Set(
        lines.map(
          (l) =>
            `${normalizeText(l && l.item)}::${normalizeText(l && l.unit)}::${normalizeText(l && l.from_account)}::${normalizeText(l && l.to_account)}`
        )
      ),
    };
  };

  const findOpRule = (preferredId, preferredName, fallbackTone) => {
    try {
      const allOps = loadAllOperationTypes();
      if (!allOps.length) return null;
      let matched = null;
      const cleanId = normalizeText(preferredId);
      if (cleanId) {
        try {
          matched = $app.findRecordById("operationTypes", cleanId);
        } catch (_) {
          throw new BadRequestError("نوع العملية المحدد في الوصفة غير موجود في جدول أنواع العمليات.");
        }
      }
      if (!matched) {
        for (const op of allOps) {
          if (normalizeText(op.getString("name")) === preferredName) {
            matched = op;
            break;
          }
        }
      }
      if (!matched) {
        for (const op of allOps) {
          if (op.getBool("is_active") && normalizeText(op.getString("tone")) === fallbackTone) {
            matched = op;
            break;
          }
        }
      }
      if (!matched) return null;
      return {
        id: matched.id,
        name: normalizeText(matched.getString("name")),
        isActive: matched.getBool("is_active"),
        fromSets: (matched.getStringSlice("allowed_from_sets") || []).filter(Boolean),
        toSets: (matched.getStringSlice("allowed_to_sets") || []).filter(Boolean),
      };
    } catch (err) {
      if (err instanceof BadRequestError) throw err;
      return null;
    }
  };

  const origInputOpId = origRecord ? normalizeText(origRecord.getString("input_operation_type")) : "";
  const origOutputOpId = origRecord ? normalizeText(origRecord.getString("output_operation_type")) : "";
  const origPkgOpId = origRecord ? normalizeText(origRecord.getString("packaging_operation_type")) : "";

  const reqInputOpId = normalizeText(record.getString("input_operation_type"));
  const reqOutputOpId = normalizeText(record.getString("output_operation_type"));
  const reqPkgOpId = normalizeText(record.getString("packaging_operation_type"));

  const issueRule = findOpRule(reqInputOpId, "صرف خامات للإنتاج", "issue");
  const productionRule = findOpRule(reqOutputOpId, "إنتاج", "production");
  const pkgRule = findOpRule(reqPkgOpId, "صرف خامات للإنتاج", "issue");

  if (issueRule && !issueRule.isActive && (record.isNew() || (reqInputOpId && reqInputOpId !== origInputOpId))) {
    throw new BadRequestError(`نوع عملية المدخلات "${issueRule.name}" معطّل حالياً.`);
  }
  if (productionRule && !productionRule.isActive && (record.isNew() || (reqOutputOpId && reqOutputOpId !== origOutputOpId))) {
    throw new BadRequestError(`نوع عملية المخرجات "${productionRule.name}" معطّل حالياً.`);
  }
  if (pkgRule && !pkgRule.isActive && (record.isNew() || (reqPkgOpId && reqPkgOpId !== origPkgOpId))) {
    throw new BadRequestError(`نوع عملية التعبئة "${pkgRule.name}" معطّل حالياً.`);
  }

  const allowedOutputTypes = ["منتج أساسي", "منتج فرعي"];

  const relationFactorCache = new Map();
  const validateLinesSection = (
    rawLines,
    {
      sectionLabel,
      requiredMin,
      opRule,
      origOpId = "",
      reqOpId = "",
      origSets,
      isOutput = false,
      isPackaging = false,
      outputTargets = [],
    }
  ) => {
    if (!Array.isArray(rawLines)) {
      throw new BadRequestError(`قائمة ${sectionLabel} غير صالحة.`);
    }
    if (rawLines.length < requiredMin) {
      throw new BadRequestError(`يجب إضافة صنف واحد على الأقل في قسم ${sectionLabel}.`);
    }

    const sectionOpChanged =
      record.isNew()
      || (reqOpId !== origOpId)
      || (Boolean(origOpId) && Boolean(opRule) && opRule.id !== origOpId);

    const normalized = [];
    const seenKeys = new Set();

    for (let i = 0; i < rawLines.length; i++) {
      const row = rawLines[i];
      if (!row || typeof row !== "object") {
        throw new BadRequestError(`بيانات البند رقم ${i + 1} في ${sectionLabel} غير صالحة.`);
      }

      const itemId = normalizeText(row.item);
      const unitId = normalizeText(row.unit);
      const fromAccountId = normalizeText(row.from_account);
      const toAccountId = normalizeText(row.to_account);
      const lineNum = i + 1;
      const lineKey = `${itemId}::${unitId}::${fromAccountId}::${toAccountId}`;
      const lineChanged = record.isNew() || !origSets.lineKeys.has(lineKey);

      if (!itemId) {
        throw new BadRequestError(`يرجى اختيار الصنف للبند رقم ${lineNum} في ${sectionLabel}.`);
      }
      if (!unitId) {
        throw new BadRequestError(`يرجى اختيار الوحدة للبند رقم ${lineNum} في ${sectionLabel}.`);
      }

      let itemRec = null;
      try {
        itemRec = findCachedRecord("items", itemId);
      } catch (_) {
        throw new BadRequestError(`الصنف المحدد في البند رقم ${lineNum} (${sectionLabel}) غير موجود.`);
      }

      let unitRec = null;
      try {
        unitRec = findCachedRecord("units", unitId);
      } catch (_) {
        throw new BadRequestError(`الوحدة المحددة في البند رقم ${lineNum} (${sectionLabel}) غير موجودة.`);
      }

      const relCacheKey = `${itemId}::${unitId}`;
      if (!relationFactorCache.has(relCacheKey)) {
        const matchedRel = $app.findRecordsByFilter(
          "itemUnitsRelations",
          "item = {:item} && unit = {:unit}",
          "",
          2,
          0,
          { item: itemId, unit: unitId }
        );
        relationFactorCache.set(
          relCacheKey,
          matchedRel && matchedRel.length > 0 ? Number(matchedRel[0].get("conversion_factor")) : null
        );
      }
      const factor = relationFactorCache.get(relCacheKey);
      if (factor === null || factor === undefined) {
        throw new BadRequestError(
          `الوحدة المختارة للصنف "${normalizeText(itemRec.getString("name"))}" في ${sectionLabel} غير مرتبطة به في جدول علاقة الأصناف بالوحدات.`
        );
      }
      if (!Number.isFinite(factor) || factor <= 0) {
        throw new BadRequestError(
          `معامل التحويل للصنف "${normalizeText(itemRec.getString("name"))}" غير صالح.`
        );
      }

      if (lineChanged) {
        const itemCol = itemRec.collection();
        if (itemCol && itemCol.fields.getByName("is_active") && !itemRec.getBool("is_active")) {
          throw new BadRequestError(
            `الصنف "${normalizeText(itemRec.getString("name"))}" معطّل حالياً ولا يمكن إضافته إلى الوصفة.`
          );
        }
        const itemSetId = normalizeText(itemRec.getString("item_set"));
        if (itemSetId) {
          try {
            const setRec = findCachedRecord("itemsSets", itemSetId);
            const setCol = setRec.collection();
            if (setCol && setCol.fields.getByName("is_active") && !setRec.getBool("is_active")) {
              throw new BadRequestError(
                `فئة الصنف "${normalizeText(setRec.getString("name"))}" معطّلة حالياً.`
              );
            }
          } catch (err) {
            if (err instanceof BadRequestError) throw err;
          }
        }
        const unitCol = unitRec.collection();
        if (unitCol && unitCol.fields.getByName("is_active") && !unitRec.getBool("is_active")) {
          throw new BadRequestError(
            `الوحدة "${normalizeText(unitRec.getString("name"))}" معطّلة حالياً ولا يمكن إضافتها إلى الوصفة.`
          );
        }
      }

      let outputType = "";
      if (isOutput) {
        outputType = normalizeText(row.output_type) || "منتج أساسي";
        if (allowedOutputTypes.indexOf(outputType) === -1) {
          throw new BadRequestError(
            `تصنيف المنتج المخرج في البند رقم ${lineNum} يجب أن يكون "منتج أساسي" أو "منتج فرعي".`
          );
        }
      }

      let targetOutputItem = "";
      let targetOutputUnit = "";
      if (isPackaging) {
        targetOutputItem = normalizeText(row.target_output_item);
        targetOutputUnit = normalizeText(row.target_output_unit);
        if (!targetOutputItem) {
          throw new BadRequestError(
            `يرجى تحديد المنتج المخرج المرتبط بصنف التعبئة رقم ${lineNum}.`
          );
        }
        const matchingByItem = outputTargets.filter((t) => t.item === targetOutputItem);
        if (matchingByItem.length === 0) {
          throw new BadRequestError(
            `المنتج المخرج المرتبط بصنف التعبئة رقم ${lineNum} غير موجود في قائمة المخرجات.`
          );
        }
        if (targetOutputUnit) {
          const exactTarget = matchingByItem.find((t) => t.unit === targetOutputUnit);
          if (!exactTarget) {
            throw new BadRequestError(
              `وحدة المنتج المخرج المرتبط بصنف التعبئة رقم ${lineNum} لا تطابق مخرجات الوصفة.`
            );
          }
        } else if (matchingByItem.length === 1) {
          targetOutputUnit = matchingByItem[0].unit;
        } else {
          throw new BadRequestError(
            `يرجى تحديد وحدة المنتج المخرج المرتبط بصنف التعبئة رقم ${lineNum} لوجود أكثر من وحدة لنفس المنتج.`
          );
        }
      }

      const qtyLabel = isPackaging
        ? `كمية التعبئة للوحدة الواحدة للبند رقم ${lineNum}`
        : `الكمية الافتراضية للبند رقم ${lineNum} في ${sectionLabel}`;
      const defaultQty = parsePositiveNumber(row.default_quantity, qtyLabel);

      if (!fromAccountId) {
        throw new BadRequestError(`يرجى تحديد "من مخزن" للبند رقم ${lineNum} في ${sectionLabel}.`);
      }
      if (!toAccountId) {
        throw new BadRequestError(`يرجى تحديد "إلى مخزن" للبند رقم ${lineNum} في ${sectionLabel}.`);
      }
      if (fromAccountId === toAccountId) {
        throw new BadRequestError(
          `في ${sectionLabel} (بند ${lineNum}): لا يمكن أن يكون "من مخزن" هو نفس "إلى مخزن".`
        );
      }

      let fromAcc = null;
      let toAcc = null;
      try {
        fromAcc = findCachedRecord("accounts", fromAccountId);
      } catch (_) {
        throw new BadRequestError(`حساب المصدر ("من مخزن") في البند رقم ${lineNum} (${sectionLabel}) غير موجود.`);
      }
      try {
        toAcc = findCachedRecord("accounts", toAccountId);
      } catch (_) {
        throw new BadRequestError(`حساب الوجهة ("إلى مخزن") في البند رقم ${lineNum} (${sectionLabel}) غير موجود.`);
      }

      if (lineChanged) {
        const fromCol = fromAcc.collection();
        if (fromCol && fromCol.fields.getByName("is_active") && !fromAcc.getBool("is_active")) {
          throw new BadRequestError(
            `الحساب "${normalizeText(fromAcc.getString("name"))}" معطّل حالياً؛ فعّله أو اختر حساباً آخر.`
          );
        }
        const toCol = toAcc.collection();
        if (toCol && toCol.fields.getByName("is_active") && !toAcc.getBool("is_active")) {
          throw new BadRequestError(
            `الحساب "${normalizeText(toAcc.getString("name"))}" معطّل حالياً؛ فعّله أو اختر حساباً آخر.`
          );
        }
      }

      // Fail closed for introduced/changed lines OR when the section's
      // governing operation type changes: a missing, inactive, or
      // unconfigured rule must not accept invalid accounts. Lines kept
      // exactly as stored under the same section operation are grandfathered.
      if (lineChanged || sectionOpChanged) {
        if (!opRule) {
          throw new BadRequestError(
            `نوع عملية قسم ${sectionLabel} غير مهيأ أو غير موجود؛ أكمل إعداد أنواع العمليات أولاً.`
          );
        }
        if (!opRule.isActive) {
          throw new BadRequestError(
            `نوع عملية قسم ${sectionLabel} ("${opRule.name}") معطّل حالياً.`
          );
        }
        if (opRule.fromSets.length === 0 || opRule.toSets.length === 0) {
          throw new BadRequestError(
            `نوع العملية "${opRule.name}" غير مهيأ بعد: لم تُحدَّد فئات الحسابات المسموحة لجميع الجهات؛ أكمل إعداد النوع أولاً.`
          );
        }
        const fromSetId = normalizeText(fromAcc.getString("account_set"));
        const toSetId = normalizeText(toAcc.getString("account_set"));
        if (opRule.fromSets.indexOf(fromSetId) === -1) {
          throw new BadRequestError(
            `حساب المصدر "${normalizeText(fromAcc.getString("name"))}" في ${sectionLabel} غير مسموح به لعملية "${opRule.name}".`
          );
        }
        if (opRule.toSets.indexOf(toSetId) === -1) {
          throw new BadRequestError(
            `حساب الوجهة "${normalizeText(toAcc.getString("name"))}" في ${sectionLabel} غير مسموح به لعملية "${opRule.name}".`
          );
        }
      }

      const uniqKey = isPackaging
        ? `${lineKey}::${targetOutputItem}::${targetOutputUnit}`
        : lineKey;
      if (seenKeys.has(uniqKey)) {
        throw new BadRequestError(
          `البند "${normalizeText(itemRec.getString("name"))}" مكرر بنفس الوحدة والمخازن داخل ${sectionLabel}.`
        );
      }
      seenKeys.add(uniqKey);

      const entry = {
        item: itemId,
        unit: unitId,
        default_quantity: defaultQty,
        from_account: fromAccountId,
        to_account: toAccountId,
      };
      if (isOutput) {
        entry.output_type = outputType;
      }
      if (isPackaging) {
        entry.target_output_item = targetOutputItem;
        entry.target_output_unit = targetOutputUnit;
      }
      normalized.push(entry);
    }

    return normalized;
  };

  const normalizedInputs = validateLinesSection(parseJsonArray("input_items"), {
    sectionLabel: "الأصناف المدخلة",
    requiredMin: 1,
    opRule: issueRule,
    origOpId: origInputOpId,
    reqOpId: reqInputOpId,
    origSets: buildOrigSectionSets("input_items"),
  });
  const normalizedOutputs = validateLinesSection(parseJsonArray("output_items"), {
    sectionLabel: "الأصناف المخرجة",
    requiredMin: 1,
    opRule: productionRule,
    origOpId: origOutputOpId,
    reqOpId: reqOutputOpId,
    origSets: buildOrigSectionSets("output_items"),
    isOutput: true,
  });
  const normalizedPackaging = validateLinesSection(parseJsonArray("packaging_items"), {
    sectionLabel: "التعبئة والتغليف",
    requiredMin: 0,
    opRule: pkgRule || issueRule,
    origOpId: origPkgOpId,
    reqOpId: reqPkgOpId,
    origSets: buildOrigSectionSets("packaging_items"),
    isPackaging: true,
    outputTargets: normalizedOutputs,
  });

  record.set("name", name);
  record.set("input_items", normalizedInputs);
  record.set("output_items", normalizedOutputs);
  record.set("packaging_items", normalizedPackaging);
  record.set("input_operation_type", issueRule ? issueRule.id : reqInputOpId);
  record.set("output_operation_type", productionRule ? productionRule.id : reqOutputOpId);
  record.set("packaging_operation_type", pkgRule ? pkgRule.id : (issueRule ? issueRule.id : reqPkgOpId));
  record.set("tone", tone);
  record.set("notes", notes);

  return e.next();
}, "productionDetails");
