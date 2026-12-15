/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Convert `dailyTransactions.reversed_transaction` from a plain
 * text field into a relation to `dailyTransactions` itself, and guard at the
 * database level against reversing the same transaction twice via a unique
 * partial index on non-empty, non-cancelled values (a cancelled reversal and
 * its active replacement must be able to coexist).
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
  const statusByRecordId = new Map();
  for (const rec of app.findAllRecords(txCol)) {
    const value = String(rec.getString("reversed_transaction") || "").trim();
    if (value) {
      previousValues.set(rec.id, value);
      statusByRecordId.set(rec.id, String(rec.getString("status") || "").trim());
    }
  }

  // Fail fast on values that would still collide under the unique index
  // predicate (same reversed_transaction on two non-cancelled rows) instead
  // of silently corrupting data when the index is created.
  const activeByReversed = new Map();
  for (const [recordId, reversedId] of previousValues) {
    if (statusByRecordId.get(recordId) === "ملغى") continue;
    if (!activeByReversed.has(reversedId)) activeByReversed.set(reversedId, []);
    activeByReversed.get(reversedId).push(recordId);
  }
  const conflicts = [];
  for (const [reversedId, recordIds] of activeByReversed) {
    if (recordIds.length > 1) {
      conflicts.push(`reversed_transaction "${reversedId}": ${recordIds.join(", ")}`);
    }
  }
  if (conflicts.length > 0) {
    throw new Error(
      "Cannot create unique index idx_dtrx_reversed_unique: duplicate non-cancelled reversals found (" +
        conflicts.join("; ") +
        "). Resolve these conflicting records before running this migration."
    );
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
    "CREATE UNIQUE INDEX idx_dtrx_reversed_unique ON dailyTransactions (reversed_transaction) WHERE reversed_transaction != '' AND status != 'ملغى'"
  );
  app.save(txCol);

  // 3. Write the preserved values back, skipping dangling targets (logged)
  const updatedCol = app.findCollectionByNameOrId("dailyTransactions");
  let skippedCount = 0;
  for (const [recordId, reversedId] of previousValues) {
    try {
      app.findRecordById("dailyTransactions", reversedId);
    } catch (_) {
      skippedCount += 1;
      app.logger().warn(
        `Skipping dangling reversed_transaction "${reversedId}" on dailyTransactions record ${recordId}: target record no longer exists`
      );
      continue;
    }
    let rec = null;
    try {
      rec = app.findRecordById("dailyTransactions", recordId);
    } catch (_) {
      continue;
    }
    try {
      rec.set("reversed_transaction", reversedId);
      saveRecordSkippingHooks(app, rec);
    } catch (err) {
      app.logger().warn(
        `Failed to write reversed_transaction "${reversedId}" back to dailyTransactions record ${recordId}`,
        "error",
        (err && err.message) || String(err)
      );
      continue;
    }
  }
  if (skippedCount > 0) {
    app.logger().warn(
      `Skipped ${skippedCount} dangling reversed_transaction value(s) during backfill`
    );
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
