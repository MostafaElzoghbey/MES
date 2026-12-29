/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Lock every data collection behind an authenticated session.
 *
 * Until now every collection shipped with open API rules (`listRule: ""` and
 * friends), so an anonymous client could read, create, update and delete
 * records on the whole MES dataset. The rules were documented as temporary
 * ("will be locked to authenticated roles when the users/auth module is
 * added"); this migration is that lock.
 *
 * Scope:
 * - Every user-facing data collection gets `@request.auth.id != ""` on
 *   list/view/create/update/delete, so requests without a valid auth token are
 *   rejected and the logged-in client keeps working unchanged.
 * - The `users` auth collection stops accepting anonymous sign-ups
 *   (`createRule: null`). Without this the rule above is worthless: PocketBase
 *   ships `users` with `createRule: ""`, so anyone could register, sign in and
 *   satisfy `@request.auth.id != ""`. Its other rules already limit a user to
 *   their own record.
 * - `systemSettings` keeps its `deleteRule: null` (superusers only); the app
 *   only ever updates the singleton settings record.
 * - `productionBatchRequests` is internal bookkeeping that already uses
 *   `null` rules for every action, so it is left untouched.
 *
 * Rollback restores the previous open rules so the migration can be reverted
 * cleanly on an existing database.
 */
migrate((app) => {
  const AUTHENTICATED = '@request.auth.id != ""';
  const collections = [
    "units",
    "itemsSets",
    "items",
    "itemFamilies",
    "itemUnitsRelations",
    "accountsSets",
    "accounts",
    "reorderLevels",
    "dailyTransactions",
    "operationTypes",
    "productionLines",
    "productionDetails",
    "systemSettings",
  ];

  for (const name of collections) {
    let collection = null;
    try {
      collection = app.findCollectionByNameOrId(name);
    } catch (_) {
      collection = null;
    }
    if (!collection) continue;

    collection.listRule = AUTHENTICATED;
    collection.viewRule = AUTHENTICATED;
    collection.createRule = AUTHENTICATED;
    collection.updateRule = AUTHENTICATED;
    if (name !== "systemSettings") {
      collection.deleteRule = AUTHENTICATED;
    }

    app.save(collection);
  }

  // Close the public sign-up that would otherwise satisfy the rule above.
  let users = null;
  try {
    users = app.findCollectionByNameOrId("users");
  } catch (_) {
    users = null;
  }
  if (users) {
    users.createRule = null;
    app.save(users);
  }
}, (app) => {
  const collections = [
    "units",
    "itemsSets",
    "items",
    "itemFamilies",
    "itemUnitsRelations",
    "accountsSets",
    "accounts",
    "reorderLevels",
    "dailyTransactions",
    "operationTypes",
    "productionLines",
    "productionDetails",
    "systemSettings",
  ];

  for (const name of collections) {
    let collection = null;
    try {
      collection = app.findCollectionByNameOrId(name);
    } catch (_) {
      collection = null;
    }
    if (!collection) continue;

    collection.listRule = "";
    collection.viewRule = "";
    collection.createRule = "";
    collection.updateRule = "";
    collection.deleteRule = name === "systemSettings" ? null : "";

    app.save(collection);
  }

  let users = null;
  try {
    users = app.findCollectionByNameOrId("users");
  } catch (_) {
    users = null;
  }
  if (users) {
    users.createRule = "";
    app.save(users);
  }
});
