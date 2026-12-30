/// <reference path="../pb_data/types.d.ts" />

/**
 * Atomic Unified Item Card endpoints:
 * - POST /api/items-with-units
 * - PUT  /api/items-with-units/{id}
 *
 * Saves `items` + base `itemUnitsRelations` + 0..N sub-unit relations inside
 * a single SQLite transaction so a failure on any unit rolls back everything.
 */

routerAdd("POST", "/api/items-with-units", (e) => {
  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = (info && info.body) || {};
  const { saveItemWithUnitsTransaction, extractBadRequestMessage } = require(`${__hooks}/itemBundleHelper.js`);

  try {
    const result = saveItemWithUnitsTransaction($app, {
      existingItemId: null,
      payload: body,
    });
    return e.json(200, result);
  } catch (err) {
    const badReqMsg = extractBadRequestMessage(err);
    if (badReqMsg) {
      return e.json(400, { message: badReqMsg });
    }
    return e.json(500, { message: "تعذر حفظ الصنف ووحداته بسبب خطأ غير متوقع في الخادم." });
  }
});

routerAdd("PUT", "/api/items-with-units/{id}", (e) => {
  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = (info && info.body) || {};
  const itemId = String(e.request.pathValue("id") || "").trim();

  if (!itemId) {
    return e.json(400, { message: "معرّف الصنف مطلوب." });
  }

  const { saveItemWithUnitsTransaction, extractBadRequestMessage } = require(`${__hooks}/itemBundleHelper.js`);

  try {
    const result = saveItemWithUnitsTransaction($app, {
      existingItemId: itemId,
      payload: body,
    });
    return e.json(200, result);
  } catch (err) {
    const badReqMsg = extractBadRequestMessage(err);
    if (badReqMsg) {
      return e.json(400, { message: badReqMsg });
    }
    return e.json(500, { message: "تعذر تحديث الصنف ووحداته بسبب خطأ غير متوقع في الخادم." });
  }
});

routerAdd("GET", "/api/item-unit-usage/{id}", (e) => {
  const itemId = String(e.request.pathValue("id") || "").trim();
  if (!itemId) {
    return e.json(400, { message: "معرّف الصنف مطلوب." });
  }

  const reasons = {};
  const markUsed = (unitId, reason) => {
    const uid = String(unitId || "").trim();
    if (!uid) return;
    if (!reasons[uid]) {
      reasons[uid] = reason;
    } else if (!reasons[uid].includes(reason)) {
      reasons[uid] = `${reasons[uid]} و${reason}`;
    }
  };

  const { isNotFoundError } = require(`${__hooks}/productionDetailRefs.js`);
  try {
    const txCol = $app.findCollectionByNameOrId("dailyTransactions");
    if (txCol) {
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const txRows = $app.findRecordsByFilter(
          "dailyTransactions",
          "item = {:itemId}",
          "id",
          pageSize,
          offset,
          { itemId }
        );
        for (const row of txRows) markUsed(row.getString("unit"), "حركات يومية");
        if (txRows.length < pageSize) break;
      }
    }
  } catch (err) {
    if (!isNotFoundError(err)) {
      return e.json(500, { message: "تعذر فحص استخدام الوحدات في سجل الحركات اليومية." });
    }
  }

  try {
    const pdCol = $app.findCollectionByNameOrId("productionDetails");
    if (pdCol) {
      const recipes = $app.findAllRecords(pdCol);
      const sections = ["input_items", "output_items", "packaging_items"];
      for (let r = 0; r < recipes.length; r++) {
        const rec = recipes[r];
        const recipeName = String(rec.getString("name") || "وصفة").trim();
        for (let s = 0; s < sections.length; s++) {
          const raw = String(rec.getString(sections[s]) || "").trim();
          if (!raw) continue;
          let list = [];
          try {
            list = JSON.parse(raw);
          } catch (_) {
            return e.json(500, {
              message: `تعذر فحص استخدام الوحدات في وصفة التصنيع "${recipeName}" لأن بياناتها تالفة.`,
            });
          }
          if (!Array.isArray(list)) {
            return e.json(500, {
              message: `تعذر فحص استخدام الوحدات في وصفة التصنيع "${recipeName}" لأن صيغتها غير صالحة.`,
            });
          }
          for (let j = 0; j < list.length; j++) {
            const line = list[j];
            if (line && String(line.item || "").trim() === itemId) {
              markUsed(line.unit, `وصفة "${recipeName}"`);
            }
          }
        }
      }
    }
  } catch (err) {
    if (!isNotFoundError(err)) {
      return e.json(500, { message: "تعذر فحص استخدام الوحدات في وصفات التصنيع." });
    }
  }

  return e.json(200, {
    usedUnitIds: Object.keys(reasons),
    reasons,
  });
});
