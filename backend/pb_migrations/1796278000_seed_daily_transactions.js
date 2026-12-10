/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Seed realistic `dailyTransactions` (الحركات اليومية) records
 * covering purchases (multi-line shared invoice number), raw material issue,
 * production output, warehouse transfer, and wholesale sales.
 */
migrate((app) => {
  const txCol = app.findCollectionByNameOrId("dailyTransactions");
  const accountsCol = app.findCollectionByNameOrId("accounts");
  const itemsCol = app.findCollectionByNameOrId("items");
  const unitsCol = app.findCollectionByNameOrId("units");
  const relCol = app.findCollectionByNameOrId("itemUnitsRelations");
  const linesCol = app.findCollectionByNameOrId("productionLines");

  const accountByName = new Map();
  for (const a of app.findAllRecords(accountsCol)) {
    accountByName.set(String(a.getString("name") || "").trim(), a.id);
  }

  const itemByName = new Map();
  for (const i of app.findAllRecords(itemsCol)) {
    itemByName.set(String(i.getString("name") || "").trim(), i.id);
  }

  const unitByName = new Map();
  for (const u of app.findAllRecords(unitsCol)) {
    unitByName.set(String(u.getString("name") || "").trim(), u.id);
  }

  const lineByName = new Map();
  for (const l of app.findAllRecords(linesCol)) {
    lineByName.set(String(l.getString("name") || "").trim(), l.id);
  }

  const relByPair = new Map();
  for (const r of app.findAllRecords(relCol)) {
    const key = `${r.getString("item")}::${r.getString("unit")}`;
    relByPair.set(key, r);
  }

  const round6 = (v) => Math.round(Number(v) * 1e6) / 1e6;

  const today = new Date();
  const formatIso = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  const todayStr = formatIso(today);
  const yesterdayStr = formatIso(yesterday);
  const compactToday = todayStr.replace(/-/g, "");
  const compactYesterday = yesterdayStr.replace(/-/g, "");

  const seeds = [
    {
      transaction_date: yesterdayStr,
      transaction_number: `OP-${compactYesterday}-001`,
      transaction_type: "شراء",
      fromAccountName: "مزارع النيل لتوريد الألبان",
      toAccountName: "مخزن الخامات والتعبئة الرئيسي",
      itemName: "لبن جاموسي خام",
      unitName: "قسط لبن",
      quantity: 15,
      price_list: "سعر شراء",
      manualPrice: null,
      productionLineName: "",
      reference_no: "SUP-INV-401",
      notes: "توريد صباحي للألبان الجاموسي — فاتورة مجمعة (بند 1).",
      is_active: true,
    },
    {
      transaction_date: yesterdayStr,
      transaction_number: `OP-${compactYesterday}-001`,
      transaction_type: "شراء",
      fromAccountName: "مزارع النيل لتوريد الألبان",
      toAccountName: "مخزن الخامات والتعبئة الرئيسي",
      itemName: "لبن بقري خام",
      unitName: "جركن",
      quantity: 20,
      price_list: "سعر شراء",
      manualPrice: null,
      productionLineName: "",
      reference_no: "SUP-INV-401",
      notes: "استلام لبن بقري ضمن نفس فاتورة المورد (بند 2).",
      is_active: true,
    },
    {
      transaction_date: todayStr,
      transaction_number: `OP-${compactToday}-001`,
      transaction_type: "صرف خامات للإنتاج",
      fromAccountName: "مخزن الخامات والتعبئة الرئيسي",
      toAccountName: "مخزن تشغيل خط الجبن الأبيض",
      itemName: "منفحة سائلة",
      unitName: "جم",
      quantity: 500,
      price_list: "سعر شراء",
      manualPrice: null,
      productionLineName: "جبن ابيض طازة",
      reference_no: "ISS-108",
      notes: "صرف منفحة سائلة بالجرام لتشغيلة الجبن الأبيض الصباحية.",
      is_active: true,
    },
    {
      transaction_date: todayStr,
      transaction_number: `OP-${compactToday}-002`,
      transaction_type: "إنتاج",
      fromAccountName: "حساب تشغيل خط الجبن الأبيض",
      toAccountName: "مخزن تشغيل خط الجبن الأبيض",
      itemName: "جبن أبيض طازج 500 جم",
      unitName: "كرتونة",
      quantity: 12,
      price_list: "يدوي",
      manualPrice: 1150,
      productionLineName: "جبن ابيض طازة",
      reference_no: "PRD-204",
      notes: "إنتاج تام مسعر بتكلفة التشغيل الفعلية.",
      is_active: true,
    },
    {
      transaction_date: todayStr,
      transaction_number: `OP-${compactToday}-003`,
      transaction_type: "نقل مخزني",
      fromAccountName: "مخزن تشغيل خط الجبن الأبيض",
      toAccountName: "مخزن المنتج التام - ثلاجة التبريد",
      itemName: "جبن أبيض طازج 500 جم",
      unitName: "كرتونة",
      quantity: 10,
      price_list: "يدوي",
      manualPrice: 1150,
      productionLineName: "",
      reference_no: "TRN-088",
      notes: "تحويل المنتج التام إلى ثلاجة التبريد الرئيسية.",
      is_active: true,
    },
    {
      transaction_date: todayStr,
      transaction_number: `OP-${compactToday}-004`,
      transaction_type: "بيع",
      fromAccountName: "مخزن المنتج التام - ثلاجة التبريد",
      toAccountName: "أسواق الخير للمواد الغذائية",
      itemName: "جبن أبيض طازج 500 جم",
      unitName: "كرتونة",
      quantity: 8,
      price_list: "سعر جملة",
      manualPrice: null,
      productionLineName: "",
      reference_no: "SAL-902",
      notes: "فاتورة مبيعات جملة معتمدة للعميل.",
      is_active: true,
    },
  ];

  for (const s of seeds) {
    const fromAccountId = accountByName.get(s.fromAccountName);
    const toAccountId = accountByName.get(s.toAccountName);
    const itemId = itemByName.get(s.itemName);
    const unitId = unitByName.get(s.unitName);
    if (!fromAccountId || !toAccountId || !itemId || !unitId) continue;

    const rel = relByPair.get(`${itemId}::${unitId}`);
    if (!rel) continue;

    const factor = Number(rel.get("conversion_factor")) || 1;
    let unitPrice = 0;
    if (s.price_list === "سعر شراء") unitPrice = Number(rel.get("purchase_price")) || 0;
    else if (s.price_list === "سعر جملة") unitPrice = Number(rel.get("wholesale_price")) || 0;
    else if (s.price_list === "سعر قطاعي") unitPrice = Number(rel.get("retail_price")) || 0;
    else if (s.price_list === "سعر خاص") unitPrice = Number(rel.get("special_price")) || 0;
    else unitPrice = Number(s.manualPrice) || 0;

    const totalQty = round6(s.quantity * factor);
    const totalPrice = round6(s.quantity * unitPrice);
    const prodLineId = s.productionLineName ? (lineByName.get(s.productionLineName) || "") : "";

    const rec = new Record(txCol);
    rec.set("transaction_date", s.transaction_date);
    rec.set("transaction_number", s.transaction_number);
    rec.set("transaction_type", s.transaction_type);
    rec.set("from_account", fromAccountId);
    rec.set("to_account", toAccountId);
    rec.set("item", itemId);
    rec.set("unit", unitId);
    rec.set("quantity", s.quantity);
    rec.set("conversion_factor", factor);
    rec.set("total_quantity", totalQty);
    rec.set("price_list", s.price_list);
    rec.set("unit_price", unitPrice);
    rec.set("total_price", totalPrice);
    rec.set("production_line", prodLineId);
    rec.set("reference_no", s.reference_no || "");
    rec.set("notes", s.notes || "");
    rec.set("is_active", s.is_active !== false);
    app.save(rec);
  }
}, (app) => {
  const txCol = app.findCollectionByNameOrId("dailyTransactions");
  const existing = app.findAllRecords(txCol);
  for (const rec of existing) {
    app.delete(rec);
  }
});
