/// <reference path="../pb_data/types.d.ts" />

/**
 * Shared helpers for atomic voucher batch endpoints (`transactionBatches.pb.js`).
 * Loaded via `require(`${__hooks}/transactionBatchHelper.js`)` because PocketBase
 * Goja executes each hook callback in an isolated VM pool.
 */

function text(val) {
  return String(val === null || val === undefined ? "" : val).trim();
}

function normalizeText(val) {
  return text(val).replace(/\s+/g, " ");
}

function toWesternDigits(val) {
  return String(val === null || val === undefined ? "" : val)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function extractIsoDate(val) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(toWesternDigits(normalizeText(val)));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}

function extractIdempotencyKey(body, headers) {
  const h = headers || {};
  const headerKey =
    h.idempotency_key
    || h["idempotency-key"]
    || h["Idempotency-Key"]
    || h["IDEMPOTENCY-KEY"]
    || "";
  return text((body && body.idempotencyKey) || headerKey);
}

function paginateByFilter(targetApp, collectionName, filter, sort, params) {
  const all = [];
  const pageSize = 1000;
  let offset = 0;
  while (true) {
    const batch = targetApp.findRecordsByFilter(
      collectionName,
      filter,
      sort || "id",
      pageSize,
      offset,
      params || {}
    );
    if (!batch || batch.length === 0) break;
    for (let i = 0; i < batch.length; i++) all.push(batch[i]);
    if (batch.length < pageSize) break;
    offset += batch.length;
  }
  return all;
}

