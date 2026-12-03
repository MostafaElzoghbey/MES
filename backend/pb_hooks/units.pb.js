/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation & referential integrity rules for `units`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const symbol = normalizeText(record.getString("symbol"));
  const notes = normalizeText(record.getString("notes"));
  const category = record.getString("category");
  const baseUnitId = normalizeText(record.getString("base_unit"));
  const factor = record.getFloat("conversion_factor");
  const allowDecimal = record.getBool("allow_decimal");
  let decimalPlaces = record.getInt("decimal_places");

  if (!name) {
    throw new BadRequestError("اسم الوحدة مطلوب ولا يمكن أن يكون فارغاً.");
  }
  if (!symbol) {
    throw new BadRequestError("رمز الوحدة مطلوب ولا يمكن أن يكون فارغاً.");
  }

  record.set("name", name);
  record.set("symbol", symbol);
  record.set("notes", notes);

  if (!Number.isFinite(factor) || factor <= 0) {
    throw new BadRequestError("معامل التحويل يجب أن يكون رقماً موجباً أكبر من الصفر.");
  }

  if (!allowDecimal) {
    decimalPlaces = 0;
  } else if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6) {
    throw new BadRequestError("عدد الخانات العشرية يجب أن يكون بين 0 و 6.");
  }
  record.set("decimal_places", decimalPlaces);

  if (!baseUnitId) {
    // A root/base unit must always have conversion_factor = 1
    if (Math.abs(factor - 1) > 1e-9) {
      throw new BadRequestError("الوحدة الأساسية (غير التابعة لوحدة أخرى) يجب أن يكون معامل تحويلها مساوياً للرقم 1.");
    }
    record.set("conversion_factor", 1);
  } else {
    if (record.id && baseUnitId === record.id) {
      throw new BadRequestError("لا يمكن ربط الوحدة بنفسها كوحدة أساسية.");
    }

    let baseRecord;
    try {
      baseRecord = e.app.findRecordById("units", baseUnitId);
    } catch (_) {
      throw new BadRequestError("الوحدة الأساسية المختارة غير موجودة.");
    }

    if (baseRecord.getString("category") !== category) {
      throw new BadRequestError("يجب أن تنتمي الوحدة الفرعية إلى نفس فئة القياس الخاصة بالوحدة الأساسية.");
    }

    if (baseRecord.getString("base_unit") !== "") {
      throw new BadRequestError("يجب اختيار وحدة أساسية مباشرة غير تابعة لوحدة أخرى لتجنب تداخل التحويلات.");
    }

    // If updating an existing base unit that already has child units, block converting it to a sub-unit
    if (!record.isNew() && record.id) {
      const children = e.app.findRecordsByFilter(
        "units",
        "base_unit = {:id}",
        "",
        1,
        0,
        { id: record.id }
      );
      if (children.length > 0) {
        throw new BadRequestError("لا يمكن تحويل هذه الوحدة إلى وحدة فرعية لأن هناك وحدات أخرى تعتمد عليها كوحدة أساسية.");
      }
    }
  }

  // Prevent changing category if other units already reference this unit as their base_unit
  if (!record.isNew() && record.id) {
    const orig = record.original();
    if (orig && orig.getString("category") !== category) {
      const children = e.app.findRecordsByFilter(
        "units",
        "base_unit = {:id}",
        "",
        1,
        0,
        { id: record.id }
      );
      if (children.length > 0) {
        throw new BadRequestError("لا يمكن تغيير فئة وحدة تعتمد عليها وحدات فرعية أخرى.");
      }
    }
  }

  return e.next();
}, "units");

onRecordDelete((e) => {
  const record = e.record;
  if (!record || !record.id) return e.next();

  const dependents = e.app.findRecordsByFilter(
    "units",
    "base_unit = {:id}",
    "",
    1,
    0,
    { id: record.id }
  );

  if (dependents.length > 0) {
    throw new BadRequestError("لا يمكن حذف هذه الوحدة لأن هناك وحدات أخرى مرتبطة بها كوحدة أساسية. يمكنك تعطيلها بدلاً من حذفها.");
  }

  return e.next();
}, "units");
