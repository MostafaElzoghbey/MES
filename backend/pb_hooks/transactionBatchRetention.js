/// <reference path="../pb_data/types.d.ts" />

/**
 * Bounded retention for `voucherBatchRequests` (delegates to shared helper).
 */
const {
  SNAPSHOT_TTL_MS,
  RECEIPT_TTL_MS,
  pruneBatchRequests,
} = require(`${__hooks}/batchRetentionHelper.js`);

function runTransactionBatchRetention(appInstance) {
  pruneBatchRequests(appInstance, "voucherBatchRequests");
}

module.exports = {
  SNAPSHOT_TTL_MS,
  RECEIPT_TTL_MS,
  runTransactionBatchRetention,
};
