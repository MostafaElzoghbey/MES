import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  attachLogTail,
  authedFetch,
  loginAppUser,
  loginSuperuser,
  waitForHealth,
} from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18102;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_optypes_test");
const OPTYPES_URL = `${BASE_URL}/api/collections/operationTypes/records`;
const TX_URL = `${BASE_URL}/api/collections/dailyTransactions/records`;
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const SETS_URL = `${BASE_URL}/api/collections/accountsSets/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const UNITS_URL = `${BASE_URL}/api/collections/units/records`;
const REL_URL = `${BASE_URL}/api/collections/itemUnitsRelations/records`;

test("PocketBase operationTypes dynamic rules, dailyTransactions integration, and delete guards", async (t) => {
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });

  const pbBin = path.join(ROOT, "backend", "pocketbase");
  const commonFlags = [
    `--dir=${TEST_DATA_DIR}`,
    `--migrationsDir=${path.join(ROOT, "backend", "pb_migrations")}`,
    `--hooksDir=${path.join(ROOT, "backend", "pb_hooks")}`,
  ];

  const seedSuperuser = spawnSync(
    pbBin,
    ["superuser", "upsert", "test@local.test", "1234567890", ...commonFlags],
    { stdio: "ignore" }
  );
  assert.equal(seedSuperuser.status, 0);

  const pb = spawn(
    pbBin,
    [
      "serve",
      `--http=127.0.0.1:${TEST_PORT}`,
      ...commonFlags,
      `--publicDir=${path.join(ROOT, "frontend")}`,
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DISPLAY: "",
        WAYLAND_DISPLAY: "",
        DBUS_SESSION_BUS_ADDRESS: "",
        BROWSER: "true",
      },
    }
  );

  const readLog = attachLogTail(pb);

  t.after(() => {
    pb.kill("SIGTERM");
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });

  await waitForHealth(BASE_URL, 10000, readLog);

  // Collection rules now require an authenticated request, so this suite talks
  // to the API exactly the way the app does: signed in.
  const apiFetch = authedFetch(await loginAppUser(BASE_URL));

  // 1. New static frontend files served cleanly
  for (const urlPath of [
    "/js/services/operationTypesService.js",
    "/js/pages/operationTypesPage.js",
    "/js/components/searchableSelect.js",
    "/js/pages/dailyTransactionsPage.js",
    "/js/services/dailyTransactionsService.js",
  ]) {
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `${urlPath} should be served`);
  }

  // 2. Verify all 10 standard operation types are seeded cleanly
  const opList = await (await apiFetch(`${OPTYPES_URL}?perPage=50&sort=name`)).json();
  assert.equal(opList.totalItems, 10);
  const purchaseOp = opList.items.find((o) => o.name === "شراء");
  assert.ok(purchaseOp);
  assert.equal(purchaseOp.is_quick_preset, true);
  assert.equal(purchaseOp.default_price_list, "سعر شراء");
  assert.equal("sort_order" in purchaseOp, false, "sort_order should be removed from operationTypes");
  assert.ok(purchaseOp.allowed_from_sets.length >= 1);
  assert.ok(purchaseOp.allowed_to_sets.length >= 1);

  const [accountsJson, setsJson, itemsJson, relsJson] = await Promise.all([
    apiFetch(`${ACCOUNTS_URL}?perPage=100&expand=account_set`).then((r) => r.json()),
    apiFetch(`${SETS_URL}?perPage=100`).then((r) => r.json()),
    apiFetch(`${ITEMS_URL}?perPage=50`).then((r) => r.json()),
    apiFetch(`${REL_URL}?perPage=100`).then((r) => r.json()),
  ]);

  const whSet = setsJson.items.find((s) => s.name === "مخزن");
  const cusSet = setsJson.items.find((s) => s.name === "عميل");
  const supSet = setsJson.items.find((s) => s.name === "مورد");

  const mainWh = accountsJson.items.find((a) => a.name === "مخزن الخامات والتعبئة الرئيسي");
  const customerAcc = accountsJson.items.find((a) => a.account_set === cusSet.id);
  const supplierAcc = accountsJson.items.find((a) => a.account_set === supSet.id);
  const rawMilk = itemsJson.items.find((i) => i.name.includes("لبن")) || itemsJson.items[0];
  const milkRel = relsJson.items.find((r) => r.item === rawMilk.id) || relsJson.items[0];
  const linkedUnitId = milkRel.unit;

  // 3. Reject duplicate name and mismatched default account set
  const dupRes = await apiFetch(OPTYPES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "شراء" }),
  });
  assert.equal(dupRes.status, 400);

  const badDefaultRes = await apiFetch(OPTYPES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "اختبار فاشل",
      allowed_from_sets: [whSet.id],
      default_from_account: supplierAcc.id,
    }),
  });
  assert.equal(badDefaultRes.status, 400);

  // Empty allowed_to_sets on create is rejected (empty no longer means unrestricted)
  const emptyToSetsRes = await apiFetch(OPTYPES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "اختبار وجهة فارغة",
      tone: "adjustment",
      allowed_from_sets: [whSet.id],
      allowed_to_sets: [],
      is_active: true,
    }),
  });
  assert.equal(emptyToSetsRes.status, 400);
  assert.match((await emptyToSetsRes.json()).message, /فئة واحدة على الأقل/);

  // A disabled default_from_account on create is rejected
  const disabledAccRes = await apiFetch(ACCOUNTS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "حساب معطل اختبار",
      account_set: whSet.id,
      is_active: false,
    }),
  });
  assert.equal(disabledAccRes.status, 200);
  const disabledAcc = await disabledAccRes.json();

  const disabledDefaultRes = await apiFetch(OPTYPES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "اختبار افتراضي معطل",
      tone: "adjustment",
      allowed_from_sets: [whSet.id],
      allowed_to_sets: [cusSet.id],
      default_from_account: disabledAcc.id,
      is_active: true,
    }),
  });
  assert.equal(disabledDefaultRes.status, 400);
  assert.match((await disabledDefaultRes.json()).message, /معطّل/);

  // 4. Create custom dynamic operation type & verify dailyTransactions accepts/rejects dynamically
  const createOpRes = await apiFetch(OPTYPES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "عينة معملية",
      tone: "transfer",
      allowed_from_sets: [whSet.id],
      allowed_to_sets: [cusSet.id],
      default_from_account: mainWh.id,
      default_to_account: customerAcc.id,
      default_price_list: "يدوي",
      is_quick_preset: true,
      preset_label: "صرف عينة معملية",
      is_active: true,
    }),
  });
  assert.equal(createOpRes.status, 200);
  const customOp = await createOpRes.json();

  // Unregistered transaction_type must fail
  const unknownTypeTx = await apiFetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-02-10",
      transaction_number: "AUTO",
      transaction_type: "نوع غير موجود نهائيا",
      from_account: mainWh.id,
      to_account: customerAcc.id,
      item: rawMilk.id,
      unit: linkedUnitId,
      quantity: 1,
      price_list: "يدوي",
      unit_price: 0,
      status: "مسودة",
    }),
  });
  assert.equal(unknownTypeTx.status, 400);

  // Valid custom operation type with wrong account set fails
  const wrongAccTx = await apiFetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-02-10",
      transaction_number: "AUTO",
      transaction_type: "عينة معملية",
      from_account: supplierAcc.id,
      to_account: customerAcc.id,
      item: rawMilk.id,
      unit: linkedUnitId,
      quantity: 1,
      price_list: "يدوي",
      unit_price: 0,
      status: "مسودة",
    }),
  });
  assert.equal(wrongAccTx.status, 400);

  // Valid custom operation type with compliant accounts succeeds
  const validCustomTxRes = await apiFetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-02-10",
      transaction_number: "AUTO",
      transaction_type: "عينة معملية",
      from_account: mainWh.id,
      to_account: customerAcc.id,
      item: rawMilk.id,
      unit: linkedUnitId,
      quantity: 2,
      price_list: "يدوي",
      unit_price: 0,
      status: "مسودة",
    }),
  });
  assert.equal(validCustomTxRes.status, 200);
  const customTx = await validCustomTxRes.json();

  // 5. Referential integrity guards
  // Cannot rename or delete operationType while referenced in dailyTransactions
  const renameRes = await apiFetch(`${OPTYPES_URL}/${customOp.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "اسم جديد مرفوض" }),
  });
  assert.equal(renameRes.status, 400);

  const delOpBlocked = await apiFetch(`${OPTYPES_URL}/${customOp.id}`, { method: "DELETE" });
  assert.equal(delOpBlocked.status, 400);

  // Cannot delete accountsSet referenced by operationTypes
  const delSetBlocked = await apiFetch(`${SETS_URL}/${cusSet.id}`, { method: "DELETE" });
  assert.equal(delSetBlocked.status, 400);

  // Delete draft tx first, then verify default_from_account delete guard cleanly on an unreferenced custom op
  assert.equal((await apiFetch(`${TX_URL}/${customTx.id}`, { method: "DELETE" })).status, 204);

  // After removing the draft tx, deleting customOp succeeds
  const delOpOk = await apiFetch(`${OPTYPES_URL}/${customOp.id}`, { method: "DELETE" });
  assert.equal(delOpOk.status, 204);
});
