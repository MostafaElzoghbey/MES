/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 018: Enable `cascadeDelete: true` on `itemUnitsRelations.item`
 * so deleting an item automatically removes its unit relations.
 */
migrate((app) => {
  const collection = app.findCollectionByNameOrId("itemUnitsRelations");
  if (!collection) return;

  const itemField = collection.fields.getByName("item");
  if (itemField && !itemField.cascadeDelete) {
    itemField.cascadeDelete = true;
    return app.save(collection);
  }
}, (app) => {
  const collection = app.findCollectionByNameOrId("itemUnitsRelations");
  if (!collection) return;

  const itemField = collection.fields.getByName("item");
  if (itemField && itemField.cascadeDelete) {
    itemField.cascadeDelete = false;
    return app.save(collection);
  }
});
