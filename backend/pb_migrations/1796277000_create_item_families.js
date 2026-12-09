/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 018: Create `itemFamilies` (عائلات الأصناف) collection.
 * Groups related items under a shared product/item family (e.g. رومي، شيدر، ألبان)
 * independently from `itemsSets` (فئات الأصناف) for maximum flexibility.
 *
 * Note: API rules are open for local Phase 1 development and will be locked
 * to authenticated roles (`@request.auth.id != ""`) when the users/auth module is added.
 */
migrate((app) => {
  const collection = new Collection({
    id: "pbc_mes_itemfam1",
    name: "itemFamilies",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_item_families_name ON itemFamilies (name)",
      "CREATE INDEX idx_item_families_is_active ON itemFamilies (is_active)",
    ],
    fields: [
      {
        name: "name",
        type: "text",
        required: true,
        presentable: true,
        min: 1,
        max: 120,
      },
      {
        name: "notes",
        type: "text",
        required: false,
        min: 0,
        max: 500,
      },
      {
        name: "is_active",
        type: "bool",
        required: false,
      },
      {
        name: "created",
        type: "autodate",
        onCreate: true,
        onUpdate: false,
      },
      {
        name: "updated",
        type: "autodate",
        onCreate: true,
        onUpdate: true,
      },
    ],
  });

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("itemFamilies");
  return app.delete(collection);
});
