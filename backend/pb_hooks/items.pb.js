/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `items`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const itemSet = normalizeText(record.getString("item_set"));
  const itemType = normalizeText(record.getString("item_type"));
  const notes = normalizeText(record.getString("notes"));
  const rawWeight = record.get("net_weight");

  if (!name) {
    throw new BadRequestError("اسم الصنف مطلوب ولا يمكن أن يكون فارغاً.");
  }

  if (!itemSet) {
    throw new BadRequestError("فئة الصنف مطلوبة.");
  }

  if (!itemType) {
    throw new BadRequestError("نوع الصنف مطلوب ولا يمكن أن يكون فارغاً.");
  }

  const netWeight = Number(rawWeight);
  if (rawWeight === null || rawWeight === undefined || rawWeight === "" || Number.isNaN(netWeight) || netWeight < 0) {
    throw new BadRequestError("الوزن الصافي يجب أن يكون رقماً موجباً أو صفراً.");
  }

  record.set("name", name);
  record.set("item_type", itemType);
  record.set("net_weight", netWeight);
  record.set("notes", notes);

  return e.next();
}, "items");
