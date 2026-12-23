/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Ensure `idx_pbr_created` exists on `productionBatchRequests` for
 * installations upgraded from an earlier revision of `1796279200` that was
 * applied before the `created` index was added.
 */
migrate((app) => {
  let col = null;
  try {
    col = app.findCollectionByNameOrId("productionBatchRequests");
  } catch (_) {
    return;
  }
  if (!col) return;

  const existing = (col.indexes || []).join("\n");
  if (existing.indexOf("idx_pbr_created") === -1 && col.fields.getByName("created")) {
    col.addIndex("idx_pbr_created", false, "created", "");
    app.save(col);
  }
}, (app) => {
  let col = null;
  try {
    col = app.findCollectionByNameOrId("productionBatchRequests");
  } catch (_) {
    return;
  }
  if (!col) return;

  const before = (col.indexes || []).length;
  col.indexes = (col.indexes || []).filter((idx) => String(idx).indexOf("idx_pbr_created") === -1);
  if (col.indexes.length !== before) {
    app.save(col);
  }
});
