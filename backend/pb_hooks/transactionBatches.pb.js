/// <reference path="../pb_data/types.d.ts" />

/**
 * Atomic, idempotent voucher endpoints sharing `dailyTransactions` as the single
 * accounting source of truth (one `transaction_number` per voucher).
 *
 * Endpoints:
 * - POST /api/transaction-batches
 *     mode: "create" (default) | "append"
 *     Supports `Idempotency-Key` header or `body.idempotencyKey`.
 * - PUT  /api/transaction-batches/{transactionNumber}
 *     Atomically edits a pure-draft voucher (header + lines) and optionally
 *     transitions the entire saved voucher to `targetStatus: "معتمد"`.
 * - POST /api/transaction-batches/{transactionNumber}/approve
 *     Atomically approves every draft line of a voucher inside one transaction.
 * - POST /api/transaction-batches/{transactionNumber}/cancel-draft
 *     Atomically cancels every draft line with a documented `cancel_reason`.
 */

routerAdd("POST", "/api/transaction-batches", (e) => {
  const helper = require(`${__hooks}/transactionBatchHelper.js`);
  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = (info && info.body) || {};
  const headers = (info && info.headers) || {};

  const mode = helper.normalizeText(body.mode) === "append" ? "append" : "create";
  const header = body.header && typeof body.header === "object" ? body.header : {};
  const rawLines = Array.isArray(body.lines) ? body.lines : [];

  if (!rawLines.length) {
    return e.json(400, { message: "قائمة بنود الفاتورة فارغة." });
  }

  const idempotencyKey = helper.extractIdempotencyKey(body, headers);
  if (idempotencyKey.length > 120) {
    return e.json(400, { message: "مفتاح عدم التكرار (idempotencyKey) طويل جداً (الحد الأقصى 120 حرفاً)." });
  }

  const mergedLines = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (!rawLines[i] || typeof rawLines[i] !== "object") {
      return e.json(400, {
        message: `بند غير صالح في السطر رقم ${i + 1}.`,
        lineIndex: i,
        lineNumber: i + 1,
      });
    }
    mergedLines.push(helper.mergeHeaderAndLine(header, rawLines[i]));
  }

  const explicitTxNumber = helper.normalizeText(
    helper.toWesternDigits(body.transactionNumber || body.transaction_number || header.transaction_number || "")
  );
  const requestedTxNumber = explicitTxNumber && explicitTxNumber.toUpperCase() !== "AUTO" ? explicitTxNumber : "";

  if (mode === "append" && !requestedTxNumber) {
    return e.json(400, { message: "رقم الفاتورة مطلوب عند إلحاق بنود بفاتورة قائمة." });
  }

  const canonicalPayload = {
    mode,
    transactionNumber: requestedTxNumber,
    lines: mergedLines.map(helper.canonicalizeLine),
  };
  const payloadHash = idempotencyKey ? $security.sha256(JSON.stringify(canonicalPayload)) : "";

  let replayResult = null;
  const created = [];
  let warnings = [];
  let assignedTxNumber = requestedTxNumber;

  try {
    $app.runInTransaction((txApp) => {
      if (idempotencyKey) {
        const existingReq = helper.findExistingVoucherRequest(txApp, idempotencyKey);
        if (existingReq) {
          replayResult = helper.buildReplayResponse(txApp, existingReq, payloadHash, idempotencyKey);
          return;
        }
      }

      helper.assertUniformVoucherHeader(mergedLines);

      const col = txApp.findCollectionByNameOrId("dailyTransactions");
      if (!col) throw new BadRequestError("جدول الحركات اليومية غير موجود.");

      if (mode === "create") {
        if (requestedTxNumber) {
          const dupes = txApp.findRecordsByFilter(
            "dailyTransactions",
            "transaction_number = {:num}",
            "",
            1,
            0,
            { num: requestedTxNumber }
          );
          if (dupes && dupes.length > 0) {
            throw {
              status: 400,
              message: `رقم الفاتورة "${requestedTxNumber}" مستخدم مسبقاً؛ اختر رقماً جديداً أو استخدم وضع إلحاق البنود.`,
            };
          }
          assignedTxNumber = requestedTxNumber;
        } else {
          assignedTxNumber = helper.generateNextTxNumber(txApp, mergedLines[0].transaction_date);
        }
      } else {
        const anyExisting = txApp.findRecordsByFilter(
          "dailyTransactions",
          "transaction_number = {:num}",
          "",
          1,
          0,
          { num: requestedTxNumber }
        );
        if (!anyExisting || anyExisting.length === 0) {
          throw {
            status: 404,
            message: `لم يتم العثور على فاتورة برقم "${requestedTxNumber}".`,
          };
        }
        const liveExisting = txApp.findRecordsByFilter(
          "dailyTransactions",
          "transaction_number = {:num} && status != 'ملغى'",
          "created,id",
          1,
          0,
          { num: requestedTxNumber }
        );
        if (!liveExisting || liveExisting.length === 0) {
          throw {
            status: 400,
            message: "لا يمكن إلحاق بنود بفاتورة ملغاة بالكامل ومغلقة؛ أنشئ فاتورة جديدة.",
          };
        }
        assignedTxNumber = requestedTxNumber;
      }

      const recordIds = [];
      for (let i = 0; i < mergedLines.length; i++) {
        const line = mergedLines[i];
        const rec = new Record(col);
        try {
          helper.applyRecordFields(rec, line, assignedTxNumber, line.status);
          txApp.save(rec);
        } catch (lineErr) {
          throw helper.buildVoucherLineError(lineErr, i);
        }
        recordIds.push(rec.id);
        created.push(rec.publicExport());
      }

      const { collectBatchNegativeStockWarnings } = require(`${__hooks}/stockWarningHelper.js`);
      const batchPayload = require(`${__hooks}/batchPayloadHelper.js`);
      warnings = batchPayload.boundWarnings(collectBatchNegativeStockWarnings(txApp, created));

      if (idempotencyKey) {
        const reqCol = txApp.findCollectionByNameOrId("voucherBatchRequests");
        if (!reqCol) {
          throw new BadRequestError("جدول تتبع عدم التكرار (voucherBatchRequests) غير موجود.");
        }
        const snapshotBytes = batchPayload.utf8ByteLength(JSON.stringify(created));
        const reqRec = new Record(reqCol);
        reqRec.set("idempotency_key", idempotencyKey);
        reqRec.set("payload_hash", payloadHash);
        reqRec.set("transaction_number", assignedTxNumber);
        reqRec.set("record_ids", recordIds);
        reqRec.set("response_snapshot", snapshotBytes <= batchPayload.MAX_SNAPSHOT_BYTES ? created : []);
        reqRec.set("warnings", warnings);
        reqRec.set("line_count", created.length);
        txApp.save(reqRec);
      }
    });
  } catch (err) {
    if (idempotencyKey && (!err || err.status !== 409)) {
      const winner = helper.findExistingVoucherRequest($app, idempotencyKey);
      if (winner) {
        const res = helper.buildReplayResponse($app, winner, payloadHash, idempotencyKey);
        return e.json(res.status, res.payload);
      }
    }
    const status = (err && err.status) || 400;
    return e.json(status, {
      message: (err && err.message) ? String(err.message) : "تعذر حفظ الفاتورة بسبب خطأ في الخادم.",
      code: err && err.code ? err.code : undefined,
      lineIndex: err && err.lineIndex !== undefined ? err.lineIndex : undefined,
      lineNumber: err && err.lineNumber !== undefined ? err.lineNumber : undefined,
      field: err && err.field ? err.field : undefined,
    });
  }

  if (replayResult) {
    return e.json(replayResult.status, replayResult.payload);
  }

  return e.json(200, {
    createdRecords: created,
    transactionNumber: assignedTxNumber,
    lineCount: created.length,
    warnings,
    idempotencyKey: idempotencyKey || undefined,
    replayed: false,
  });
});

