/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 007: Create `accountsSets` (فئات الحسابات) collection.
 * Foundation for consistent account categorization across accounting, costing,
 * purchasing, sales, and financial reporting.
 *
 * Note: API rules are open for local Phase 1 development and will be locked
 * to authenticated roles (`@request.auth.id != ""`) when the users/auth module is added.
 */
migrate((app) => {
  const collection = new Collection({
    id: "pbc_mes_accts001",
    name: "accountsSets",
    type: "base",
    listRule: "",
    viewRule: "",
    createRule: "",
    updateRule: "",
    deleteRule: "",
    indexes: [
      "CREATE UNIQUE INDEX idx_accounts_sets_name ON accountsSets (name)",
      "CREATE INDEX idx_accounts_sets_is_active ON accountsSets (is_active)",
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
  const collection = app.findCollectionByNameOrId("accountsSets");
  return app.delete(collection);
});
