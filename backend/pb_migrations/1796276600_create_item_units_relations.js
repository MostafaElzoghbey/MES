/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 015: Create `itemUnitsRelations` (علاقة الصنف بالوحدات) collection.
 * Links each item to its allowed measurement units, base-unit flag,
 * fractional conversion factor, and optional indicative prices
 * (purchase, retail, wholesale) alongside supplementary notes/status.
 *
 * Note: API rules are open for local Phase 1 development and will be locked
 * to authenticated roles (`@request.auth.id != ""`) when the users/auth module is added.
 */
migrate((app) => {
  const itemsCol = app.findCollectionByNameOrId("items");
  const unitsCol = app.findCollectionByNameOrId("units");

  const collection = new Collection({
    id: "pbc_mes_iur001",
    name: "itemUnitsRelations",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_iur_item_unit ON itemUnitsRelations (item, unit)",
      "CREATE INDEX idx_iur_item ON itemUnitsRelations (item)",
      "CREATE INDEX idx_iur_unit ON itemUnitsRelations (unit)",
      "CREATE INDEX idx_iur_is_base ON itemUnitsRelations (is_base)",
      "CREATE INDEX idx_iur_is_active ON itemUnitsRelations (is_active)",
    ],
    fields: [
      {
        name: "item",
        type: "relation",
        collectionId: itemsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: true,
      },
      {
        name: "unit",
        type: "relation",
        collectionId: unitsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "is_base",
        type: "bool",
        required: false,
      },
      {
        name: "conversion_factor",
        type: "number",
        required: true,
        min: 0.000001,
        onlyInt: false,
      },
      {
        name: "purchase_price",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "retail_price",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "wholesale_price",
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
  const collection = app.findCollectionByNameOrId("itemUnitsRelations");
  return app.delete(collection);
});
