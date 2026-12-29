/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `itemUnitsRelations`.
 */

onRecordCreateRequest((e) => {
  const record = e.record;
  if (record && record.getBool("is_base")) {
    throw new BadRequestError("لا يمكن إضافة وحدة أساسية يدوياً؛ تُنشأ الوحدة الأساسية تلقائياً مع الصنف، وما يُضاف يدوياً يكون وحدة فرعية فقط.");
  }
  return e.next();
}, "itemUnitsRelations");

onRecordDeleteRequest((e) => {
  const record = e.record;
  if (record && record.getBool("is_base")) {
    throw new BadRequestError("لا يمكن حذف الوحدة الأساسية للصنف.");
  }
  return e.next();
}, "itemUnitsRelations");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  const itemId = String(record.getString("item") || "").trim();
  const unitId = String(record.getString("unit") || "").trim();
  if (!itemId || !unitId) return e.next();

  const { assertNotReferencedInRecipes, isNotFoundError } = require(`${__hooks}/productionDetailRefs.js`);
  assertNotReferencedInRecipes(
    (l) =>
      String(l.item || "").trim() === itemId
      && String(l.unit || "").trim() === unitId,
    (recipeName) => `لا يمكن حذف هذه الوحدة المرتبطة بالصنف لأنها مستخدمة في وصفة التصنيع "${recipeName}".`
  );

  try {
    const txCol = $app.findCollectionByNameOrId("dailyTransactions");
    if (txCol) {
      const linkedTx = $app.findRecordsByFilter(
        "dailyTransactions",
        "item = {:itemId} && unit = {:unitId}",
        "",
        1,
        0,
        { itemId, unitId }
      );
      if (linkedTx.length > 0) {
        throw new BadRequestError("لا يمكن حذف هذه الوحدة المرتبطة بالصنف لأنها مستخدمة في سجل الحركات اليومية.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    if (!isNotFoundError(err)) {
      throw new BadRequestError("تعذر التحقق من ارتباط هذه الوحدة بسجل الحركات اليومية بسبب خطأ في قاعدة البيانات.");
    }
  }

  return e.next();
}, "itemUnitsRelations");

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const itemId = normalizeText(record.getString("item"));
  const unitId = normalizeText(record.getString("unit"));
  const isBase = Boolean(record.getBool("is_base"));
  const rawFactor = record.get("conversion_factor");
  const notes = normalizeText(record.getString("notes"));

  if (!itemId) {
    throw new BadRequestError("اسم الصنف مطلوب.");
  }

  try {
    $app.findRecordById("items", itemId);
  } catch (_) {
    throw new BadRequestError("الصنف المحدد غير موجود.");
  }

  if (!isBase && !unitId) {
    throw new BadRequestError("الوحدة مطلوبة.");
  }

  if (unitId) {
    try {
      $app.findRecordById("units", unitId);
    } catch (_) {
      throw new BadRequestError("الوحدة المحددة غير موجودة.");
    }
  }

  const conversionFactor = Number(rawFactor);
  if (
    rawFactor === null ||
    rawFactor === undefined ||
    rawFactor === "" ||
    !Number.isFinite(conversionFactor) ||
    conversionFactor <= 0
  ) {
    throw new BadRequestError("معامل التحويل يجب أن يكون رقماً موجباً أكبر من الصفر.");
  }

  if (isBase && conversionFactor !== 1) {
    throw new BadRequestError("معامل التحويل للوحدة الأساسية يجب أن يكون 1.");
  }

  if (!record.isNew()) {
    const orig = record.original();
    if (orig) {
      const origIsBase = Boolean(orig.getBool("is_base"));
      const origItemId = normalizeText(orig.getString("item"));
      const origUnitId = normalizeText(orig.getString("unit"));
      if (origIsBase) {
        if (!isBase) {
          throw new BadRequestError("لا يمكن تغيير الوحدة الأساسية إلى فرعية.");
        }
        if (itemId !== origItemId) {
          throw new BadRequestError("لا يمكن تغيير الصنف للوحدة الأساسية.");
        }
        if (conversionFactor !== 1) {
          throw new BadRequestError("معامل التحويل للوحدة الأساسية ثابت ويساوي 1.");
        }
      } else if (isBase) {
        throw new BadRequestError("لا يمكن تحويل الوحدة الفرعية إلى وحدة أساسية.");
      }
      if (origUnitId && (itemId !== origItemId || unitId !== origUnitId)) {
        const { assertNotReferencedInRecipes, isNotFoundError } = require(`${__hooks}/productionDetailRefs.js`);
        assertNotReferencedInRecipes(
          (l) =>
            normalizeText(l.item) === origItemId
            && normalizeText(l.unit) === origUnitId,
          (recipeName) => `لا يمكن تعديل الصنف أو الوحدة لأنها مستخدمة في وصفة التصنيع "${recipeName}".`
        );
        try {
          const txCol = $app.findCollectionByNameOrId("dailyTransactions");
          if (txCol) {
            const linkedTx = $app.findRecordsByFilter(
              "dailyTransactions",
              "item = {:itemId} && unit = {:unitId}",
              "",
              1,
              0,
              { itemId: origItemId, unitId: origUnitId }
            );
            if (linkedTx.length > 0) {
              throw new BadRequestError("لا يمكن تعديل الصنف أو الوحدة لأنها مستخدمة في سجل الحركات اليومية.");
            }
          }
        } catch (err) {
          if (err instanceof BadRequestError) throw err;
          if (!isNotFoundError(err)) {
            throw new BadRequestError("تعذر التحقق من ارتباط هذه الوحدة بسجل الحركات اليومية بسبب خطأ في قاعدة البيانات.");
          }
        }
      }
    }
  }

  const priceFields = [
    { key: "purchase_price", label: "سعر الشراء" },
    { key: "retail_price", label: "سعر البيع قطاعي" },
    { key: "wholesale_price", label: "سعر البيع جملة" },
    { key: "special_price", label: "سعر خاص" },
  ];

  for (const field of priceFields) {
    const raw = record.get(field.key);
    if (raw === null || raw === undefined || raw === "") {
      continue;
    }
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0) {
      throw new BadRequestError(`${field.label} يجب أن يكون رقماً موجباً أو صفراً.`);
    }
    record.set(field.key, num);
  }

  // Prevent duplicate (item, unit) relation or duplicate base unit for the same item
  const existingForItem = e.app.findRecordsByFilter(
    "itemUnitsRelations",
    "item = {:item}",
    "",
    500,
    0,
    { item: itemId }
  );

  for (const existing of existingForItem) {
    if (existing.id === record.id) continue;
    if (unitId && existing.getString("unit") === unitId) {
      throw new BadRequestError("هذه الوحدة مرتبطة بالفعل بنفس الصنف.");
    }
    if (isBase && existing.getBool("is_base")) {
      throw new BadRequestError("يوجد وحدة أساسية مسجلة بالفعل لهذا الصنف.");
    }
  }

  const relCol = record.collection();
  if (relCol && relCol.fields.getByName("barcode")) {
    const { assertUniqueBarcode } = require(`${__hooks}/barcodeGuard.js`);
    const cleanBarcode = assertUniqueBarcode(e.app, record.getString("barcode"), {
      excludeRelationId: record.id || "",
    });
    record.set("barcode", cleanBarcode);
  }

  record.set("item", itemId);
  record.set("unit", unitId);
  record.set("is_base", isBase);
  record.set("conversion_factor", conversionFactor);
  record.set("notes", notes);

  return e.next();
}, "itemUnitsRelations");
