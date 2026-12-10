/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Seed warehouse accounts (if none exist under `مخزن`) and realistic
 * `reorderLevels` (حدود الطلب للمخازن) records demonstrating green, yellow, and red alerts.
 */
migrate((app) => {
  const accountsCol = app.findCollectionByNameOrId("accounts");
  const accountsSetsCol = app.findCollectionByNameOrId("accountsSets");
  const itemsCol = app.findCollectionByNameOrId("items");
  const unitsCol = app.findCollectionByNameOrId("units");
  const reorderCol = app.findCollectionByNameOrId("reorderLevels");

  let warehouseSet = null;
  try {
    warehouseSet = app.findFirstRecordByData("accountsSets", "name", "مخزن");
  } catch (_) {
    warehouseSet = null;
  }

  if (!warehouseSet) {
    const allSets = app.findAllRecords(accountsSetsCol);
    warehouseSet = allSets.find((s) => String(s.getString("name") || "").trim() === "مخزن") || null;
  }

  if (warehouseSet) {
    const existingWarehouses = app.findRecordsByFilter(
      "accounts",
      "account_set = {:setId}",
      "",
      50,
      0,
      { setId: warehouseSet.id }
    );

    if (existingWarehouses.length === 0) {
      const warehouseSeeds = [
        {
          name: "مخزن الخامات والتعبئة الرئيسي",
          contact_name: "أمين المخزن الرئيسي",
          phone: "01000000101",
          address: "المبنى الرئيسي - بوابة الاستلام",
          notes: "المخزن المركزي للخامات ومواد التعبئة والتغليف ويُغذى عبر أوامر الشراء.",
        },
        {
          name: "مخزن المنتج التام - ثلاجة التبريد",
          contact_name: "مشرف ثلاجة المنتج التام",
          phone: "01000000102",
          address: "منطقة التبريد والشحن",
          notes: "مخزن حفظ المنتجات النهائية الجاهزة للتسليم.",
        },
        {
          name: "مخزن تشغيل خط الجبن الأبيض",
          contact_name: "أمين مخزن خط الإنتاج",
          phone: "01000000103",
          address: "صالة الإنتاج الرئيسية - خط الجبن",
          notes: "مخزن فرعي تشغيلي يسحب احتياجاته من المخزن الرئيسي.",
        },
      ];

      for (const wh of warehouseSeeds) {
        try {
          app.findFirstRecordByData("accounts", "name", wh.name);
        } catch (_) {
          const rec = new Record(accountsCol);
          rec.set("name", wh.name);
          rec.set("account_set", warehouseSet.id);
          rec.set("contact_name", wh.contact_name);
          rec.set("phone", wh.phone);
          rec.set("address", wh.address);
          rec.set("notes", wh.notes);
          rec.set("is_active", true);
          app.save(rec);
        }
      }
    }
  }

  const allAccounts = app.findAllRecords(accountsCol);
  const allItems = app.findAllRecords(itemsCol);
  const allUnits = app.findAllRecords(unitsCol);

  const accountByName = new Map();
  for (const a of allAccounts) {
    accountByName.set(String(a.getString("name") || "").trim(), a.id);
  }
  const itemByName = new Map();
  for (const i of allItems) {
    itemByName.set(String(i.getString("name") || "").trim(), i.id);
  }
  const unitByName = new Map();
  for (const u of allUnits) {
    unitByName.set(String(u.getString("name") || "").trim(), u.id);
  }

  const seeds = [
    {
      warehouseName: "مخزن الخامات والتعبئة الرئيسي",
      warehouse_type: "طلب شراء",
      sourceWarehouseName: "",
      itemName: "لبن جاموسي خام",
      unitName: "جركن",
      reorder_point: 50,
      safety_stock: 20,
      current_stock: 120,
      max_stock: 250,
      notes: "مخزون آمن يكفي التشغيل اليومي.",
      is_active: true,
    },
    {
      warehouseName: "مخزن المنتج التام - ثلاجة التبريد",
      warehouse_type: "سحب من مخزن آخر",
      sourceWarehouseName: "مخزن تشغيل خط الجبن الأبيض",
      itemName: "جبن أبيض طازج 500 جم",
      unitName: "علبة",
      reorder_point: 200,
      safety_stock: 80,
      current_stock: 340,
      max_stock: 600,
      notes: "تحويل من صالة الإنتاج إلى ثلاجة التبريد.",
      is_active: true,
    },
    {
      warehouseName: "مخزن الخامات والتعبئة الرئيسي",
      warehouse_type: "طلب شراء",
      sourceWarehouseName: "",
      itemName: "ملح طعام ناعم",
      unitName: "شيكارة",
      reorder_point: 20,
      safety_stock: 8,
      current_stock: 14,
      max_stock: 60,
      notes: "وصل تحت حد الطلب — يوصى بإصدار أمر شراء.",
      is_active: true,
    },
    {
      warehouseName: "مخزن تشغيل خط الجبن الأبيض",
      warehouse_type: "سحب من مخزن آخر",
      sourceWarehouseName: "مخزن الخامات والتعبئة الرئيسي",
      itemName: "منفحة سائلة",
      unitName: "لتر",
      reorder_point: 15,
      safety_stock: 5,
      current_stock: 12,
      max_stock: 40,
      notes: "تحت حد الطلب التشغيلي — مطلوب سحب من المخزن الرئيسي.",
      is_active: true,
    },
    {
      warehouseName: "مخزن الخامات والتعبئة الرئيسي",
      warehouse_type: "طلب شراء",
      sourceWarehouseName: "",
      itemName: "علبة بلاستيك 500 جم بغطاء",
      unitName: "قطعة",
      reorder_point: 1000,
      safety_stock: 400,
      current_stock: 250,
      max_stock: 5000,
      notes: "حالة حرجة دون حد الأمان — أولوية توريد عاجلة.",
      is_active: true,
    },
    {
      warehouseName: "مخزن تشغيل خط الجبن الأبيض",
      warehouse_type: "سحب من مخزن آخر",
      sourceWarehouseName: "مخزن الخامات والتعبئة الرئيسي",
      itemName: "أكياس تغليف فاكيوم 1 كجم",
      unitName: "كيس",
      reorder_point: 500,
      safety_stock: 150,
      current_stock: 0,
      max_stock: 2000,
      notes: "نفاد تام بالمخزن الفرعي — تحويل فوري مطلوب.",
      is_active: true,
    },
  ];

  for (const s of seeds) {
    const warehouseId = accountByName.get(s.warehouseName);
    const itemId = itemByName.get(s.itemName);
    const unitId = unitByName.get(s.unitName);
    const sourceWarehouseId = s.sourceWarehouseName ? (accountByName.get(s.sourceWarehouseName) || "") : "";
    if (!warehouseId || !itemId || !unitId) continue;

    const record = new Record(reorderCol);
    record.set("warehouse", warehouseId);
    record.set("warehouse_type", s.warehouse_type);
    record.set("item", itemId);
    record.set("unit", unitId);
    record.set("reorder_point", s.reorder_point);
    record.set("safety_stock", s.safety_stock);
    record.set("current_stock", s.current_stock);
    record.set("max_stock", s.max_stock);
    record.set("source_warehouse", sourceWarehouseId);
    record.set("notes", s.notes);
    record.set("is_active", s.is_active !== false);
    app.save(record);
  }
}, (app) => {
  const reorderCol = app.findCollectionByNameOrId("reorderLevels");
  const existingReorders = app.findAllRecords(reorderCol);
  for (const rec of existingReorders) {
    app.delete(rec);
  }

  const warehouseNames = [
    "مخزن الخامات والتعبئة الرئيسي",
    "مخزن المنتج التام - ثلاجة التبريد",
    "مخزن تشغيل خط الجبن الأبيض",
  ];
  for (const name of warehouseNames) {
    try {
      const rec = app.findFirstRecordByData("accounts", "name", name);
      app.delete(rec);
    } catch (_) {
      // ignore missing seed
    }
  }
});
