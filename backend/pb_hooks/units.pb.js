/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `units`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const notes = normalizeText(record.getString("notes"));

  if (!name) {
    throw new BadRequestError("اسم الوحدة مطلوب ولا يمكن أن يكون فارغاً.");
  }

  record.set("name", name);
  record.set("notes", notes);

  return e.next();
}, "units");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  let relCol = null;
  try {
    relCol = $app.findCollectionByNameOrId("itemUnitsRelations");
  } catch (_) {
    return e.next();
  }
  if (!relCol) return e.next();

  const linkedRelations = $app.findRecordsByFilter(
    "itemUnitsRelations",
    "unit = {:unit}",
    "",
    1,
    0,
    { unit: record.id }
  );

  if (linkedRelations.length > 0) {
    throw new BadRequestError("لا يمكن حذف وحدة القياس لأنها مستخدمة في علاقات الأصناف بالوحدات.");
  }

  try {
    const reorderCol = $app.findCollectionByNameOrId("reorderLevels");
    if (reorderCol) {
      const linkedReorders = $app.findRecordsByFilter(
        "reorderLevels",
        "unit = {:unit}",
        "",
        1,
        0,
        { unit: record.id }
      );
      if (linkedReorders.length > 0) {
        throw new BadRequestError("لا يمكن حذف وحدة القياس لأنها مستخدمة في جدول حدود الطلب.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  try {
    const txCol = $app.findCollectionByNameOrId("dailyTransactions");
    if (txCol) {
      const linkedTx = $app.findRecordsByFilter(
        "dailyTransactions",
        "unit = {:unit}",
        "",
        1,
        0,
        { unit: record.id }
      );
      if (linkedTx.length > 0) {
        throw new BadRequestError("لا يمكن حذف وحدة القياس لأنها مستخدمة في جدول الحركات اليومية.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  try {
    const pdCol = $app.findCollectionByNameOrId("productionDetails");
    if (pdCol) {
      const parseArr = (rec, field) => {
        try {
          const raw = String(rec.getString(field) || "").trim();
          const parsed = raw ? JSON.parse(raw) : [];
          return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
          return [];
        }
      };
      for (const pd of $app.findAllRecords(pdCol)) {
        const lines = [
          ...parseArr(pd, "input_items"),
          ...parseArr(pd, "output_items"),
          ...parseArr(pd, "packaging_items"),
        ];
        if (lines.some((l) => l && String(l.unit || "").trim() === record.id)) {
          throw new BadRequestError(
            `لا يمكن حذف وحدة القياس لأنها مستخدمة في وصفة التصنيع "${String(pd.getString("name") || "").trim()}".`
          );
        }
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  return e.next();
}, "units");
