/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Add the stable `is_stock_holding` classification flag to
 * `accountsSets` so stock-related rules key on this flag instead of the
 * editable display name (renaming a set must not silently enable/disable
 * stock admission control). Existing sets named مخزن / منفذ بيع / سيارة
 * are backfilled as stock-holding.
 */

migrate((app) => {
  const col = app.findCollectionByNameOrId("accountsSets");
  if (!col) return;

  if (!col.fields.getByName("is_stock_holding")) {
    col.fields.add(new BoolField({ name: "is_stock_holding", required: false }));
    app.save(col);
  }

  const stockHoldingNames = new Set(["مخزن", "منفذ بيع", "سيارة"]);
  for (const rec of app.findAllRecords(col)) {
    const name = String(rec.getString("name") || "").trim();
    if (stockHoldingNames.has(name) && !rec.getBool("is_stock_holding")) {
      rec.set("is_stock_holding", true);
      app.save(rec);
    }
  }
}, (app) => {
  const col = app.findCollectionByNameOrId("accountsSets");
  if (!col) return;

  if (col.fields.getByName("is_stock_holding")) {
    col.fields.removeByName("is_stock_holding");
    app.save(col);
  }
});
