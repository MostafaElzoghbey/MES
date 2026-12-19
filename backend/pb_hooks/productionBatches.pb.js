/// <reference path="../pb_data/types.d.ts" />

/**
 * Atomic production-batch posting.
 *
 * POST /api/production-batches  { lines: [dailyTransactionBody, ...] }
 *
 * All lines are created inside a single DB transaction, so a batch either
 * posts completely or not at all (no partially-posted production runs).
 * Lines sharing the same header (date + type + from/to accounts) form one
 * transaction-number group: the first line is created with "AUTO" and the
 * server assigns the OP number, which the remaining group lines reuse —
 * the same grouping the frontend applied sequentially before.
 *
 * Each record still passes through the dailyTransactions validation hooks
 * inside the transaction, so stock/account-set rules are enforced by the
 * server exactly as for single-record creates.
 */
routerAdd("POST", "/api/production-batches", (e) => {
  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = info && info.body ? info.body : {};
  const lines = Array.isArray(body.lines) ? body.lines : [];

  if (!lines.length) {
    return e.json(400, { message: "قائمة سطور دفعة الإنتاج فارغة." });
  }

  const text = (v) => String(v === null || v === undefined ? "" : v).trim();
  const created = [];
  const transactionNumbers = [];

  try {
    $app.runInTransaction((txApp) => {
      const col = txApp.findCollectionByNameOrId("dailyTransactions");
      if (!col) throw new BadRequestError("جدول الحركات اليومية غير موجود.");

      const groups = new Map();
      for (const line of lines) {
        if (!line || typeof line !== "object") {
          throw new BadRequestError("سطر غير صالح في دفعة الإنتاج.");
        }
        const key = [
          text(line.transaction_date),
          text(line.transaction_type),
          text(line.from_account),
          text(line.to_account),
        ].join("::");
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(line);
      }

      for (const groupLines of groups.values()) {
        let groupTxNumber = "AUTO";
        for (let i = 0; i < groupLines.length; i++) {
          const line = groupLines[i];
          const rec = new Record(col);
          rec.set("transaction_date", text(line.transaction_date));
          rec.set("transaction_number", i === 0 ? "AUTO" : groupTxNumber);
          rec.set("transaction_type", text(line.transaction_type));
          rec.set("from_account", text(line.from_account));
          rec.set("to_account", text(line.to_account));
          rec.set("item", text(line.item));
          rec.set("unit", text(line.unit));
          rec.set("quantity", line.quantity);
          rec.set("price_list", text(line.price_list) || "يدوي");
          rec.set("unit_price", line.unit_price === undefined ? 0 : line.unit_price);
          rec.set("status", text(line.status) || "معتمد");
          rec.set("notes", text(line.notes));
          txApp.save(rec);

          if (i === 0) {
            groupTxNumber = text(rec.getString("transaction_number")) || "AUTO";
            if (groupTxNumber !== "AUTO") transactionNumbers.push(groupTxNumber);
          }
          created.push(rec.publicExport());
        }
      }
    });
  } catch (err) {
    const message =
      err && err.message ? String(err.message) : "تعذر حفظ دفعة الإنتاج بسبب خطأ في الخادم.";
    return e.json(400, { message });
  }

  return e.json(200, {
    createdRecords: created,
    transactionNumbers,
    groupCount: transactionNumbers.length,
  });
});
