/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Convert `dailyTransactions.reversed_transaction` from a plain
 * text field into a relation to `dailyTransactions` itself, and guard at the
 * database level against reversing the same transaction twice via a unique
 * partial index on non-empty, non-cancelled values (a cancelled reversal and
 * its active replacement must be able to coexist).
 *
 * The backfills write the link with direct SQL instead of the record API,
 * so no record hook runs during the schema migration (neither the
 * audit-trail immutability validation nor the stock-sync after-hooks).
 */

migrate((app) => {
  const txCol = app.findCollectionByNameOrId("dailyTransactions");
  if (!txCol) return;

  // 1. Preserve existing text values before dropping the field
  const previousValues = new Map();
  const statusByRecordId = new Map();
  const existingRecordIds = new Set();
  for (const rec of app.findAllRecords(txCol)) {
    existingRecordIds.add(rec.id);
    const value = String(rec.getString("reversed_transaction") || "").trim();
    if (value) {
      previousValues.set(rec.id, value);
      statusByRecordId.set(rec.id, String(rec.getString("status") || "").trim());
    }
  }

  // Abort before touching the schema if any stored value does not resolve
  // to an existing record: silently dropping it would lose an audit
  // reference. The operator can fix the data and retry the migration.
  const dangling = [];
  for (const [recordId, reversedId] of previousValues) {
    if (!existingRecordIds.has(reversedId)) {
      dangling.push(`record ${recordId} -> "${reversedId}"`);
      app.logger().warn(
        `Dangling reversed_transaction "${reversedId}" on dailyTransactions record ${recordId}: target record no longer exists`
      );
    }
  }
  if (dangling.length > 0) {
    throw new Error(
      "Cannot convert reversed_transaction to a relation: " +
        dangling.length +
        " dangling reference(s) do not resolve to an existing dailyTransactions record (" +
        dangling.join(", ") +
        "). Fix the data and retry the migration."
    );
  }

  // Fail fast on resolved values that would still collide under the unique
  // index predicate (same reversed_transaction on two non-cancelled rows)
  // instead of failing index creation with a raw SQLite error.
  const activeByReversed = new Map();
  for (const [recordId, reversedId] of previousValues) {
    if (!existingRecordIds.has(reversedId)) continue;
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

  // 3. Write the preserved values back with direct SQL (no record hooks).
  // Every target was verified above, and a failed write aborts the whole
  // migration (all-or-nothing) instead of succeeding with the relation
  // permanently lost.
  for (const [recordId, reversedId] of previousValues) {
    try {
      app
        .db()
        .newQuery("UPDATE dailyTransactions SET reversed_transaction = {:value} WHERE id = {:id}")
        .bind({ value: reversedId, id: recordId })
        .execute();
    } catch (err) {
      const message = (err && err.message) || String(err);
      app.logger().warn(
        `Failed to write reversed_transaction "${reversedId}" back to dailyTransactions record ${recordId}`,
        "error",
        message
      );
      throw new Error(
        `Failed to write reversed_transaction "${reversedId}" back to dailyTransactions record ${recordId}: ${message}`
      );
    }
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

  // 3. Write the preserved values back into the text field with direct SQL
  // (no record hooks). A missing record aborts the rollback loudly instead
  // of silently losing its preserved value.
  for (const [recordId, reversedId] of previousValues) {
    try {
      app.findRecordById("dailyTransactions", recordId);
    } catch (err) {
      const message = (err && err.message) || String(err);
      throw new Error(
        `Cannot restore reversed_transaction "${reversedId}" on dailyTransactions record ${recordId}: record lookup failed: ${message}`
      );
    }
    try {
      app
        .db()
        .newQuery("UPDATE dailyTransactions SET reversed_transaction = {:value} WHERE id = {:id}")
        .bind({ value: reversedId, id: recordId })
        .execute();
    } catch (err) {
      const message = (err && err.message) || String(err);
      app.logger().warn(
        `Failed to write reversed_transaction "${reversedId}" back to dailyTransactions record ${recordId}`,
        "error",
        message
      );
      throw new Error(
        `Failed to write reversed_transaction "${reversedId}" back to dailyTransactions record ${recordId}: ${message}`
      );
    }
  }
});
