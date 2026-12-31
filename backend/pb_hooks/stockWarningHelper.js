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

function isStockHoldingSetRec(setRec) {
  if (!setRec) return false;
  try {
    const setCol = setRec.collection();
    if (setCol && setCol.fields.getByName("is_stock_holding")) {
      return setRec.getBool("is_stock_holding");
    }
    return ["مخزن", "منفذ بيع", "سيارة"].indexOf(normalizeText(setRec.getString("name"))) !== -1;
  } catch (_) {
    return false;
  }
}

function isStockHoldingAccount(appCtx, accountRec) {
  if (!accountRec) return false;
  try {
    const setId = normalizeText(accountRec.getString("account_set"));
    if (!setId) return false;
    const setRec = appCtx.findRecordById("accountsSets", setId);
    return isStockHoldingSetRec(setRec);
  } catch (_) {
    return false;
  }
}

function evaluateNegativeFromTimeline(openingQty, dayDeltasAsc, fromDateIso) {
  let running = round6(openingQty);
  let firstNegativeDate = "";
  let firstNegativeBalance = 0;
  let lowestNegativeDate = "";
  let lowestNegativeBalance = 0;

  for (let i = 0; i < dayDeltasAsc.length; i++) {
    const entry = dayDeltasAsc[i];
    if (entry.txDay < fromDateIso) {
      running = round6(running + entry.delta);
      continue;
    }
    running = round6(running + entry.delta);
    if (running < -0.0000005) {
      if (!firstNegativeDate) {
        firstNegativeDate = entry.txDay || fromDateIso;
        firstNegativeBalance = running;
      }
      if (!lowestNegativeDate || running < lowestNegativeBalance) {
        lowestNegativeDate = entry.txDay || fromDateIso;
        lowestNegativeBalance = running;
      }
    }
  }

  if (!firstNegativeDate) return null;
  return {
    date: firstNegativeDate,
    balance: round6(firstNegativeBalance),
    minDate: lowestNegativeDate,
    minBalance: round6(lowestNegativeBalance),
    closingBalance: running,
  };
}

function computeNegativeBalanceForPair(appCtx, { accountId, itemId, fromDateIso }) {
  const openingRow = new DynamicModel({ net_qty: "" });
  appCtx.db()
    .newQuery(
      "SELECT CAST(COALESCE(SUM(CASE WHEN to_account = {:wh} THEN total_quantity ELSE 0 END - CASE WHEN from_account = {:wh} THEN total_quantity ELSE 0 END), 0) AS TEXT) AS net_qty FROM dailyTransactions WHERE status = 'معتمد' AND item = {:itm} AND (from_account = {:wh} OR to_account = {:wh}) AND substr(transaction_date, 1, 10) < {:fromDate}"
    )
    .bind({ wh: accountId, itm: itemId, fromDate: fromDateIso })
    .one(openingRow);

  const dayRows = arrayOf(new DynamicModel({ tx_day: "", delta: "" }));
  appCtx.db()
    .newQuery(
      "SELECT substr(transaction_date, 1, 10) AS tx_day, CAST(COALESCE(SUM(CASE WHEN to_account = {:wh} THEN total_quantity ELSE 0 END - CASE WHEN from_account = {:wh} THEN total_quantity ELSE 0 END), 0) AS TEXT) AS delta FROM dailyTransactions WHERE status = 'معتمد' AND item = {:itm} AND (from_account = {:wh} OR to_account = {:wh}) AND substr(transaction_date, 1, 10) >= {:fromDate} GROUP BY tx_day ORDER BY tx_day ASC"
    )
    .bind({ wh: accountId, itm: itemId, fromDate: fromDateIso })
    .all(dayRows);

  const timeline = [];
  for (let i = 0; i < dayRows.length; i++) {
    timeline.push({
      txDay: String(dayRows[i].tx_day || fromDateIso),
      delta: Number(dayRows[i].delta) || 0,
    });
  }
  return evaluateNegativeFromTimeline(Number(openingRow.net_qty) || 0, timeline, fromDateIso);
}

