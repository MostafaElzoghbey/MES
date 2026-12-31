/// <reference path="../pb_data/types.d.ts" />

/**
 * Atomic, idempotent production-batch posting.
 *
 * POST /api/production-batches
 *   Headers: optional `Idempotency-Key`
 *   Body:    { idempotencyKey?: string, lines: [dailyTransactionBody, ...] }
 *
 * All lines (plus the optional `productionBatchRequests` idempotency record)
 * are created inside a single DB transaction, so a batch either posts
 * completely or rolls back completely.
 *
 * When `idempotencyKey` is supplied:
 * - Repeating the same request (e.g. after a lost response or timeout) returns
 *   the originally committed result with `replayed: true` and creates ZERO
 *   duplicate ledger movements.
 * - Reusing the same key with a different payload returns HTTP 409 Conflict.
 */
routerAdd("POST", "/api/production-batches", (e) => {
  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = info && info.body ? info.body : {};
  const headers = info && info.headers ? info.headers : {};
  const lines = Array.isArray(body.lines) ? body.lines : [];

  if (!lines.length) {
    return e.json(400, { message: "قائمة سطور دفعة الإنتاج فارغة." });
  }

  const text = (v) => String(v === null || v === undefined ? "" : v).trim();
  const headerKey =
    headers.idempotency_key
    || headers["idempotency-key"]
    || headers["Idempotency-Key"]
    || headers["IDEMPOTENCY-KEY"]
    || "";
  const idempotencyKey = text(body.idempotencyKey || headerKey);

  if (idempotencyKey.length > 120) {
    return e.json(400, { message: "مفتاح عدم التكرار (idempotencyKey) طويل جداً (الحد الأقصى 120 حرفاً)." });
  }

  const canonicalLines = [];
  for (const line of lines) {
    if (!line || typeof line !== "object") {
      return e.json(400, { message: "سطر غير صالح في دفعة الإنتاج." });
    }
    canonicalLines.push({
      transaction_date: text(line.transaction_date),
      transaction_type: text(line.transaction_type),
      from_account: text(line.from_account),
      to_account: text(line.to_account),
      item: text(line.item),
      unit: text(line.unit),
      quantity: line.quantity === undefined || line.quantity === null ? "" : Number(line.quantity),
      price_list: text(line.price_list) || "يدوي",
      unit_price: line.unit_price === undefined || line.unit_price === null ? 0 : Number(line.unit_price),
      status: text(line.status) || "معتمد",
      notes: text(line.notes),
    });
  }
  const payloadHash = idempotencyKey ? $security.sha256(JSON.stringify(canonicalLines)) : "";

  const parseJsonList = (rec, field) => {
    const raw = text(rec.getString(field));
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  };

  const buildReplayResponse = (targetApp, existingReq) => {
    if (existingReq.getString("payload_hash") !== payloadHash) {
      return {
        status: 409,
        payload: {
          message: "تم استخدام مفتاح عدم التكرار مسبقاً لدفعة إنتاج مختلفة. أعد تحميل الدفعة أو ابدأ دفعة جديدة.",
          code: "IDEMPOTENCY_KEY_MISMATCH",
        },
      };
    }

    const txNumbers = parseJsonList(existingReq, "transaction_numbers");
    const snapshotRecords = parseJsonList(existingReq, "response_snapshot");
    let replayedRecords = snapshotRecords;

    if (replayedRecords.length === 0) {
      const recordIds = parseJsonList(existingReq, "record_ids");
      replayedRecords = [];
      for (const id of recordIds) {
        const cleanId = text(id);
        if (!cleanId) continue;
        try {
          const rec = targetApp.findRecordById("dailyTransactions", cleanId);
          if (rec) replayedRecords.push(rec.publicExport());
        } catch (_) {
          // Legacy row without snapshot where the record was deleted later.
        }
      }
    }

    return {
      status: 200,
      payload: {
        createdRecords: replayedRecords,
        transactionNumbers: txNumbers,
        groupCount: Number(existingReq.get("group_count")) || txNumbers.length,
        warnings: parseJsonList(existingReq, "warnings"),
        idempotencyKey,
        replayed: true,
      },
    };
  };

  const findExistingRequest = (targetApp, key) => {
    if (!key) return null;
    try {
      return targetApp.findFirstRecordByData("productionBatchRequests", "idempotency_key", key);
    } catch (_) {
      return null;
    }
  };

  const created = [];
  const transactionNumbers = [];
  let warnings = [];
  let replayResult = null;

  try {
    $app.runInTransaction((txApp) => {
      if (idempotencyKey) {
        const existingReq = findExistingRequest(txApp, idempotencyKey);
        if (existingReq) {
          replayResult = buildReplayResponse(txApp, existingReq);
          return;
        }
      }

      const col = txApp.findCollectionByNameOrId("dailyTransactions");
      if (!col) throw new BadRequestError("جدول الحركات اليومية غير موجود.");

      // Preserve original request order (e.g. inputs -> outputs -> packaging)
      // so later lines can consume stock credited by earlier lines, while
      // still assigning one shared OP number per unique header tuple.
      const txNumberByHeader = new Map();
      const recordIds = [];
      for (const line of lines) {
        const headerKey = [
          text(line.transaction_date),
          text(line.transaction_type),
          text(line.from_account),
          text(line.to_account),
        ].join("::");
        const existingTxNumber = txNumberByHeader.get(headerKey);
        const isFirstForHeader = !existingTxNumber;

        const rec = new Record(col);
        rec.set("transaction_date", text(line.transaction_date));
        rec.set("transaction_number", isFirstForHeader ? "AUTO" : existingTxNumber);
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

        if (isFirstForHeader) {
          const assigned = text(rec.getString("transaction_number"));
          if (assigned && assigned !== "AUTO") {
            txNumberByHeader.set(headerKey, assigned);
            transactionNumbers.push(assigned);
          }
        }
        recordIds.push(rec.id);
        created.push(rec.publicExport());
      }

      const { collectBatchNegativeStockWarnings } = require(`${__hooks}/stockWarningHelper.js`);
      const batchPayload = require(`${__hooks}/batchPayloadHelper.js`);
      warnings = batchPayload.boundWarnings(collectBatchNegativeStockWarnings(txApp, created));

      if (idempotencyKey) {
        const reqCol = txApp.findCollectionByNameOrId("productionBatchRequests");
        if (!reqCol) {
          throw new BadRequestError("جدول تتبع عدم التكرار (productionBatchRequests) غير موجود.");
        }
        const snapshotBytes = batchPayload.utf8ByteLength(JSON.stringify(created));
        const reqRec = new Record(reqCol);
        reqRec.set("idempotency_key", idempotencyKey);
        reqRec.set("payload_hash", payloadHash);
        reqRec.set("transaction_numbers", transactionNumbers);
        reqRec.set("record_ids", recordIds);
        // Only store the inline snapshot when it fits the UTF-8 byte cap;
        // oversized batches still commit idempotently and replay via record_ids.
        reqRec.set("response_snapshot", snapshotBytes <= batchPayload.MAX_SNAPSHOT_BYTES ? created : []);
        reqRec.set("warnings", warnings);
        reqRec.set("group_count", transactionNumbers.length);
        txApp.save(reqRec);
      }
    });
  } catch (err) {
    if (idempotencyKey) {
      const winner = findExistingRequest($app, idempotencyKey);
      if (winner) {
        const res = buildReplayResponse($app, winner);
        return e.json(res.status, res.payload);
      }
    }
    const message =
      err && err.message ? String(err.message) : "تعذر حفظ دفعة الإنتاج بسبب خطأ في الخادم.";
    return e.json(400, { message });
  }

  if (replayResult) {
    return e.json(replayResult.status, replayResult.payload);
  }

  return e.json(200, {
    createdRecords: created,
    transactionNumbers,
    groupCount: transactionNumbers.length,
    warnings,
    idempotencyKey: idempotencyKey || undefined,
    replayed: false,
  });
});

onBootstrap((e) => {
  e.next();
  const { runProductionBatchRetention } = require(`${__hooks}/productionBatchRetention.js`);
  runProductionBatchRetention($app);
});

cronAdd("mes_prune_production_batch_requests", "0 3 * * *", () => {
  const { runProductionBatchRetention } = require(`${__hooks}/productionBatchRetention.js`);
  runProductionBatchRetention($app);
});
