/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 016: Seed practical Arabic item-unit relations (علاقة الصنف بالوحدات).
 */
migrate((app) => {
  const relCol = app.findCollectionByNameOrId("itemUnitsRelations");
  const itemsCol = app.findCollectionByNameOrId("items");
  const unitsCol = app.findCollectionByNameOrId("units");

  const allItems = app.findAllRecords(itemsCol);
  const allUnits = app.findAllRecords(unitsCol);

  const itemByName = new Map();
  for (const it of allItems) {
    itemByName.set(String(it.getString("name") || "").trim(), it);
  }

  const unitByName = new Map();
  for (const u of allUnits) {
    unitByName.set(String(u.getString("name") || "").trim(), u.id);
  }

  const seeds = [
    {
      itemName: "لبن جاموسي خام",
      unitName: "جركن",
      is_base: true,
      conversion_factor: 1,
      purchase_price: 280,
      retail_price: 350,
      wholesale_price: 320,
      notes: "الوحدة الأساسية لاستلام وتخزين اللبن الجاموسي (جركن 10 كجم).",
      is_active: true,
    },
    {
      itemName: "لبن جاموسي خام",
      unitName: "قسط لبن",
      is_base: false,
      conversion_factor: 4,
      purchase_price: 1100,
      retail_price: null,
      wholesale_price: 1250,
      notes: "توريد الألبان من المزارع بقسط اللبن (4 جركن).",
      is_active: true,
    },
    {
      itemName: "لبن بقري خام",
      unitName: "جركن",
      is_base: true,
      conversion_factor: 1,
      purchase_price: 200,
      retail_price: 260,
      wholesale_price: 230,
      notes: "الوحدة الأساسية للبن البقري.",
      is_active: true,
    },
    {
      itemName: "ملح طعام ناعم",
      unitName: "شيكارة25ك",
      is_base: true,
      conversion_factor: 1,
      purchase_price: 200,
      retail_price: null,
      wholesale_price: null,
      notes: "خامة تصنيع — سعر شراء استرشادي فقط.",
      is_active: true,
    },
    {
      itemName: "منفحة سائلة",
      unitName: "لتر",
      is_base: true,
      conversion_factor: 1,
      purchase_price: 450,
      retail_price: null,
      wholesale_price: null,
      notes: "الوحدة الأساسية للمنفحة السائلة.",
      is_active: true,
    },
    {
      itemName: "منفحة سائلة",
      unitName: "جم",
      is_base: false,
      conversion_factor: 0.001,
      purchase_price: 0.45,
      retail_price: null,
      wholesale_price: null,
      notes: "معامل تحويل كسري لوصفات التصنيع الدقيقة.",
      is_active: true,
    },
    {
      itemName: "جبن أبيض طازج 500 جم",
      unitName: "قطعة",
      is_base: true,
      conversion_factor: 1,
      purchase_price: null,
      retail_price: 65,
      wholesale_price: 58,
      notes: "عبوة 500 جم جاهزة للبيع قطاعي وجملة.",
      is_active: true,
    },
    {
      itemName: "جبن أبيض طازج 500 جم",
      unitName: "كرتونة",
      is_base: false,
      conversion_factor: 24,
      purchase_price: null,
      retail_price: 1500,
      wholesale_price: 1360,
      notes: "كرتونة تحتوي على 24 عبوة.",
      is_active: true,
    },
    {
      itemName: "جبن رومي قديم قرص",
      unitName: "قرص",
      is_base: true,
      conversion_factor: 1,
      purchase_price: null,
      retail_price: 1850,
      wholesale_price: 1700,
      notes: "الوحدة الأساسية لقرص الجبن الرومي.",
      is_active: true,
    },
    {
      itemName: "سمن جاموسي صفيحة 16 كجم",
      unitName: "صفيحة",
      is_base: true,
      conversion_factor: 1,
      purchase_price: null,
      retail_price: 4200,
      wholesale_price: 3950,
      notes: "الوحدة الأساسية لصفيحة السمن 16 كجم.",
      is_active: true,
    },
  ];

  for (const data of seeds) {
    const itemRec = itemByName.get(data.itemName);
    const unitId = unitByName.get(data.unitName);
    if (!itemRec || !unitId) continue;

    const record = new Record(relCol);
    record.set("item", itemRec.id);
    record.set("unit", unitId);
    record.set("is_base", Boolean(data.is_base));
    record.set("conversion_factor", data.conversion_factor);
    if (data.purchase_price !== null && data.purchase_price !== undefined) {
      record.set("purchase_price", data.purchase_price);
    }
    if (data.retail_price !== null && data.retail_price !== undefined) {
      record.set("retail_price", data.retail_price);
    }
    if (data.wholesale_price !== null && data.wholesale_price !== undefined) {
      record.set("wholesale_price", data.wholesale_price);
    }
    record.set("notes", data.notes || "");
    record.set("is_active", data.is_active !== false);
    app.save(record);
  }
}, (app) => {
  const col = app.findCollectionByNameOrId("itemUnitsRelations");
  const existing = app.findAllRecords(col);
  for (const rec of existing) {
    app.delete(rec);
  }
});
