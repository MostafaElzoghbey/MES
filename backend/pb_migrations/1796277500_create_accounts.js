/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create `accounts` (دليل الحسابات) collection.
 * Core account master table linked to `accountsSets` (فئات الحسابات) with
 * contact person, phone, and address as primary attributes alongside
 * supplementary notes and active status.
 *
 * Note: API rules are open for local development and will be locked
 * to authenticated roles (`@request.auth.id != ""`) when the users/auth module is added.
 */
migrate((app) => {
  const accountsSetsCol = app.findCollectionByNameOrId("accountsSets");

  const collection = new Collection({
    id: "pbc_mes_accts002",
    name: "accounts",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_accounts_name ON accounts (name)",
      "CREATE INDEX idx_accounts_account_set ON accounts (account_set)",
      "CREATE INDEX idx_accounts_is_active ON accounts (is_active)",
    ],
    fields: [
      {
        name: "name",
        type: "text",
        required: true,
        presentable: true,
        min: 1,
        max: 120,
      },
      {
        name: "account_set",
        type: "relation",
        collectionId: accountsSetsCol.id,
        required: true,
        maxSelect: 1,
        minSelect: 1,
        cascadeDelete: false,
      },
      {
        name: "contact_name",
        type: "text",
        required: false,
        min: 0,
        max: 120,
      },
      {
        name: "phone",
        type: "text",
        required: false,
        min: 0,
        max: 40,
      },
      {
        name: "address",
        type: "text",
        required: false,
        min: 0,
        max: 250,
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
  const collection = app.findCollectionByNameOrId("accounts");
  return app.delete(collection);
});
