/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 006: Remove `symbol` from `units` and `code` from `itemsSets`.
 *
 * The original create/seed migrations are left untouched so that existing
 * local databases (which have already applied them) also receive this change.
 * `FieldsList.removeByName` is a no-op when the field is absent, so this
 * migration is safe on both fresh and already-migrated databases.
 */
migrate((app) => {
  const units = app.findCollectionByNameOrId("units");
  units.removeIndex("idx_units_symbol");
  units.fields.removeByName("symbol");
  app.save(units);

  const itemSets = app.findCollectionByNameOrId("itemsSets");
  itemSets.removeIndex("idx_items_sets_code");
  itemSets.fields.removeByName("code");
  return app.save(itemSets);
}, (app) => {
  const units = app.findCollectionByNameOrId("units");
  units.fields.add(
    new TextField({
      name: "symbol",
      required: true,
      min: 1,
      max: 20,
    })
  );
  units.addIndex("idx_units_symbol", true, "symbol", "");
  app.save(units);

  const itemSets = app.findCollectionByNameOrId("itemsSets");
  itemSets.fields.add(
    new TextField({
      name: "code",
      required: true,
      min: 1,
      max: 40,
    })
  );
  itemSets.addIndex("idx_items_sets_code", true, "code", "");
  return app.save(itemSets);
});
