/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 020: Add optional `item_family` relation field to `items` (الأصناف)
 * and link seeded items to their corresponding `itemFamilies` records.
 */
migrate((app) => {
  const itemsCol = app.findCollectionByNameOrId("items");
  const familiesCol = app.findCollectionByNameOrId("itemFamilies");

  itemsCol.fields.add(
    new RelationField({
      name: "item_family",
      collectionId: familiesCol.id,
      required: false,
      maxSelect: 1,
      minSelect: 0,
      cascadeDelete: false,
    })
  );
  itemsCol.addIndex("idx_items_item_family", false, "item_family", "");
  app.save(itemsCol);

  const allFamilies = app.findAllRecords(familiesCol);
  const familyByName = new Map();
  for (const f of allFamilies) {
    familyByName.set(String(f.getString("name") || "").trim(), f.id);
  }

  const itemToFamily = {
    "لبن جاموسي خام": "ألبان خام",
    "لبن بقري خام": "ألبان خام",
    "ملح طعام ناعم": "خامات مساعدة",
    "منفحة سائلة": "خامات مساعدة",
    "جبن أبيض طازج 500 جم": "جبن أبيض",
    "جبن قريش 1 كجم": "جبن قريش",
    "جبن رومي قديم قرص": "رومي",
    "زبدة جاموسي طبيعي 1 كجم": "زبدة وسمن",
    "سمن جاموسي صفيحة 16 كجم": "زبدة وسمن",
    "خثرة جبن موتزاريلا": "موتزاريلا",
    "علبة بلاستيك 500 جم بغطاء": "تعبئة وتغليف",
    "أكياس تغليف فاكيوم 1 كجم": "تعبئة وتغليف",
  };

  const updatedItemsCol = app.findCollectionByNameOrId("items");
  const allItems = app.findAllRecords(updatedItemsCol);
  for (const rec of allItems) {
    const itemName = String(rec.getString("name") || "").trim();
    const familyName = itemToFamily[itemName];
    const familyId = familyName ? familyByName.get(familyName) : "";
    if (familyId) {
      rec.set("item_family", familyId);
      app.save(rec);
    }
  }
}, (app) => {
  const itemsCol = app.findCollectionByNameOrId("items");
  itemsCol.removeIndex("idx_items_item_family");
  itemsCol.fields.removeByName("item_family");
  return app.save(itemsCol);
});
