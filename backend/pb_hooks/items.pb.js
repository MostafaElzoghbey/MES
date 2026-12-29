/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `items`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const { normalizeCode, normalizeBarcode, assertUniqueItemCode, assertUniqueBarcode } = require(`${__hooks}/barcodeGuard.js`);

  const name = normalizeText(record.getString("name"));
  const itemSet = normalizeText(record.getString("item_set"));
  const notes = normalizeText(record.getString("notes"));
  const rawWeight = record.get("net_weight");

  if (!name) {
    throw new BadRequestError("اسم الصنف مطلوب ولا يمكن أن يكون فارغاً.");
  }

  const origForName = record.isNew() ? null : record.original();
  const nameChanged = record.isNew() || !origForName || normalizeText(origForName.getString("name")) !== name;
  if (nameChanged) {
    const { assertUniqueNormalizedName } = require(`${__hooks}/arabicNormalize.js`);
    assertUniqueNormalizedName($app, "items", name, record.id || "", "صنف");
  }

  let netWeight = 0;
  if (!(rawWeight === null || rawWeight === undefined || rawWeight === "")) {
    netWeight = Number(rawWeight);
    if (!Number.isFinite(netWeight) || netWeight < 0) {
      throw new BadRequestError("الوزن الصافي يجب أن يكون رقماً موجباً أو صفراً.");
    }
  }

  const col = record.collection();
  if (col && col.fields.getByName("uom_group")) {
    const uomGroupId = normalizeText(record.getString("uom_group"));
    if (uomGroupId) {
      try {
        $app.findRecordById("uomGroups", uomGroupId);
      } catch (_) {
        throw new BadRequestError("قالب الوحدات المحدد غير موجود.");
      }
    }
    record.set("uom_group", uomGroupId);
  }

  if (col && col.fields.getByName("item_code")) {
    const cleanCode = assertUniqueItemCode($app, record.getString("item_code"), record.id || "");
    record.set("item_code", cleanCode);
  }

  if (col && col.fields.getByName("barcode")) {
    const cleanBarcode = assertUniqueBarcode(e.app, record.getString("barcode"), {
      excludeItemId: record.id || "",
    });
    record.set("barcode", cleanBarcode);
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

  const { assertNotReferencedInRecipes, isNotFoundError } = require(`${__hooks}/productionDetailRefs.js`);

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
    if (!isNotFoundError(err)) {
      throw new BadRequestError("تعذر التحقق من ارتباط الصنف بسجل الحركات اليومية بسبب خطأ في قاعدة البيانات.");
    }
  }

  assertNotReferencedInRecipes(
    (l) => String(l.item || "").trim() === record.id,
    (recipeName) => `لا يمكن حذف الصنف لأنه مستخدم في وصفة التصنيع "${recipeName}".`
  );

  return e.next();
}, "items");
