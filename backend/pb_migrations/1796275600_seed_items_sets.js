/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 005: Seed practical Arabic manufacturing item categories (فئات الأصناف).
 */
migrate((app) => {
  const itemsSetsCol = app.findCollectionByNameOrId("itemsSets");

  const createItemSet = (data) => {
    const record = new Record(itemsSetsCol);
    record.set("name", data.name);
    record.set("code", data.code);
    record.set("notes", data.notes || "");
    record.set("is_active", data.is_active !== false);
    app.save(record);
    return record;
  };

  // 1. المواد الخام (Raw materials)
  createItemSet({
    name: "مواد خام",
    code: "RAW",
    notes: "المواد الأساسية التي تدخل في عملية التصنيع قبل تحويلها إلى منتجات.",
    is_active: true,
  });

  // 2. المنتجات التامة الصنع (Finished goods)
  createItemSet({
    name: "منتجات تامة الصنع",
    code: "FG",
    notes: "المنتجات النهائية الجاهزة للبيع والتسليم للعملاء.",
    is_active: true,
  });

  // 3. المنتجات نصف المصنعة (Work in progress)
  createItemSet({
    name: "منتجات نصف مصنعة",
    code: "WIP",
    notes: "منتجات في مراحل التصنيع الوسيطة وتحتاج إلى معالجة إضافية قبل الإكمال.",
    is_active: true,
  });

  // 4. مستلزمات التعبئة (Packaging supplies)
  createItemSet({
    name: "مستلزمات التعبئة",
    code: "PACK",
    notes: "مواد التغليف والتعبئة مثل الكراتين والملصقات والأكياس وأشرطة اللصق.",
    is_active: true,
  });

  // 5. الأدوات وقطع الغيار (Tools and spare parts)
  createItemSet({
    name: "أدوات وقطع غيار",
    code: "TOOL",
    notes: "الأدوات وقطع الغيار المستخدمة في الصيانة وتشغيل الماكينات وخطوط الإنتاج.",
    is_active: true,
  });

  // 6. المواد الاستهلاكية (Consumables)
  createItemSet({
    name: "مواد استهلاكية",
    code: "CONS",
    notes: "المواد المستهلكة أثناء التشغيل مثل مواد التنظيف والزيوت والمستهلكات العامة.",
    is_active: true,
  });
}, (app) => {
  const codes = ["RAW", "FG", "WIP", "PACK", "TOOL", "CONS"];
  for (const code of codes) {
    try {
      const rec = app.findFirstRecordByData("itemsSets", "code", code);
      app.delete(rec);
    } catch (_) {
      // Ignore missing seed record on rollback
    }
  }
});
