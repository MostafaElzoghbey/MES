/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 002: Seed practical Arabic manufacturing measurement units.
 */
migrate((app) => {
  const unitsCol = app.findCollectionByNameOrId("units");

  const createUnit = (data) => {
    const record = new Record(unitsCol);
    record.set("name", data.name);
    record.set("symbol", data.symbol);
    record.set("category", data.category);
    record.set("base_unit", data.base_unit || "");
    record.set("conversion_factor", data.conversion_factor);
    record.set("allow_decimal", data.allow_decimal);
    record.set("decimal_places", data.decimal_places);
    record.set("is_active", data.is_active !== false);
    record.set("notes", data.notes || "");
    app.save(record);
    return record;
  };

  // 1. الوزن (Weight)
  const kg = createUnit({
    name: "كيلوجرام",
    symbol: "كجم",
    category: "weight",
    conversion_factor: 1,
    allow_decimal: true,
    decimal_places: 3,
    notes: "الوحدة الأساسية للوزن في المخازن وحسابات الجرد.",
  });
  createUnit({
    name: "جرام",
    symbol: "جم",
    category: "weight",
    base_unit: kg.id,
    conversion_factor: 0.001,
    allow_decimal: true,
    decimal_places: 2,
    notes: "مناسبة لوصفات التصنيع الدقيقة والإضافات.",
  });
  createUnit({
    name: "طن",
    symbol: "طن",
    category: "weight",
    base_unit: kg.id,
    conversion_factor: 1000,
    allow_decimal: true,
    decimal_places: 3,
    notes: "مناسبة لفواتير شراء الخامات السائبة والكميات الكبيرة.",
  });

  // 2. الحجم / السوائل (Volume)
  const liter = createUnit({
    name: "لتر",
    symbol: "لتر",
    category: "volume",
    conversion_factor: 1,
    allow_decimal: true,
    decimal_places: 3,
    notes: "الوحدة الأساسية للسوائل والمحاليل.",
  });
  createUnit({
    name: "ملليلتر",
    symbol: "مل",
    category: "volume",
    base_unit: liter.id,
    conversion_factor: 0.001,
    allow_decimal: true,
    decimal_places: 2,
    notes: "مناسبة للتركيزات والإضافات السائلة الصغيرة.",
  });

  // 3. العدد والتعبئة (Count)
  const piece = createUnit({
    name: "قطعة",
    symbol: "قطعة",
    category: "count",
    conversion_factor: 1,
    allow_decimal: false,
    decimal_places: 0,
    notes: "الوحدة الأساسية للمنتجات التامة والمكونات المعدودة.",
  });
  createUnit({
    name: "دستة",
    symbol: "دستة",
    category: "count",
    base_unit: piece.id,
    conversion_factor: 12,
    allow_decimal: false,
    decimal_places: 0,
    notes: "تساوي 12 قطعة في التسعير والتغليف.",
  });
  createUnit({
    name: "كرتونة",
    symbol: "كرتونة",
    category: "count",
    base_unit: piece.id,
    conversion_factor: 24,
    allow_decimal: false,
    decimal_places: 0,
    notes: "تعبئة افتراضية من 24 قطعة (يمكن تعديلها حسب المصنع).",
  });

  // 4. الطول (Length)
  const meter = createUnit({
    name: "متر",
    symbol: "م",
    category: "length",
    conversion_factor: 1,
    allow_decimal: true,
    decimal_places: 2,
    notes: "الوحدة الأساسية للأطوال والأقمشة والأسلاك والأنابيب.",
  });
  createUnit({
    name: "سنتيمتر",
    symbol: "سم",
    category: "length",
    base_unit: meter.id,
    conversion_factor: 0.01,
    allow_decimal: true,
    decimal_places: 2,
    notes: "مناسبة لقص المقاسات الدقيقة في خطوط الإنتاج.",
  });

  // 5. الوقت / التشغيل (Time)
  const hour = createUnit({
    name: "ساعة تشغيل",
    symbol: "ساعة",
    category: "time",
    conversion_factor: 1,
    allow_decimal: true,
    decimal_places: 2,
    notes: "الوحدة الأساسية لحساب تكلفة العمالة وتشغيل الماكينات.",
  });
  createUnit({
    name: "دقيقة تشغيل",
    symbol: "دقيقة",
    category: "time",
    base_unit: hour.id,
    conversion_factor: 0.016667,
    allow_decimal: true,
    decimal_places: 2,
    notes: "تستخدم لقياس زمن الدورة الإنتاجية لكل قطعة.",
  });
}, (app) => {
  const symbols = [
    "جم", "طن", "كجم",
    "مل", "لتر",
    "دستة", "كرتونة", "قطعة",
    "سم", "م",
    "دقيقة", "ساعة",
  ];
  for (const sym of symbols) {
    try {
      const rec = app.findFirstRecordByData("units", "symbol", sym);
      app.delete(rec);
    } catch (_) {
      // Ignore missing seed record on rollback
    }
  }
});
