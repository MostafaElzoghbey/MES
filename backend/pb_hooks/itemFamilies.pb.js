/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `itemFamilies`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const notes = normalizeText(record.getString("notes"));

  if (!name) {
    throw new BadRequestError("اسم عائلة الصنف مطلوب ولا يمكن أن يكون فارغاً.");
  }

  record.set("name", name);
  record.set("notes", notes);

  return e.next();
}, "itemFamilies");
