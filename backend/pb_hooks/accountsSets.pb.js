/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `accountsSets`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const notes = normalizeText(record.getString("notes"));

  if (!name) {
    throw new BadRequestError("اسم فئة الحساب مطلوب ولا يمكن أن يكون فارغاً.");
  }

  const origForName = record.isNew() ? null : record.original();
  const nameChanged = record.isNew() || !origForName || normalizeText(origForName.getString("name")) !== name;
  if (nameChanged) {
    const { assertUniqueNormalizedName } = require(`${__hooks}/arabicNormalize.js`);
    assertUniqueNormalizedName($app, "accountsSets", name, record.id || "", "فئة حساب");
  }

  record.set("name", name);
  record.set("notes", notes);

  return e.next();
}, "accountsSets");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  try {
    const opCol = $app.findCollectionByNameOrId("operationTypes");
    if (opCol) {
      const linked = $app.findRecordsByFilter(
        "operationTypes",
        "allowed_from_sets ?= {:setId} || allowed_to_sets ?= {:setId}",
        "",
        1,
        0,
        { setId: record.id }
      );
      if (linked.length > 0) {
        throw new BadRequestError("لا يمكن حذف فئة الحسابات لأنها مرتبطة بقواعد جدول أنواع العمليات.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  return e.next();
}, "accountsSets");
