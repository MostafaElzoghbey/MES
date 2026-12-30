/// <reference path="../pb_data/types.d.ts" />

/**
 * Shared atomic save helper for the Unified Item Card:
 * `POST /api/items-with-units` & `PUT /api/items-with-units/{id}`.
 */

const { normalizeCode, normalizeBarcode } = require(`${__hooks}/barcodeGuard.js`);

function normalizeText(val) {
  return String(val || "").trim().replace(/\s+/g, " ");
}

function toWesternDigits(val) {
  return String(val || "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function parseOptionalNonNegNumber(raw, label) {
  if (raw === null || raw === undefined || raw === "") return 0;
  const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
  if (!cleaned) return 0;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) {
    throw new BadRequestError(`${label} يجب أن يكون رقماً موجباً أو صفراً.`);
  }
  return num;
}

function parsePositiveNumber(raw, label) {
  const cleaned = toWesternDigits(String(raw ?? "")).replace(/,/g, "").trim();
  if (!cleaned) {
    throw new BadRequestError(`${label} مطلوب ولا يمكن أن يكون فارغاً.`);
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) {
    throw new BadRequestError(`${label} يجب أن يكون رقماً موجباً أكبر من الصفر.`);
  }
  return Math.round(num * 1e6) / 1e6;
}

const PRICE_KEYS = [
  { key: "purchase_price", label: "سعر الشراء" },
  { key: "retail_price", label: "سعر البيع قطاعي" },
  { key: "wholesale_price", label: "سعر البيع جملة" },
  { key: "special_price", label: "سعر خاص" },
];

function hasField(obj, key) {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined);
}

function applyRelationPrices(relRec, src, { isUpdate = false } = {}) {
  for (let i = 0; i < PRICE_KEYS.length; i++) {
    const meta = PRICE_KEYS[i];
    if (isUpdate && !hasField(src, meta.key)) continue;
    relRec.set(meta.key, parseOptionalNonNegNumber(src ? src[meta.key] : "", meta.label));
  }
}

function validateBundleIntraDuplicates({ itemData, baseUnitData, subUnitsData }) {
  const seenUnits = new Set();
  const baseUnitId = normalizeText(baseUnitData && baseUnitData.unit);
  if (baseUnitId) {
    seenUnits.add(baseUnitId);
  }

  const seenBarcodes = new Map();
  const registerBarcode = (raw, label) => {
    const bc = normalizeBarcode(raw);
    if (!bc) return;
    if (seenBarcodes.has(bc)) {
      throw new BadRequestError(
        `الباركود "${bc}" مكرر داخل البطاقة بين "${seenBarcodes.get(bc)}" و"${label}".`
      );
    }
    seenBarcodes.set(bc, label);
  };

  registerBarcode(itemData.barcode, "الصنف الرئيسي");
  if (baseUnitData && baseUnitId) {
    registerBarcode(baseUnitData.barcode, "الوحدة الأساسية");
  }

  for (let i = 0; i < subUnitsData.length; i++) {
    const line = subUnitsData[i] || {};
    const uId = normalizeText(line.unit);
    if (!uId) {
      throw new BadRequestError(`يرجى اختيار الوحدة في السطر الفرعي رقم ${i + 1}.`);
    }
    if (seenUnits.has(uId)) {
      throw new BadRequestError(
        uId === baseUnitId
          ? `الوحدة في السطر الفرعي رقم ${i + 1} هي نفس الوحدة الأساسية للصنف.`
          : `الوحدة في السطر الفرعي رقم ${i + 1} مكررة أكثر من مرة.`
      );
    }
    seenUnits.add(uId);
    registerBarcode(line.barcode, `الوحدة الفرعية رقم ${i + 1}`);
  }
}

