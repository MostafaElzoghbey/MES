/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create `uomGroups` (قوالب/مجموعات وحدات القياس) collection.
 * Templates speed up creating new items with a predefined base unit and
 * 0..N sub-units/conversion factors. Applying a template copies its values
 * into `itemUnitsRelations` so later template edits never alter historical
 * conversions of existing items.
 */
migrate((app) => {
  const existing = (() => {
    try {
      return app.findCollectionByNameOrId("uomGroups");
    } catch (_) {
      return null;
    }
  })();
  if (existing) return;

  const unitsCol = app.findCollectionByNameOrId("units");

  const collection = new Collection({
    id: "pbc_mes_uomg01",
    name: "uomGroups",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_uom_groups_name ON uomGroups (name)",
      "CREATE INDEX idx_uom_groups_base_unit ON uomGroups (base_unit)",
      "CREATE INDEX idx_uom_groups_is_active ON uomGroups (is_active)",
    ],
    fields: [
      {
        name: "name",
        type: "text",
        required: true,
        presentable: true,
        min: 1,
        max: 100,
      },
      {
        name: "base_unit",
        type: "relation",
        collectionId: unitsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "sub_units",
        type: "json",
        required: false,
        maxSize: 500000,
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
  try {
    const collection = app.findCollectionByNameOrId("uomGroups");
    if (collection) return app.delete(collection);
  } catch (_) {
    // already absent
  }
});
