/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create internal `productionBatchRequests` collection to enforce
 * idempotent atomic production-batch posting (`POST /api/production-batches`).
 *
 * Each committed batch with an `idempotency_key` stores its canonical payload
 * hash and created `dailyTransactions` IDs inside the same SQLite transaction,
 * so retrying after a lost response or timeout replays the committed result
 * instead of creating duplicate approved movements.
 */
migrate((app) => {
  const existing = (() => {
    try {
      return app.findCollectionByNameOrId("productionBatchRequests");
    } catch (_) {
      return null;
    }
  })();
  if (existing) return;

  const collection = new Collection({
    id: "pbc_mes_pbreq1",
    name: "productionBatchRequests",
    type: "base",
    listRule: null,
    viewRule: null,
    createRule: null,
    updateRule: null,
    deleteRule: null,
    indexes: [
      "CREATE UNIQUE INDEX idx_pbr_idempotency_key ON productionBatchRequests (idempotency_key)",
      "CREATE INDEX idx_pbr_created ON productionBatchRequests (created)",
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
        name: "transaction_numbers",
        type: "json",
        required: false,
        maxSize: 1000000,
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
        name: "group_count",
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
    const collection = app.findCollectionByNameOrId("productionBatchRequests");
    if (collection) return app.delete(collection);
  } catch (_) {
    // already absent
  }
});