function saveItemWithUnitsTransaction(appInstance, { existingItemId = null, payload = {} }) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new BadRequestError("صيغة بيانات طلب حفظ الصنف غير صالحة.");
  }
  const itemInput = payload.item;
  if (itemInput !== undefined && (itemInput === null || typeof itemInput !== "object" || Array.isArray(itemInput))) {
    throw new BadRequestError("بيانات الصنف (item) يجب أن تكون كائناً صالحاً.");
  }
  const safeItemInput = itemInput || {};

  const hasBaseUnitField = hasField(payload, "baseUnit");
  const baseInput = payload.baseUnit;
  if (hasBaseUnitField && (baseInput === null || typeof baseInput !== "object" || Array.isArray(baseInput))) {
    throw new BadRequestError("بيانات الوحدة الأساسية (baseUnit) يجب أن تكون كائناً صالحاً.");
  }
  const safeBaseInput = hasBaseUnitField ? baseInput : null;

  const hasSubUnitsField = hasField(payload, "subUnits");
  if (hasSubUnitsField && !Array.isArray(payload.subUnits)) {
    throw new BadRequestError("حقل الوحدات الفرعية (subUnits) يجب أن يكون مصفوفة صالحة؛ لا يُحذف شيء إلا بمصفوفة فارغة صريحة [].");
  }
  const shouldSyncSubUnits = !existingItemId || hasSubUnitsField;
  const rawSubUnits = hasSubUnitsField ? payload.subUnits : [];

  const subUnitsData = [];
  if (shouldSyncSubUnits) {
    for (let i = 0; i < rawSubUnits.length; i++) {
      const row = rawSubUnits[i];
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new BadRequestError(`بيانات الوحدة الفرعية في السطر رقم ${i + 1} غير صالحة.`);
      }
      const hasUnit = Boolean(normalizeText(row.unit));
      const hasFactor = row.conversion_factor !== null && row.conversion_factor !== undefined && String(row.conversion_factor).trim() !== "";
      const hasAnyPrice = PRICE_KEYS.some((m) => {
        const rawVal = row[m.key];
        if (rawVal === null || rawVal === undefined) return false;
        const cleaned = toWesternDigits(String(rawVal)).replace(/,/g, "").trim();
        if (!cleaned) return false;
        return Number(cleaned) !== 0;
      });
      const hasBc = Boolean(normalizeBarcode(row.barcode));
      const hasId = Boolean(normalizeText(row.id));
      if (hasId || hasUnit || hasFactor || hasAnyPrice || hasBc) {
        subUnitsData.push(row);
      }
    }
  }

  const isUpdate = Boolean(existingItemId);
  const itemData = {
    name: hasField(safeItemInput, "name") ? normalizeText(safeItemInput.name) : undefined,
    item_set: hasField(safeItemInput, "item_set") ? normalizeText(safeItemInput.item_set) : undefined,
    item_family: hasField(safeItemInput, "item_family") ? normalizeText(safeItemInput.item_family) : undefined,
    uom_group: hasField(safeItemInput, "uom_group") ? normalizeText(safeItemInput.uom_group) : undefined,
    item_code: hasField(safeItemInput, "item_code") ? normalizeCode(safeItemInput.item_code) : undefined,
    barcode: hasField(safeItemInput, "barcode") ? normalizeBarcode(safeItemInput.barcode) : undefined,
    net_weight: hasField(safeItemInput, "net_weight")
      ? parseOptionalNonNegNumber(safeItemInput.net_weight, "الوزن الصافي")
      : undefined,
    notes: hasField(safeItemInput, "notes") ? normalizeText(safeItemInput.notes) : undefined,
  };

  if (!isUpdate || itemData.name !== undefined) {
    if (!itemData.name) {
      throw new BadRequestError("اسم الصنف مطلوب ولا يمكن أن يكون فارغاً.");
    }
  }

  const baseUnitIdInput = safeBaseInput && hasField(safeBaseInput, "unit")
    ? normalizeText(safeBaseInput.unit)
    : undefined;
  if (!isUpdate && !baseUnitIdInput) {
    throw new BadRequestError("الوحدة الأساسية للصنف مطلوبة.");
  }
  if (isUpdate && safeBaseInput && hasField(safeBaseInput, "unit") && !baseUnitIdInput) {
    throw new BadRequestError("الوحدة الأساسية للصنف مطلوبة.");
  }

  if (!isUpdate) {
    validateBundleIntraDuplicates({
      itemData: { ...itemData, barcode: itemData.barcode || "" },
      baseUnitData: safeBaseInput,
      subUnitsData,
    });
  }

  let savedItem = null;
  let savedBaseRel = null;
  const savedRelations = [];

  appInstance.runInTransaction((txApp) => {
    const itemsCol = txApp.findCollectionByNameOrId("items");
    const relCol = txApp.findCollectionByNameOrId("itemUnitsRelations");
    if (!itemsCol || !relCol) {
      throw new BadRequestError("جداول الأصناف أو وحدات الأصناف غير متوفرة.");
    }

    let itemRec = null;
    let existingAllRels = [];
    let baseRel = null;
    let existingSubRels = [];
    let existingSubById = new Map();

    if (isUpdate) {
      try {
        itemRec = txApp.findRecordById("items", existingItemId);
      } catch (_) {
        throw new BadRequestError("الصنف المطلوب تعديله غير موجود.");
      }
      existingAllRels = txApp.findRecordsByFilter(
        "itemUnitsRelations",
        "item = {:item}",
        "",
        0,
        0,
        { item: itemRec.id }
      );
      baseRel = existingAllRels.find((r) => Boolean(r.getBool("is_base"))) || null;
      existingSubRels = existingAllRels.filter((r) => !r.getBool("is_base"));
      existingSubById = new Map(existingSubRels.map((r) => [r.id, r]));

      // Full replacements from the item card must still match its original membership.
      if (hasSubUnitsField && hasField(payload, "expectedSubUnitIds")) {
        const expected = payload.expectedSubUnitIds;
        if (!Array.isArray(expected) || expected.length !== existingSubRels.length
            || existingSubRels.some((rel) => !expected.includes(rel.id))) {
          throw new BadRequestError("تغيرت وحدات الصنف. أعد تحميل البيانات قبل الحفظ.");
        }
      }
      if (hasField(payload, "expectedBaseUnitId")) {
        const currentBaseUnitId = baseRel ? normalizeText(baseRel.getString("unit")) : "";
        if (normalizeText(payload.expectedBaseUnitId) !== currentBaseUnitId) {
          throw new BadRequestError("تغيرت الوحدة الأساسية للصنف. أعد تحميل البيانات قبل الحفظ.");
        }
      }

      const effectiveBaseUnit = baseUnitIdInput !== undefined
        ? baseUnitIdInput
        : (baseRel ? normalizeText(baseRel.getString("unit")) : "");
      if (!effectiveBaseUnit) {
        throw new BadRequestError("الوحدة الأساسية للصنف مطلوبة.");
      }

      const effectiveItemBarcode = itemData.barcode !== undefined
        ? itemData.barcode
        : (itemsCol.fields.getByName("barcode") ? normalizeBarcode(itemRec.getString("barcode")) : "");
      const effectiveBaseBarcode = safeBaseInput && hasField(safeBaseInput, "barcode")
        ? normalizeBarcode(safeBaseInput.barcode)
        : (baseRel && relCol.fields.getByName("barcode") ? normalizeBarcode(baseRel.getString("barcode")) : "");

      const effectiveSubUnitsForValidation = shouldSyncSubUnits
        ? subUnitsData.map((sub) => {
            const sid = normalizeText(sub.id);
            const prev = sid ? existingSubById.get(sid) : null;
            return {
              unit: hasField(sub, "unit") ? sub.unit : (prev ? prev.getString("unit") : ""),
              barcode: hasField(sub, "barcode")
                ? sub.barcode
                : (prev && relCol.fields.getByName("barcode") ? prev.getString("barcode") : ""),
            };
          })
        : existingSubRels.map((prev) => ({
            unit: prev.getString("unit"),
            barcode: relCol.fields.getByName("barcode") ? prev.getString("barcode") : "",
          }));

      validateBundleIntraDuplicates({
        itemData: { barcode: effectiveItemBarcode },
        baseUnitData: { unit: effectiveBaseUnit, barcode: effectiveBaseBarcode },
        subUnitsData: effectiveSubUnitsForValidation,
      });

      // Delete removed sub-units BEFORE saving itemRec so any barcode freed
      // by a removed sub-unit can be reused on the item (or base unit) in the same PUT.
      if (shouldSyncSubUnits) {
        const keptIds = new Set();
        for (const sub of subUnitsData) {
          const sid = normalizeText(sub.id);
          if (sid && (!existingSubById.has(sid) || keptIds.has(sid))) {
            throw new BadRequestError("معرف الوحدة الفرعية غير صالح أو مكرر.");
          }
          if (sid) {
            const prev = existingSubById.get(sid);
            if (hasField(sub, "expectedUnit") && normalizeText(sub.expectedUnit) !== normalizeText(prev.getString("unit"))) {
              throw new BadRequestError("تغيرت بيانات إحدى الوحدات الفرعية. أعد تحميل البيانات قبل الحفظ.");
            }
            if (hasField(sub, "expectedUpdated") && String(sub.expectedUpdated || "") !== String(prev.getString("updated") || "")) {
              throw new BadRequestError("تغيرت بيانات إحدى الوحدات الفرعية. أعد تحميل البيانات قبل الحفظ.");
            }
            keptIds.add(sid);
          }
        }
        for (const oldSub of existingSubRels) {
          if (!keptIds.has(oldSub.id)) {
            txApp.delete(oldSub);
          }
        }
      }

      // Release unique keys inside the transaction. Keep the loaded records intact
      // so save hooks still check references against the original unit IDs.
      function stageRelation(rel, next) {
        if (!rel || !next) return;
        if (hasField(next, "unit") && normalizeText(next.unit) !== rel.getString("unit")) {
          txApp.db().newQuery("UPDATE itemUnitsRelations SET unit = '_' || id WHERE id = {:id}")
            .bind({ id: rel.id }).execute();
        }
        if (hasField(next, "barcode") && relCol.fields.getByName("barcode")
            && rel.getString("barcode") && normalizeBarcode(next.barcode) !== rel.getString("barcode")) {
          txApp.db().newQuery("UPDATE itemUnitsRelations SET barcode = '' WHERE id = {:id}")
            .bind({ id: rel.id }).execute();
        }
      }
      stageRelation(baseRel, safeBaseInput);
      for (const sub of subUnitsData) stageRelation(existingSubById.get(normalizeText(sub.id)), sub);
    } else {
      itemRec = new Record(itemsCol);
      itemRec.set("is_active", safeItemInput.is_active !== undefined ? Boolean(safeItemInput.is_active) : true);
    }

    if (!isUpdate || itemData.name !== undefined) {
      itemRec.set("name", itemData.name || "");
    }
    if (!isUpdate || itemData.item_set !== undefined) {
      itemRec.set("item_set", itemData.item_set || "");
    }
    if (itemsCol.fields.getByName("item_family") && (!isUpdate || itemData.item_family !== undefined)) {
      itemRec.set("item_family", itemData.item_family || "");
    }
    if (itemsCol.fields.getByName("uom_group") && (!isUpdate || itemData.uom_group !== undefined)) {
      itemRec.set("uom_group", itemData.uom_group || "");
    }
    if (itemsCol.fields.getByName("item_code") && (!isUpdate || itemData.item_code !== undefined)) {
      itemRec.set("item_code", itemData.item_code || "");
    }
    if (itemsCol.fields.getByName("barcode") && (!isUpdate || itemData.barcode !== undefined)) {
      itemRec.set("barcode", itemData.barcode || "");
    }
    if (!isUpdate || itemData.net_weight !== undefined) {
      itemRec.set("net_weight", itemData.net_weight !== undefined ? itemData.net_weight : 0);
    }
    if (!isUpdate || itemData.notes !== undefined) {
      itemRec.set("notes", itemData.notes || "");
    }
    if (isUpdate && hasField(safeItemInput, "is_active")) {
      itemRec.set("is_active", Boolean(safeItemInput.is_active));
    }

    txApp.save(itemRec);
    savedItem = itemRec;

    // On create, items.pb.js auto-creates an empty base relation (unit: "").
    // Reuse and update it in-place rather than duplicating base rows.
    if (!isUpdate) {
      existingAllRels = txApp.findRecordsByFilter(
        "itemUnitsRelations",
        "item = {:item}",
        "",
        0,
        0,
        { item: itemRec.id }
      );
      baseRel = existingAllRels.find((r) => Boolean(r.getBool("is_base"))) || null;
      existingSubRels = existingAllRels.filter((r) => !r.getBool("is_base"));
      existingSubById = new Map(existingSubRels.map((r) => [r.id, r]));
    }

    // Save or update base unit relation (preserve existing fields when omitted on PUT)
    const baseIsNew = !baseRel;
    if (baseIsNew) {
      baseRel = new Record(relCol);
      baseRel.set("item", itemRec.id);
      baseRel.set("is_base", true);
      baseRel.set("conversion_factor", 1);
    }
    if (!isUpdate || baseIsNew || safeBaseInput) {
      if (baseUnitIdInput !== undefined) {
        baseRel.set("unit", baseUnitIdInput);
      }
      baseRel.set("conversion_factor", 1);
      if (safeBaseInput) {
        applyRelationPrices(baseRel, safeBaseInput, { isUpdate: isUpdate && !baseIsNew });
        if (relCol.fields.getByName("barcode") && (!isUpdate || baseIsNew || hasField(safeBaseInput, "barcode"))) {
          baseRel.set("barcode", normalizeBarcode(safeBaseInput.barcode));
        }
        if (hasField(safeBaseInput, "notes")) {
          baseRel.set("notes", normalizeText(safeBaseInput.notes));
        } else if (baseIsNew) {
          baseRel.set("notes", "");
        }
      } else if (baseIsNew) {
        applyRelationPrices(baseRel, {}, { isUpdate: false });
        if (relCol.fields.getByName("barcode")) baseRel.set("barcode", "");
        baseRel.set("notes", "");
      }
      txApp.save(baseRel);
    }
    savedBaseRel = baseRel;
    savedRelations.push(baseRel);

    // Save or update sub-unit relations (or preserve untouched sub-units when omitted on PUT)
    if (shouldSyncSubUnits) {
      for (let i = 0; i < subUnitsData.length; i++) {
        const sub = subUnitsData[i];
        const sid = normalizeText(sub.id);
        const isUpdatingExisting = Boolean(sid && existingSubById.has(sid));
        const subRel = isUpdatingExisting ? existingSubById.get(sid) : new Record(relCol);

        subRel.set("item", itemRec.id);
        subRel.set("is_base", false);

        if (!isUpdatingExisting || hasField(sub, "unit")) {
          subRel.set("unit", normalizeText(sub.unit));
        }
        if (!isUpdatingExisting || hasField(sub, "conversion_factor")) {
          const factor = parsePositiveNumber(
            sub.conversion_factor,
            `معامل التحويل للوحدة الفرعية رقم ${i + 1}`
          );
          subRel.set("conversion_factor", factor);
        }
        applyRelationPrices(subRel, sub, { isUpdate: isUpdatingExisting });
        if (relCol.fields.getByName("barcode") && (!isUpdatingExisting || hasField(sub, "barcode"))) {
          subRel.set("barcode", normalizeBarcode(sub.barcode));
        }
        if (hasField(sub, "notes")) {
          subRel.set("notes", normalizeText(sub.notes));
        } else if (!isUpdatingExisting) {
          subRel.set("notes", "");
        }
        txApp.save(subRel);
        savedRelations.push(subRel);
      }
    } else {
      for (const oldSub of existingSubRels) {
        savedRelations.push(oldSub);
      }
    }
  });

  return {
    item: savedItem.publicExport(),
    baseRelation: savedBaseRel ? savedBaseRel.publicExport() : null,
    relations: savedRelations.map((r) => r.publicExport()),
    preferredUnitId: savedBaseRel ? savedBaseRel.getString("unit") : "",
  };
}

