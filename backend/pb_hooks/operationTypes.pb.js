/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side validation & referential integrity rules for `operationTypes`
 * (أنواع العمليات وقواعد التوجيه).
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const presetLabel = normalizeText(record.getString("preset_label"));
  const notes = normalizeText(record.getString("notes"));
  const defaultFrom = normalizeText(record.getString("default_from_account"));
  const defaultTo = normalizeText(record.getString("default_to_account"));
  const defaultPriceList = normalizeText(record.getString("default_price_list"));
  const allowedFromSets = (record.getStringSlice("allowed_from_sets") || []).filter(Boolean);
  const allowedToSets = (record.getStringSlice("allowed_to_sets") || []).filter(Boolean);

  if (!name) {
    throw new BadRequestError("اسم نوع العملية مطلوب ولا يمكن أن يكون فارغاً.");
  }
  if (name.length > 80) {
    throw new BadRequestError("اسم نوع العملية يجب ألا يتجاوز 80 حرفاً.");
  }
  if (presetLabel.length > 60) {
    throw new BadRequestError("اسم الاختصار السريع يجب ألا يتجاوز 60 حرفاً.");
  }
  if (notes.length > 500) {
    throw new BadRequestError("الملاحظات يجب ألا تتجاوز 500 حرف.");
  }

  // Unique name check
  const existing = $app.findRecordsByFilter(
    "operationTypes",
    "name = {:name}",
    "",
    5,
    0,
    { name }
  );
  for (const rec of existing) {
    if (rec.id !== record.id) {
      throw new BadRequestError("يوجد نوع عملية مسجل بنفس الاسم مسبقاً.");
    }
  }

  const origForNormName = record.isNew() ? null : record.original();
  const normNameChanged = record.isNew() || !origForNormName || normalizeText(origForNormName.getString("name")) !== name;
  if (normNameChanged) {
    const { assertUniqueNormalizedName } = require(`${__hooks}/arabicNormalize.js`);
    assertUniqueNormalizedName($app, "operationTypes", name, record.id || "", "نوع عملية");
  }

  // Prevent renaming if already referenced by dailyTransactions
  if (!record.isNew()) {
    const orig = record.original();
    const origName = orig ? normalizeText(orig.getString("name")) : "";
    if (origName && origName !== name) {
      try {
        const txCol = $app.findCollectionByNameOrId("dailyTransactions");
        if (txCol) {
          const used = $app.findRecordsByFilter(
            "dailyTransactions",
            "transaction_type = {:txType}",
            "",
            1,
            0,
            { txType: origName }
          );
          if (used.length > 0) {
            throw new BadRequestError("لا يمكن تغيير اسم نوع العملية لأنه مستخدم بالفعل في سجل الحركات اليومية.");
          }
        }
      } catch (err) {
        if (err instanceof BadRequestError) throw err;
      }
    }
  }

  // Verify allowed account sets exist
  for (const setId of allowedFromSets) {
    try {
      $app.findRecordById("accountsSets", setId);
    } catch (_) {
      throw new BadRequestError("إحدى فئات حساب المصدر المحددة غير موجودة.");
    }
  }
  for (const setId of allowedToSets) {
    try {
      $app.findRecordById("accountsSets", setId);
    } catch (_) {
      throw new BadRequestError("إحدى فئات حساب الوجهة المحددة غير موجودة.");
    }
  }

  // A type must name allowed sets on both sides: an empty list used to
  // silently mean "any account". Enforced on create and whenever the
  // lists change; untouched legacy types stay editable (their movements
  // are blocked at posting time in dailyTransactions instead).
  let setsChanged = record.isNew();
  if (!record.isNew()) {
    const orig = record.original();
    // Membership comparison (order-insensitive): relation slice order is
    // storage order, not a semantic change.
    const sameList = (a, b) => {
      const x = (a || []).filter(Boolean);
      const y = (b || []).filter(Boolean);
      if (x.length !== y.length) return false;
      for (let i = 0; i < x.length; i++) {
        if (y.indexOf(x[i]) === -1) return false;
      }
      return true;
    };
    setsChanged =
      !orig ||
      !sameList(orig.getStringSlice("allowed_from_sets"), allowedFromSets) ||
      !sameList(orig.getStringSlice("allowed_to_sets"), allowedToSets);
  }
  if (setsChanged && (allowedFromSets.length === 0 || allowedToSets.length === 0)) {
    throw new BadRequestError("يجب تحديد فئة واحدة على الأقل لحسابات المصدر وفئة واحدة على الأقل لحسابات الوجهة لنوع العملية.");
  }

  // Verify default accounts exist and comply with allowed sets.
  // The disabled-default check below is gated on the default actually
  // changing (like the sets rule above): a type whose default account was
  // disabled later stays editable (notes, deactivation) untouched.
  const origForDefaults = record.isNew() ? null : record.original();
  const fromDefaultChanged =
    record.isNew() || !origForDefaults || normalizeText(origForDefaults.getString("default_from_account")) !== defaultFrom;
  const toDefaultChanged =
    record.isNew() || !origForDefaults || normalizeText(origForDefaults.getString("default_to_account")) !== defaultTo;

  if (defaultFrom && defaultTo && defaultFrom === defaultTo) {
    throw new BadRequestError("لا يمكن أن يكون الحساب الافتراضي للمصدر هو نفس الحساب الافتراضي للوجهة.");
  }

  if (defaultFrom) {
    let fromAcc = null;
    try {
      fromAcc = $app.findRecordById("accounts", defaultFrom);
    } catch (_) {
      throw new BadRequestError("الحساب الافتراضي للمصدر غير موجود.");
    }
    if (allowedFromSets.length > 0 && allowedFromSets.indexOf(fromAcc.getString("account_set")) === -1) {
      throw new BadRequestError("الحساب الافتراضي للمصدر يجب أن ينتمي إلى فئات المصدر المسموحة.");
    }
    const fromAccCol = fromAcc.collection();
    if (
      fromDefaultChanged &&
      fromAccCol &&
      fromAccCol.fields.getByName("is_active") &&
      !fromAcc.getBool("is_active")
    ) {
      throw new BadRequestError("الحساب الافتراضي للمصدر معطّل حالياً؛ فعّله أو اختر حساباً آخر.");
    }
  }

  if (defaultTo) {
    let toAcc = null;
    try {
      toAcc = $app.findRecordById("accounts", defaultTo);
    } catch (_) {
      throw new BadRequestError("الحساب الافتراضي للوجهة غير موجود.");
    }
    if (allowedToSets.length > 0 && allowedToSets.indexOf(toAcc.getString("account_set")) === -1) {
      throw new BadRequestError("الحساب الافتراضي للوجهة يجب أن ينتمي إلى فئات الوجهة المسموحة.");
    }
    const toAccCol = toAcc.collection();
    if (
      toDefaultChanged &&
      toAccCol &&
      toAccCol.fields.getByName("is_active") &&
      !toAcc.getBool("is_active")
    ) {
      throw new BadRequestError("الحساب الافتراضي للوجهة معطّل حالياً؛ فعّله أو اختر حساباً آخر.");
    }
  }

  const allowedPriceLists = ["", "سعر شراء", "سعر جملة", "سعر قطاعي", "سعر خاص", "يدوي"];
  if (allowedPriceLists.indexOf(defaultPriceList) === -1) {
    throw new BadRequestError("قائمة الأسعار الافتراضية غير صالحة.");
  }

  record.set("name", name);
  record.set("preset_label", presetLabel);
  record.set("notes", notes);
  record.set("default_from_account", defaultFrom);
  record.set("default_to_account", defaultTo);
  record.set("default_price_list", defaultPriceList);

  return e.next();
}, "operationTypes");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  const name = String(record.getString("name") || "").trim();

  // The recipes guard keys on the record id, not the name, so it must run
  // even when the name is empty/legacy — before the early return below.
  try {
    const pdCol = $app.findCollectionByNameOrId("productionDetails");
    if (pdCol) {
      const linkedRecipes = $app.findRecordsByFilter(
        "productionDetails",
        "input_operation_type = {:id} || output_operation_type = {:id} || packaging_operation_type = {:id}",
        "",
        1,
        0,
        { id: record.id }
      );
      if (linkedRecipes.length > 0) {
        throw new BadRequestError("لا يمكن حذف نوع العملية لأنه مرتبط بإحدى وصفات التصنيع.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  if (!name) return e.next();

  try {
    const txCol = $app.findCollectionByNameOrId("dailyTransactions");
    if (txCol) {
      const linked = $app.findRecordsByFilter(
        "dailyTransactions",
        "transaction_type = {:txType}",
        "",
        1,
        0,
        { txType: name }
      );
      if (linked.length > 0) {
        throw new BadRequestError("لا يمكن حذف نوع العملية لأنه مستخدم في جدول الحركات اليومية.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  return e.next();
}, "operationTypes");
