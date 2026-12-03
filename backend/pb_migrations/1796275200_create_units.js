/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 001: Create `units` (وحدات القياس) collection.
 * Foundation for consistent unit conversions across purchasing, BOM costing,
 * production, sales, and inventory variance/shrinkage checks.
 *
 * Note: API rules are open for local Phase 1 development and will be locked
 * to authenticated roles (`@request.auth.id != ""`) when the users/auth module is added.
 */
migrate((app) => {
  const collection = new Collection({
    id: "pbc_mes_units001",
    name: "units",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_units_name ON units (name)",
      "CREATE UNIQUE INDEX idx_units_symbol ON units (symbol)",
      "CREATE INDEX idx_units_category_active ON units (category, is_active)",
    ],
    fields: [
      {
        name: "name",
        type: "text",
        required: true,
        presentable: true,
        min: 1,
        max: 80,
      },
      {
        name: "symbol",
        type: "text",
        required: true,
        min: 1,
        max: 20,
      },
      {
        name: "category",
        type: "select",
        required: true,
        maxSelect: 1,
        values: ["weight", "volume", "length", "area", "count", "time"],
      },
      {
        name: "conversion_factor",
        type: "number",
        required: true,
        min: 0.000001,
        max: 1000000000,
        onlyInt: false,
      },
      {
        name: "allow_decimal",
        type: "bool",
        required: false,
      },
      {
        name: "decimal_places",
        type: "number",
        required: false,
        min: 0,
        max: 6,
        onlyInt: true,
      },
      {
        name: "is_active",
        type: "bool",
        required: false,
      },
      {
        name: "notes",
        type: "text",
        required: false,
        min: 0,
        max: 500,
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

  app.save(collection);

  // Add self-relation after collection exists in DB
  collection.fields.add(new RelationField({
    name: "base_unit",
    required: false,
    collectionId: collection.id,
    cascadeDelete: false,
    minSelect: 0,
    maxSelect: 1,
  }));

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("units");
  return app.delete(collection);
});