function generateNextTxNumber(targetApp, rawDate) {
  const isoDate = extractIsoDate(rawDate);
  if (!isoDate) {
    throw new BadRequestError("تاريخ الفاتورة مطلوب بصيغة صالحة (YYYY-MM-DD).");
  }
  const compactDate = isoDate.replace(/-/g, "");
  const prefix = `OP-${compactDate}-`;
  const existing = paginateByFilter(
    targetApp,
    "dailyTransactions",
    "transaction_number ~ {:prefix}",
    "id",
    { prefix }
  );
  let maxSeq = 0;
  for (let i = 0; i < existing.length; i++) {
    const numStr = normalizeText(toWesternDigits(existing[i].getString("transaction_number")));
    if (numStr.indexOf(prefix) === 0) {
      const tail = numStr.slice(prefix.length);
      if (/^\d+$/.test(tail)) {
        const parsedSeq = parseInt(tail, 10);
        if (Number.isFinite(parsedSeq) && parsedSeq > maxSeq) {
          maxSeq = parsedSeq;
        }
      }
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, "0")}`;
}

function createdSortKey(rec) {
  const created = normalizeText(rec.getString("created")) || "9999-12-31T23:59:59.000Z";
  return `${created}|${normalizeText(rec.id)}`;
}

function timestampsMatch(expectedRaw, storedRaw) {
  const expected = normalizeText(expectedRaw);
  const stored = normalizeText(storedRaw);
  if (!stored) return true;
  if (!expected) return false;
  const expectedMs = Date.parse(expected);
  const storedMs = Date.parse(stored);
  if (Number.isFinite(expectedMs) && Number.isFinite(storedMs)) {
    return expectedMs === storedMs;
  }
  return expected === stored;
}

function assertExpectedUpdatedMap(records, expectedMap) {
  if (!expectedMap || typeof expectedMap !== "object" || Array.isArray(expectedMap)) {
    return;
  }
  const expectedIds = Object.keys(expectedMap).filter((k) => text(k));
  const actualIds = records.map((r) => r.id);
  const actualSet = new Set(actualIds);
  const expectedSet = new Set(expectedIds);

  if (expectedIds.length !== actualIds.length) {
    throw {
      status: 409,
      code: "VERSION_CONFLICT",
      message: "تغيرت بنود هذه الفاتورة منذ فتحها (أُضيفت أو حُذفت بنود)؛ أعد تحميل الفاتورة ومراجعتها قبل الحفظ.",
    };
  }
  for (let i = 0; i < actualIds.length; i++) {
    const id = actualIds[i];
    if (!expectedSet.has(id)) {
      throw {
        status: 409,
        code: "VERSION_CONFLICT",
        message: "تغيرت بنود هذه الفاتورة منذ فتحها؛ أعد تحميل الفاتورة ومراجعتها قبل الحفظ.",
      };
    }
    if (!timestampsMatch(expectedMap[id], records[i].getString("updated"))) {
      throw {
        status: 409,
        code: "VERSION_CONFLICT",
        message: "تم تعديل أحد بنود هذه الفاتورة من جلسة أخرى؛ أعد تحميل الفاتورة ومراجعة النسخة الحالية قبل الحفظ.",
      };
    }
  }
  for (let i = 0; i < expectedIds.length; i++) {
    if (!actualSet.has(expectedIds[i])) {
      throw {
        status: 409,
        code: "VERSION_CONFLICT",
        message: "تم حذف أحد بنود هذه الفاتورة من جلسة أخرى؛ أعد تحميل الفاتورة قبل الحفظ.",
      };
    }
  }
}

function inferErrorField(message) {
  const msg = String(message || "");
  if (msg.indexOf("رصيد") !== -1 || msg.indexOf("الكمية") !== -1) return "quantity";
  if (msg.indexOf("سعر الوحدة") !== -1 || msg.indexOf("السعر") !== -1) return "unit_price";
  if (msg.indexOf("قائمة الأسعار") !== -1) return "price_list";
  if (msg.indexOf("الوحدة") !== -1) return "unit";
  if (msg.indexOf("الصنف") !== -1 || msg.indexOf("فئة الصنف") !== -1) return "item";
  if (msg.indexOf("حساب المصدر") !== -1 || msg.indexOf("من حساب") !== -1) return "from_account";
  if (msg.indexOf("حساب الوجهة") !== -1 || msg.indexOf("إلى حساب") !== -1) return "to_account";
  if (msg.indexOf("تاريخ") !== -1) return "transaction_date";
  if (msg.indexOf("نوع العملية") !== -1) return "transaction_type";
  if (msg.indexOf("الملاحظات") !== -1) return "notes";
  if (msg.indexOf("سبب الإلغاء") !== -1) return "cancel_reason";
  return "";
}

function buildVoucherLineError(err, lineIndex, recordId) {
  if (err && err.status && err.message && err.lineIndex !== undefined) {
    return err;
  }
  const message = err && err.message ? String(err.message) : "تعذر حفظ هذا البند في الفاتورة.";
  return {
    status: (err && err.status) || 400,
    code: (err && err.code) || undefined,
    message,
    lineIndex: typeof lineIndex === "number" ? lineIndex : undefined,
    lineNumber: typeof lineIndex === "number" ? lineIndex + 1 : undefined,
    recordId: recordId || undefined,
    field: inferErrorField(message) || undefined,
  };
}

function mergeHeaderAndLine(header, line) {
  const h = header && typeof header === "object" ? header : {};
  const l = line && typeof line === "object" ? line : {};
  const pick = (key, fallback) => {
    const lineVal = l[key];
    if (lineVal !== undefined && lineVal !== null && String(lineVal).trim() !== "") return lineVal;
    const headVal = h[key];
    if (headVal !== undefined && headVal !== null && String(headVal).trim() !== "") return headVal;
    return fallback;
  };
  return {
    id: text(l.id),
    transaction_date: text(pick("transaction_date", "")),
    transaction_number: text(toWesternDigits(pick("transaction_number", ""))),
    transaction_type: normalizeText(pick("transaction_type", "")),
    from_account: text(pick("from_account", "")),
    to_account: text(pick("to_account", "")),
    item: text(l.item),
    unit: text(l.unit),
    quantity: l.quantity,
    price_list: normalizeText(l.price_list) || "يدوي",
    unit_price: l.unit_price === undefined || l.unit_price === null || l.unit_price === "" ? 0 : l.unit_price,
    status: normalizeText(pick("status", "معتمد")) || "معتمد",
    notes: text(l.notes !== undefined ? l.notes : h.notes),
  };
}

function canonicalizeLine(merged) {
  return {
    transaction_date: extractIsoDate(merged.transaction_date) || text(merged.transaction_date),
    transaction_type: normalizeText(merged.transaction_type),
    from_account: text(merged.from_account),
    to_account: text(merged.to_account),
    item: text(merged.item),
    unit: text(merged.unit),
    quantity: merged.quantity === undefined || merged.quantity === null || merged.quantity === "" ? "" : Number(merged.quantity),
    price_list: normalizeText(merged.price_list) || "يدوي",
    unit_price: merged.unit_price === undefined || merged.unit_price === null || merged.unit_price === "" ? 0 : Number(merged.unit_price),
    status: normalizeText(merged.status) || "معتمد",
    notes: text(merged.notes),
  };
}

function applyRecordFields(rec, data, txNumber, statusOverride) {
  rec.set("transaction_date", text(data.transaction_date));
  rec.set("transaction_number", txNumber);
  rec.set("transaction_type", normalizeText(data.transaction_type));
  rec.set("from_account", text(data.from_account));
  rec.set("to_account", text(data.to_account));
  rec.set("item", text(data.item));
  rec.set("unit", text(data.unit));
  rec.set("quantity", data.quantity);
  rec.set("price_list", normalizeText(data.price_list) || "يدوي");
  rec.set("unit_price", data.unit_price === undefined || data.unit_price === null || data.unit_price === "" ? 0 : data.unit_price);
  rec.set("status", statusOverride || normalizeText(data.status) || "معتمد");
  rec.set("notes", text(data.notes));
}

function parseJsonArray(rec, field) {
  const raw = text(rec.getString(field));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function findExistingVoucherRequest(targetApp, key) {
  if (!key) return null;
  try {
    return targetApp.findFirstRecordByData("voucherBatchRequests", "idempotency_key", key);
  } catch (_) {
    return null;
  }
}

function buildReplayResponse(targetApp, existingReq, payloadHash, idempotencyKey) {
  if (existingReq.getString("payload_hash") !== payloadHash) {
    return {
      status: 409,
      payload: {
        message: "تم استخدام مفتاح عدم التكرار مسبقاً لفاتورة مختلفة. أعد تحميل الصفحة أو ابدأ فاتورة جديدة.",
        code: "IDEMPOTENCY_KEY_MISMATCH",
      },
    };
  }

  let replayedRecords = parseJsonArray(existingReq, "response_snapshot");
  if (replayedRecords.length === 0) {
    const ids = parseJsonArray(existingReq, "record_ids");
    replayedRecords = [];
    for (let i = 0; i < ids.length; i++) {
      const cleanId = text(ids[i]);
      if (!cleanId) continue;
      try {
        const rec = targetApp.findRecordById("dailyTransactions", cleanId);
        if (rec) replayedRecords.push(rec.publicExport());
      } catch (_) {
        // draft deleted after initial commit
      }
    }
  }

  return {
    status: 200,
    payload: {
      createdRecords: replayedRecords,
      transactionNumber: text(existingReq.getString("transaction_number")),
      lineCount: Number(existingReq.get("line_count")) || replayedRecords.length,
      warnings: parseJsonArray(existingReq, "warnings"),
      idempotencyKey,
      replayed: true,
    },
  };
}

function assertUniformVoucherHeader(mergedLines) {
  if (mergedLines.length <= 1) return;
  const first = mergedLines[0];
  const baseDate = extractIsoDate(first.transaction_date);
  for (let i = 1; i < mergedLines.length; i++) {
    const cur = mergedLines[i];
    if (
      extractIsoDate(cur.transaction_date) !== baseDate
      || cur.transaction_type !== first.transaction_type
      || cur.from_account !== first.from_account
      || cur.to_account !== first.to_account
    ) {
      throw buildVoucherLineError(
        { message: `ترويسة السطر رقم ${i + 1} لا تطابق ترويسة الفاتورة (التاريخ، نوع العملية، من حساب، إلى حساب).` },
        i
      );
    }
  }
}

module.exports = {
  text,
  normalizeText,
  toWesternDigits,
  extractIsoDate,
  extractIdempotencyKey,
  paginateByFilter,
  generateNextTxNumber,
  createdSortKey,
  assertExpectedUpdatedMap,
  inferErrorField,
  buildVoucherLineError,
  mergeHeaderAndLine,
  canonicalizeLine,
  applyRecordFields,
  findExistingVoucherRequest,
  buildReplayResponse,
  assertUniformVoucherHeader,
};
