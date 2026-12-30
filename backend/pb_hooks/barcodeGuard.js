/// <reference path="../pb_data/types.d.ts" />

/**
 * Shared server-side normalization & cross-collection uniqueness guard for
 * optional item codes (`items.item_code`) and barcodes (`items.barcode` and
 * `itemUnitsRelations.barcode`).
 */

function toWesternDigits(val) {
  return String(val || "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function normalizeCode(val) {
  return toWesternDigits(val)
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeBarcode(val) {
  return toWesternDigits(val)
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
}

function isNotFoundError(err) {
  const msg = String((err && err.message) || err || "").toLowerCase();
  return (
    msg.includes("no rows")
    || msg.includes("not found")
    || msg.includes("wasn't found")
    || msg.includes("doesn't exist")
  );
}

function assertUniqueItemCode(appInstance, itemCode, excludeItemId) {
  const code = normalizeCode(itemCode);
  if (!code) return "";
  if (code.length > 60) {
    throw new BadRequestError("كود الصنف (SKU) يجب ألا يتجاوز 60 حرفاً.");
  }

  let itemsCol = null;
  try {
    itemsCol = appInstance.findCollectionByNameOrId("items");
  } catch (err) {
    if (isNotFoundError(err)) return code;
    throw new BadRequestError("تعذر التحقق من تفرد كود الصنف بسبب خطأ في قاعدة البيانات.");
  }
  if (!itemsCol || !itemsCol.fields.getByName("item_code")) return code;

  try {
    const matches = appInstance.findRecordsByFilter(
      "items",
      "item_code = {:code}",
      "",
      5,
      0,
      { code }
    );
    for (const rec of matches) {
      if (rec.id !== excludeItemId) {
        throw new BadRequestError(
          `كود الصنف "${code}" مستخدم بالفعل للصنف "${rec.getString("name")}".`
        );
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    throw new BadRequestError("تعذر التحقق من تفرد كود الصنف بسبب خطأ في قاعدة البيانات.");
  }
  return code;
}

function assertUniqueBarcode(appInstance, rawBarcode, { excludeItemId = "", excludeRelationId = "" } = {}) {
  const barcode = normalizeBarcode(rawBarcode);
  if (!barcode) return "";
  if (barcode.length > 80) {
    throw new BadRequestError("الباركود يجب ألا يتجاوز 80 حرفاً.");
  }

  try {
    const itemsCol = appInstance.findCollectionByNameOrId("items");
    if (itemsCol && itemsCol.fields.getByName("barcode")) {
      const itemMatches = appInstance.findRecordsByFilter(
        "items",
        "barcode = {:bc}",
        "",
        5,
        0,
        { bc: barcode }
      );
      for (const rec of itemMatches) {
        if (rec.id !== excludeItemId) {
          throw new BadRequestError(
            `الباركود "${barcode}" مستخدم بالفعل للصنف "${rec.getString("name")}".`
          );
        }
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    throw new BadRequestError("تعذر التحقق من تفرد الباركود في جدول الأصناف بسبب خطأ غير متوقع.");
  }

  try {
    const iurCol = appInstance.findCollectionByNameOrId("itemUnitsRelations");
    if (iurCol && iurCol.fields.getByName("barcode")) {
      const relMatches = appInstance.findRecordsByFilter(
        "itemUnitsRelations",
        "barcode = {:bc}",
        "",
        5,
        0,
        { bc: barcode }
      );
      for (const rel of relMatches) {
        if (rel.id !== excludeRelationId) {
          let ownerName = "";
          try {
            const ownerItem = appInstance.findRecordById("items", rel.getString("item"));
            ownerName = ownerItem ? ownerItem.getString("name") : "";
          } catch (ownerErr) {
            if (!isNotFoundError(ownerErr)) {
              throw new BadRequestError("تعذر تحديد الصنف المرتبط بالباركود المكرر بسبب خطأ في قاعدة البيانات.");
            }
            ownerName = "";
          }
          const suffix = ownerName ? ` (الصنف: "${ownerName}")` : "";
          throw new BadRequestError(
            `الباركود "${barcode}" مرتبط بالفعل بوحدة تعبئة أخرى${suffix}.`
          );
        }
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    throw new BadRequestError("تعذر التحقق من تفرد الباركود في جدول وحدات الأصناف بسبب خطأ غير متوقع.");
  }

  return barcode;
}

module.exports = {
  normalizeCode,
  normalizeBarcode,
  assertUniqueItemCode,
  assertUniqueBarcode,
};