routerAdd("PUT", "/api/transaction-batches/{transactionNumber}", (e) => {
  const helper = require(`${__hooks}/transactionBatchHelper.js`);
  const txNo = helper.normalizeText(helper.toWesternDigits(e.request.pathValue("transactionNumber")));
  if (!txNo) {
    return e.json(400, { message: "رقم الفاتورة مطلوب." });
  }

  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = (info && info.body) || {};
  const header = body.header && typeof body.header === "object" ? body.header : {};
  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const rawTargetStatus = body.targetStatus === undefined || body.targetStatus === null
    ? ""
    : helper.normalizeText(body.targetStatus);
  if (rawTargetStatus !== "" && rawTargetStatus !== "مسودة" && rawTargetStatus !== "معتمد") {
    return e.json(400, {
      message: "قيمة الحالة المستهدفة (targetStatus) غير صالحة؛ القيم المسموح بها هي \"مسودة\" أو \"معتمد\".",
    });
  }
  const targetStatus = rawTargetStatus || "مسودة";
  const expectedUpdatedMap = body.expectedUpdatedMap || null;

  if (!rawLines.length) {
    return e.json(400, { message: "يجب أن تحتوي الفاتورة على بند واحد على الأقل." });
  }

  const mergedLines = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (!rawLines[i] || typeof rawLines[i] !== "object") {
      return e.json(400, {
        message: `بند غير صالح في السطر رقم ${i + 1}.`,
        lineIndex: i,
        lineNumber: i + 1,
      });
    }
    mergedLines.push({
      ...helper.mergeHeaderAndLine(header, rawLines[i]),
      payloadIndex: i,
    });
  }

  let savedRecords = [];
  let deletedIds = [];
  let warnings = [];

  try {
    $app.runInTransaction((txApp) => {
      helper.assertUniformVoucherHeader(mergedLines);

      const existing = helper.paginateByFilter(
        txApp,
        "dailyTransactions",
        "transaction_number = {:num}",
        "created,id",
        { num: txNo }
      );
      if (!existing.length) {
        throw { status: 404, message: `لم يتم العثور على فاتورة برقم "${txNo}".` };
      }

      for (let i = 0; i < existing.length; i++) {
        const st = helper.normalizeText(existing[i].getString("status"));
        if (st !== "مسودة") {
          throw {
            status: 400,
            message: st === "معتمد"
              ? "لا يمكن تعديل فاتورة تحتوي على بنود معتمدة؛ لتصحيحها أنشئ حركات عكسية أو ألحق بنوداً جديدة فقط."
              : "لا يمكن تعديل فاتورة تحتوي على بنود ملغاة بالكامل أو جزئياً للحفاظ على مسار المراجعة.",
          };
        }
      }

      helper.assertExpectedUpdatedMap(existing, expectedUpdatedMap);

      const existingById = new Map();
      for (let i = 0; i < existing.length; i++) {
        existingById.set(existing[i].id, existing[i]);
      }

      const seenIds = new Set();
      const keptUpdates = [];
      const newCreates = [];

      for (let i = 0; i < mergedLines.length; i++) {
        const line = mergedLines[i];
        if (line.id) {
          if (!existingById.has(line.id)) {
            throw helper.buildVoucherLineError(
              { message: `البند رقم ${i + 1} لا ينتمي إلى هذه الفاتورة أو تم حذفه مسبقاً.` },
              i,
              line.id
            );
          }
          if (seenIds.has(line.id)) {
            throw helper.buildVoucherLineError(
              { message: `تم إرسال نفس معرّف البند مرتين في السطر رقم ${i + 1}.` },
              i,
              line.id
            );
          }
          seenIds.add(line.id);
          keptUpdates.push({ rec: existingById.get(line.id), line });
        } else {
          newCreates.push(line);
        }
      }

      // Step 1: Delete removed draft lines first so a removed canonical line
      // never conflicts with header updates on surviving lines.
      for (let i = 0; i < existing.length; i++) {
        const oldRec = existing[i];
        if (!seenIds.has(oldRec.id)) {
          txApp.delete(oldRec);
          deletedIds.push(oldRec.id);
        }
      }

      // Step 2: Update surviving lines sorted by (created, id) so the new
      // canonical line updates first while all lines remain draft (`مسودة`).
      keptUpdates.sort((a, b) => {
        const ka = helper.createdSortKey(a.rec);
        const kb = helper.createdSortKey(b.rec);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });

      const savedByPayloadIndex = new Map();
      for (let i = 0; i < keptUpdates.length; i++) {
        const { rec, line } = keptUpdates[i];
        try {
          helper.applyRecordFields(rec, line, txNo, "مسودة");
          txApp.save(rec);
        } catch (lineErr) {
          throw helper.buildVoucherLineError(lineErr, line.payloadIndex, rec.id);
        }
        savedByPayloadIndex.set(line.payloadIndex, rec);
      }

      // Step 3: Create new lines as drafts matching the updated canonical header.
      const col = txApp.findCollectionByNameOrId("dailyTransactions");
      for (let i = 0; i < newCreates.length; i++) {
        const line = newCreates[i];
        const rec = new Record(col);
        try {
          helper.applyRecordFields(rec, line, txNo, "مسودة");
          txApp.save(rec);
        } catch (lineErr) {
          throw helper.buildVoucherLineError(lineErr, line.payloadIndex);
        }
        savedByPayloadIndex.set(line.payloadIndex, rec);
      }

      // Step 4: If caller requested atomic save+approve, approve lines in the
      // original payload order so stock checks accumulate deterministically.
      if (targetStatus === "معتمد") {
        for (let i = 0; i < mergedLines.length; i++) {
          const rec = savedByPayloadIndex.get(i);
          if (!rec) continue;
          try {
            rec.set("status", "معتمد");
            txApp.save(rec);
          } catch (lineErr) {
            throw helper.buildVoucherLineError(lineErr, i, rec.id);
          }
        }
      }

      savedRecords = [];
      for (let i = 0; i < mergedLines.length; i++) {
        const rec = savedByPayloadIndex.get(i);
        if (rec) savedRecords.push(rec.publicExport());
      }
      if (targetStatus === "معتمد") {
        const { collectBatchNegativeStockWarnings } = require(`${__hooks}/stockWarningHelper.js`);
        warnings = collectBatchNegativeStockWarnings(txApp, savedRecords);
      }
    });
  } catch (err) {
    const status = (err && err.status) || 400;
    return e.json(status, {
      message: (err && err.message) ? String(err.message) : "تعذر تحديث الفاتورة بسبب خطأ في الخادم.",
      code: err && err.code ? err.code : undefined,
      lineIndex: err && err.lineIndex !== undefined ? err.lineIndex : undefined,
      lineNumber: err && err.lineNumber !== undefined ? err.lineNumber : undefined,
      recordId: err && err.recordId ? err.recordId : undefined,
      field: err && err.field ? err.field : undefined,
    });
  }

  return e.json(200, {
    records: savedRecords,
    deletedIds,
    transactionNumber: txNo,
    lineCount: savedRecords.length,
    status: targetStatus,
    warnings,
  });
});

