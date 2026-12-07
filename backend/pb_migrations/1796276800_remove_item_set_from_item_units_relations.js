/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 017: Remove redundant `item_set` field and index from `itemUnitsRelations`
 * if they exist in an already-migrated database.
 */
migrate((app) => {
  const collection = app.findCollectionByNameOrId("itemUnitsRelations");
  if (!collection) return;

  let changed = false;
  if (collection.fields.getByName("item_set")) {
    collection.fields.removeByName("item_set");
    changed = true;
  }

  const filteredIndexes = (collection.indexes || []).filter(
    (idx) => !String(idx).includes("idx_iur_item_set")
  );
  if (filteredIndexes.length !== (collection.indexes || []).length) {
    collection.indexes = filteredIndexes;
    changed = true;
  }

  if (changed) {
    return app.save(collection);
  }
}, () => {
  // No-op down migration
});
