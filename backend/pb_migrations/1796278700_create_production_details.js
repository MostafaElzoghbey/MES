/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create `productionDetails` (تفاصيل الإنتاج والتعبئة / وصفات التصنيع) collection.
 *
 * Each record represents a manufacturing recipe / production profile:
 * - Basic fields:
 *   - `name`: Production / product recipe name (e.g., جبن قريش)
 *   - `input_items`: One or more raw/input item lines `{ item, unit, default_quantity, from_account, to_account }`
 *   - `output_items`: One or more produced/output item lines `{ item, unit, default_quantity, from_account, to_account }`
 *   - `packaging_items`: Zero or more packaging item lines `{ item, unit, default_quantity, from_account, to_account }`
 * - Supplementary fields:
 *   - `production_line`: Optional relation to `productionLines`
 *   - `tone`: Visual badge tone matching `operationTypes`
 *   - `notes`: Optional operational notes
 *   - `is_active`: Active status flag
 */
migrate((app) => {
  const productionLinesCol = app.findCollectionByNameOrId("productionLines");

  const collection = new Collection({
    id: "pbc_mes_prddt1",
    name: "productionDetails",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_production_details_name ON productionDetails (name)",
      "CREATE INDEX idx_production_details_is_active ON productionDetails (is_active)",
      "CREATE INDEX idx_production_details_line ON productionDetails (production_line)",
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
        name: "input_items",
        type: "json",
        required: true,
        maxSize: 2000000,
      },
      {
        name: "output_items",
        type: "json",
        required: true,
        maxSize: 2000000,
      },
      {
        name: "packaging_items",
        type: "json",
        required: false,
        maxSize: 2000000,
      },
      {
        name: "production_line",
        type: "relation",
        collectionId: productionLinesCol.id,
        required: false,
        maxSelect: 1,
        minSelect: 0,
        cascadeDelete: false,
      },
      {
        name: "tone",
        type: "select",
        required: false,
        maxSelect: 1,
        values: [
          "purchase",
          "sale",
          "production",
          "issue",
          "transfer",
          "return-purchase",
          "return-sale",
          "adjustment",
          "scrap",
          "opening",
        ],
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
  const collection = app.findCollectionByNameOrId("productionDetails");
  if (collection) {
    return app.delete(collection);
  }
});
