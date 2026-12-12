/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create `operationTypes` (أنواع العمليات وقواعد التوجيه) collection
 * and convert `dailyTransactions.transaction_type` from fixed `select` to dynamic `text`
 * so users can define and customize operation types, allowed account categories,
 * default accounts, default price lists, and quick document presets from the UI.
 */
migrate((app) => {
  const accountsSetsCol = app.findCollectionByNameOrId("accountsSets");
  const accountsCol = app.findCollectionByNameOrId("accounts");

  const collection = new Collection({
    id: "pbc_mes_optyp1",
    name: "operationTypes",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_operation_types_name ON operationTypes (name)",
      "CREATE INDEX idx_operation_types_is_active ON operationTypes (is_active)",
      "CREATE INDEX idx_operation_types_sort_order ON operationTypes (sort_order)",
    ],
    fields: [
      {
        name: "name",
        type: "text",
        required: true,
        presentable: true,
        min: 1,
        max: 80,
      },
      {
        name: "tone",
        type: "select",
        required: false,
        maxSelect: 1,
        values: [
          "purchase",
          "sale",
          "production",
          "issue",
          "transfer",
          "return-purchase",
          "return-sale",
          "adjustment",
          "scrap",
          "opening",
        ],
      },
      {
        name: "allowed_from_sets",
        type: "relation",
        collectionId: accountsSetsCol.id,
        required: false,
        maxSelect: 50,
        minSelect: 0,
        cascadeDelete: false,
      },
      {
        name: "allowed_to_sets",
        type: "relation",
        collectionId: accountsSetsCol.id,
        required: false,
        maxSelect: 50,
        minSelect: 0,
        cascadeDelete: false,
      },
      {
        name: "default_from_account",
        type: "relation",
        collectionId: accountsCol.id,
        required: false,
        maxSelect: 1,
        minSelect: 0,
        cascadeDelete: false,
      },
      {
        name: "default_to_account",
        type: "relation",
        collectionId: accountsCol.id,
        required: false,
        maxSelect: 1,
        minSelect: 0,
        cascadeDelete: false,
      },
      {
        name: "default_price_list",
        type: "select",
        required: false,
        maxSelect: 1,
        values: ["سعر شراء", "سعر جملة", "سعر قطاعي", "سعر خاص", "يدوي"],
      },
      {
        name: "is_quick_preset",
        type: "bool",
        required: false,
      },
      {
        name: "preset_label",
        type: "text",
        required: false,
        min: 0,
        max: 60,
      },
      {
        name: "sort_order",
        type: "number",
        required: false,
        min: 0,
        onlyInt: true,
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

  app.save(collection);

  // Convert `dailyTransactions.transaction_type` from static `select` to dynamic `text`
  const txCol = app.findCollectionByNameOrId("dailyTransactions");
  if (txCol) {
    const existingRecords = app.findAllRecords(txCol);
    const savedTypes = new Map();
    for (const r of existingRecords) {
      savedTypes.set(r.id, r.getString("transaction_type"));
    }

    txCol.indexes = (txCol.indexes || []).filter(
      (idx) => String(idx).indexOf("idx_dtrx_type") === -1
    );
    txCol.fields.removeByName("transaction_type");
    txCol.fields.add(
      new TextField({
        name: "transaction_type",
        required: false,
        min: 1,
        max: 80,
      })
    );
    txCol.indexes.push("CREATE INDEX idx_dtrx_type ON dailyTransactions (transaction_type)");
    app.save(txCol);

    for (const [id, prevType] of savedTypes.entries()) {
      if (prevType) {
        app.db()
          .newQuery("UPDATE dailyTransactions SET transaction_type = {:val} WHERE id = {:id}")
          .bind({ val: prevType, id })
          .execute();
      }
    }

    const updatedTxCol = app.findCollectionByNameOrId("dailyTransactions");
    const typeField = updatedTxCol.fields.getByName("transaction_type");
    if (typeField) {
      typeField.required = true;
      app.save(updatedTxCol);
    }
  }
}, (app) => {
  const collection = app.findCollectionByNameOrId("operationTypes");
  if (collection) {
    app.delete(collection);
  }
});
