/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `itemUnitsRelations`.
 */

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

  if (!unitId) {
    throw new BadRequestError("الوحدة مطلوبة.");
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

  const priceFields = [
    { key: "purchase_price", label: "سعر الشراء" },
    { key: "retail_price", label: "سعر البيع قطاعي" },
    { key: "wholesale_price", label: "سعر البيع جملة" },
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
  const existingForItem = $app.findRecordsByFilter(
    "itemUnitsRelations",
    "item = {:item}",
    "",
    500,
    0,
    { item: itemId }
  );

  for (const existing of existingForItem) {
    if (existing.id === record.id) continue;
    if (existing.getString("unit") === unitId) {
      throw new BadRequestError("هذه الوحدة مرتبطة بالفعل بنفس الصنف.");
    }
    if (isBase && existing.getBool("is_base")) {
      throw new BadRequestError("يوجد وحدة أساسية مسجلة بالفعل لهذا الصنف.");
    }
  }

  record.set("item", itemId);
  record.set("unit", unitId);
  record.set("is_base", isBase);
  record.set("conversion_factor", conversionFactor);
  record.set("notes", notes);

  return e.next();
}, "itemUnitsRelations");
