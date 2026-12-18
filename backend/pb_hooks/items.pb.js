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
  const notes = normalizeText(record.getString("notes"));
  const rawWeight = record.get("net_weight");

  if (!name) {
    throw new BadRequestError("اسم الصنف مطلوب ولا يمكن أن يكون فارغاً.");
  }

  let netWeight = 0;
  if (!(rawWeight === null || rawWeight === undefined || rawWeight === "")) {
    netWeight = Number(rawWeight);
    if (!Number.isFinite(netWeight) || netWeight < 0) {
      throw new BadRequestError("الوزن الصافي يجب أن يكون رقماً موجباً أو صفراً.");
    }
  }

  record.set("name", name);
  record.set("item_set", itemSet);
  record.set("net_weight", netWeight);
  record.set("notes", notes);

  return e.next();
}, "items");

onRecordAfterCreateSuccess((e) => {
  const itemRecord = e.record;
  if (!itemRecord) return e.next();

  let relCol = null;
  try {
    relCol = $app.findCollectionByNameOrId("itemUnitsRelations");
  } catch (_) {
    return e.next();
  }
  if (!relCol) return e.next();

  const existing = $app.findRecordsByFilter(
    "itemUnitsRelations",
    "item = {:item} && is_base = true",
    "",
    1,
    0,
    { item: itemRecord.id }
  );

  if (existing.length === 0) {
    const rel = new Record(relCol);
    rel.set("item", itemRecord.id);
    rel.set("unit", "");
    rel.set("is_base", true);
    rel.set("conversion_factor", 1);
    rel.set("notes", "");
    $app.save(rel);
  }

  return e.next();
}, "items");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  try {
    const txCol = $app.findCollectionByNameOrId("dailyTransactions");
    if (txCol) {
      const linkedTx = $app.findRecordsByFilter(
        "dailyTransactions",
        "item = {:itemId}",
        "",
        1,
        0,
        { itemId: record.id }
      );
      if (linkedTx.length > 0) {
        throw new BadRequestError("لا يمكن حذف الصنف لأنه مستخدم في جدول الحركات اليومية.");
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
        if (lines.some((l) => l && String(l.item || "").trim() === record.id)) {
          throw new BadRequestError(
            `لا يمكن حذف الصنف لأنه مستخدم في وصفة التصنيع "${String(pd.getString("name") || "").trim()}".`
          );
        }
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  return e.next();
}, "items");
