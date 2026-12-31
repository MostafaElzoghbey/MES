/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Add optional `warnings` JSON field to both batch idempotency
 * receipt collections (`productionBatchRequests` and `voucherBatchRequests`)
 * so idempotent replays always return the original non-blocking warnings
 * (e.g. NEGATIVE_STOCK) even if the ledger changes before the retry.
 */
const TARGET_COLLECTIONS = ["productionBatchRequests", "voucherBatchRequests"];

migrate((app) => {
  for (const colName of TARGET_COLLECTIONS) {
    let col = null;
    try {
      col = app.findCollectionByNameOrId(colName);
    } catch (_) {
      continue;
    }
    if (!col || col.fields.getByName("warnings")) continue;
    col.fields.add(
      new JSONField({
        name: "warnings",
        required: false,
        maxSize: 1000000,
      })
    );
    app.save(col);
  }
}, (app) => {
  for (const colName of TARGET_COLLECTIONS) {
    let col = null;
    try {
      col = app.findCollectionByNameOrId(colName);
    } catch (_) {
      continue;
    }
    if (!col || !col.fields.getByName("warnings")) continue;
    col.fields.removeByName("warnings");
    app.save(col);
  }
});
