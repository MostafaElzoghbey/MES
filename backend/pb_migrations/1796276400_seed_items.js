/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 013: Seed practical Arabic dairy/manufacturing items (الأصناف).
 */
migrate((app) => {
  const itemsCol = app.findCollectionByNameOrId("items");
  const itemsSetsCol = app.findCollectionByNameOrId("itemsSets");
  const allSets = app.findAllRecords(itemsSetsCol);

  const setByName = new Map();
  for (const s of allSets) {
    setByName.set(String(s.getString("name") || "").trim(), s.id);
  }

  const fallbackSetId = allSets.length > 0 ? allSets[0].id : "";

  const seeds = [
    {
      name: "لبن جاموسي خام",
      itemSetName: "مواد خام",
      item_type: "مادة خام",
      net_weight: 1,
      notes: "حليب جاموسي طازج وارد من المزارع للتصنيع اليومي.",
      is_active: true,
    },
    {
      name: "لبن بقري خام",
      itemSetName: "مواد خام",
      item_type: "مادة خام",
      net_weight: 1,
      notes: "حليب بقري طازج يستخدم في خطوط الجبن والزبادي.",
      is_active: true,
    },
    {
      name: "ملح طعام ناعم",
      itemSetName: "مواد خام",
      item_type: "مادة خام",
      net_weight: 25,
      notes: "شيكارة ملح نقي مخصصة لتمليح الأجبان.",
      is_active: true,
    },
    {
      name: "منفحة سائلة",
      itemSetName: "كيماويات",
      item_type: "مادة خام",
      net_weight: 1,
      notes: "عبوة منفحة قياسية لتجبين الألبان.",
      is_active: true,
    },
    {
      name: "جبن أبيض طازج 500 جم",
      itemSetName: "منتج تام",
      item_type: "منتج تام",
      net_weight: 0.5,
      notes: "عبوة جبن أبيض طازج جاهزة للبيع.",
      is_active: true,
    },
    {
      name: "جبن قريش 1 كجم",
      itemSetName: "منتج تام",
      item_type: "منتج تام",
      net_weight: 1,
      notes: "طبق جبن قريش طازج وزن 1 كيلوجرام.",
      is_active: true,
    },
    {
      name: "جبن رومي قديم قرص",
      itemSetName: "منتج تام",
      item_type: "منتج تام",
      net_weight: 12,
      notes: "قرص جبن رومي معتق بوزن قياسي تقريبي.",
      is_active: true,
    },
    {
      name: "زبدة جاموسي طبيعي 1 كجم",
      itemSetName: "منتج تام",
      item_type: "منتج تام",
      net_weight: 1,
      notes: "قالب زبدة جاموسي طبيعي 100%.",
      is_active: true,
    },
    {
      name: "سمن جاموسي صفيحة 16 كجم",
      itemSetName: "منتج تام",
      item_type: "منتج تام",
      net_weight: 16,
      notes: "صفيحة سمن بلدي جاموسي للتوزيع التجاري.",
      is_active: true,
    },
    {
      name: "خثرة جبن موتزاريلا",
      itemSetName: "منتج شبة تام",
      item_type: "منتج نصف مصنع",
      net_weight: 10,
      notes: "خثرة موتزاريلا مجهزة لمرحلة العجن والتعبئة.",
      is_active: true,
    },
    {
      name: "علبة بلاستيك 500 جم بغطاء",
      itemSetName: "تعبئة وتغليف",
      item_type: "مادة تعبئة وتغليف",
      net_weight: 0.035,
      notes: "عبوة غذائية محكمة الغلق لمنتجات الجبن والزبادي.",
      is_active: true,
    },
    {
      name: "أكياس تغليف فاكيوم 1 كجم",
      itemSetName: "م طباعة وتغليف",
      item_type: "مادة تعبئة وتغليف",
      net_weight: 0.012,
      notes: "أكياس تفريغ هواء مطبوعة ببيانات المصنع.",
      is_active: true,
    },
  ];

  for (const data of seeds) {
    const itemSetId = setByName.get(data.itemSetName) || fallbackSetId;
    if (!itemSetId) continue;

    const record = new Record(itemsCol);
    record.set("name", data.name);
    record.set("item_set", itemSetId);
    record.set("item_type", data.item_type);
    record.set("net_weight", data.net_weight);
    record.set("notes", data.notes || "");
    record.set("is_active", data.is_active !== false);
    app.save(record);
  }
}, (app) => {
  const col = app.findCollectionByNameOrId("items");
  const existing = app.findAllRecords(col);
  for (const rec of existing) {
    app.delete(rec);
  }
});
