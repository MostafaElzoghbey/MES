/// <reference path="../pb_data/types.d.ts" />

/**
 * High-speed SQLite aggregate helper for keeping `reorderLevels.current_stock`
 * synchronized with `dailyTransactions` without loading thousands of Record
 * structs into the Goja VM on every insert/update/delete.
 */

function round6(v) {
  return Math.round(Number(v) * 1e6) / 1e6;
}

function syncReorderPair(appCtx, whId, itemId) {
  if (!whId || !itemId || !appCtx) return;
  let reorders = [];
  try {
    reorders = appCtx.findRecordsByFilter(
      "reorderLevels",
      "warehouse = {:wh} && item = {:itm}",
      "",
      5,
      0,
      { wh: whId, itm: itemId }
    );
  } catch (_) {
    return;
  }
  if (!reorders || reorders.length === 0) return;

  const row = new DynamicModel({ net_qty: "" });
  appCtx.db()
    .newQuery(
      "SELECT CAST(COALESCE(SUM(CASE WHEN to_account = {:wh} THEN total_quantity ELSE 0 END - CASE WHEN from_account = {:wh} THEN total_quantity ELSE 0 END), 0) AS TEXT) AS net_qty FROM dailyTransactions WHERE status = 'معتمد' AND item = {:itm} AND (from_account = {:wh} OR to_account = {:wh})"
    )
    .bind({ wh: whId, itm: itemId })
    .one(row);

  const baseNet = Number(row.net_qty) || 0;

  for (let i = 0; i < reorders.length; i++) {
    const rl = reorders[i];
    const rlUnit = rl.getString("unit");
    let factor = 1;
    if (rlUnit) {
      const rels = appCtx.findRecordsByFilter(
        "itemUnitsRelations",
        "item = {:itm} && unit = {:unit}",
        "",
        2,
        0,
        { itm: itemId, unit: rlUnit }
      );
      if (rels.length > 0 && Number(rels[0].get("conversion_factor")) > 0) {
        factor = Number(rels[0].get("conversion_factor"));
      }
    }
    rl.set("current_stock", round6(baseNet / factor));
    appCtx.save(rl);
  }
}

module.exports = {
  syncReorderPair,
};
