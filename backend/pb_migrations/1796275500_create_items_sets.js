/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 004: Create `itemsSets` (فئات الأصناف) collection.
 * Foundation for consistent item categorization across purchasing, BOM costing,
 * production, sales, and inventory reporting.
 *
 * Note: API rules are open for local Phase 1 development and will be locked
 * to authenticated roles (`@request.auth.id != ""`) when the users/auth module is added.
 */
migrate((app) => {
  const collection = new Collection({
    id: "pbc_mes_items001",
    name: "itemsSets",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_items_sets_name ON itemsSets (name)",
      "CREATE UNIQUE INDEX idx_items_sets_code ON itemsSets (code)",
      "CREATE INDEX idx_items_sets_is_active ON itemsSets (is_active)",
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
        name: "code",
        type: "text",
        required: true,
        min: 1,
        max: 40,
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
  const collection = app.findCollectionByNameOrId("itemsSets");
  return app.delete(collection);
});
