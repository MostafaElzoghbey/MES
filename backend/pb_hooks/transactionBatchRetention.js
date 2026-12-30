/// <reference path="../pb_data/types.d.ts" />

/**
 * Bounded retention for `voucherBatchRequests`:
 * - After 7 days: compact bulky `response_snapshot` to `[]` while keeping the
 *   key, payload hash, transaction_number, and record IDs for deduplication.
 * - After 30 days: delete expired receipt rows completely.
 */

const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function formatPbUtc(ms) {
  return new Date(ms).toISOString().replace("T", " ");
}

function runTransactionBatchRetention(appInstance) {
  try {
    if (!appInstance.findCollectionByNameOrId("voucherBatchRequests")) return;
  } catch (_) {
    return;
  }

  const now = Date.now();
  const snapshotCutoff = formatPbUtc(now - SNAPSHOT_TTL_MS);
  const receiptCutoff = formatPbUtc(now - RECEIPT_TTL_MS);

  try {
    appInstance.db()
      .newQuery(
        "UPDATE voucherBatchRequests SET response_snapshot = '[]' WHERE created < {:cutoff} AND response_snapshot IS NOT NULL AND response_snapshot != '' AND response_snapshot != '[]'"
      )
      .bind({ cutoff: snapshotCutoff })
      .execute();

    appInstance.db()
      .newQuery("DELETE FROM voucherBatchRequests WHERE created < {:cutoff}")
      .bind({ cutoff: receiptCutoff })
      .execute();
  } catch (err) {
    appInstance.logger().error("voucherBatchRequests retention cleanup failed", "error", String(err));
  }
}

module.exports = {
  SNAPSHOT_TTL_MS,
  RECEIPT_TTL_MS,
  runTransactionBatchRetention,
};
