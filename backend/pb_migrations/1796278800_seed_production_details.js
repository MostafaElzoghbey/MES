/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Seed practical sample `productionDetails` recipes when the
 * corresponding seed items, unit relations, and accounts exist in the database.
 * Existing customized databases without those exact seed records are safely skipped.
 */
migrate((app) => {
  const pdCol = app.findCollectionByNameOrId("productionDetails");
  if (!pdCol) return;

  const findByName = (colName, name) => {
    try {
      return app.findFirstRecordByData(colName, "name", name);
    } catch (_) {
      return null;
    }
  };

  const hasRelation = (itemId, unitId) => {
    if (!itemId || !unitId) return false;
    try {
      const matches = app.findRecordsByFilter(
        "itemUnitsRelations",
        "item = {:item} && unit = {:unit}",
        "",
        1,
        0,
        { item: itemId, unit: unitId }
      );
      return matches.length > 0;
    } catch (_) {
      return false;
    }
  };

  const mainWh = findByName("accounts", "مخزن الخامات والتعبئة الرئيسي");
  const lineWh = findByName("accounts", "مخزن تشغيل خط الجبن الأبيض");
  const fgWh = findByName("accounts", "مخزن المنتج التام - ثلاجة التبريد");
  const opAcc = findByName("accounts", "حساب تشغيل خط الجبن الأبيض") || lineWh;

  const rawBuffaloMilk = findByName("items", "لبن جاموسي خام");
  const saltItem = findByName("items", "ملح طعام ناعم");
  const rennetItem = findByName("items", "منفحة سائلة");
  const whiteCheese = findByName("items", "جبن أبيض طازج 500 جم");
  const gheeItem = findByName("items", "سمن جاموسي صفيحة 16 كجم");

  const jerricanUnit = findByName("units", "جركن");
  const gramUnit = findByName("units", "جم");
  const sack25Unit = findByName("units", "شيكارة25ك");
  const pieceUnit = findByName("units", "قطعة");
  const tinUnit = findByName("units", "صفيحة");

  const whiteCheeseLine = findByName("productionLines", "جبن ابيض طازة");
  const gheeLine = findByName("productionLines", "سمن جاموسى");

  const resolveLine = (itemRec, unitRec, qty, fromAcc, toAcc) => {
    if (!itemRec || !unitRec || !fromAcc || !toAcc) return null;
    if (!hasRelation(itemRec.id, unitRec.id)) return null;
    if (fromAcc.id === toAcc.id) return null;
    return {
      item: itemRec.id,
      unit: unitRec.id,
      default_quantity: qty,
      from_account: fromAcc.id,
      to_account: toAcc.id,
    };
  };

  // A seed is planted only when every expected line resolves; a partially
  // resolved recipe (e.g. cheese without salt) must never be planted.
  const cheeseInputs = [
    resolveLine(rawBuffaloMilk, jerricanUnit, 10, mainWh, lineWh),
    resolveLine(saltItem, sack25Unit, 0.25, mainWh, lineWh),
    resolveLine(rennetItem, gramUnit, 40, mainWh, lineWh),
  ];
  const cheeseOutputs = [resolveLine(whiteCheese, pieceUnit, 48, opAcc, fgWh)];
  const gheeInputs = [resolveLine(rawBuffaloMilk, jerricanUnit, 25, mainWh, lineWh)];
  const gheeOutputs = [resolveLine(gheeItem, tinUnit, 1, opAcc, fgWh)];

  const seeds = [
    {
      id: "messeedpd000001",
      name: "جبن أبيض طازج 500 جم",
      lineId: whiteCheeseLine ? whiteCheeseLine.id : "",
      tone: "production",
      notes: "وصفة تصنيع قياسية للجبن الأبيض الطازج (لبن جاموسي + ملح + منفحة).",
      inputs: cheeseInputs.filter(Boolean),
      outputs: cheeseOutputs.filter(Boolean),
      packaging: [],
      complete: cheeseInputs.every(Boolean) && cheeseOutputs.every(Boolean),
    },
    {
      id: "messeedpd000002",
      name: "سمن جاموسي صفيحة 16 كجم",
      lineId: gheeLine ? gheeLine.id : "",
      tone: "production",
      notes: "وصفة تصنيع السمن الجاموسي من اللبن الجاموسي الخام.",
      inputs: gheeInputs.filter(Boolean),
      outputs: gheeOutputs.filter(Boolean),
      packaging: [],
      complete: gheeInputs.every(Boolean) && gheeOutputs.every(Boolean),
    },
  ];

  const existsById = (id) => {
    try {
      return Boolean(app.findRecordById("productionDetails", id));
    } catch (_) {
      return false;
    }
  };

  for (const seed of seeds) {
    if (!seed.complete || seed.inputs.length === 0 || seed.outputs.length === 0) continue;
    if (existsById(seed.id) || findByName("productionDetails", seed.name)) continue;

    const rec = new Record(pdCol);
    rec.set("id", seed.id);
    rec.set("name", seed.name);
    rec.set("input_items", seed.inputs);
    rec.set("output_items", seed.outputs);
    rec.set("packaging_items", seed.packaging);
    rec.set("production_line", seed.lineId);
    rec.set("tone", seed.tone);
    rec.set("notes", seed.notes);
    rec.set("is_active", true);
    app.save(rec);
  }
}, (app) => {
  const pdCol = app.findCollectionByNameOrId("productionDetails");
  if (!pdCol) return;
  // Rollback removes only records inserted by this migration (by stable ID),
  // including renamed seeds, while preserving user-created recipes that share
  // a stock name.
  const seededIds = ["messeedpd000001", "messeedpd000002"];
  for (const id of seededIds) {
    try {
      const rec = app.findRecordById("productionDetails", id);
      if (rec) app.delete(rec);
    } catch (_) {
      // not seeded / already gone
    }
  }
});
