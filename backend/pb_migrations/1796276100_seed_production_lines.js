/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 010: Seed practical Arabic production lines (خطوط الإنتاج).
 */
migrate((app) => {
  const productionLinesCol = app.findCollectionByNameOrId("productionLines");

  const createProductionLine = (data) => {
    const record = new Record(productionLinesCol);
    record.set("name", data.name);
    record.set("notes", data.notes || "");
    record.set("is_active", data.is_active !== false);
    app.save(record);
    return record;
  };

  // 1. خط التجهيز والتحضير
  createProductionLine({
    name: "خط التجهيز والتحضير",
    notes: "خط تجهيز الخامات والفرز والخلط الأولي قبل التشغيل.",
    is_active: true,
  });

  // 2. خط الإنتاج الرئيسي
  createProductionLine({
    name: "خط الإنتاج الرئيسي",
    notes: "الخط الأساسي لعمليات التصنيع والتشغيل الإنتاجي.",
    is_active: true,
  });

  // 3. خط التجميع
  createProductionLine({
    name: "خط التجميع",
    notes: "خط تجميع المكونات والأجزاء نصف المصنعة لتكوين المنتج النهائي.",
    is_active: true,
  });

  // 4. خط الفحص والجودة
  createProductionLine({
    name: "خط الفحص والجودة",
    notes: "خط فحص المنتجات واختبار مطابقتها لمعايير الجودة المعتمدة.",
    is_active: true,
  });

  // 5. خط التعبئة والتغليف
  createProductionLine({
    name: "خط التعبئة والتغليف",
    notes: "خط تعبئة المنتجات النهائية وتغليفها وتجهيزها للتخزين والشحن.",
    is_active: true,
  });

  // 6. خط إعادة التدوير والهالك
  createProductionLine({
    name: "خط إعادة التدوير والهالك",
    notes: "خط معالجة المرتجعات وإعادة تدوير الفاقد والهالك الإنتاجي.",
    is_active: true,
  });
}, (app) => {
  const names = [
    "خط التجهيز والتحضير",
    "خط الإنتاج الرئيسي",
    "خط التجميع",
    "خط الفحص والجودة",
    "خط التعبئة والتغليف",
    "خط إعادة التدوير والهالك",
  ];
  for (const name of names) {
    try {
      const rec = app.findFirstRecordByData("productionLines", "name", name);
      app.delete(rec);
    } catch (_) {
      // Ignore missing seed record on rollback
    }
  }
});
