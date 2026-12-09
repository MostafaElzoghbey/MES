/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Seed practical Arabic accounts (دليل الحسابات).
 */
migrate((app) => {
  const accountsCol = app.findCollectionByNameOrId("accounts");
  const accountsSetsCol = app.findCollectionByNameOrId("accountsSets");
  const allSets = app.findAllRecords(accountsSetsCol);

  const setByName = new Map();
  for (const s of allSets) {
    setByName.set(String(s.getString("name") || "").trim(), s.id);
  }

  const fallbackSetId = allSets.length > 0 ? allSets[0].id : "";

  const seeds = [
    {
      name: "الخزينة الرئيسية",
      accountSetName: "خزينة",
      contact_name: "أمين الخزينة",
      phone: "01000000001",
      address: "مقر المصنع الرئيسي - الإدارة المالية",
      notes: "حساب النقدية الرئيسي للمتحصلات والمصروفات اليومية.",
      is_active: true,
    },
    {
      name: "البنك الأهلي المصري - جاري",
      accountSetName: "خزينة",
      contact_name: "إدارة الحسابات البنكية",
      phone: "0225740000",
      address: "فرع المنطقة الصناعية",
      notes: "الحساب البنكي المعتمد للتحويلات وسداد الموردين.",
      is_active: true,
    },
    {
      name: "مزارع النيل لتوريد الألبان",
      accountSetName: "مورد لبن",
      contact_name: "أحمد عبد الرحمن",
      phone: "01012345678",
      address: "طريق مصر الإسكندرية الزراعي - كفر الزيات",
      notes: "مورد رئيسي للألبان الجاموسي والبقري الطازجة.",
      is_active: true,
    },
    {
      name: "شركة الدلتا للتعبئة والتغليف",
      accountSetName: "مورد",
      contact_name: "محمود السعيد",
      phone: "01122334455",
      address: "المنطقة الصناعية الثالثة - العاشر من رمضان",
      notes: "مورد عبوات البلاستيك وأكياس الفاكيوم.",
      is_active: true,
    },
    {
      name: "أسواق الخير للمواد الغذائية",
      accountSetName: "عميل",
      contact_name: "خالد منصور",
      phone: "01234567890",
      address: "شارع التحرير - الدقي - الجيزة",
      notes: "عميل جملة لمنتجات الجبن الأبيض والرومي والسمن.",
      is_active: true,
    },
    {
      name: "مصروفات الكهرباء والطاقة",
      accountSetName: "مصاريف",
      contact_name: "مدير الصيانة والتشغيل",
      phone: "01098765432",
      address: "مبنى الخدمات والمرافق - المصنع",
      notes: "فواتير الكهرباء والغاز والطاقة التشغيلية الشهرية.",
      is_active: true,
    },
    {
      name: "حساب تشغيل خط الجبن الأبيض",
      accountSetName: "تصنيع",
      contact_name: "مشرف الإنتاج",
      phone: "01555667788",
      address: "صالة الإنتاج الرئيسية - الدور الأرضي",
      notes: "تجميع التكاليف المباشرة وغير المباشرة لخط الجبن الأبيض.",
      is_active: true,
    },
  ];

  for (const data of seeds) {
    const accountSetId = setByName.get(data.accountSetName) || fallbackSetId;
    if (!accountSetId) continue;

    const record = new Record(accountsCol);
    record.set("name", data.name);
    record.set("account_set", accountSetId);
    record.set("contact_name", data.contact_name || "");
    record.set("phone", data.phone || "");
    record.set("address", data.address || "");
    record.set("notes", data.notes || "");
    record.set("is_active", data.is_active !== false);
    app.save(record);
  }
}, (app) => {
  const col = app.findCollectionByNameOrId("accounts");
  const existing = app.findAllRecords(col);
  for (const rec of existing) {
    app.delete(rec);
  }
});
