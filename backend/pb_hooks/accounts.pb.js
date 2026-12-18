/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `accounts`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");
  const toWesternDigits = (val) =>
    String(val || "")
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

  const name = normalizeText(record.getString("name"));
  const accountSet = normalizeText(record.getString("account_set"));
  const contactName = normalizeText(record.getString("contact_name"));
  const phone = normalizeText(toWesternDigits(record.getString("phone")));
  const address = normalizeText(record.getString("address"));
  const notes = normalizeText(record.getString("notes"));

  if (!name) {
    throw new BadRequestError("اسم الحساب مطلوب ولا يمكن أن يكون فارغاً.");
  }

  if (name.length > 120) {
    throw new BadRequestError("اسم الحساب يجب ألا يتجاوز 120 حرفاً.");
  }

  if (!accountSet) {
    throw new BadRequestError("فئة الحساب مطلوبة.");
  }

  if (contactName.length > 120) {
    throw new BadRequestError("اسم المسؤول يجب ألا يتجاوز 120 حرفاً.");
  }

  if (phone.length > 40) {
    throw new BadRequestError("رقم الهاتف يجب ألا يتجاوز 40 حرفاً.");
  }

  if (address.length > 250) {
    throw new BadRequestError("العنوان يجب ألا يتجاوز 250 حرفاً.");
  }

  if (notes.length > 500) {
    throw new BadRequestError("الملاحظات يجب ألا تتجاوز 500 حرف.");
  }

  record.set("name", name);
  record.set("contact_name", contactName);
  record.set("phone", phone);
  record.set("address", address);
  record.set("notes", notes);

  return e.next();
}, "accounts");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  let reorderCol = null;
  try {
    reorderCol = $app.findCollectionByNameOrId("reorderLevels");
  } catch (_) {
    return e.next();
  }
  if (!reorderCol) return e.next();

  const linkedReorders = $app.findRecordsByFilter(
    "reorderLevels",
    "warehouse = {:accId} || source_warehouse = {:accId}",
    "",
    1,
    0,
    { accId: record.id }
  );

  if (linkedReorders.length > 0) {
    throw new BadRequestError("لا يمكن حذف الحساب لأنه مستخدم كمخزن في جدول حدود الطلب.");
  }

  try {
    const txCol = $app.findCollectionByNameOrId("dailyTransactions");
    if (txCol) {
      const linkedTx = $app.findRecordsByFilter(
        "dailyTransactions",
        "from_account = {:accId} || to_account = {:accId}",
        "",
        1,
        0,
        { accId: record.id }
      );
      if (linkedTx.length > 0) {
        throw new BadRequestError("لا يمكن حذف الحساب لأنه مستخدم في جدول الحركات اليومية.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  try {
    const opCol = $app.findCollectionByNameOrId("operationTypes");
    if (opCol) {
      const linkedOps = $app.findRecordsByFilter(
        "operationTypes",
        "default_from_account = {:accId} || default_to_account = {:accId}",
        "",
        1,
        0,
        { accId: record.id }
      );
      if (linkedOps.length > 0) {
        throw new BadRequestError("لا يمكن حذف الحساب لأنه معيّن كحساب افتراضي في جدول أنواع العمليات.");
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
        if (
          lines.some(
            (l) =>
              l &&
              (String(l.from_account || "").trim() === record.id ||
                String(l.to_account || "").trim() === record.id)
          )
        ) {
          throw new BadRequestError(
            `لا يمكن حذف الحساب لأنه مستخدم في وصفة التصنيع "${String(pd.getString("name") || "").trim()}".`
          );
        }
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  return e.next();
}, "accounts");
