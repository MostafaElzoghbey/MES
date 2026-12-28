/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side validation & referential integrity rules for `uomGroups`
 * (قوالب وحدات القياس).
 */

onRecordCreateRequest((e) => {
  const record = e.record;
  if (record) {
    const requestInfo = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
    const body = (requestInfo && requestInfo.body) || {};
    if (
      !Object.prototype.hasOwnProperty.call(body, "is_active")
      || body.is_active === null
      || body.is_active === undefined
      || body.is_active === ""
    ) {
      record.set("is_active", true);
    }
  }
  return e.next();
}, "uomGroups");

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");
  const toWesternDigits = (val) =>
    String(val || "")
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  const round6 = (val) => Math.round(Number(val) * 1e6) / 1e6;

  const name = normalizeText(record.getString("name"));
  const baseUnit = normalizeText(record.getString("base_unit"));
  const notes = normalizeText(record.getString("notes"));

  if (!name) {
    throw new BadRequestError("اسم قالب الوحدات مطلوب ولا يمكن أن يكون فارغاً.");
  }
  if (name.length > 100) {
    throw new BadRequestError("اسم قالب الوحدات يجب ألا يتجاوز 100 حرف.");
  }
  if (notes.length > 500) {
    throw new BadRequestError("الملاحظات يجب ألا تتجاوز 500 حرف.");
  }
  if (!baseUnit) {
    throw new BadRequestError("الوحدة الأساسية مطلوبة لقالب الوحدات.");
  }

  try {
    $app.findRecordById("units", baseUnit);
  } catch (_) {
    throw new BadRequestError("الوحدة الأساسية المحددة غير موجودة.");
  }

  const existingByName = $app.findRecordsByFilter(
    "uomGroups",
    "name = {:name}",
    "",
    5,
    0,
    { name }
  );
  for (const rec of existingByName) {
    if (rec.id !== record.id) {
      throw new BadRequestError(`يوجد قالب وحدات مسجل بالفعل بنفس الاسم (${name}).`);
    }
  }

  const origForName = record.isNew() ? null : record.original();
  const nameChanged = record.isNew() || !origForName || normalizeText(origForName.getString("name")) !== name;
  if (nameChanged) {
    const { assertUniqueNormalizedName } = require(`${__hooks}/arabicNormalize.js`);
    assertUniqueNormalizedName($app, "uomGroups", name, record.id || "", "قالب وحدات");
  }

  let parsedSubUnits = [];
  const rawStr = String(record.getString("sub_units") || "").trim();
  if (rawStr) {
    try {
      const parsed = JSON.parse(rawStr);
      if (!Array.isArray(parsed)) {
        throw new BadRequestError("صيغة الوحدات الفرعية في القالب غير صالحة.");
      }
      parsedSubUnits = parsed;
    } catch (err) {
      if (err instanceof BadRequestError) throw err;
      throw new BadRequestError("صيغة JSON للوحدات الفرعية في القالب غير صالحة.");
    }
  } else {
    const rawVal = record.get("sub_units");
    if (Array.isArray(rawVal)) {
      parsedSubUnits = rawVal;
    }
  }

  const seenUnits = new Set([baseUnit]);
  const cleanSubUnits = [];
  for (let i = 0; i < parsedSubUnits.length; i++) {
    const entry = parsedSubUnits[i];
    if (!entry || typeof entry !== "object") continue;
    const unitId = normalizeText(entry.unit);
    const rawFactor = entry.conversion_factor;
    const lineNotes = normalizeText(entry.notes);

    if (!unitId && (rawFactor === null || rawFactor === undefined || String(rawFactor).trim() === "")) {
      continue;
    }
    if (!unitId) {
      throw new BadRequestError(`يرجى اختيار الوحدة في السطر الفرعي رقم ${i + 1} من القالب.`);
    }
    if (unitId === baseUnit) {
      throw new BadRequestError("لا يمكن إضافة الوحدة الأساسية مرة أخرى كوحدة فرعية داخل نفس القالب.");
    }
    if (seenUnits.has(unitId)) {
      throw new BadRequestError("لا يمكن تكرار نفس الوحدة الفرعية أكثر من مرة داخل القالب.");
    }
    try {
      $app.findRecordById("units", unitId);
    } catch (_) {
      throw new BadRequestError(`الوحدة الفرعية في السطر رقم ${i + 1} غير موجودة.`);
    }

    const cleanedFactorStr = toWesternDigits(String(rawFactor ?? "")).replace(/,/g, "").trim();
    const factor = Number(cleanedFactorStr);
    if (!cleanedFactorStr || !Number.isFinite(factor) || factor <= 0) {
      throw new BadRequestError(`معامل التحويل في السطر الفرعي رقم ${i + 1} يجب أن يكون رقماً موجباً أكبر من الصفر.`);
    }
    const roundedFactor = round6(factor);
    if (!(roundedFactor > 0)) {
      throw new BadRequestError(`معامل التحويل في السطر الفرعي رقم ${i + 1} صغير جداً بعد التقريب.`);
    }
    if (lineNotes.length > 200) {
      throw new BadRequestError(`ملاحظات السطر الفرعي رقم ${i + 1} يجب ألا تتجاوز 200 حرف.`);
    }

    seenUnits.add(unitId);
    cleanSubUnits.push({
      unit: unitId,
      conversion_factor: roundedFactor,
      notes: lineNotes,
    });
  }

  record.set("name", name);
  record.set("base_unit", baseUnit);
  record.set("sub_units", cleanSubUnits);
  record.set("notes", notes);

  return e.next();
}, "uomGroups");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  const { isNotFoundError } = require(`${__hooks}/productionDetailRefs.js`);
  try {
    const itemsCol = $app.findCollectionByNameOrId("items");
    if (itemsCol && itemsCol.fields.getByName("uom_group")) {
      const linked = $app.findRecordsByFilter(
        "items",
        "uom_group = {:gid}",
        "",
        1,
        0,
        { gid: record.id }
      );
      if (linked.length > 0) {
        throw new BadRequestError(
          `لا يمكن حذف قالب الوحدات لأنه مرتبط بالصنف "${linked[0].getString("name")}" أو أصناف أخرى. يمكنك تعطيله بدلاً من الحذف.`
        );
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    if (!isNotFoundError(err)) {
      throw new BadRequestError("تعذر التحقق من ارتباط قالب الوحدات بالأصناف بسبب خطأ في قاعدة البيانات.");
    }
  }

  return e.next();
}, "uomGroups");