function extractBadRequestMessage(err) {
  if (!err) return "";
  if (err instanceof BadRequestError) {
    return String(err.message || "بيانات الطلب غير صالحة.");
  }
  const value = typeof err.value === "function" ? err.value() : err.value;
  if (value && (value.status === 400 || value.Status === 400 || value.name === "BadRequestError")) {
    const valMsg = String(value.message || "").trim();
    const errMsg = String(err.message || "").trim();
    const cleanErrMsg = errMsg.startsWith("GoError: ") ? errMsg.slice("GoError: ".length).trim() : errMsg;
    if (valMsg && valMsg !== "Something went wrong while processing your request.") return valMsg;
    if (cleanErrMsg && cleanErrMsg !== "Something went wrong while processing your request.") return cleanErrMsg;
    return valMsg || cleanErrMsg || "بيانات الطلب غير صالحة.";
  }
  if (err.status === 400 || err.Status === 400 || err.name === "BadRequestError") {
    return String(err.message || "بيانات الطلب غير صالحة.");
  }
  // Goja wraps hook-thrown BadRequestError inside *router.ApiError when crossing txApp.save().
  const msg = String(err.message || "");
  if (msg.startsWith("GoError: ") && !/sqlite|database|syntax|internal|no such|panic/i.test(msg)) {
    return msg.slice("GoError: ".length).trim() || "بيانات الطلب غير صالحة.";
  }
  return "";
}

module.exports = {
  extractBadRequestMessage,
  saveItemWithUnitsTransaction,
};
