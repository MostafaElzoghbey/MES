/// <reference path="../pb_data/types.d.ts" />

/**
 * Bounded retention for `productionBatchRequests` (delegates to shared helper).
 */
const {
  SNAPSHOT_TTL_MS,
  RECEIPT_TTL_MS,
  pruneBatchRequests,
} = require(`${__hooks}/batchRetentionHelper.js`);

function runProductionBatchRetention(appInstance) {
  pruneBatchRequests(appInstance, "productionBatchRequests");
}

module.exports = {
  SNAPSHOT_TTL_MS,
  RECEIPT_TTL_MS,
  runProductionBatchRetention,
};
