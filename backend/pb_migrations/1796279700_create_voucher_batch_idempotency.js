/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create internal `voucherBatchRequests` collection to enforce
 * idempotent atomic voucher batch posting (`POST /api/transaction-batches`).
 *
 * Mirrors `productionBatchRequests`: every committed voucher batch carrying an
 * `idempotency_key` stores its canonical payload hash, shared `transaction_number`,
 * created `dailyTransactions` IDs, and response snapshot inside the same SQLite
 * transaction so retries after lost responses or double-clicks replay cleanly.
 */
migrate((app) => {
  const existing = (() => {
    try {
      return app.findCollectionByNameOrId("voucherBatchRequests");
    } catch (_) {
      return null;
    }
  })();
  if (existing) return;

  const collection = new Collection({
    id: "pbc_mes_vbreq1",
    name: "voucherBatchRequests",
    type: "base",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    indexes: [
      "CREATE UNIQUE INDEX idx_vbr_idempotency_key ON voucherBatchRequests (idempotency_key)",
      "CREATE INDEX idx_vbr_created ON voucherBatchRequests (created)",
    ],
    fields: [
      {
        name: "idempotency_key",
        type: "text",
        required: true,
        min: 1,
        max: 120,
      },
      {
        name: "payload_hash",
        type: "text",
        required: true,
        min: 1,
        max: 128,
      },
      {
        name: "transaction_number",
        type: "text",
        required: false,
        max: 60,
      },
      {
        name: "record_ids",
        type: "json",
        required: false,
        maxSize: 2000000,
      },
      {
        name: "response_snapshot",
        type: "json",
        required: false,
        maxSize: 10485760,
      },
      {
        name: "line_count",
        type: "number",
        required: false,
        min: 0,
      },
      {
        name: "created",
        type: "autodate",
        onCreate: true,
        onUpdate: false,
      },
    ],
  });

  return app.save(collection);
}, (app) => {
  try {
    const collection = app.findCollectionByNameOrId("voucherBatchRequests");
    if (collection) return app.delete(collection);
  } catch (_) {
    // already absent
  }
});
