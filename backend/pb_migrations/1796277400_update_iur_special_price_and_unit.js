/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 022: Update `itemUnitsRelations` (علاقة الصنف بالوحدات):
 * - Make `unit` optional (`required: false`, `minSelect: 0`) so newly created items
 *   can automatically generate an unassigned base-unit relation (`is_base: true`, `conversion_factor: 1`).
 * - Add optional `special_price` (سعر خاص) numeric field.
 */
migrate((app) => {
  const col = app.findCollectionByNameOrId("itemUnitsRelations");
  if (!col) return;

  const unitField = col.fields.getByName("unit");
  if (unitField) {
    unitField.required = false;
    unitField.minSelect = 0;
  }

  if (!col.fields.getByName("special_price")) {
    col.fields.add(
      new NumberField({
        name: "special_price",
        required: false,
        min: 0,
        onlyInt: false,
      })
    );
  }

  return app.save(col);
}, (app) => {
  const col = app.findCollectionByNameOrId("itemUnitsRelations");
  if (!col) return;

  const unitField = col.fields.getByName("unit");
  if (unitField) {
    unitField.required = true;
    unitField.minSelect = 1;
  }

  col.fields.removeByName("special_price");
  return app.save(col);
});
