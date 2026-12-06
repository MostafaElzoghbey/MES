/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `productionLines`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const notes = normalizeText(record.getString("notes"));

  if (!name) {
    throw new BadRequestError("اسم خط الإنتاج مطلوب ولا يمكن أن يكون فارغاً.");
  }

  record.set("name", name);
  record.set("notes", notes);

  return e.next();
}, "productionLines");
