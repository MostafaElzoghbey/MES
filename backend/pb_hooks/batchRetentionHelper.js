/// <reference path="../pb_data/types.d.ts" />

/**
 * Shared bounded retention routine for batch idempotency receipt collections
 * (`productionBatchRequests`, `voucherBatchRequests`):
 * - After 7 days: compact bulky `response_snapshot` to `[]` while keeping the
 *   key, payload hash, OP numbers, record IDs, and warnings for deduplication.
 * - After 30 days: delete expired receipt rows completely.
 *
 * Coordination contract: browser `pendingSubmission` auto-replay expires at
 * `PENDING_RECOVERY_TTL_MS` (25 days in `vouchersService.js`), strictly shorter
 * than `RECEIPT_TTL_MS` (30 days), so stale client retries require manual
 * reconciliation instead of replaying after receipt deletion.
 */

const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function formatPbUtc(ms) {
  return new Date(ms).toISOString().replace("T", " ");
}

function pruneBatchRequests(appInstance, collectionName) {
  if (!appInstance || !collectionName) return;
  try {
    if (!appInstance.findCollectionByNameOrId(collectionName)) return;
  } catch (_) {
    // Collection not migrated yet (e.g. fresh DB bootstrap before migrations).
    return;
  }

  const now = Date.now();
  const snapshotCutoff = formatPbUtc(now - SNAPSHOT_TTL_MS);
  const receiptCutoff = formatPbUtc(now - RECEIPT_TTL_MS);

  try {
    appInstance.db()
      .newQuery(
        `UPDATE ${collectionName} SET response_snapshot = '[]' WHERE created < {:cutoff} AND response_snapshot IS NOT NULL AND response_snapshot != '' AND response_snapshot != '[]'`
      )
      .bind({ cutoff: snapshotCutoff })
      .execute();

    appInstance.db()
      .newQuery(`DELETE FROM ${collectionName} WHERE created < {:cutoff}`)
      .bind({ cutoff: receiptCutoff })
      .execute();
  } catch (err) {
    appInstance.logger().error(`${collectionName} retention cleanup failed`, "error", String(err));
  }
}

module.exports = {
  SNAPSHOT_TTL_MS,
  RECEIPT_TTL_MS,
  pruneBatchRequests,
};
