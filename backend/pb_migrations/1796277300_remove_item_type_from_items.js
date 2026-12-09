/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 021: Remove `item_type` from `items` (replaced by `item_family`).
 */
migrate((app) => {
  const items = app.findCollectionByNameOrId("items");
  items.removeIndex("idx_items_item_type");
  items.fields.removeByName("item_type");
  return app.save(items);
}, (app) => {
  const items = app.findCollectionByNameOrId("items");
  items.fields.add(
    new TextField({
      name: "item_type",
      required: false,
      min: 0,
      max: 120,
    })
  );
  items.addIndex("idx_items_item_type", false, "item_type", "");
  return app.save(items);
});
