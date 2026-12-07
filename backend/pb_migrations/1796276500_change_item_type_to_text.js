/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 014: Convert `items.item_type` from `select` to `text`
 * while preserving existing `item_type` values on all records.
 */
migrate((app) => {
  const collection = app.findCollectionByNameOrId("items");
  const existing = app.findAllRecords(collection);
  const savedTypes = new Map();
  for (const rec of existing) {
    savedTypes.set(rec.id, rec.getString("item_type"));
  }

  collection.fields.removeByName("item_type");
  collection.fields.add(
    new TextField({
      name: "item_type",
      required: true,
      min: 1,
      max: 120,
    })
  );
  app.save(collection);

  const updatedCol = app.findCollectionByNameOrId("items");
  for (const [id, itemType] of savedTypes.entries()) {
    if (!itemType) continue;
    const rec = app.findRecordById(updatedCol, id);
    rec.set("item_type", itemType);
    app.save(rec);
  }
}, (app) => {
  const collection = app.findCollectionByNameOrId("items");
  const existing = app.findAllRecords(collection);
  const savedTypes = new Map();
  for (const rec of existing) {
    savedTypes.set(rec.id, rec.getString("item_type"));
  }

  collection.fields.removeByName("item_type");
  collection.fields.add(
    new SelectField({
      name: "item_type",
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
    })
  );
  app.save(collection);

  const updatedCol = app.findCollectionByNameOrId("items");
  for (const [id, itemType] of savedTypes.entries()) {
    if (!itemType) continue;
    const rec = app.findRecordById(updatedCol, id);
    rec.set("item_type", itemType);
    app.save(rec);
  }
});
