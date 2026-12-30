/// <reference path="../pb_data/types.d.ts" />

/**
 * Non-blocking negative-stock warning helper for `dailyTransactions`,
 * `transactionBatches`, and `productionBatches`.
 *
 * System policy: movements that drive a stock-holding location negative are
 * ALLOWED so operations never stall, and the caller receives structured
 * warnings to surface clearly to the user.
 */

function normalizeText(val) {
  return String(val || "").trim().replace(/\s+/g, " ");
}

function round6(val) {
  return Math.round(Number(val) * 1e6) / 1e6;
}

function extractIsoDate(val) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(normalizeText(val));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}

function isStockHoldingAccount(appCtx, accountRec) {
  if (!accountRec) return false;
  try {
    const setId = normalizeText(accountRec.getString("account_set"));
    if (!setId) return false;
    const setRec = appCtx.findRecordById("accountsSets", setId);
    const setCol = setRec.collection();
    if (setCol && setCol.fields.getByName("is_stock_holding")) {
      return setRec.getBool("is_stock_holding");
    }
    return ["مخزن", "منفذ بيع", "سيارة"].indexOf(normalizeText(setRec.getString("name"))) !== -1;
  } catch (_) {
    return false;
  }
}

function computeNegativeBalanceForPair(appCtx, { accountId, itemId, fromDateIso }) {
  const openingRow = new DynamicModel({ net_qty: "" });
  appCtx.db()
    .newQuery(
      "SELECT CAST(COALESCE(SUM(CASE WHEN to_account = {:wh} THEN total_quantity ELSE 0 END - CASE WHEN from_account = {:wh} THEN total_quantity ELSE 0 END), 0) AS TEXT) AS net_qty FROM dailyTransactions WHERE status = 'معتمد' AND item = {:itm} AND (from_account = {:wh} OR to_account = {:wh}) AND substr(transaction_date, 1, 10) < {:fromDate}"
    )
    .bind({ wh: accountId, itm: itemId, fromDate: fromDateIso })
    .one(openingRow);

  let running = round6(Number(openingRow.net_qty) || 0);

  const dayRows = arrayOf(
    new DynamicModel({ tx_day: "", delta: "" })
  );
  appCtx.db()
    .newQuery(
      "SELECT substr(transaction_date, 1, 10) AS tx_day, CAST(COALESCE(SUM(CASE WHEN to_account = {:wh} THEN total_quantity ELSE 0 END - CASE WHEN from_account = {:wh} THEN total_quantity ELSE 0 END), 0) AS TEXT) AS delta FROM dailyTransactions WHERE status = 'معتمد' AND item = {:itm} AND (from_account = {:wh} OR to_account = {:wh}) AND substr(transaction_date, 1, 10) >= {:fromDate} GROUP BY tx_day ORDER BY tx_day ASC"
    )
    .bind({ wh: accountId, itm: itemId, fromDate: fromDateIso })
    .all(dayRows);

  let firstNegativeDate = "";
  let lowestNegativeBalance = 0;

  for (let i = 0; i < dayRows.length; i++) {
    const r = dayRows[i];
    running = round6(running + (Number(r.delta) || 0));
    if (running < -0.0000005) {
      if (!firstNegativeDate) firstNegativeDate = String(r.tx_day || fromDateIso);
      if (running < lowestNegativeBalance) lowestNegativeBalance = running;
    }
  }

  if (!firstNegativeDate) return null;
  return {
    date: firstNegativeDate,
    balance: round6(lowestNegativeBalance),
    closingBalance: running,
  };
}

function collectBatchNegativeStockWarnings(appCtx, savedRecords) {
  const warnings = [];
  if (!appCtx || !Array.isArray(savedRecords) || savedRecords.length === 0) {
    return warnings;
  }

  const pairs = new Map();
  for (let i = 0; i < savedRecords.length; i++) {
    const rec = savedRecords[i];
    if (!rec) continue;
    const status = normalizeText(rec.status || (typeof rec.getString === "function" ? rec.getString("status") : ""));
    if (status !== "معتمد") continue;
    const fromId = normalizeText(rec.from_account || (typeof rec.getString === "function" ? rec.getString("from_account") : ""));
    const itemId = normalizeText(rec.item || (typeof rec.getString === "function" ? rec.getString("item") : ""));
    const txDate = extractIsoDate(rec.transaction_date || (typeof rec.getString === "function" ? rec.getString("transaction_date") : ""));
    if (!fromId || !itemId || !txDate) continue;

    const key = `${fromId}::${itemId}`;
    const existing = pairs.get(key);
    if (!existing || txDate < existing.fromDateIso) {
      pairs.set(key, { accountId: fromId, itemId, fromDateIso: txDate });
    }
  }

  pairs.forEach(({ accountId, itemId, fromDateIso }) => {
    try {
      const accountRec = appCtx.findRecordById("accounts", accountId);
      if (!isStockHoldingAccount(appCtx, accountRec)) return;

      const neg = computeNegativeBalanceForPair(appCtx, { accountId, itemId, fromDateIso });
      if (!neg) return;

      let itemName = itemId;
      try {
        itemName = normalizeText(appCtx.findRecordById("items", itemId).getString("name")) || itemId;
      } catch (_) {}
      const accountName = normalizeText(accountRec.getString("name")) || accountId;

      warnings.push({
        code: "NEGATIVE_STOCK",
        accountId,
        accountName,
        itemId,
        itemName,
        date: neg.date,
        balance: neg.balance,
        closingBalance: neg.closingBalance,
        message: `تنبيه رصيد سالب: أصبح رصيد "${itemName}" في "${accountName}" سالباً (${neg.balance}) بتاريخ ${neg.date}. تم السماح بالحركة مع التنبيه.`,
      });
    } catch (err) {
      appCtx.logger().warn("negative stock warning check skipped", "error", String(err));
    }
  });

  return warnings;
}

module.exports = {
  isStockHoldingAccount,
  computeNegativeBalanceForPair,
  collectBatchNegativeStockWarnings,
};
