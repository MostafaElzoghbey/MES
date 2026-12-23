/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Refine `productionDetails` schema:
 * 1. Drop `production_line` field and its index.
 * 2. Backfill `output_type` ("منتج أساسي") on existing `output_items` entries.
 * 3. Backfill `target_output_item` and `target_output_unit` on existing `packaging_items` entries.
 */
migrate((app) => {
  const col = app.findCollectionByNameOrId("productionDetails");
  if (!col) return;

  const parseArrStrict = (rec, field) => {
    const raw = String(rec.getString(field) || "").trim();
    if (!raw) return [];
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `Invalid JSON in productionDetails.${field} for record "${rec.id}" (${String(rec.getString("name") || "").trim()}): ${err && err.message ? err.message : err}`
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error(
        `Expected JSON array in productionDetails.${field} for record "${rec.id}" (${String(rec.getString("name") || "").trim()}).`
      );
    }
    return parsed;
  };

  // Validate and prepare all record updates BEFORE mutating/saving the schema
  // so unreadable legacy data aborts cleanly with zero data loss.
  const pendingUpdates = [];
  for (const rec of app.findAllRecords(col)) {
    const outputs = parseArrStrict(rec, "output_items").map((o) => ({
      ...o,
      output_type:
        o && (o.output_type === "منتج أساسي" || o.output_type === "منتج فرعي")
          ? o.output_type
          : "منتج أساسي",
    }));

    const fallbackTarget = outputs[0] || null;
    const packaging = parseArrStrict(rec, "packaging_items").map((p) => {
      if (!p || typeof p !== "object") return p;
      const existingItem = String(p.target_output_item || "").trim();
      const existingUnit = String(p.target_output_unit || "").trim();
      const nextItem = existingItem || (fallbackTarget ? String(fallbackTarget.item || "").trim() : "");
      let nextUnit = existingUnit;
      if (!nextUnit && nextItem) {
        const matchingUnits = [];
        for (const out of outputs) {
          const outItem = String((out && out.item) || "").trim();
          const outUnit = String((out && out.unit) || "").trim();
          if (outItem === nextItem && outUnit && matchingUnits.indexOf(outUnit) === -1) {
            matchingUnits.push(outUnit);
          }
        }
        if (matchingUnits.length === 1) {
          nextUnit = matchingUnits[0];
        } else if (!existingItem && fallbackTarget) {
          nextUnit = String(fallbackTarget.unit || "").trim();
        }
      }
      if (nextItem === existingItem && nextUnit === existingUnit) return p;
      return {
        ...p,
        target_output_item: nextItem,
        target_output_unit: nextUnit,
      };
    });

    pendingUpdates.push({
      id: rec.id,
      outputs: JSON.stringify(outputs),
      packaging: JSON.stringify(packaging),
    });
  }

  col.indexes = (col.indexes || []).filter(
    (idx) => String(idx).indexOf("idx_production_details_line") === -1
  );
  if (col.fields.getByName("production_line")) {
    col.fields.removeByName("production_line");
  }
  app.save(col);

  for (const upd of pendingUpdates) {
    app.db()
      .newQuery(
        "UPDATE productionDetails SET output_items = {:outputs}, packaging_items = {:packaging} WHERE id = {:id}"
      )
      .bind(upd)
      .execute();
  }
}, (app) => {
  const col = app.findCollectionByNameOrId("productionDetails");
  const linesCol = app.findCollectionByNameOrId("productionLines");
  if (!col || !linesCol) return;

  if (!col.fields.getByName("production_line")) {
    col.fields.add(
      new RelationField({
        name: "production_line",
        collectionId: linesCol.id,
        required: false,
        maxSelect: 1,
        minSelect: 0,
        cascadeDelete: false,
      })
    );
  }
  col.addIndex("idx_production_details_line", false, "production_line", "");
  app.save(col);
});
