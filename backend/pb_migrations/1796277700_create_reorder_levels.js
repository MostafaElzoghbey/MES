/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create `reorderLevels` (حدود الطلب للمخازن) collection.
 * Links a warehouse account (`accounts`), warehouse replenishment mode (`warehouse_type`),
 * an item (`items`), a measurement unit (`units`), and the reorder threshold (`reorder_point`)
 * as primary fields, along with supplementary safety stock, current stock, max stock,
 * optional source warehouse, notes, and active status for yellow/red alert indicators.
 *
 * Note: API rules are open for local development and will be locked
 * to authenticated roles (`@request.auth.id != ""`) when the users/auth module is added.
 */
migrate((app) => {
  const accountsCol = app.findCollectionByNameOrId("accounts");
  const itemsCol = app.findCollectionByNameOrId("items");
  const unitsCol = app.findCollectionByNameOrId("units");

  const collection = new Collection({
    id: "pbc_mes_reord01",
    name: "reorderLevels",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_reorder_warehouse_item ON reorderLevels (warehouse, item)",
      "CREATE INDEX idx_reorder_warehouse ON reorderLevels (warehouse)",
      "CREATE INDEX idx_reorder_item ON reorderLevels (item)",
      "CREATE INDEX idx_reorder_warehouse_type ON reorderLevels (warehouse_type)",
      "CREATE INDEX idx_reorder_is_active ON reorderLevels (is_active)",
    ],
    fields: [
      {
        name: "warehouse",
        type: "relation",
        collectionId: accountsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "warehouse_type",
        type: "select",
        required: true,
        maxSelect: 1,
        values: ["طلب شراء", "سحب من مخزن آخر"],
      },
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
        name: "reorder_point",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "safety_stock",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "current_stock",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "max_stock",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "source_warehouse",
        type: "relation",
        collectionId: accountsCol.id,
        required: false,
        maxSelect: 1,
        minSelect: 0,
        cascadeDelete: false,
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
  const collection = app.findCollectionByNameOrId("reorderLevels");
  return app.delete(collection);
});
