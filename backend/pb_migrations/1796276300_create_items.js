/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 012: Create `items` (الأصناف) collection.
 * Core item master table linked to `itemsSets` (فئات الأصناف) with item type
 * and net weight as primary attributes alongside supplementary status/notes.
 *
 * Note: API rules are open for local Phase 1 development and will be locked
 * to authenticated roles (`@request.auth.id != ""`) when the users/auth module is added.
 */
migrate((app) => {
  const itemsSetsCol = app.findCollectionByNameOrId("itemsSets");

  const collection = new Collection({
    id: "pbc_mes_items002",
    name: "items",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_items_name ON items (name)",
      "CREATE INDEX idx_items_item_set ON items (item_set)",
      "CREATE INDEX idx_items_item_type ON items (item_type)",
      "CREATE INDEX idx_items_is_active ON items (is_active)",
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
        name: "item_set",
        type: "relation",
        collectionId: itemsSetsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "item_type",
        type: "select",
        required: true,
        maxSelect: 1,
        values: [
          "مادة خام",
          "منتج تام",
          "منتج نصف مصنع",
          "مادة تعبئة وتغليف",
          "مستلزمات تشغيل وصيانة",
          "منتج تجاري",
        ],
      },
      {
        name: "net_weight",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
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
  const collection = app.findCollectionByNameOrId("items");
  return app.delete(collection);
});
