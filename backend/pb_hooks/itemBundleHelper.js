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

function applyRelationPrices(relRec, src) {
  relRec.set("purchase_price", parseOptionalNonNegNumber(src.purchase_price, "سعر الشراء"));
  relRec.set("retail_price", parseOptionalNonNegNumber(src.retail_price, "سعر البيع قطاعي"));
  relRec.set("wholesale_price", parseOptionalNonNegNumber(src.wholesale_price, "سعر البيع جملة"));
  relRec.set("special_price", parseOptionalNonNegNumber(src.special_price, "سعر خاص"));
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
  const itemInput = (payload && typeof payload.item === "object" && payload.item) || {};
  const baseInput = (payload && typeof payload.baseUnit === "object" && payload.baseUnit) || null;
  const hasSubUnitsField = Boolean(
    payload && Object.prototype.hasOwnProperty.call(payload, "subUnits")
  );
  const shouldSyncSubUnits = !existingItemId || hasSubUnitsField;
  const rawSubUnits = hasSubUnitsField && Array.isArray(payload.subUnits) ? payload.subUnits : [];

  const subUnitsData = shouldSyncSubUnits
    ? rawSubUnits.filter((row) => {
        if (!row || typeof row !== "object") return false;
        const hasUnit = Boolean(normalizeText(row.unit));
        const hasFactor = row.conversion_factor !== null && row.conversion_factor !== undefined && String(row.conversion_factor).trim() !== "";
        const hasAnyPrice = ["purchase_price", "retail_price", "wholesale_price", "special_price"].some(
          (k) => row[k] !== null && row[k] !== undefined && String(row[k]).trim() !== "" && Number(row[k]) > 0
        );
        const hasBc = Boolean(normalizeBarcode(row.barcode));
        return hasUnit || hasFactor || hasAnyPrice || hasBc;
      })
    : [];

  const itemData = {
    name: normalizeText(itemInput.name),
    item_set: normalizeText(itemInput.item_set),
    item_family: normalizeText(itemInput.item_family),
    uom_group: normalizeText(itemInput.uom_group),
    item_code: normalizeCode(itemInput.item_code),
    barcode: normalizeBarcode(itemInput.barcode),
    net_weight: parseOptionalNonNegNumber(itemInput.net_weight, "الوزن الصافي"),
    notes: normalizeText(itemInput.notes),
  };

  if (!itemData.name) {
    throw new BadRequestError("اسم الصنف مطلوب ولا يمكن أن يكون فارغاً.");
  }

  const baseUnitId = normalizeText(baseInput && baseInput.unit);
  if (!baseUnitId) {
    throw new BadRequestError("الوحدة الأساسية للصنف مطلوبة.");
  }

  validateBundleIntraDuplicates({
    itemData,
    baseUnitData: baseInput,
    subUnitsData,
  });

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

    if (existingItemId) {
      try {
        itemRec = txApp.findRecordById("items", existingItemId);
      } catch (_) {
        throw new BadRequestError("الصنف المطلوب تعديله غير موجود.");
      }
      existingAllRels = txApp.findRecordsByFilter(
        "itemUnitsRelations",
        "item = {:item}",
        "",
        500,
        0,
        { item: itemRec.id }
      );
      baseRel = existingAllRels.find((r) => Boolean(r.getBool("is_base"))) || null;
      existingSubRels = existingAllRels.filter((r) => !r.getBool("is_base"));
      existingSubById = new Map(existingSubRels.map((r) => [r.id, r]));

      // Delete removed sub-units BEFORE saving itemRec so any barcode freed
      // by a removed sub-unit can be reused on the item (or base unit) in the same PUT.
      if (shouldSyncSubUnits) {
        const keptIds = new Set();
        for (const sub of subUnitsData) {
          const sid = normalizeText(sub.id);
          if (sid && existingSubById.has(sid)) {
            keptIds.add(sid);
          }
        }
        for (const oldSub of existingSubRels) {
          if (!keptIds.has(oldSub.id)) {
            txApp.delete(oldSub);
          }
        }
      }
    } else {
      itemRec = new Record(itemsCol);
      itemRec.set("is_active", itemInput.is_active !== undefined ? Boolean(itemInput.is_active) : true);
    }

    itemRec.set("name", itemData.name);
    itemRec.set("item_set", itemData.item_set);
    if (itemsCol.fields.getByName("item_family")) {
      itemRec.set("item_family", itemData.item_family);
    }
    if (itemsCol.fields.getByName("uom_group")) {
      itemRec.set("uom_group", itemData.uom_group);
    }
    if (itemsCol.fields.getByName("item_code")) {
      itemRec.set("item_code", itemData.item_code);
    }
    if (itemsCol.fields.getByName("barcode")) {
      itemRec.set("barcode", itemData.barcode);
    }
    itemRec.set("net_weight", itemData.net_weight);
    itemRec.set("notes", itemData.notes);
    if (existingItemId && Object.prototype.hasOwnProperty.call(itemInput, "is_active")) {
      itemRec.set("is_active", Boolean(itemInput.is_active));
    }

    txApp.save(itemRec);
    savedItem = itemRec;

    // On create, items.pb.js auto-creates an empty base relation (unit: "").
    // Reuse and update it in-place rather than duplicating base rows.
    if (!existingItemId) {
      existingAllRels = txApp.findRecordsByFilter(
        "itemUnitsRelations",
        "item = {:item}",
        "",
        500,
        0,
        { item: itemRec.id }
      );
      baseRel = existingAllRels.find((r) => Boolean(r.getBool("is_base"))) || null;
      existingSubRels = existingAllRels.filter((r) => !r.getBool("is_base"));
      existingSubById = new Map(existingSubRels.map((r) => [r.id, r]));
    }

    // Save or update base unit relation
    if (!baseRel) {
      baseRel = new Record(relCol);
      baseRel.set("item", itemRec.id);
      baseRel.set("is_base", true);
      baseRel.set("conversion_factor", 1);
    }
    baseRel.set("unit", baseUnitId);
    baseRel.set("conversion_factor", 1);
    applyRelationPrices(baseRel, baseInput || {});
    if (relCol.fields.getByName("barcode")) {
      baseRel.set("barcode", normalizeBarcode(baseInput && baseInput.barcode));
    }
    if (baseInput && Object.prototype.hasOwnProperty.call(baseInput, "notes")) {
      baseRel.set("notes", normalizeText(baseInput.notes));
    } else if (baseRel.isNew()) {
      baseRel.set("notes", "");
    }
    txApp.save(baseRel);
    savedBaseRel = baseRel;
    savedRelations.push(baseRel);

    // Save or update sub-unit relations (or preserve untouched sub-units when omitted on PUT)
    if (shouldSyncSubUnits) {
      for (let i = 0; i < subUnitsData.length; i++) {
        const sub = subUnitsData[i];
        const sid = normalizeText(sub.id);
        const isUpdatingExisting = Boolean(sid && existingSubById.has(sid));
        const subRel = isUpdatingExisting ? existingSubById.get(sid) : new Record(relCol);

        const unitId = normalizeText(sub.unit);
        const factor = parsePositiveNumber(
          sub.conversion_factor,
          `معامل التحويل للوحدة الفرعية رقم ${i + 1}`
        );

        subRel.set("item", itemRec.id);
        subRel.set("unit", unitId);
        subRel.set("is_base", false);
        subRel.set("conversion_factor", factor);
        applyRelationPrices(subRel, sub);
        if (relCol.fields.getByName("barcode")) {
          subRel.set("barcode", normalizeBarcode(sub.barcode));
        }
        if (Object.prototype.hasOwnProperty.call(sub, "notes")) {
          subRel.set("notes", normalizeText(sub.notes));
        } else if (subRel.isNew()) {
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

module.exports = {
  saveItemWithUnitsTransaction,
};
