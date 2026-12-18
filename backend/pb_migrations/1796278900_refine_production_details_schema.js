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

  col.indexes = (col.indexes || []).filter(
    (idx) => String(idx).indexOf("idx_production_details_line") === -1
  );
  if (col.fields.getByName("production_line")) {
    col.fields.removeByName("production_line");
  }
  app.save(col);

  const parseArr = (rec, field) => {
    try {
      const raw = String(rec.getString(field) || "").trim();
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  };

  for (const rec of app.findAllRecords(col)) {
    const outputs = parseArr(rec, "output_items").map((o) => ({
      ...o,
      output_type:
        o && (o.output_type === "منتج أساسي" || o.output_type === "منتج فرعي")
          ? o.output_type
          : "منتج أساسي",
    }));

    const fallbackTarget = outputs[0] || null;
    const packaging = parseArr(rec, "packaging_items").map((p) => {
      if (!p || typeof p !== "object") return p;
      const hasTarget = String(p.target_output_item || "").trim();
      if (hasTarget) return p;
      return {
        ...p,
        target_output_item: fallbackTarget ? String(fallbackTarget.item || "").trim() : "",
        target_output_unit: fallbackTarget ? String(fallbackTarget.unit || "").trim() : "",
      };
    });

    app.db()
      .newQuery(
        "UPDATE productionDetails SET output_items = {:outputs}, packaging_items = {:packaging} WHERE id = {:id}"
      )
      .bind({
        outputs: JSON.stringify(outputs),
        packaging: JSON.stringify(packaging),
        id: rec.id,
      })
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
