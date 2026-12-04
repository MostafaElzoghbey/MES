/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `units`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const symbol = normalizeText(record.getString("symbol"));
  const notes = normalizeText(record.getString("notes"));

  if (!name) {
    throw new BadRequestError("اسم الوحدة مطلوب ولا يمكن أن يكون فارغاً.");
  }
  if (!symbol) {
    throw new BadRequestError("رمز الوحدة مطلوب ولا يمكن أن يكون فارغاً.");
  }

  record.set("name", name);
  record.set("symbol", symbol);
  record.set("notes", notes);

  return e.next();
}, "units");
