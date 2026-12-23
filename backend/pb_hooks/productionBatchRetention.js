/// <reference path="../pb_data/types.d.ts" />

/**
 * Bounded retention for `productionBatchRequests`:
 * - After 7 days: compact bulky `response_snapshot` to `[]` while keeping the
 *   key, payload hash, OP numbers, and record IDs for deduplication/replay.
 * - After 30 days: delete the expired receipt row completely.
 *
 * Loaded via `require(`${__hooks}/productionBatchRetention.js`)` inside hook
 * callbacks because PocketBase Goja executes callbacks in isolated VM pools.
 */

const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function formatPbUtc(ms) {
  return new Date(ms).toISOString().replace("T", " ");
}

function runProductionBatchRetention(appInstance) {
  try {
    if (!appInstance.findCollectionByNameOrId("productionBatchRequests")) return;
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
        "UPDATE productionBatchRequests SET response_snapshot = '[]' WHERE created < {:cutoff} AND response_snapshot IS NOT NULL AND response_snapshot != '' AND response_snapshot != '[]'"
      )
      .bind({ cutoff: snapshotCutoff })
      .execute();

    appInstance.db()
      .newQuery("DELETE FROM productionBatchRequests WHERE created < {:cutoff}")
      .bind({ cutoff: receiptCutoff })
      .execute();
  } catch (err) {
    appInstance.logger().error("productionBatchRequests retention cleanup failed", "error", String(err));
  }
}

module.exports = {
  SNAPSHOT_TTL_MS,
  RECEIPT_TTL_MS,
  runProductionBatchRetention,
};
