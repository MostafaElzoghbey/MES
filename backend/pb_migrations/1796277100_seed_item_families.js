/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 019: Seed practical Arabic dairy/manufacturing item families (عائلات الأصناف).
 */
migrate((app) => {
  const col = app.findCollectionByNameOrId("itemFamilies");

  const seeds = [
    {
      name: "رومي",
      notes: "عائلة أجبان الرومي بجميع درجات النضج والأوزان (جديد، وسط، قديم).",
      is_active: true,
    },
    {
      name: "جبن أبيض",
      notes: "عائلة الأجبان البيضاء الطازجة والمعبأة.",
      is_active: true,
    },
    {
      name: "جبن قريش",
      notes: "عائلة الجبن القريش الطازج بمختلف العبوات.",
      is_active: true,
    },
    {
      name: "موتزاريلا",
      notes: "عائلة جبن الموتزاريلا والخثرة نصف المصنعة.",
      is_active: true,
    },
    {
      name: "ألبان خام",
      notes: "عائلة الألبان الطازجة الخام (جاموسي، بقري).",
      is_active: true,
    },
    {
      name: "زبدة وسمن",
      notes: "عائلة الزبدة الطبيعية والسمن البلدي.",
      is_active: true,
    },
    {
      name: "تعبئة وتغليف",
      notes: "عائلة عبوات وأكياس ومستلزمات التعبئة والتغليف.",
      is_active: true,
    },
    {
      name: "خامات مساعدة",
      notes: "عائلة الخامات المساعدة في التصنيع مثل الملح والمنفحة.",
      is_active: true,
    },
  ];

  for (const data of seeds) {
    const record = new Record(col);
    record.set("name", data.name);
    record.set("notes", data.notes || "");
    record.set("is_active", data.is_active !== false);
    app.save(record);
  }
}, (app) => {
  const names = [
    "رومي",
    "جبن أبيض",
    "جبن قريش",
    "موتزاريلا",
    "ألبان خام",
    "زبدة وسمن",
    "تعبئة وتغليف",
    "خامات مساعدة",
  ];
  for (const name of names) {
    try {
      const rec = app.findFirstRecordByData("itemFamilies", "name", name);
      app.delete(rec);
    } catch (_) {
      // Ignore missing seed record on rollback
    }
  }
});