function makeInClause(prefix, values, params) {
  const placeholders = [];
  for (let i = 0; i < values.length; i++) {
    const key = `${prefix}_${i}`;
    params[key] = values[i];
    placeholders.push(`{:${key}}`);
  }
  return placeholders.join(", ");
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

  if (pairs.size === 0) return warnings;

  // Resolve stock-holding accounts and account sets once per unique ID.
  const accountCache = new Map();
  const setCache = new Map();
  const eligiblePairs = [];
  const itemSet = new Set();
  const accountSet = new Set();

  pairs.forEach((pair) => {
    try {
      let accRec = accountCache.get(pair.accountId);
      if (accRec === undefined) {
        accRec = appCtx.findRecordById("accounts", pair.accountId) || null;
        accountCache.set(pair.accountId, accRec);
      }
      if (!accRec) return;
      const setId = normalizeText(accRec.getString("account_set"));
      let isStock = false;
      if (setId) {
        let cachedSet = setCache.get(setId);
        if (cachedSet === undefined) {
          try {
            const setRec = appCtx.findRecordById("accountsSets", setId);
            cachedSet = isStockHoldingSetRec(setRec);
          } catch (_) {
            cachedSet = false;
          }
          setCache.set(setId, cachedSet);
        }
        isStock = cachedSet;
      }
      if (!isStock) return;
      eligiblePairs.push(pair);
      itemSet.add(pair.itemId);
      accountSet.add(pair.accountId);
    } catch (err) {
      appCtx.logger().warn("negative stock account check skipped", "error", String(err));
    }
  });

  if (eligiblePairs.length === 0) return warnings;

  const accountIds = Array.from(accountSet);
  const itemIds = Array.from(itemSet);
  const CHUNK_SIZE = 200;

  // Batch aggregate ledger movements across chunks to avoid N+1 SQLite scans.
  const openingByKey = new Map();
  const dailyMapByKey = new Map();

  let minFromDate = eligiblePairs[0].fromDateIso;
  for (let i = 1; i < eligiblePairs.length; i++) {
    if (eligiblePairs[i].fromDateIso < minFromDate) {
      minFromDate = eligiblePairs[i].fromDateIso;
    }
  }

  const addDelta = (map, key, qty) => {
    map.set(key, round6((map.get(key) || 0) + qty));
  };

  const addDayDelta = (pairKey, txDay, qty) => {
    let dayMap = dailyMapByKey.get(pairKey);
    if (!dayMap) {
      dayMap = new Map();
      dailyMapByKey.set(pairKey, dayMap);
    }
    dayMap.set(txDay, round6((dayMap.get(txDay) || 0) + qty));
  };

  try {
    for (let aOff = 0; aOff < accountIds.length; aOff += CHUNK_SIZE) {
      const accChunk = accountIds.slice(aOff, aOff + CHUNK_SIZE);
      const accChunkSet = new Set(accChunk);

      for (let iOff = 0; iOff < itemIds.length; iOff += CHUNK_SIZE) {
        const itmChunk = itemIds.slice(iOff, iOff + CHUNK_SIZE);

        const openParams = { minDate: minFromDate };
        const openItemSql = makeInClause("itm", itmChunk, openParams);
        const openAccSql = makeInClause("acc", accChunk, openParams);

        const openRows = arrayOf(
          new DynamicModel({ item: "", from_account: "", to_account: "", qty: "" })
        );
        appCtx.db()
          .newQuery(
            `SELECT item, from_account, to_account, CAST(COALESCE(SUM(total_quantity), 0) AS TEXT) AS qty FROM dailyTransactions WHERE status = 'معتمد' AND item IN (${openItemSql}) AND (from_account IN (${openAccSql}) OR to_account IN (${openAccSql})) AND substr(transaction_date, 1, 10) < {:minDate} GROUP BY item, from_account, to_account`
          )
          .bind(openParams)
          .all(openRows);

        for (let r = 0; r < openRows.length; r++) {
          const row = openRows[r];
          const qty = Number(row.qty) || 0;
          if (!qty) continue;
          const itm = String(row.item || "");
          const toAcc = String(row.to_account || "");
          const fromAcc = String(row.from_account || "");
          if (accChunkSet.has(toAcc)) addDelta(openingByKey, `${toAcc}::${itm}`, qty);
          if (accChunkSet.has(fromAcc)) addDelta(openingByKey, `${fromAcc}::${itm}`, -qty);
        }

        const dayParams = { minDate: minFromDate };
        const dayItemSql = makeInClause("itm", itmChunk, dayParams);
        const dayAccSql = makeInClause("acc", accChunk, dayParams);

        const dayRows = arrayOf(
          new DynamicModel({ tx_day: "", item: "", from_account: "", to_account: "", qty: "" })
        );
        appCtx.db()
          .newQuery(
            `SELECT substr(transaction_date, 1, 10) AS tx_day, item, from_account, to_account, CAST(COALESCE(SUM(total_quantity), 0) AS TEXT) AS qty FROM dailyTransactions WHERE status = 'معتمد' AND item IN (${dayItemSql}) AND (from_account IN (${dayAccSql}) OR to_account IN (${dayAccSql})) AND substr(transaction_date, 1, 10) >= {:minDate} GROUP BY tx_day, item, from_account, to_account ORDER BY tx_day ASC`
          )
          .bind(dayParams)
          .all(dayRows);

        for (let r = 0; r < dayRows.length; r++) {
          const row = dayRows[r];
          const qty = Number(row.qty) || 0;
          if (!qty) continue;
          const txDay = String(row.tx_day || minFromDate);
          const itm = String(row.item || "");
          const toAcc = String(row.to_account || "");
          const fromAcc = String(row.from_account || "");
          if (accChunkSet.has(toAcc)) addDayDelta(`${toAcc}::${itm}`, txDay, qty);
          if (accChunkSet.has(fromAcc)) addDayDelta(`${fromAcc}::${itm}`, txDay, -qty);
        }
      }
    }
  } catch (err) {
    appCtx.logger().warn("negative stock batch aggregate failed", "error", String(err));
    return warnings;
  }

  const itemNameCache = new Map();
  for (let i = 0; i < eligiblePairs.length; i++) {
    const { accountId, itemId, fromDateIso } = eligiblePairs[i];
    const key = `${accountId}::${itemId}`;
    const opening = openingByKey.get(key) || 0;
    const dayMap = dailyMapByKey.get(key);
    const dayList = [];
    if (dayMap) {
      dayMap.forEach((delta, txDay) => {
        dayList.push({ txDay, delta });
      });
      dayList.sort((a, b) => (a.txDay < b.txDay ? -1 : a.txDay > b.txDay ? 1 : 0));
    }

    const neg = evaluateNegativeFromTimeline(opening, dayList, fromDateIso);
    if (!neg) continue;

    let itemName = itemNameCache.get(itemId);
    if (itemName === undefined) {
      itemName = itemId;
      try {
        itemName = normalizeText(appCtx.findRecordById("items", itemId).getString("name")) || itemId;
      } catch (_) {}
      itemNameCache.set(itemId, itemName);
    }
    const accountRec = accountCache.get(accountId);
    const accountName = accountRec ? (normalizeText(accountRec.getString("name")) || accountId) : accountId;

    const minSuffix =
      neg.minDate && (neg.minDate !== neg.date || neg.minBalance !== neg.balance)
        ? ` (أدنى رصيد: ${neg.minBalance} بتاريخ ${neg.minDate})`
        : "";

    warnings.push({
      code: "NEGATIVE_STOCK",
      accountId,
      accountName,
      itemId,
      itemName,
      date: neg.date,
      balance: neg.balance,
      minDate: neg.minDate,
      minBalance: neg.minBalance,
      closingBalance: neg.closingBalance,
      message: `تنبيه رصيد سالب: أصبح رصيد "${itemName}" في "${accountName}" سالباً (${neg.balance}) بتاريخ ${neg.date}${minSuffix}. تم السماح بالحركة مع التنبيه.`,
    });
  }

  return warnings;
}

module.exports = {
  isStockHoldingAccount,
  computeNegativeBalanceForPair,
  collectBatchNegativeStockWarnings,
};
