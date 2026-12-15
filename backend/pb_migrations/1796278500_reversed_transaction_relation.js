/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Convert `dailyTransactions.reversed_transaction` from a plain
 * text field into a relation to `dailyTransactions` itself, and guard at the
 * database level against reversing the same transaction twice via a unique
 * partial index on non-empty values.
 *
 * The backfill writes use `saveNoValidate` because changing the link on an
 * already approved reversal record would otherwise be rejected by the
 * audit-trail immutability rule in `dailyTransactions.pb.js`.
 */
const saveRecordSkippingHooks = (app, rec) => {
  if (typeof app.saveNoValidate === "function") {
    app.saveNoValidate(rec);
  } else {
    app.save(rec);
  }
};

migrate((app) => {
  const txCol = app.findCollectionByNameOrId("dailyTransactions");
  if (!txCol) return;

  // 1. Preserve existing text values before dropping the field
  const previousValues = new Map();
  for (const rec of app.findAllRecords(txCol)) {
    const value = String(rec.getString("reversed_transaction") || "").trim();
    if (value) {
      previousValues.set(rec.id, value);
    }
  }

  // 2. Replace the text field with a self-relation field of the same name
  txCol.indexes = (txCol.indexes || []).filter(
    (idx) => String(idx).indexOf("idx_dtrx_reversed_unique") === -1
  );
  txCol.fields.removeByName("reversed_transaction");
  txCol.fields.add(
    new RelationField({
      name: "reversed_transaction",
      collectionId: txCol.id,
      required: false,
      maxSelect: 1,
      minSelect: 0,
      cascadeDelete: false,
    })
  );
  txCol.indexes.push(
    "CREATE UNIQUE INDEX idx_dtrx_reversed_unique ON dailyTransactions (reversed_transaction) WHERE reversed_transaction != ''"
  );
  app.save(txCol);

  // 3. Write the preserved values back, skipping dangling targets
  const updatedCol = app.findCollectionByNameOrId("dailyTransactions");
  for (const [recordId, reversedId] of previousValues) {
    try {
      app.findRecordById("dailyTransactions", reversedId);
    } catch (_) {
      continue;
    }
    let rec = null;
    try {
      rec = app.findRecordById("dailyTransactions", recordId);
    } catch (_) {
      continue;
    }
    rec.set("reversed_transaction", reversedId);
    saveRecordSkippingHooks(app, rec);
  }
}, (app) => {
  const txCol = app.findCollectionByNameOrId("dailyTransactions");
  if (!txCol) return;

  const readReversedTransaction = (rec) => {
    const raw = rec.get("reversed_transaction");
    if (Array.isArray(raw)) return String(raw[0] || "").trim();
    if (typeof raw === "string") return raw.trim();
    try {
      const viaGetter = String(rec.getString("reversed_transaction") || "").trim();
      if (viaGetter) return viaGetter;
    } catch (_) {
      // fall through to the raw value below
    }
    if (raw && typeof raw.length === "number") return String(raw[0] || "").trim();
    return String(raw || "").trim();
  };

  // 1. Preserve existing relation values before dropping the field
  const previousValues = new Map();
  for (const rec of app.findAllRecords(txCol)) {
    const value = readReversedTransaction(rec);
    if (value) {
      previousValues.set(rec.id, value);
    }
  }

  // 2. Drop the unique index and restore the plain text field
  txCol.indexes = (txCol.indexes || []).filter(
    (idx) => String(idx).indexOf("idx_dtrx_reversed_unique") === -1
  );
  txCol.fields.removeByName("reversed_transaction");
  txCol.fields.add(
    new TextField({
      name: "reversed_transaction",
      required: false,
      min: 0,
      max: 60,
    })
  );
  app.save(txCol);

  // 3. Write the preserved values back into the text field
  for (const [recordId, reversedId] of previousValues) {
    let rec = null;
    try {
      rec = app.findRecordById("dailyTransactions", recordId);
    } catch (_) {
      continue;
    }
    rec.set("reversed_transaction", reversedId);
    saveRecordSkippingHooks(app, rec);
  }
});
