/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Index the three operation-type relation fields on
 * `productionDetails` (used by the delete guard in operationTypes.pb.js
 * and by recipe lookups by operation role).
 */
migrate((app) => {
  const col = app.findCollectionByNameOrId("productionDetails");
  if (!col) return;

  const wanted = [
    ["idx_production_details_input_op", "input_operation_type"],
    ["idx_production_details_output_op", "output_operation_type"],
    ["idx_production_details_packaging_op", "packaging_operation_type"],
  ];
  const existing = (col.indexes || []).join("\n");
  let changed = false;
  for (const [name, field] of wanted) {
    if (col.fields.getByName(field) && existing.indexOf(name) === -1) {
      col.addIndex(name, false, field, "");
      changed = true;
    }
  }
  if (changed) app.save(col);
}, (app) => {
  const col = app.findCollectionByNameOrId("productionDetails");
  if (!col) return;

  const drop = new Set([
    "idx_production_details_input_op",
    "idx_production_details_output_op",
    "idx_production_details_packaging_op",
  ]);
  const before = (col.indexes || []).length;
  col.indexes = (col.indexes || []).filter((idx) => {
    const text = String(idx);
    for (const name of drop) {
      if (text.indexOf(name) !== -1) return false;
    }
    return true;
  });
  if (col.indexes.length !== before) app.save(col);
});
