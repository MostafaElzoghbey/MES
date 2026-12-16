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

  const parseNumber = (raw, { required = false, allowNegative = false, label = "القيمة" } = {}) => {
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
    if (!Number.isFinite(num) || (!allowNegative && num < 0)) {
      throw new BadRequestError(
        allowNegative
          ? `${label} يجب أن يكون رقماً صالحاً.`
          : `${label} يجب أن يكون رقماً موجباً أو صفراً.`
      );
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

  // Any stock-holding location (warehouse / sales outlet / vehicle) can
  // carry reorder levels. Classification keys on the stable
  // `is_stock_holding` flag of the account's set; collections predating
  // the flag fall back to the seeded display names.
  const isStockHoldingAccount = (accountRec) => {
    const setId = normalizeText(accountRec.getString("account_set"));
    if (!setId) return false;
    let setRec = null;
    try {
      setRec = $app.findRecordById("accountsSets", setId);
    } catch (_) {
      return false;
    }
    const setCol = setRec.collection();
    if (setCol && setCol.fields.getByName("is_stock_holding")) {
      return setRec.getBool("is_stock_holding");
    }
    return ["مخزن", "منفذ بيع", "سيارة"].indexOf(normalizeText(setRec.getString("name"))) !== -1;
  };

  // Eligibility is enforced only when the warehouse (or, below, the
  // funding source) is introduced or changed. Unchanged legacy references
  // stay savable — notably the ledger hooks' automatic current_stock
  // refresh must keep working even if a set was unflagged afterwards;
  // only new configuration must be stock-holding.
  const originalReorder = record.isNew() ? null : record.original();
  const warehouseChanged =
    record.isNew() || !originalReorder || normalizeText(originalReorder.getString("warehouse")) !== warehouseId;
  if (warehouseChanged && !isStockHoldingAccount(warehouseAccount)) {
    throw new BadRequestError("الحساب المحدد يجب أن ينتمي إلى فئة تحمل مخزوناً (مخزن / منفذ بيع / سيارة).");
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

  const reorderPoint = parseNumber(record.get("reorder_point"), {
    required: true,
    label: "حد الطلب",
  });
  const safetyStock = parseNumber(record.get("safety_stock"), {
    required: false,
    label: "حد الأمان الحرج",
  });
  const currentStock = parseNumber(record.get("current_stock"), {
    required: false,
    allowNegative: true,
    label: "الرصيد الحالي",
  });
  const maxStock = parseNumber(record.get("max_stock"), {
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
    const sourceChanged =
      record.isNew() ||
      !originalReorder ||
      normalizeText(originalReorder.getString("source_warehouse")) !== sourceWarehouseId;
    if (sourceChanged && !isStockHoldingAccount(sourceAccount)) {
      throw new BadRequestError("المخزن الممول يجب أن ينتمي إلى فئة تحمل مخزوناً (مخزن / منفذ بيع / سيارة).");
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

  // Authoritative automatic `current_stock` calculation from approved `dailyTransactions`
  // (manual edits to `current_stock` are never accepted once the ledger collection exists)
  let resolvedCurrentStock = currentStock;
  // Only the collection lookup is tolerated to fail (the ledger collection
  // may not exist yet during seed migrations); ledger query errors below
  // must propagate instead of silently keeping the client-supplied stock.
  let txCol = null;
  try {
    txCol = $app.findCollectionByNameOrId("dailyTransactions");
  } catch (_) {
    txCol = null;
  }
  if (txCol && txCol.fields.getByName("status")) {
      // Page through the full approved ledger: a single capped fetch
      // would silently drop movements beyond the cap and misstate stock.
      let baseNet = 0;
      const pageSize = 1000;
      let offset = 0;
      while (true) {
        const batch = $app.findRecordsByFilter(
          "dailyTransactions",
          "status = 'معتمد' && item = {:itm} && (from_account = {:wh} || to_account = {:wh})",
          "transaction_date,id",
          pageSize,
          offset,
          { wh: warehouseId, itm: itemId }
        );
        if (!batch || batch.length === 0) break;
        for (const tx of batch) {
          const qty = Number(tx.get("total_quantity")) || 0;
          if (tx.getString("to_account") === warehouseId) baseNet += qty;
          if (tx.getString("from_account") === warehouseId) baseNet -= qty;
        }
        if (batch.length < pageSize) break;
        offset += batch.length;
      }
      let factor = 1;
      const rels = $app.findRecordsByFilter(
        "itemUnitsRelations",
        "item = {:itm} && unit = {:unit}",
        "",
        2,
        0,
        { itm: itemId, unit: unitId }
      );
      if (rels.length > 0 && Number(rels[0].get("conversion_factor")) > 0) {
        factor = Number(rels[0].get("conversion_factor"));
      }
      resolvedCurrentStock = Math.round((baseNet / factor) * 1e6) / 1e6;
  }

  record.set("warehouse", warehouseId);
  record.set("warehouse_type", warehouseType);
  record.set("item", itemId);
  record.set("unit", unitId);
  record.set("reorder_point", reorderPoint);
  record.set("safety_stock", safetyStock);
  record.set("current_stock", resolvedCurrentStock);
  record.set("max_stock", maxStock);
  record.set("source_warehouse", resolvedSourceWarehouse);
  record.set("notes", notes);

  return e.next();
}, "reorderLevels");
