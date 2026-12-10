/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create `dailyTransactions` (الحركات اليومية) collection.
 * Central operational & inventory ledger recording all daily movements:
 * purchases, sales, production outputs, raw material issues, warehouse transfers,
 * returns, adjustments, scrap, and opening balances.
 *
 * Primary fields:
 * - transaction_date: auto-filled with today's date in UI, user-editable
 * - transaction_number: auto-generated or linked to an existing invoice/operation number
 * - transaction_type: operation kind (شراء، بيع، إنتاج، نقل مخزني، إلخ)
 * - from_account, to_account: source & destination accounts (`accounts`)
 * - item, unit: item (`items`) & unit (`units`) strictly validated against `itemUnitsRelations`
 * - quantity: entered quantity in chosen unit
 * - conversion_factor: pulled automatically from `itemUnitsRelations` (never manual)
 * - total_quantity: auto-calculated (`quantity * conversion_factor`)
 * - price_list: indicative price from `itemUnitsRelations` (if available) or `يدوي`
 * - unit_price: auto-filled & locked for indicative price lists; manual when `يدوي`
 * - total_price: auto-calculated (`quantity * unit_price`)
 * - notes: optional notes
 *
 * Supplementary fields:
 * - production_line: optional relation (`productionLines`)
 * - reference_no: optional external paper/document reference
 * - is_active: active vs cancelled/disabled state
 */
migrate((app) => {
  const accountsCol = app.findCollectionByNameOrId("accounts");
  const itemsCol = app.findCollectionByNameOrId("items");
  const unitsCol = app.findCollectionByNameOrId("units");
  const productionLinesCol = app.findCollectionByNameOrId("productionLines");

  const collection = new Collection({
    id: "pbc_mes_dtrx01",
    name: "dailyTransactions",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE INDEX idx_dtrx_date ON dailyTransactions (transaction_date)",
      "CREATE INDEX idx_dtrx_number ON dailyTransactions (transaction_number)",
      "CREATE INDEX idx_dtrx_type ON dailyTransactions (transaction_type)",
      "CREATE INDEX idx_dtrx_from_account ON dailyTransactions (from_account)",
      "CREATE INDEX idx_dtrx_to_account ON dailyTransactions (to_account)",
      "CREATE INDEX idx_dtrx_item ON dailyTransactions (item)",
      "CREATE INDEX idx_dtrx_unit ON dailyTransactions (unit)",
      "CREATE INDEX idx_dtrx_is_active ON dailyTransactions (is_active)",
    ],
    fields: [
      {
        name: "transaction_date",
        type: "date",
        required: true,
      },
      {
        name: "transaction_number",
        type: "text",
        required: true,
        presentable: true,
        min: 1,
        max: 60,
      },
      {
        name: "transaction_type",
        type: "select",
        required: true,
        maxSelect: 1,
        values: [
          "شراء",
          "بيع",
          "إنتاج",
          "صرف خامات للإنتاج",
          "نقل مخزني",
          "مرتجع شراء",
          "مرتجع بيع",
          "تسوية جردية",
          "تالف / هالك",
          "رصيد افتتاحي",
        ],
      },
      {
        name: "from_account",
        type: "relation",
        collectionId: accountsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "to_account",
        type: "relation",
        collectionId: accountsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "item",
        type: "relation",
        collectionId: itemsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "unit",
        type: "relation",
        collectionId: unitsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "quantity",
        type: "number",
        required: true,
        min: 0.000001,
        onlyInt: false,
      },
      {
        name: "conversion_factor",
        type: "number",
        required: true,
        min: 0.000001,
        onlyInt: false,
      },
      {
        name: "total_quantity",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "price_list",
        type: "select",
        required: true,
        maxSelect: 1,
        values: ["سعر شراء", "سعر جملة", "سعر قطاعي", "سعر خاص", "يدوي"],
      },
      {
        name: "unit_price",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "total_price",
        type: "number",
        required: false,
        min: 0,
        onlyInt: false,
      },
      {
        name: "production_line",
        type: "relation",
        collectionId: productionLinesCol.id,
        required: false,
        maxSelect: 1,
        minSelect: 0,
        cascadeDelete: false,
      },
      {
        name: "reference_no",
        type: "text",
        required: false,
        min: 0,
        max: 80,
      },
      {
        name: "notes",
        type: "text",
        required: false,
        min: 0,
        max: 500,
      },
      {
        name: "is_active",
        type: "bool",
        required: false,
      },
      {
        name: "created",
        type: "autodate",
        onCreate: true,
        onUpdate: false,
      },
      {
        name: "updated",
        type: "autodate",
        onCreate: true,
        onUpdate: true,
      },
    ],
  });

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("dailyTransactions");
  return app.delete(collection);
});
