/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `reorderLevels` (حدود الطلب للمخازن).
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");
  const toWesternDigits = (val) =>
    String(val || "")
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

  const parseNonNegativeNumber = (raw, { required = false, label = "القيمة" } = {}) => {
    if (raw === null || raw === undefined || raw === "") {
      if (required) {
        throw new BadRequestError(`${label} مطلوب ولا يمكن أن يكون فارغاً.`);
      }
      return 0;
    }
    const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
    if (!cleaned) {
      if (required) {
        throw new BadRequestError(`${label} مطلوب ولا يمكن أن يكون فارغاً.`);
      }
      return 0;
    }
    const num = Number(cleaned);
    if (!Number.isFinite(num) || num < 0) {
      throw new BadRequestError(`${label} يجب أن يكون رقماً موجباً أو صفراً.`);
    }
    return num;
  };

  const warehouseId = normalizeText(record.getString("warehouse"));
  const warehouseType = normalizeText(record.getString("warehouse_type"));
  const itemId = normalizeText(record.getString("item"));
  const unitId = normalizeText(record.getString("unit"));
  const sourceWarehouseId = normalizeText(record.getString("source_warehouse"));
  const notes = normalizeText(record.getString("notes"));

  if (!warehouseId) {
    throw new BadRequestError("المخزن مطلوب.");
  }

  let warehouseAccount = null;
  try {
    warehouseAccount = $app.findRecordById("accounts", warehouseId);
  } catch (_) {
    throw new BadRequestError("المخزن المحدد غير موجود في دليل الحسابات.");
  }

  // Ensure the selected account belongs to the "مخزن" category when that set exists
  try {
    const warehouseSet = $app.findFirstRecordByData("accountsSets", "name", "مخزن");
    if (warehouseSet && warehouseAccount.getString("account_set") !== warehouseSet.id) {
      throw new BadRequestError("الحساب المحدد يجب أن ينتمي إلى فئة \"مخزن\".");
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  const allowedTypes = ["طلب شراء", "سحب من مخزن آخر"];
  if (!warehouseType || allowedTypes.indexOf(warehouseType) === -1) {
    throw new BadRequestError("نوع المخزن يجب أن يكون إما \"طلب شراء\" أو \"سحب من مخزن آخر\".");
  }

  if (!itemId) {
    throw new BadRequestError("الصنف مطلوب.");
  }
  try {
    $app.findRecordById("items", itemId);
  } catch (_) {
    throw new BadRequestError("الصنف المحدد غير موجود.");
  }

  if (!unitId) {
    throw new BadRequestError("الوحدة مطلوبة.");
  }
  try {
    $app.findRecordById("units", unitId);
  } catch (_) {
    throw new BadRequestError("الوحدة المحددة غير موجودة.");
  }

  const reorderPoint = parseNonNegativeNumber(record.get("reorder_point"), {
    required: true,
    label: "حد الطلب",
  });
  const safetyStock = parseNonNegativeNumber(record.get("safety_stock"), {
    required: false,
    label: "حد الأمان الحرج",
  });
  const currentStock = parseNonNegativeNumber(record.get("current_stock"), {
    required: false,
    label: "الرصيد الحالي",
  });
  const maxStock = parseNonNegativeNumber(record.get("max_stock"), {
    required: false,
    label: "الحد الأقصى للمخزون",
  });

  if (reorderPoint > 0 && safetyStock > reorderPoint) {
    throw new BadRequestError("حد الأمان الحرج يجب ألا يتجاوز حد الطلب.");
  }

  if (maxStock > 0 && maxStock < reorderPoint) {
    throw new BadRequestError("الحد الأقصى للمخزون يجب أن يكون أكبر من أو يساوي حد الطلب.");
  }

  let resolvedSourceWarehouse = "";
  if (warehouseType === "سحب من مخزن آخر" && sourceWarehouseId) {
    if (sourceWarehouseId === warehouseId) {
      throw new BadRequestError("لا يمكن أن يكون المخزن الممول هو نفس المخزن المحدد.");
    }
    let sourceAccount = null;
    try {
      sourceAccount = $app.findRecordById("accounts", sourceWarehouseId);
    } catch (_) {
      throw new BadRequestError("المخزن الممول المحدد غير موجود.");
    }
    try {
      const warehouseSet = $app.findFirstRecordByData("accountsSets", "name", "مخزن");
      if (warehouseSet && sourceAccount.getString("account_set") !== warehouseSet.id) {
        throw new BadRequestError("المخزن الممول يجب أن ينتمي إلى فئة \"مخزن\".");
      }
    } catch (err) {
      if (err instanceof BadRequestError) throw err;
    }
    resolvedSourceWarehouse = sourceWarehouseId;
  }

  if (notes.length > 500) {
    throw new BadRequestError("الملاحظات يجب ألا تتجاوز 500 حرف.");
  }

  const existing = $app.findRecordsByFilter(
    "reorderLevels",
    "warehouse = {:warehouse} && item = {:item}",
    "",
    10,
    0,
    { warehouse: warehouseId, item: itemId }
  );
  for (const rec of existing) {
    if (rec.id !== record.id) {
      throw new BadRequestError("تم تعيين حد طلب لهذا الصنف في نفس المخزن مسبقاً.");
    }
  }

  record.set("warehouse", warehouseId);
  record.set("warehouse_type", warehouseType);
  record.set("item", itemId);
  record.set("unit", unitId);
  record.set("reorder_point", reorderPoint);
  record.set("safety_stock", safetyStock);
  record.set("current_stock", currentStock);
  record.set("max_stock", maxStock);
  record.set("source_warehouse", resolvedSourceWarehouse);
  record.set("notes", notes);

  return e.next();
}, "reorderLevels");
