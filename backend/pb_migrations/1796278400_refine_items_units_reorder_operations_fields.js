/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Refine optional/master-data fields.
 *
 * 1. `items.item_set` becomes optional (category is no longer mandatory).
 * 2. Drop `is_active` from `itemUnitsRelations` (unit relations are always usable).
 * 3. Drop `is_active` from `reorderLevels` (alerts are always evaluated).
 * 4. Drop `sort_order` from `operationTypes` (unused display-only ordering).
 *
 * The original create/seed migrations are left untouched so existing local
 * databases also receive this change through this migration.
 */
migrate((app) => {
  const items = app.findCollectionByNameOrId("items");
  const itemSetField = items.fields.getByName("item_set");
  if (itemSetField) {
    itemSetField.required = false;
    itemSetField.minSelect = 0;
  }
  app.save(items);

  const itemUnitsRelations = app.findCollectionByNameOrId("itemUnitsRelations");
  itemUnitsRelations.removeIndex("idx_iur_is_active");
  itemUnitsRelations.fields.removeByName("is_active");
  app.save(itemUnitsRelations);

  const reorderLevels = app.findCollectionByNameOrId("reorderLevels");
  reorderLevels.removeIndex("idx_reorder_is_active");
  reorderLevels.fields.removeByName("is_active");
  app.save(reorderLevels);

  const operationTypes = app.findCollectionByNameOrId("operationTypes");
  operationTypes.removeIndex("idx_operation_types_sort_order");
  operationTypes.fields.removeByName("sort_order");
  return app.save(operationTypes);
}, (app) => {
  const items = app.findCollectionByNameOrId("items");
  const itemSetField = items.fields.getByName("item_set");
  if (itemSetField) {
    itemSetField.required = true;
    itemSetField.minSelect = 1;
  }
  app.save(items);

  const itemUnitsRelations = app.findCollectionByNameOrId("itemUnitsRelations");
  itemUnitsRelations.fields.add(new BoolField({ name: "is_active", required: false }));
  itemUnitsRelations.addIndex("idx_iur_is_active", false, "is_active", "");
  app.save(itemUnitsRelations);

  const reorderLevels = app.findCollectionByNameOrId("reorderLevels");
  reorderLevels.fields.add(new BoolField({ name: "is_active", required: false }));
  reorderLevels.addIndex("idx_reorder_is_active", false, "is_active", "");
  app.save(reorderLevels);

  const operationTypes = app.findCollectionByNameOrId("operationTypes");
  operationTypes.fields.add(
    new NumberField({ name: "sort_order", required: false, min: 0, onlyInt: true })
  );
  operationTypes.addIndex("idx_operation_types_sort_order", false, "sort_order", "");
  return app.save(operationTypes);
});
