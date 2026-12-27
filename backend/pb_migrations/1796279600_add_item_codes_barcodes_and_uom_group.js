/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Add optional fields for Unified Item Card & Barcode/SKU support:
 * - `items`: optional `uom_group` (relation -> uomGroups), `item_code` (SKU), `barcode`
 * - `itemUnitsRelations`: optional `barcode` (per-unit/packaging barcode)
 *
 * All fields are optional and indexed with partial UNIQUE indexes so empty
 * codes/barcodes never collide and existing records remain 100% compatible.
 */
migrate((app) => {
  const items = app.findCollectionByNameOrId("items");
  const uomGroups = app.findCollectionByNameOrId("uomGroups");

  if (!items.fields.getByName("uom_group")) {
    items.fields.add(
      new RelationField({
        name: "uom_group",
        collectionId: uomGroups.id,
        required: false,
        maxSelect: 1,
        minSelect: 0,
        cascadeDelete: false,
      })
    );
  }
  if (!items.fields.getByName("item_code")) {
    items.fields.add(
      new TextField({
        name: "item_code",
        required: false,
        min: 0,
        max: 60,
      })
    );
  }
  if (!items.fields.getByName("barcode")) {
    items.fields.add(
      new TextField({
        name: "barcode",
        required: false,
        min: 0,
        max: 80,
      })
    );
  }

  const itemIndexes = items.indexes || [];
  if (!itemIndexes.some((idx) => String(idx).indexOf("idx_items_uom_group") !== -1)) {
    itemIndexes.push("CREATE INDEX idx_items_uom_group ON items (uom_group)");
  }
  if (!itemIndexes.some((idx) => String(idx).indexOf("idx_items_code_unique") !== -1)) {
    itemIndexes.push("CREATE UNIQUE INDEX idx_items_code_unique ON items (item_code) WHERE item_code != ''");
  }
  if (!itemIndexes.some((idx) => String(idx).indexOf("idx_items_barcode_unique") !== -1)) {
    itemIndexes.push("CREATE UNIQUE INDEX idx_items_barcode_unique ON items (barcode) WHERE barcode != ''");
  }
  items.indexes = itemIndexes;
  app.save(items);

  const iur = app.findCollectionByNameOrId("itemUnitsRelations");
  if (!iur.fields.getByName("barcode")) {
    iur.fields.add(
      new TextField({
        name: "barcode",
        required: false,
        min: 0,
        max: 80,
      })
    );
  }
  const iurIndexes = iur.indexes || [];
  if (!iurIndexes.some((idx) => String(idx).indexOf("idx_iur_barcode_unique") !== -1)) {
    iurIndexes.push("CREATE UNIQUE INDEX idx_iur_barcode_unique ON itemUnitsRelations (barcode) WHERE barcode != ''");
  }
  iur.indexes = iurIndexes;
  return app.save(iur);
}, (app) => {
  try {
    const iur = app.findCollectionByNameOrId("itemUnitsRelations");
    iur.indexes = (iur.indexes || []).filter(
      (idx) => String(idx).indexOf("idx_iur_barcode_unique") === -1
    );
    iur.fields.removeByName("barcode");
    app.save(iur);
  } catch (_) {
    // ignore rollback absence
  }

  try {
    const items = app.findCollectionByNameOrId("items");
    items.indexes = (items.indexes || []).filter(
      (idx) =>
        String(idx).indexOf("idx_items_uom_group") === -1
        && String(idx).indexOf("idx_items_code_unique") === -1
        && String(idx).indexOf("idx_items_barcode_unique") === -1
    );
    items.fields.removeByName("uom_group");
    items.fields.removeByName("item_code");
    items.fields.removeByName("barcode");
    app.save(items);
  } catch (_) {
    // ignore rollback absence
  }
});
