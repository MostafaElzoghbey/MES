/// <reference path="../pb_data/types.d.ts" />

/**
 * Shared payload-size helpers for atomic batch receipt collections
 * (`productionBatchRequests`, `voucherBatchRequests`).
 *
 * Ensures inline snapshots and warning arrays respect UTF-8 byte limits
 * enforced by PocketBase JSON fields (not JavaScript UTF-16 `.length`).
 */

const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024; // 10,485,760 bytes
const MAX_WARNINGS_BYTES = 900 * 1024; // safely under 1,000,000-byte JSON field maxSize

function utf8ByteLength(str) {
  const s = String(str || "");
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair encodes a 4-byte UTF-8 sequence when paired with low surrogate.
      if (i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
          continue;
        }
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function boundWarnings(rawWarnings, maxBytes = MAX_WARNINGS_BYTES) {
  const list = Array.isArray(rawWarnings) ? rawWarnings : [];
  if (list.length === 0) return [];
  const cap = Number.isFinite(maxBytes) && maxBytes > 256 ? maxBytes : MAX_WARNINGS_BYTES;
  if (utf8ByteLength(JSON.stringify(list)) <= cap) {
    return list;
  }

  const totalCount = list.length;
  const kept = [];
  // Track serialized bytes incrementally: '[' + items joined by ',' + optional summary + ']'.
  let usedBytes = 2;
  const makeSummary = (omitted) => ({
    code: "WARNINGS_TRUNCATED",
    omittedCount: omitted,
    totalCount,
    message: `تم اختصار ${omitted} تنبيه رصيد سالب إضافي لتجاوز الحد المسموح لتخزين الإيصال (إجمالي التنبيهات: ${totalCount}).`,
  });
  const reservedSummaryBytes = utf8ByteLength(JSON.stringify(makeSummary(totalCount))) + 1;

  for (let i = 0; i < list.length; i++) {
    const itemBytes = utf8ByteLength(JSON.stringify(list[i])) + (kept.length > 0 ? 1 : 0);
    if (usedBytes + itemBytes + reservedSummaryBytes > cap) {
      break;
    }
    kept.push(list[i]);
    usedBytes += itemBytes;
  }

  const omittedCount = totalCount - kept.length;
  if (omittedCount > 0) {
    kept.push(makeSummary(omittedCount));
  }
  return kept;
}

module.exports = {
  MAX_SNAPSHOT_BYTES,
  MAX_WARNINGS_BYTES,
  utf8ByteLength,
  boundWarnings,
};
