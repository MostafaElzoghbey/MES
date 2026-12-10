/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration:
 * 1. Allow negative `current_stock` on `reorderLevels` so negative balance anomalies
 *    from daily transactions can be stored, surfaced, and flagged for review/adjustment.
 * 2. Refactor `dailyTransactions`:
 *    - Remove supplementary fields `production_line`, `reference_no`, and `is_active`.
 *    - Replace `is_active` with lifecycle `status` (`مسودة`, `معتمد`, `ملغى`).
 *    - Add audit-trail fields `cancel_reason` and `reversed_transaction`.
 */
migrate((app) => {
  // 1. Allow negative `current_stock` on `reorderLevels`
  const reorderCol = app.findCollectionByNameOrId("reorderLevels");
  if (reorderCol) {
    const currentStockField = reorderCol.fields.getByName("current_stock");
    if (currentStockField) {
      currentStockField.min = null;
    }
    app.save(reorderCol);
  }

  // 2. Refactor `dailyTransactions`
  const txCol = app.findCollectionByNameOrId("dailyTransactions");
  if (!txCol) return;

  const existingRecords = app.findAllRecords(txCol);
  const previousActiveMap = new Map();
  for (const rec of existingRecords) {
    previousActiveMap.set(rec.id, rec.getBool("is_active") !== false);
  }

  // Remove old index on `is_active` before dropping the field
  txCol.indexes = (txCol.indexes || []).filter(
    (idx) => String(idx).indexOf("idx_dtrx_is_active") === -1
  );

  txCol.fields.removeByName("production_line");
  txCol.fields.removeByName("reference_no");
  txCol.fields.removeByName("is_active");

  if (!txCol.fields.getByName("status")) {
    txCol.fields.add(
      new SelectField({
        name: "status",
        required: false,
        maxSelect: 1,
        values: ["مسودة", "معتمد", "ملغى"],
      })
    );
  }

  if (!txCol.fields.getByName("cancel_reason")) {
    txCol.fields.add(
      new TextField({
        name: "cancel_reason",
        required: false,
        min: 0,
        max: 500,
      })
    );
  }

  if (!txCol.fields.getByName("reversed_transaction")) {
    txCol.fields.add(
      new TextField({
        name: "reversed_transaction",
        required: false,
        min: 0,
        max: 60,
      })
    );
  }

  if (
    !(txCol.indexes || []).some((idx) => String(idx).indexOf("idx_dtrx_status") !== -1)
  ) {
    txCol.indexes.push("CREATE INDEX idx_dtrx_status ON dailyTransactions (status)");
  }

  app.save(txCol);

  // Backfill `status` on existing records
  for (const rec of app.findAllRecords(txCol)) {
    const wasActive = previousActiveMap.get(rec.id) !== false;
    rec.set("status", wasActive ? "معتمد" : "ملغى");
    if (!wasActive && !rec.getString("cancel_reason")) {
      rec.set("cancel_reason", "تم التحويل من حالة معطلة");
    }
    app.save(rec);
  }

  // Make `status` required now that all records are populated
  const updatedCol = app.findCollectionByNameOrId("dailyTransactions");
  const statusField = updatedCol.fields.getByName("status");
  if (statusField) {
    statusField.required = true;
    app.save(updatedCol);
  }

  // Ensure seeded `لبن جاموسي خام` balance in `مخزن الخامات والتعبئة الرئيسي` matches `reorderLevels` seed (120)
  try {
    const mainWh = app.findFirstRecordByData("accounts", "name", "مخزن الخامات والتعبئة الرئيسي");
    const supplier = app.findFirstRecordByData("accounts", "name", "مزارع النيل لتوريد الألبان");
    const rawMilk = app.findFirstRecordByData("items", "name", "لبن جاموسي خام");
    const qistUnit = app.findFirstRecordByData("units", "name", "قسط لبن");
    if (mainWh && supplier && rawMilk && qistUnit) {
      const existingMilkTxs = app.findRecordsByFilter(
        "dailyTransactions",
        "status = 'معتمد' && item = {:itm} && (to_account = {:wh} || from_account = {:wh})",
        "",
        100,
        0,
        { itm: rawMilk.id, wh: mainWh.id }
      );
      let net = 0;
      for (const tx of existingMilkTxs) {
        const qty = Number(tx.get("total_quantity")) || 0;
        if (tx.getString("to_account") === mainWh.id) net += qty;
        if (tx.getString("from_account") === mainWh.id) net -= qty;
      }
      if (net === 60) {
        const today = new Date();
        const y = today.getFullYear();
        const m = String(today.getMonth() + 1).padStart(2, "0");
        const d = String(today.getDate()).padStart(2, "0");
        const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
        const yy = yesterday.getFullYear();
        const ym = String(yesterday.getMonth() + 1).padStart(2, "0");
        const yd = String(yesterday.getDate()).padStart(2, "0");
        const opening = new Record(updatedCol);
        opening.set("transaction_date", `${yy}-${ym}-${yd}`);
        opening.set("transaction_number", `OP-${yy}${ym}${yd}-000`);
        opening.set("transaction_type", "رصيد افتتاحي");
        opening.set("from_account", supplier.id);
        opening.set("to_account", mainWh.id);
        opening.set("item", rawMilk.id);
        opening.set("unit", qistUnit.id);
        opening.set("quantity", 15);
        opening.set("conversion_factor", 4);
        opening.set("total_quantity", 60);
        opening.set("price_list", "سعر شراء");
        opening.set("unit_price", 1100);
        opening.set("total_price", 16500);
        opening.set("status", "معتمد");
        opening.set("notes", "رصيد افتتاحي تأسيسي لمطابقة مخزون اللبن الجاموسي.");
        app.save(opening);
      }
    }
  } catch (_) {
    // ignore if seed records were customized
  }
}, (app) => {
  const reorderCol = app.findCollectionByNameOrId("reorderLevels");
  if (reorderCol) {
    const currentStockField = reorderCol.fields.getByName("current_stock");
    if (currentStockField) {
      currentStockField.min = 0;
    }
    app.save(reorderCol);
  }

  const txCol = app.findCollectionByNameOrId("dailyTransactions");
  if (!txCol) return;

  txCol.indexes = (txCol.indexes || []).filter(
    (idx) => String(idx).indexOf("idx_dtrx_status") === -1
  );
  txCol.fields.removeByName("status");
  txCol.fields.removeByName("cancel_reason");
  txCol.fields.removeByName("reversed_transaction");

  if (!txCol.fields.getByName("is_active")) {
    txCol.fields.add(
      new BoolField({
        name: "is_active",
        required: false,
      })
    );
  }
  txCol.indexes.push("CREATE INDEX idx_dtrx_is_active ON dailyTransactions (is_active)");
  app.save(txCol);
});
