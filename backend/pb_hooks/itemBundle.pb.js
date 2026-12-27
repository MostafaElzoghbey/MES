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

  try {
    const { saveItemWithUnitsTransaction } = require(`${__hooks}/itemBundleHelper.js`);
    const result = saveItemWithUnitsTransaction($app, {
      existingItemId: null,
      payload: body,
    });
    return e.json(200, result);
  } catch (err) {
    const message =
      err && err.message ? String(err.message) : "تعذر حفظ الصنف ووحداته بسبب خطأ في الخادم.";
    return e.json(400, { message });
  }
});

routerAdd("PUT", "/api/items-with-units/{id}", (e) => {
  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = (info && info.body) || {};
  const itemId = String(e.request.pathValue("id") || "").trim();

  if (!itemId) {
    return e.json(400, { message: "معرّف الصنف مطلوب." });
  }

  try {
    const { saveItemWithUnitsTransaction } = require(`${__hooks}/itemBundleHelper.js`);
    const result = saveItemWithUnitsTransaction($app, {
      existingItemId: itemId,
      payload: body,
    });
    return e.json(200, result);
  } catch (err) {
    const message =
      err && err.message ? String(err.message) : "تعذر تحديث الصنف ووحداته بسبب خطأ في الخادم.";
    return e.json(400, { message });
  }
});
