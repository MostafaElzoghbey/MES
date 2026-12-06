/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 011: Replace seed data for `productionLines`, `itemsSets`,
 * `accountsSets`, and `units` with the production dairy/manufacturing master lists.
 */
migrate((app) => {
  const replaceSeeds = (collectionName, names) => {
    const col = app.findCollectionByNameOrId(collectionName);
    const existing = app.findAllRecords(col);
    for (const rec of existing) {
      app.delete(rec);
    }

    const seen = new Set();
    for (const rawName of names) {
      const name = String(rawName || "").trim().replace(/\s+/g, " ");
      if (!name || seen.has(name)) continue;
      seen.add(name);

      const record = new Record(col);
      record.set("name", name);
      record.set("notes", "");
      record.set("is_active", true);
      app.save(record);
    }
  };

  replaceSeeds("productionLines", [
    "لبن جاموسى أكياس",
    "قشطة لف",
    "جبن قريش",
    "أرز بلبن",
    "جبن ابيض طازة",
    "صب زبادى",
    "ثلاجة أكياس",
    "ثلاجة علب",
    "زبدة جاموسى",
    "سمن جاموسى",
    "المورتة",
    "زبدة بقرى",
    "سمن بقرى",
    "رومى",
    "لبنة",
    "مش",
    "براميلى",
    "موتزاريلا",
    "تعبئة موتزاريلا",
    "تقطيع الرومى",
  ]);

  replaceSeeds("itemsSets", [
    "أدوات صيانة",
    "أدوات كهربائية",
    "أدوات مكتبية",
    "اسم عام",
    "الخزينة",
    "تعبئة وتغليف",
    "كيماويات",
    "م طباعة وتغليف",
    "مستلزمات طبية",
    "منتج تام",
    "منتج شبة تام",
    "منظفات",
    "مواد خام",
    "أدوات إنتاج",
    "منتج تجارى",
    "نكهة",
  ]);

  replaceSeeds("accountsSets", [
    "تسوية",
    "تصنيع",
    "خزينة",
    "خط",
    "سيارة",
    "عميل",
    "مخزن",
    "مصاريف",
    "منفذ بيع",
    "مورد",
    "مورد لبن",
    "موظف",
  ]);

  replaceSeeds("units", [
    "شل",
    "طبق",
    "سم",
    "برطمان",
    "ربع قرص",
    "شوال",
    "جار",
    "جركن",
    "جم",
    "ربطة",
    "ربع صفيح",
    "بكرة",
    "شيكارة",
    "صفيحة",
    "طرد",
    "عدد",
    "علبة",
    "عمود",
    "قرص",
    "كرتونة",
    "كيس",
    "كيلو",
    "لتر",
    "نص صفيح",
    "نص قرص",
    "جردل",
    "دور",
    "منديل",
    "قطعة",
    "شيكارة25ك",
    "شيكارة10ك",
    "بالتة",
    "غطاء",
    "زجاجة",
    "معلقة",
    "دفتر",
    "قسط لبن",
    "صاج",
    "استاند",
  ]);
}, (app) => {
  const clearCollection = (collectionName) => {
    const col = app.findCollectionByNameOrId(collectionName);
    const existing = app.findAllRecords(col);
    for (const rec of existing) {
      app.delete(rec);
    }
  };

  clearCollection("productionLines");
  clearCollection("itemsSets");
  clearCollection("accountsSets");
  clearCollection("units");
});
