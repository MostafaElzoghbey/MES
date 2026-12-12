/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Seed the 10 standard `operationTypes` with their allowed `accountsSets`,
 * intelligent default accounts, default price lists, and quick document presets.
 */
migrate((app) => {
  const opCol = app.findCollectionByNameOrId("operationTypes");
  const setsCol = app.findCollectionByNameOrId("accountsSets");
  const accountsCol = app.findCollectionByNameOrId("accounts");

  const setByName = new Map();
  for (const s of app.findAllRecords(setsCol)) {
    setByName.set(String(s.getString("name") || "").trim(), s.id);
  }

  const accByName = new Map();
  for (const a of app.findAllRecords(accountsCol)) {
    accByName.set(String(a.getString("name") || "").trim(), {
      id: a.id,
      setId: String(a.getString("account_set") || "").trim(),
    });
  }

  const mapSets = (names) =>
    names.map((n) => setByName.get(n)).filter(Boolean);

  const seeds = [
    {
      name: "شراء",
      tone: "purchase",
      fromSetNames: ["مورد", "مورد لبن", "خزينة", "موظف"],
      toSetNames: ["مخزن", "منفذ بيع", "سيارة", "تصنيع", "خط", "مصاريف"],
      defaultFromName: "",
      defaultToName: "مخزن الخامات والتعبئة الرئيسي",
      default_price_list: "سعر شراء",
      is_quick_preset: true,
      preset_label: "فاتورة شراء جديدة",
      sort_order: 1,
      notes: "استلام مشتريات خامات أو مستلزمات من الموردين إلى المخازن.",
    },
    {
      name: "بيع",
      tone: "sale",
      fromSetNames: ["مخزن", "منفذ بيع", "سيارة"],
      toSetNames: ["عميل", "منفذ بيع", "خزينة", "موظف"],
      defaultFromName: "مخزن المنتج التام - ثلاجة التبريد",
      defaultToName: "",
      default_price_list: "سعر جملة",
      is_quick_preset: true,
      preset_label: "فاتورة بيع جديدة",
      sort_order: 2,
      notes: "صرف مبيعات منتجات تامة أو تجارية إلى العملاء أو منافذ البيع.",
    },
    {
      name: "صرف خامات للإنتاج",
      tone: "issue",
      fromSetNames: ["مخزن"],
      toSetNames: ["مخزن", "تصنيع", "خط"],
      defaultFromName: "مخزن الخامات والتعبئة الرئيسي",
      defaultToName: "مخزن تشغيل خط الجبن الأبيض",
      default_price_list: "سعر شراء",
      is_quick_preset: true,
      preset_label: "إذن صرف خامات",
      sort_order: 3,
      notes: "صرف الخامات ومواد التعبئة من المخزن الرئيسي إلى خطوط أو مخازن التشغيل.",
    },
    {
      name: "إنتاج",
      tone: "production",
      fromSetNames: ["تصنيع", "خط", "مخزن"],
      toSetNames: ["مخزن"],
      defaultFromName: "حساب تشغيل خط الجبن الأبيض",
      defaultToName: "مخزن تشغيل خط الجبن الأبيض",
      default_price_list: "يدوي",
      is_quick_preset: true,
      preset_label: "تسجيل إنتاج",
      sort_order: 4,
      notes: "استلام المنتج التام أو نصف المصنع من حسابات/خطوط التشغيل إلى المخزن.",
    },
    {
      name: "نقل مخزني",
      tone: "transfer",
      fromSetNames: ["مخزن", "منفذ بيع", "سيارة"],
      toSetNames: ["مخزن", "منفذ بيع", "سيارة"],
      defaultFromName: "",
      defaultToName: "",
      default_price_list: "يدوي",
      is_quick_preset: true,
      preset_label: "إذن نقل مخزني",
      sort_order: 5,
      notes: "تحويل أرصدة الأصناف بين المخازن ومنافذ البيع وسيارات التوزيع.",
    },
    {
      name: "مرتجع شراء",
      tone: "return-purchase",
      fromSetNames: ["مخزن", "منفذ بيع", "سيارة", "تصنيع", "خط"],
      toSetNames: ["مورد", "مورد لبن", "خزينة", "موظف"],
      defaultFromName: "مخزن الخامات والتعبئة الرئيسي",
      defaultToName: "",
      default_price_list: "سعر شراء",
      is_quick_preset: false,
      preset_label: "",
      sort_order: 6,
      notes: "رد خامات أو بضاعة مشتراة إلى المورد.",
    },
    {
      name: "مرتجع بيع",
      tone: "return-sale",
      fromSetNames: ["عميل", "منفذ بيع", "خزينة", "موظف"],
      toSetNames: ["مخزن", "منفذ بيع", "سيارة"],
      defaultFromName: "",
      defaultToName: "مخزن المنتج التام - ثلاجة التبريد",
      default_price_list: "سعر جملة",
      is_quick_preset: false,
      preset_label: "",
      sort_order: 7,
      notes: "استلام مرتجعات المبيعات من العملاء أو منافذ البيع إلى المخزن.",
    },
    {
      name: "تسوية جردية",
      tone: "adjustment",
      fromSetNames: ["تسوية", "مخزن", "منفذ بيع", "سيارة"],
      toSetNames: ["مخزن", "منفذ بيع", "سيارة", "تسوية"],
      defaultFromName: "",
      defaultToName: "",
      default_price_list: "سعر شراء",
      is_quick_preset: false,
      preset_label: "",
      sort_order: 8,
      notes: "معالجة فروقات الجرد بالزيادة أو العجز عبر حساب التسوية.",
    },
    {
      name: "تالف / هالك",
      tone: "scrap",
      fromSetNames: ["مخزن", "منفذ بيع", "سيارة", "تصنيع", "خط"],
      toSetNames: ["مصاريف", "تسوية", "تصنيع"],
      defaultFromName: "",
      defaultToName: "",
      default_price_list: "سعر شراء",
      is_quick_preset: false,
      preset_label: "",
      sort_order: 9,
      notes: "إثبات الهالك والتالف التشغيلي أو المخزني.",
    },
    {
      name: "رصيد افتتاحي",
      tone: "opening",
      fromSetNames: ["تسوية", "مورد", "مورد لبن", "خزينة"],
      toSetNames: ["مخزن", "منفذ بيع", "سيارة", "خزينة"],
      defaultFromName: "",
      defaultToName: "مخزن الخامات والتعبئة الرئيسي",
      default_price_list: "سعر شراء",
      is_quick_preset: false,
      preset_label: "",
      sort_order: 10,
      notes: "إثبات أرصدة أول المدة للمخازن والأصناف.",
    },
  ];

  for (const s of seeds) {
    try {
      app.findFirstRecordByData("operationTypes", "name", s.name);
      continue;
    } catch (_) {
      // not seeded yet
    }
    const fromSetIds = mapSets(s.fromSetNames);
    const toSetIds = mapSets(s.toSetNames);
    const fromCandidate = s.defaultFromName ? accByName.get(s.defaultFromName) : null;
    const toCandidate = s.defaultToName ? accByName.get(s.defaultToName) : null;
    let defaultFromId =
      fromCandidate && (fromSetIds.length === 0 || fromSetIds.includes(fromCandidate.setId))
        ? fromCandidate.id
        : "";
    let defaultToId =
      toCandidate && (toSetIds.length === 0 || toSetIds.includes(toCandidate.setId))
        ? toCandidate.id
        : "";
    if (defaultFromId && defaultToId && defaultFromId === defaultToId) {
      defaultFromId = "";
    }

    const rec = new Record(opCol);
    rec.set("name", s.name);
    rec.set("tone", s.tone);
    rec.set("allowed_from_sets", fromSetIds);
    rec.set("allowed_to_sets", toSetIds);
    rec.set("default_from_account", defaultFromId);
    rec.set("default_to_account", defaultToId);
    rec.set("default_price_list", s.default_price_list || "");
    rec.set("is_quick_preset", Boolean(s.is_quick_preset));
    rec.set("preset_label", s.preset_label || "");
    rec.set("sort_order", s.sort_order);
    rec.set("notes", s.notes || "");
    rec.set("is_active", true);
    app.save(rec);
  }
}, (app) => {
  const opCol = app.findCollectionByNameOrId("operationTypes");
  if (!opCol) return;
  for (const rec of app.findAllRecords(opCol)) {
    app.delete(rec);
  }
});