routerAdd("POST", "/api/transaction-batches/{transactionNumber}/approve", (e) => {
  const helper = require(`${__hooks}/transactionBatchHelper.js`);
  const txNo = helper.normalizeText(helper.toWesternDigits(e.request.pathValue("transactionNumber")));
  if (!txNo) {
    return e.json(400, { message: "رقم الفاتورة مطلوب." });
  }

  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = (info && info.body) || {};
  const expectedUpdatedMap = body.expectedUpdatedMap || null;

  let approvedRecords = [];
  let warnings = [];

  try {
    $app.runInTransaction((txApp) => {
      const existing = helper.paginateByFilter(
        txApp,
        "dailyTransactions",
        "transaction_number = {:num}",
        "created,id",
        { num: txNo }
      );
      if (!existing.length) {
        throw { status: 404, message: `لم يتم العثور على فاتورة برقم "${txNo}".` };
      }

      const drafts = existing.filter(
        (rec) => helper.normalizeText(rec.getString("status")) === "مسودة"
      );
      if (!drafts.length) {
        throw { status: 400, message: "لا توجد بنود مسودة للاعتماد في هذه الفاتورة." };
      }

      helper.assertExpectedUpdatedMap(drafts, expectedUpdatedMap);

      drafts.sort((a, b) => {
        const ka = helper.createdSortKey(a);
        const kb = helper.createdSortKey(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });

      for (let i = 0; i < drafts.length; i++) {
        const rec = drafts[i];
        try {
          rec.set("status", "معتمد");
          txApp.save(rec);
        } catch (lineErr) {
          throw helper.buildVoucherLineError(lineErr, i, rec.id);
        }
        approvedRecords.push(rec.publicExport());
      }
      const { collectBatchNegativeStockWarnings } = require(`${__hooks}/stockWarningHelper.js`);
      warnings = collectBatchNegativeStockWarnings(txApp, approvedRecords);
    });
  } catch (err) {
    const status = (err && err.status) || 400;
    return e.json(status, {
      message: (err && err.message) ? String(err.message) : "تعذر اعتماد الفاتورة بسبب خطأ في الخادم.",
      code: err && err.code ? err.code : undefined,
      lineIndex: err && err.lineIndex !== undefined ? err.lineIndex : undefined,
      lineNumber: err && err.lineNumber !== undefined ? err.lineNumber : undefined,
      recordId: err && err.recordId ? err.recordId : undefined,
      field: err && err.field ? err.field : undefined,
    });
  }

  return e.json(200, {
    records: approvedRecords,
    transactionNumber: txNo,
    approvedCount: approvedRecords.length,
    warnings,
  });
});

routerAdd("POST", "/api/transaction-batches/{transactionNumber}/cancel-draft", (e) => {
  const helper = require(`${__hooks}/transactionBatchHelper.js`);
  const txNo = helper.normalizeText(helper.toWesternDigits(e.request.pathValue("transactionNumber")));
  if (!txNo) {
    return e.json(400, { message: "رقم الفاتورة مطلوب." });
  }

  const info = typeof e.requestInfo === "function" ? e.requestInfo() : e.requestInfo;
  const body = (info && info.body) || {};
  const cancelReason = helper.normalizeText(body.cancel_reason || body.cancelReason || "");
  const expectedUpdatedMap = body.expectedUpdatedMap || null;

  if (!cancelReason) {
    return e.json(400, { message: "يجب إدخال سبب الإلغاء الموثق." });
  }
  if (cancelReason.length > 500) {
    return e.json(400, { message: "سبب الإلغاء يجب ألا يتجاوز 500 حرف." });
  }

  let cancelledRecords = [];

  try {
    $app.runInTransaction((txApp) => {
      const existing = helper.paginateByFilter(
        txApp,
        "dailyTransactions",
        "transaction_number = {:num}",
        "created,id",
        { num: txNo }
      );
      if (!existing.length) {
        throw { status: 404, message: `لم يتم العثور على فاتورة برقم "${txNo}".` };
      }

      const hasApproved = existing.some(
        (rec) => helper.normalizeText(rec.getString("status")) === "معتمد"
      );
      if (hasApproved) {
        throw {
          status: 400,
          message: "لا يمكن إلغاء فاتورة تحتوي على بنود معتمدة؛ أنشئ حركات عكسية لإبطال أثرها.",
        };
      }

      const drafts = existing.filter(
        (rec) => helper.normalizeText(rec.getString("status")) === "مسودة"
      );
      if (!drafts.length) {
        throw { status: 400, message: "لا توجد بنود مسودة لإلغائها في هذه الفاتورة." };
      }

      helper.assertExpectedUpdatedMap(drafts, expectedUpdatedMap);

      for (let i = 0; i < drafts.length; i++) {
        const rec = drafts[i];
        try {
          rec.set("status", "ملغى");
          rec.set("cancel_reason", cancelReason);
          txApp.save(rec);
        } catch (lineErr) {
          throw helper.buildVoucherLineError(lineErr, i, rec.id);
        }
        cancelledRecords.push(rec.publicExport());
      }
    });
  } catch (err) {
    const status = (err && err.status) || 400;
    return e.json(status, {
      message: (err && err.message) ? String(err.message) : "تعذر إلغاء مسودة الفاتورة بسبب خطأ في الخادم.",
      code: err && err.code ? err.code : undefined,
      lineIndex: err && err.lineIndex !== undefined ? err.lineIndex : undefined,
      lineNumber: err && err.lineNumber !== undefined ? err.lineNumber : undefined,
      recordId: err && err.recordId ? err.recordId : undefined,
      field: err && err.field ? err.field : undefined,
    });
  }

  return e.json(200, {
    records: cancelledRecords,
    transactionNumber: txNo,
    cancelledCount: cancelledRecords.length,
  });
});

onBootstrap((e) => {
  e.next();
  const { runTransactionBatchRetention } = require(`${__hooks}/transactionBatchRetention.js`);
  runTransactionBatchRetention($app);
});

cronAdd("mes_prune_voucher_batch_requests", "15 3 * * *", () => {
  const { runTransactionBatchRetention } = require(`${__hooks}/transactionBatchRetention.js`);
  runTransactionBatchRetention($app);
});
