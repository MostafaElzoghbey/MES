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

  const MIGRATION_KEY = "1796278800_seed_production_details";
  app.db()
    .newQuery(
      "CREATE TABLE IF NOT EXISTS _mes_seed_registry (migration TEXT NOT NULL, collection TEXT NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY (migration, collection, record_id))"
    )
    .execute();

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

    app.db()
      .newQuery(
        "INSERT OR IGNORE INTO _mes_seed_registry (migration, collection, record_id) VALUES ({:migration}, {:collection}, {:recordId})"
      )
      .bind({
        migration: MIGRATION_KEY,
        collection: "productionDetails",
        recordId: rec.id,
      })
      .execute();
  }
}, (app) => {
  const pdCol = app.findCollectionByNameOrId("productionDetails");
  if (!pdCol) return;
  const MIGRATION_KEY = "1796278800_seed_production_details";

  // Rollback deletes ONLY records recorded as inserted by this migration in
  // `_mes_seed_registry`, so operator-created recipes (even if reusing a fixed
  // ID or name after a skipped seed) are never deleted.
  const rows = arrayOf(new DynamicModel({ record_id: "" }));
  try {
    app.db()
      .newQuery(
        "SELECT record_id FROM _mes_seed_registry WHERE migration = {:migration} AND collection = {:collection}"
      )
      .bind({ migration: MIGRATION_KEY, collection: "productionDetails" })
      .all(rows);
  } catch (_) {
    // Registry absent means no ownership proof; delete nothing.
    return;
  }

  const isNotFoundErr = (err) => {
    const msg = String((err && err.message) || err || "").toLowerCase();
    return (
      msg.includes("no rows")
      || msg.includes("not found")
      || msg.includes("wasn't found")
      || msg.includes("doesn't exist")
    );
  };

  let firstDeleteError = null;
  for (const row of rows) {
    const id = String(row.record_id || "").trim();
    if (!id) continue;

    let rec = null;
    try {
      rec = app.findRecordById("productionDetails", id);
    } catch (err) {
      if (!isNotFoundErr(err)) {
        if (!firstDeleteError) firstDeleteError = err;
        continue;
      }
      rec = null;
    }

    if (rec) {
      try {
        app.delete(rec);
      } catch (err) {
        // Keep this record ID in `_mes_seed_registry` so a retry can still clean it up.
        if (!firstDeleteError) firstDeleteError = err;
        continue;
      }
    }

    app.db()
      .newQuery(
        "DELETE FROM _mes_seed_registry WHERE migration = {:migration} AND collection = {:collection} AND record_id = {:recordId}"
      )
      .bind({
        migration: MIGRATION_KEY,
        collection: "productionDetails",
        recordId: id,
      })
      .execute();
  }

  if (firstDeleteError) {
    throw firstDeleteError;
  }

  const remaining = new DynamicModel({ cnt: 0 });
  app.db()
    .newQuery("SELECT COUNT(*) AS cnt FROM _mes_seed_registry")
    .one(remaining);
  if (Number(remaining.cnt) === 0) {
    app.db().newQuery("DROP TABLE IF EXISTS _mes_seed_registry").execute();
  }
});
