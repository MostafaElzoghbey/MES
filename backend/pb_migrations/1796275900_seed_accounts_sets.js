/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 008: Seed practical Arabic account categories (فئات الحسابات).
 */
migrate((app) => {
  const accountsSetsCol = app.findCollectionByNameOrId("accountsSets");

  const createAccountSet = (data) => {
    const record = new Record(accountsSetsCol);
    record.set("name", data.name);
    record.set("notes", data.notes || "");
    record.set("is_active", data.is_active !== false);
    app.save(record);
    return record;
  };

  // 1. الأصول (Assets)
  createAccountSet({
    name: "الأصول",
    notes: "الحسابات المتعلقة بالممتلكات والموارد المملوكة للمنشأة مثل النقدية والمخزون والمعدات.",
    is_active: true,
  });

  // 2. الالتزامات (Liabilities)
  createAccountSet({
    name: "الالتزامات",
    notes: "الديون والمستحقات المالية على المنشأة تجاه الموردين والجهات الخارجية.",
    is_active: true,
  });

  // 3. حقوق الملكية (Equity)
  createAccountSet({
    name: "حقوق الملكية",
    notes: "رأس المال والأرباح المحتجزة وحصص الشركاء في المنشأة.",
    is_active: true,
  });

  // 4. الإيرادات (Revenues)
  createAccountSet({
    name: "الإيرادات",
    notes: "العوائد المالية الناتجة عن المبيعات والأنشطة التشغيلية للمنشأة.",
    is_active: true,
  });

  // 5. المصروفات (Expenses)
  createAccountSet({
    name: "المصروفات",
    notes: "التكاليف التشغيلية والإدارية والمصروفات العمومية للمنشأة.",
    is_active: true,
  });

  // 6. تكلفة الإنتاج (Production Costs)
  createAccountSet({
    name: "تكلفة الإنتاج",
    notes: "التكاليف المباشرة وغير المباشرة المرتبطة بعمليات التصنيع والإنتاج.",
    is_active: true,
  });
}, (app) => {
  const names = [
    "الأصول",
    "الالتزامات",
    "حقوق الملكية",
    "الإيرادات",
    "المصروفات",
    "تكلفة الإنتاج",
  ];
  for (const name of names) {
    try {
      const rec = app.findFirstRecordByData("accountsSets", "name", name);
      app.delete(rec);
    } catch (_) {
      // Ignore missing seed record on rollback
    }
  }
});
