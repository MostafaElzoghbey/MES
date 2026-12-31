import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachLogTail, waitForHealth } from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18101;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_daily_tx_test");
const TX_URL = `${BASE_URL}/api/collections/dailyTransactions/records`;
const REORDER_URL = `${BASE_URL}/api/collections/reorderLevels/records`;
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const IUR_URL = `${BASE_URL}/api/collections/itemUnitsRelations/records`;
const UNITS_URL = `${BASE_URL}/api/collections/units/records`;

test("PocketBase dailyTransactions API, audit trail, stock sync, and static frontend", async (t) => {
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
  assert.equal(seedSuperuser.status, 0, "Superuser upsert should succeed");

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

  // 1. Frontend static files served cleanly
  for (const rel of [
    "frontend/js/pages/dailyTransactionsPage.js",
    "frontend/js/services/dailyTransactionsService.js",
    "frontend/js/components/dateInput.js",
  ]) {
    const urlPath = rel.slice("frontend".length);
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `Static file ${urlPath} should be served`);
  }

  // The Excel import must wire a matcher, otherwise update mode can never
  // find existing records and every row is created as a duplicate
  const pageSource = await (await fetch(`${BASE_URL}/js/pages/dailyTransactionsPage.js`)).text();
  assert.ok(
    pageSource.includes("findExisting:") && pageSource.includes("findMatchingTransactionRecord("),
    "Daily transactions Excel config must define findExisting"
  );

  // 2. Seeded dailyTransactions migrated cleanly (7 seeded records, status = معتمد, removed fields absent)
  const listRes = await fetch(
    `${TX_URL}?perPage=50&expand=from_account,to_account,item,unit`
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, 7);

  const milkPurchase = listJson.items.find(
    (r) => r.transaction_type === "شراء" && r.expand?.item?.name === "لبن جاموسي خام"
  );
  assert.ok(milkPurchase, "Seeded purchase for لبن جاموسي خام should exist");
  assert.equal(milkPurchase.status, "معتمد");
  assert.equal("is_active" in milkPurchase, false);
  assert.equal("production_line" in milkPurchase, false);
  assert.equal("reference_no" in milkPurchase, false);
  assert.equal(milkPurchase.conversion_factor, 4);
  assert.equal(milkPurchase.total_quantity, 60);

  // Fetch master records
  const accountsJson = await (await fetch(`${ACCOUNTS_URL}?perPage=50`)).json();
  const itemsJson = await (await fetch(`${ITEMS_URL}?perPage=50`)).json();
  const unitsJson = await (await fetch(`${UNITS_URL}?perPage=50`)).json();

  const supplierAcc = accountsJson.items.find((a) => a.name === "مزارع النيل لتوريد الألبان");
  const mainWarehouse = accountsJson.items.find((a) => a.name === "مخزن الخامات والتعبئة الرئيسي");
  const customerAcc = accountsJson.items.find((a) => a.name === "أسواق الخير للمواد الغذائية");
  const rawMilk = itemsJson.items.find((i) => i.name === "لبن جاموسي خام");
  const cheeseItem = itemsJson.items.find((i) => i.name === "جبن أبيض طازج 500 جم");
  const qistUnit = unitsJson.items.find((u) => u.name === "قسط لبن");
  const cartonUnit = unitsJson.items.find((u) => u.name === "كرتونة");
  assert.ok(supplierAcc && mainWarehouse && customerAcc && rawMilk && cheeseItem && qistUnit && cartonUnit);

  // 3. Reject invalid inputs (same accounts, unlinked unit, unavailable indicative price, zero qty)
  const sameAccRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-15",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 5,
      conversion_factor: 4,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(sameAccRes.status, 400);

  // Reject invalid account category for transaction_type (e.g. customer as from_account in شراء)
  const badCategoryRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-15",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: customerAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 5,
      conversion_factor: 4,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(badCategoryRes.status, 400);

  const unlinkedRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-15",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: cartonUnit.id,
      quantity: 5,
      conversion_factor: 1,
      price_list: "يدوي",
      unit_price: 100,
      status: "معتمد",
    }),
  });
  assert.equal(unlinkedRes.status, 400);

  // Reject disabled accounts on new transactions, but allow editing an old
  // transaction that already used the account before it was disabled
  const disabledAccName = "حساب مورد اختبار مؤقت";
  const tempAccRes = await fetch(ACCOUNTS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: disabledAccName,
      account_set: supplierAcc.account_set,
      contact_name: supplierAcc.contact_name,
      phone: supplierAcc.phone,
      address: supplierAcc.address,
      notes: supplierAcc.notes,
      is_active: true,
    }),
  });
  assert.equal(tempAccRes.status, 200);
  const tempAcc = await tempAccRes.json();
  assert.equal(tempAcc.is_active, true);

  // Transaction created while the account is still enabled (draft on a
  // separate date so it does not consume the 2026-01-15 numbering below)
  const preDisableTxRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-14",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: tempAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(preDisableTxRes.status, 200);
  const preDisableTx = await preDisableTxRes.json();

  // Approved transaction using the account while still enabled; it is reversed
  // below after the account is disabled (the reversal restores the stock it added)
  const preDisableApprovedRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-14",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: tempAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(preDisableApprovedRes.status, 200);
  const preDisableApprovedTx = await preDisableApprovedRes.json();

  // Disable the account, then a new transaction using it must be rejected
  const disableAccRes = await fetch(`${ACCOUNTS_URL}/${tempAcc.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  assert.equal(disableAccRes.status, 200);

  const disabledAccTxRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-14",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: tempAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(disabledAccTxRes.status, 400);
  const disabledAccTxJson = await disabledAccTxRes.json();
  assert.equal(
    disabledAccTxJson.message,
    `حساب المصدر "${disabledAccName}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`
  );

  // The old transaction can still be edited on a non-account field (notes)
  const editPreDisableRes = await fetch(`${TX_URL}/${preDisableTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes: "ملاحظة بعد تعطيل الحساب" }),
  });
  assert.equal(editPreDisableRes.status, 200);

  // Reversing the approved transaction (accounts swapped, same item, unit,
  // quantity and unit_price as the original) still succeeds even though its
  // original source account has since been disabled
  const revDisabledOriginalRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-14",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: tempAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      unit_price: 1100,
      status: "معتمد",
      reversed_transaction: preDisableApprovedTx.id,
      notes: "حركة عكسية بعد تعطيل الحساب",
    }),
  });
  assert.equal(revDisabledOriginalRes.status, 200);
  const revDisabledOriginalTx = await revDisabledOriginalRes.json();
  assert.equal(revDisabledOriginalTx.reversed_transaction, preDisableApprovedTx.id);
  assert.equal(revDisabledOriginalTx.status, "معتمد");

  // Swapped accounts + target id but a different quantity is not a genuine
  // reversal, so the disabled-account rule applies to the disabled account
  const fakeExactSwapRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-14",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: tempAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 2,
      price_list: "سعر شراء",
      unit_price: 1100,
      status: "معتمد",
      reversed_transaction: preDisableApprovedTx.id,
    }),
  });
  assert.equal(fakeExactSwapRes.status, 400);
  const fakeExactSwapJson = await fakeExactSwapRes.json();
  assert.equal(
    fakeExactSwapJson.message,
    `حساب الوجهة "${disabledAccName}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`
  );

  // Same entered quantity as the target but a different unit (جركن,
  // conversion 1, instead of قسط لبن, conversion 4), so the computed
  // total_quantity differs from the target's saved total_quantity and the
  // movement is not a genuine reversal of it
  const jerkanUnit = unitsJson.items.find((u) => u.name === "جركن");
  assert.ok(jerkanUnit, "Seeded base unit جركن for raw milk should exist");
  const fakeDifferentConversionRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-14",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: tempAcc.id,
      item: rawMilk.id,
      unit: jerkanUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
      reversed_transaction: preDisableApprovedTx.id,
    }),
  });
  assert.equal(fakeDifferentConversionRes.status, 400);
  const fakeDifferentConversionJson = await fakeDifferentConversionRes.json();
  assert.equal(
    fakeDifferentConversionJson.message,
    `حساب الوجهة "${disabledAccName}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`
  );

  // 4. Draft lifecycle: draft does NOT sync reorderLevels, can be edited & deleted
  const draftRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-15",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 3,
      conversion_factor: 999,
      price_list: "سعر شراء",
      unit_price: 1,
      status: "مسودة",
      notes: "  مسودة   أولية  ",
    }),
  });
  assert.equal(draftRes.status, 200);
  const draftTx = await draftRes.json();
  assert.equal(draftTx.transaction_number, "OP-20260115-001");
  assert.equal(draftTx.conversion_factor, 4);
  assert.equal(draftTx.total_quantity, 12);
  assert.equal(draftTx.unit_price, 1100);
  assert.equal(draftTx.total_price, 3300);
  assert.equal(draftTx.status, "مسودة");

  // Reorder level for mainWarehouse + rawMilk is still untouched at 120 while tx is draft
  const rlBeforeJson = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlBeforeJson.items[0].current_stock, 120);

  // Editing a draft is allowed
  const editDraftRes = await fetch(`${TX_URL}/${draftTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quantity: 5 }),
  });
  assert.equal(editDraftRes.status, 200);
  const editedDraft = await editDraftRes.json();
  assert.equal(editedDraft.total_quantity, 20);
  assert.equal(editedDraft.total_price, 5500);

  // 5. Approving draft -> معتمد automatically syncs reorderLevels.current_stock (120 seeded + 20 = 140)
  const approveRes = await fetch(`${TX_URL}/${draftTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(approveRes.status, 200);
  const rlAfterApprove = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterApprove.items[0].current_stock, 140);

  // 6. Audit Trail protection: direct edit & direct delete of معتمد transaction MUST fail (400)
  assert.equal(
    (
      await fetch(`${TX_URL}/${draftTx.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quantity: 99 }),
      })
    ).status,
    400
  );
  assert.equal((await fetch(`${TX_URL}/${draftTx.id}`, { method: "DELETE" })).status, 400);

  // 7. Reversal transaction cancels stock effect (140 - 20 = 120) and prevents duplicate reversal
  const revRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-16",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: supplierAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 5,
      conversion_factor: 4,
      price_list: "سعر شراء",
      status: "معتمد",
      reversed_transaction: draftTx.id,
      notes: "حركة عكسية لاختبار المراجعة",
    }),
  });
  assert.equal(revRes.status, 200);
  const revTx = await revRes.json();
  // A newly created reversal is snapshot-priced at the target's price, so
  // its stored price list is normalised to manual at creation time
  assert.equal(revTx.price_list, "يدوي");
  const rlAfterRev = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterRev.items[0].current_stock, 120);

  // Duplicate reversal rejected by the duplicate guard (Arabic message)
  const dupRevRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-16",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: supplierAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 5,
      conversion_factor: 4,
      price_list: "سعر شراء",
      status: "معتمد",
      reversed_transaction: draftTx.id,
    }),
  });
  assert.equal(dupRevRes.status, 400);
  const dupRevJson = await dupRevRes.json();
  assert.equal(dupRevJson.message, "تم إنشاء حركة عكسية لهذه الحركة مسبقاً.");

  // Database-level protection: `reversed_transaction` is a self-relation
  // with a unique partial index so one original can have at most one reversal
  const authRes = await fetch(`${BASE_URL}/api/collections/_superusers/auth-with-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: "test@local.test", password: "1234567890" }),
  });
  const authJson = await authRes.json().catch(() => ({}));
  assert.equal(
    authRes.status,
    200,
    `Superuser auth should succeed (got ${authRes.status}): ${JSON.stringify(authJson)}`
  );
  assert.ok(authJson.token, "Superuser auth should return a token");
  const colRes = await fetch(`${BASE_URL}/api/collections/dailyTransactions`, {
    headers: { Authorization: authJson.token },
  });
  const colJson = await colRes.json().catch(() => ({}));
  assert.equal(
    colRes.status,
    200,
    `Fetching dailyTransactions collection schema should succeed (got ${colRes.status}): ${JSON.stringify(colJson)}`
  );
  const reversedField = (colJson.fields || []).find((f) => f.name === "reversed_transaction");
  assert.ok(reversedField, "reversed_transaction field should exist on dailyTransactions");
  assert.equal(reversedField.type, "relation");
  assert.equal(reversedField.collectionId, colJson.id);
  assert.ok(
    (colJson.indexes || []).some(
      (idx) =>
        String(idx).includes("idx_dtrx_reversed_unique") &&
        String(idx).includes("UNIQUE") &&
        String(idx).includes("(reversed_transaction)") &&
        String(idx).includes("WHERE reversed_transaction != ''")
    ),
    "dailyTransactions should have a UNIQUE partial index named idx_dtrx_reversed_unique on reversed_transaction"
  );
  assert.ok(
    (colJson.indexes || []).some(
      (idx) =>
        String(idx).includes("idx_dtrx_reversed_unique") &&
        String(idx).includes("status") &&
        String(idx).includes("ملغى")
    ),
    "idx_dtrx_reversed_unique should exclude cancelled reversals from its predicate"
  );

  // 8. Approved records can never be cancelled in place — neither the
  // reversal itself nor (critically) its original while the reversal is
  // active. The only correction path is a reversal entry.
  assert.equal(
    (
      await fetch(`${TX_URL}/${revTx.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ملغى", cancel_reason: "" }),
      })
    ).status,
    400
  );
  const cancelRevRes = await fetch(`${TX_URL}/${revTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "اختبار إلغاء حركة معتمدة" }),
  });
  assert.equal(cancelRevRes.status, 400);
  assert.equal(
    (await cancelRevRes.json()).message,
    "لا يمكن إلغاء حركة معتمدة؛ لتصحيحها أو إبطال أثرها أنشئ حركة عكسية موثّقة."
  );
  const cancelOriginalRes = await fetch(`${TX_URL}/${draftTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "اختبار إلغاء الأصل بعد عكسه" }),
  });
  assert.equal(cancelOriginalRes.status, 400);
  const rlAfterCancelAttempts = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterCancelAttempts.items[0].current_stock, 120);

  // 8b. Undoing the reversal is done by reversing the reversal (which
  // restores the original effect: 120 + 20 = 140), never by cancelling it
  const revOfRevRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-16",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 5,
      conversion_factor: 4,
      price_list: "يدوي",
      unit_price: 1100,
      status: "معتمد",
      reversed_transaction: revTx.id,
      notes: "حركة عكسية للحركة العكسية لاختبار الاستعادة",
    }),
  });
  assert.equal(revOfRevRes.status, 200);
  const revOfRevTx = await revOfRevRes.json();
  assert.equal(revOfRevTx.reversed_transaction, revTx.id);
  assert.equal(revOfRevTx.status, "معتمد");
  const rlAfterRevOfRev = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterRevOfRev.items[0].current_stock, 140);

  // 8c. A transaction linked by an approved reversal cannot be deleted: the
  // database would otherwise clear the reversal's link without validation
  const linkTargetDraftRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-19",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(linkTargetDraftRes.status, 200);
  const linkTargetTx = await linkTargetDraftRes.json();
  const approveLinkTargetRes = await fetch(`${TX_URL}/${linkTargetTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(approveLinkTargetRes.status, 200);
  const linkedRevRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-19",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: supplierAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
      reversed_transaction: linkTargetTx.id,
      notes: "حركة عكسية لاختبار حماية الحذف",
    }),
  });
  assert.equal(linkedRevRes.status, 200);

  const deleteLinkedRes = await fetch(`${TX_URL}/${linkTargetTx.id}`, { method: "DELETE" });
  assert.equal(deleteLinkedRes.status, 400);
  const deleteLinkedJson = await deleteLinkedRes.json();
  assert.equal(
    deleteLinkedJson.message,
    "لا يمكن حذف حركة مرتبطة بحركة عكسية؛ احتفظ بها للحفاظ على مسار المراجعة."
  );

  // 9. Over-issuing beyond the available balance (140 - 160) is rejected
  // Over-issue is now ALLOWED system-wide with negative stock accurately
  // persisted in reorderLevels.current_stock (140 - 160 = -20)
  const overIssueRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-17",
      transaction_number: "AUTO",
      transaction_type: "بيع",
      from_account: mainWarehouse.id,
      to_account: customerAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 40,
      conversion_factor: 4,
      price_list: "سعر جملة",
      status: "معتمد",
    }),
  });
  assert.equal(overIssueRes.status, 200);
  const overIssueRec = await overIssueRes.json();
  const rlAfterOverIssue = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterOverIssue.items[0].current_stock, -20);
  // Restore balance to 140 via a documented reversal of the over-issue so later assertions stay deterministic
  const reverseOverIssueRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-17",
      transaction_number: "AUTO",
      transaction_type: "بيع",
      from_account: customerAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 40,
      price_list: "يدوي",
      unit_price: overIssueRec.unit_price,
      status: "معتمد",
      reversed_transaction: overIssueRec.id,
      notes: "عكس اختبار السماح بالرصيد السالب",
    }),
  });
  assert.equal(reverseOverIssueRes.status, 200, await reverseOverIssueRes.clone().text());
  const rlRestored = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlRestored.items[0].current_stock, 140);

  // Future-dated movements are rejected (derived +30 days so the case
  // stays in the future on any run date)
  const futureDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const futureRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: futureDate,
      transaction_number: "AUTO",
      transaction_type: "بيع",
      from_account: mainWarehouse.id,
      to_account: customerAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر جملة",
      status: "معتمد",
    }),
  });
  assert.equal(futureRes.status, 400);
  assert.equal((await futureRes.json()).message, "لا يمكن تسجيل حركة بتاريخ مستقبلي.");

  // A record cannot be born cancelled
  const bornCancelledRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-17",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "ملغى",
      cancel_reason: "اختبار الولادة ملغاة",
    }),
  });
  assert.equal(bornCancelledRes.status, 400);
  assert.equal(
    (await bornCancelledRes.json()).message,
    "لا يمكن إنشاء حركة بحالة ملغاة مباشرة؛ أنشئها مسودة ثم ألغِها بسبب موثّق."
  );

  // 10. Deleting a draft succeeds cleanly
  const tempDraftRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-18",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      conversion_factor: 4,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(tempDraftRes.status, 200);
  const tempDraft = await tempDraftRes.json();

  // Cancelling a draft requires a documented reason...
  assert.equal(
    (
      await fetch(`${TX_URL}/${tempDraft.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "ملغى", cancel_reason: "" }),
      })
    ).status,
    400
  );
  // ...and with a reason it succeeds, after which the record is frozen
  const cancelDraftRes = await fetch(`${TX_URL}/${tempDraft.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "اختبار إلغاء مسودة موثّق" }),
  });
  assert.equal(cancelDraftRes.status, 200);
  assert.equal((await cancelDraftRes.json()).status, "ملغى");
  assert.equal(
    (
      await fetch(`${TX_URL}/${tempDraft.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: "تعديل بعد الإلغاء" }),
      })
    ).status,
    400
  );
  assert.equal((await fetch(`${TX_URL}/${tempDraft.id}`, { method: "DELETE" })).status, 400);

  // Deleting a (still) draft succeeds cleanly
  const deletableDraftRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-18",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      conversion_factor: 4,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(deletableDraftRes.status, 200);
  const deletableDraft = await deletableDraftRes.json();
  assert.equal((await fetch(`${TX_URL}/${deletableDraft.id}`, { method: "DELETE" })).status, 204);

  // 11. A linked "reversal" whose accounts do not exactly swap its target's
  // accounts is not a genuine reversal and must be rejected outright, even
  // while every account involved is enabled.
  const reenableAccRes = await fetch(`${ACCOUNTS_URL}/${tempAcc.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: true }),
  });
  assert.equal(reenableAccRes.status, 200);

  const legacyTargetRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-20",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(legacyTargetRes.status, 200);
  const legacyTargetTx = await legacyTargetRes.json();

  // Not a genuine swap of the target (to_account is tempAcc, not supplierAcc)
  const legacyRevRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-20",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: tempAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
      reversed_transaction: legacyTargetTx.id,
    }),
  });
  assert.equal(legacyRevRes.status, 400);
  assert.equal(
    (await legacyRevRes.json()).message,
    "الحركة العكسية يجب أن تعكس الحركة الأصلية بالكامل: نفس نوع العملية والصنف والوحدة والكمية، مع عكس حسابي المصدر والوجهة."
  );

  const disableAccAgainRes = await fetch(`${ACCOUNTS_URL}/${tempAcc.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  assert.equal(disableAccAgainRes.status, 200);

  // Fake reversal: disabled account + link to a transaction with no active
  // reversal, but the accounts are not the swap of the target, so the
  // disabled-account rule applies normally (and fires before mirroring)
  const fakeRevRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-20",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: tempAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
      reversed_transaction: legacyTargetTx.id,
    }),
  });
  assert.equal(fakeRevRes.status, 400);
  const fakeRevJson = await fakeRevRes.json();
  assert.equal(
    fakeRevJson.message,
    `حساب المصدر "${disabledAccName}" معطّل حالياً؛ لا يمكن تسجيل حركة جديدة عليه.`
  );

  // 12. Snapshot freeze: editing the unit relation afterwards must not
  // reprice/re-factor already-entered drafts or approved records
  const relationsJson = await (await fetch(`${IUR_URL}?perPage=200`)).json();
  const milkQistRelation = relationsJson.items.find((r) => r.item === rawMilk.id && r.unit === qistUnit.id);
  assert.ok(milkQistRelation, "Seeded milk/qist unit relation should exist");

  const patchRelationRes = await fetch(`${IUR_URL}/${milkQistRelation.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ purchase_price: 9999, conversion_factor: 5 }),
  });
  assert.equal(patchRelationRes.status, 200);

  // Approved record: a status-only no-op update keeps its frozen snapshot
  const approvedFreezeRes = await fetch(`${TX_URL}/${draftTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(approvedFreezeRes.status, 200);
  const approvedFreezeTx = await approvedFreezeRes.json();
  assert.equal(approvedFreezeTx.price_list, "سعر شراء");
  assert.equal(approvedFreezeTx.unit_price, 1100);
  assert.equal(approvedFreezeTx.conversion_factor, 4);
  assert.equal(approvedFreezeTx.total_quantity, 20);
  assert.equal(approvedFreezeTx.total_price, 5500);

  // Draft entered at the new relation values keeps them when approved
  // after the relation changes again
  const freezeDraftRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-21",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
      notes: "مسودة اختبار تجميد القيم",
    }),
  });
  assert.equal(freezeDraftRes.status, 200);
  const freezeDraftTx = await freezeDraftRes.json();
  assert.equal(freezeDraftTx.unit_price, 9999);
  assert.equal(freezeDraftTx.conversion_factor, 5);

  const patchRelation2Res = await fetch(`${IUR_URL}/${milkQistRelation.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ purchase_price: 1, conversion_factor: 2 }),
  });
  assert.equal(patchRelation2Res.status, 200);

  const freezeApproveRes = await fetch(`${TX_URL}/${freezeDraftTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(freezeApproveRes.status, 200);
  const freezeApprovedTx = await freezeApproveRes.json();
  assert.equal(freezeApprovedTx.unit_price, 9999);
  assert.equal(freezeApprovedTx.conversion_factor, 5);
  assert.equal(freezeApprovedTx.total_quantity, 5);
  assert.equal(freezeApprovedTx.total_price, 9999);

  // 12c. Reversal dating/reason rules against legacyTargetTx (2026-01-20):
  // dated before the original is rejected, a missing reason is rejected,
  // and a draft reversal only affects stock once approved
  const revDateBody = {
    transaction_date: "2026-01-19",
    transaction_number: "AUTO",
    transaction_type: "شراء",
    from_account: mainWarehouse.id,
    to_account: supplierAcc.id,
    item: rawMilk.id,
    unit: qistUnit.id,
    quantity: 1,
    price_list: "يدوي",
    unit_price: 1100,
    status: "مسودة",
    reversed_transaction: legacyTargetTx.id,
    notes: "سبب كافٍ لاختبار التاريخ",
  };
  const revEarlyRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(revDateBody),
  });
  assert.equal(revEarlyRes.status, 400);
  assert.equal(
    (await revEarlyRes.json()).message,
    "لا يمكن أن يسبق تاريخ الحركة العكسية تاريخ الحركة الأصلية."
  );

  const revNoReasonRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...revDateBody, transaction_date: "2026-01-20", notes: "" }),
  });
  assert.equal(revNoReasonRes.status, 400);
  assert.equal(
    (await revNoReasonRes.json()).message,
    "سبب إنشاء الحركة العكسية مطلوب ويُدوَّن في ملاحظات الحركة."
  );

  const draftRevRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...revDateBody, transaction_date: "2026-01-20", notes: "عكسية مسودة لاختبار الاعتماد" }),
  });
  assert.equal(draftRevRes.status, 200);
  const draftRevTx = await draftRevRes.json();
  assert.equal(draftRevTx.status, "مسودة");
  const rlBeforeDraftRevApprove = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlBeforeDraftRevApprove.items[0].current_stock, 149);

  // Approving with a stale version token (the draft changed after review)
  // is rejected; approving with the reviewed version succeeds
  const staleApproveRes = await fetch(`${TX_URL}/${draftRevTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Expected-Updated": "2000-01-01 00:00:00.000Z" },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(staleApproveRes.status, 400);
  assert.match((await staleApproveRes.json()).message, /تغيرت هذه المسودة/);

  const approveDraftRevRes = await fetch(`${TX_URL}/${draftRevTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Expected-Updated": draftRevTx.updated },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(approveDraftRevRes.status, 200);
  const approvedDraftRevTx = await approveDraftRevRes.json();
  assert.equal(approvedDraftRevTx.status, "معتمد");
  assert.equal(approvedDraftRevTx.unit_price, 1100);
  assert.equal(approvedDraftRevTx.conversion_factor, 4);
  const rlAfterDraftRevApprove = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterDraftRevApprove.items[0].current_stock, 145);

  // 13. Legacy draft reversal with empty notes: clearing notes on a normal
  // edit stays rejected, but the documented draft-to-cancelled transition
  // with the audit link intact is allowed despite the empty notes
  const legacyCancelTargetRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-21",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(legacyCancelTargetRes.status, 200);
  const legacyCancelTarget = await legacyCancelTargetRes.json();

  const legacyDraftRevRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-21",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: mainWarehouse.id,
      to_account: supplierAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "يدوي",
      unit_price: legacyCancelTarget.unit_price,
      status: "مسودة",
      reversed_transaction: legacyCancelTarget.id,
      notes: "عكسية مسودة قديمة",
    }),
  });
  assert.equal(legacyDraftRevRes.status, 200);
  const legacyDraftRev = await legacyDraftRevRes.json();

  const clearNotesRes = await fetch(`${TX_URL}/${legacyDraftRev.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes: "" }),
  });
  assert.equal(clearNotesRes.status, 400);
  assert.match((await clearNotesRes.json()).message, /سبب إنشاء الحركة العكسية مطلوب/);

  const legacyCancelRes = await fetch(`${TX_URL}/${legacyDraftRev.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "إلغاء مسودة عكسية موثّق", notes: "" }),
  });
  assert.equal(legacyCancelRes.status, 200);
  assert.equal((await legacyCancelRes.json()).status, "ملغى");

  // 14. Stock classification keys on the is_stock_holding flag, not the
  // display name: renaming the warehouse set keeps the overdraw guard on
  const setsRes = await fetch(`${BASE_URL}/api/collections/accountsSets/records?perPage=50`);
  assert.equal(setsRes.status, 200);
  const warehouseSet = (await setsRes.json()).items.find((s) => s.name === "مخزن");
  assert.ok(warehouseSet, "Seeded warehouse account set should exist");
  assert.equal(warehouseSet.is_stock_holding, true);

  const renameSetRes = await fetch(`${BASE_URL}/api/collections/accountsSets/records/${warehouseSet.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "مخزن رئيسي" }),
  });
  assert.equal(renameSetRes.status, 200);
  assert.equal((await renameSetRes.json()).is_stock_holding, true);

  // Renamed stock-holding set still allows over-issue while tracking exact negative stock
  const renamedOverIssueRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-21",
      transaction_number: "AUTO",
      transaction_type: "بيع",
      from_account: mainWarehouse.id,
      to_account: customerAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 99999,
      price_list: "سعر جملة",
      status: "معتمد",
    }),
  });
  assert.equal(renamedOverIssueRes.status, 200);
  const renamedOverRec = await renamedOverIssueRes.json();
  const rlAfterRenamed = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.ok(rlAfterRenamed.items[0].current_stock < 0);
  // Reverse so later tests keep expected balances
  const revRenamed = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-21",
      transaction_number: "AUTO",
      transaction_type: "بيع",
      from_account: customerAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 99999,
      price_list: "يدوي",
      unit_price: renamedOverRec.unit_price,
      status: "معتمد",
      reversed_transaction: renamedOverRec.id,
      notes: "عكس اختبار الفئة المعاد تسميتها",
    }),
  });
  assert.equal(revRenamed.status, 200);

  const restoreSetRes = await fetch(`${BASE_URL}/api/collections/accountsSets/records/${warehouseSet.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "مخزن" }),
  });
  assert.equal(restoreSetRes.status, 200);

  // 15a. Invoice header consistency: lines sharing one transaction number
  // must agree on date/type/accounts with the group's earliest line
  const hdrLine1Res = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-22",
      transaction_number: "TEST-HDR-1",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(hdrLine1Res.status, 200);

  const hdrMismatchRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-23",
      transaction_number: "TEST-HDR-1",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(hdrMismatchRes.status, 400);
  assert.match((await hdrMismatchRes.json()).message, /ترويسة/);

  const hdrLine2Res = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-22",
      transaction_number: "TEST-HDR-1",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 2,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(hdrLine2Res.status, 200);

  // Same-number lines must also match canonical type and both accounts
  const allAccountsForHdr = (
    await (await fetch(`${ACCOUNTS_URL}?perPage=200`)).json()
  ).items;
  const hdrSetsJson = await (
    await fetch(`${BASE_URL}/api/collections/accountsSets/records?perPage=100`)
  ).json();
  const hdrSetNameById = new Map(hdrSetsJson.items.map((s) => [s.id, s.name]));
  const altSupplierAcc = allAccountsForHdr.find(
    (a) =>
      a.id !== supplierAcc.id &&
      ["مورد", "مورد لبن", "خزينة", "موظف"].includes(hdrSetNameById.get(a.account_set))
  );
  assert.ok(altSupplierAcc, "Second supplier-side account should exist for header tests");
  const altWarehouseAcc = allAccountsForHdr.find(
    (a) => a.id !== mainWarehouse.id && hdrSetNameById.get(a.account_set) === "مخزن"
  );
  assert.ok(altWarehouseAcc, "Second warehouse account should exist for header tests");

  const hdrTypeMismatchRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-22",
      transaction_number: "TEST-HDR-1",
      transaction_type: "بيع",
      from_account: mainWarehouse.id,
      to_account: customerAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر جملة",
      status: "معتمد",
    }),
  });
  assert.equal(hdrTypeMismatchRes.status, 400);
  assert.match((await hdrTypeMismatchRes.json()).message, /ترويسة/);

  const hdrFromMismatchRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-22",
      transaction_number: "TEST-HDR-1",
      transaction_type: "شراء",
      from_account: altSupplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(hdrFromMismatchRes.status, 400);
  assert.match((await hdrFromMismatchRes.json()).message, /ترويسة/);

  const hdrToMismatchRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-22",
      transaction_number: "TEST-HDR-1",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: altWarehouseAcc.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(hdrToMismatchRes.status, 400);
  assert.match((await hdrToMismatchRes.json()).message, /ترويسة/);

  // 15b. Approval revalidation: deactivating the operation type after a
  // draft was entered blocks its approval until reactivated
  const draftForApprovalRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-24",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(draftForApprovalRes.status, 200);
  const draftForApproval = await draftForApprovalRes.json();

  const opTypesJson = await (
    await fetch(`${BASE_URL}/api/collections/operationTypes/records?perPage=100`)
  ).json();
  const purchaseOp = opTypesJson.items.find((o) => o.name === "شراء");
  assert.ok(purchaseOp, "Seeded purchase operation type should exist");

  const deactivateOpRes = await fetch(`${BASE_URL}/api/collections/operationTypes/records/${purchaseOp.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  assert.equal(deactivateOpRes.status, 200);

  const approveDisabledOpRes = await fetch(`${TX_URL}/${draftForApproval.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(approveDisabledOpRes.status, 400);
  assert.match((await approveDisabledOpRes.json()).message, /معطّل/);

  // A brand-new approved posting is likewise rejected while disabled
  const newWhileOpDisabledRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-24",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(newWhileOpDisabledRes.status, 400);
  assert.match((await newWhileOpDisabledRes.json()).message, /معطّل/);

  const reactivateOpRes = await fetch(`${BASE_URL}/api/collections/operationTypes/records/${purchaseOp.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: true }),
  });
  assert.equal(reactivateOpRes.status, 200);

  const approveRestoredRes = await fetch(`${TX_URL}/${draftForApproval.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(approveRestoredRes.status, 200);

  // 15c. A disabled item blocks approval of a draft referencing it
  const draftItemTargetRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-24",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(draftItemTargetRes.status, 200);
  const draftItemTarget = await draftItemTargetRes.json();

  const disableItemRes = await fetch(`${ITEMS_URL}/${rawMilk.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  assert.equal(disableItemRes.status, 200);

  const approveDisabledItemRes = await fetch(`${TX_URL}/${draftItemTarget.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "معتمد" }),
  });
  assert.equal(approveDisabledItemRes.status, 400);
  assert.match((await approveDisabledItemRes.json()).message, /معطّل/);

  // A brand-new approved posting is likewise rejected while disabled
  const newWhileItemDisabledRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-24",
      transaction_number: "AUTO",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(newWhileItemDisabledRes.status, 400);
  assert.match((await newWhileItemDisabledRes.json()).message, /معطّل/);

  const enableItemRes = await fetch(`${ITEMS_URL}/${rawMilk.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: true }),
  });
  assert.equal(enableItemRes.status, 200);

  // 15d. An operation type with empty allowed sets cannot be created
  const emptyTypeRes = await fetch(`${BASE_URL}/api/collections/operationTypes/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "نوع اختبار فارغ الفئات",
      tone: "adjustment",
      allowed_from_sets: [],
      allowed_to_sets: [],
      is_active: true,
    }),
  });
  assert.equal(emptyTypeRes.status, 400);
  assert.match((await emptyTypeRes.json()).message, /فئة واحدة على الأقل/);

  // 15e. Reorder levels accept any stock-holding location (sales outlet),
  // not only accounts in the set named "مخزن", and reject other accounts
  const allSetsJson = await (
    await fetch(`${BASE_URL}/api/collections/accountsSets/records?perPage=100`)
  ).json();
  const outletSet = allSetsJson.items.find((s) => s.name === "منفذ بيع");
  assert.ok(outletSet, "Seeded sales-outlet account set should exist");
  assert.equal(outletSet.is_stock_holding, true);

  // Rename the set (flag stays true) so eligibility provably keys on
  // is_stock_holding, not on the legacy display name
  const renameOutletSetRes = await fetch(`${BASE_URL}/api/collections/accountsSets/records/${outletSet.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "نقطة توزيع اختبارية" }),
  });
  assert.equal(renameOutletSetRes.status, 200);
  const renamedOutletSet = await renameOutletSetRes.json();
  assert.equal(renamedOutletSet.name, "نقطة توزيع اختبارية");
  assert.equal(renamedOutletSet.is_stock_holding, true);
  const outletAccRes = await fetch(ACCOUNTS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "منفذ اختبار حدود الطلب",
      account_set: outletSet.id,
      is_active: true,
    }),
  });
  assert.equal(outletAccRes.status, 200);
  const outletAcc = await outletAccRes.json();

  const outletReorderRes = await fetch(REORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      warehouse: outletAcc.id,
      warehouse_type: "طلب شراء",
      item: cheeseItem.id,
      unit: cartonUnit.id,
      reorder_point: 5,
      safety_stock: 1,
      max_stock: 50,
      notes: "اختبار حد طلب لمنفذ بيع",
    }),
  });
  assert.equal(outletReorderRes.status, 200);

  const restoreOutletSetRes = await fetch(`${BASE_URL}/api/collections/accountsSets/records/${outletSet.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "منفذ بيع" }),
  });
  assert.equal(restoreOutletSetRes.status, 200);

  const customerReorderRes = await fetch(REORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      warehouse: customerAcc.id,
      warehouse_type: "طلب شراء",
      item: cheeseItem.id,
      unit: cartonUnit.id,
      reorder_point: 5,
      safety_stock: 1,
      max_stock: 50,
      notes: "اختبار رفض حد طلب لغير مخزن",
    }),
  });
  assert.equal(customerReorderRes.status, 400);
  assert.match((await customerReorderRes.json()).message, /تحمل مخزوناً/);

  // 15f. A fully-cancelled invoice number is closed for new lines, while a
  // mixed group (some live lines) stays open with a matching header
  const closedDraftRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-25",
      transaction_number: "TEST-HDR-CLOSED",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(closedDraftRes.status, 200);
  const closedDraft = await closedDraftRes.json();
  const cancelClosedRes = await fetch(`${TX_URL}/${closedDraft.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "إلغاء موثق لاختبار إغلاق الفاتورة" }),
  });
  assert.equal(cancelClosedRes.status, 200);

  const reuseClosedRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-25",
      transaction_number: "TEST-HDR-CLOSED",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(reuseClosedRes.status, 400);
  assert.match((await reuseClosedRes.json()).message, /ملغاة/);

  const mixDraftARes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-25",
      transaction_number: "TEST-HDR-MIX",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(mixDraftARes.status, 200);
  const mixDraftBRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-25",
      transaction_number: "TEST-HDR-MIX",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(mixDraftBRes.status, 200);
  const mixDraftB = await mixDraftBRes.json();
  const cancelMixBRes = await fetch(`${TX_URL}/${mixDraftB.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "إلغاء موثق لبند في فاتورة مختلطة" }),
  });
  assert.equal(cancelMixBRes.status, 200);

  const mixLineCRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-25",
      transaction_number: "TEST-HDR-MIX",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(mixLineCRes.status, 200);

  // 15g. Canonical (earliest) draft line: notes-only edits pass, header
  // changes are blocked while an approved sibling exists, and allowed
  // when every sibling is still a draft
  const canonDraftRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-26",
      transaction_number: "TEST-HDR-3",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(canonDraftRes.status, 200);
  const canonDraft = await canonDraftRes.json();

  const canonSiblingRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-26",
      transaction_number: "TEST-HDR-3",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "معتمد",
    }),
  });
  assert.equal(canonSiblingRes.status, 200);

  const canonNotesRes = await fetch(`${TX_URL}/${canonDraft.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes: "ملاحظة على البند الأقدم" }),
  });
  assert.equal(canonNotesRes.status, 200);

  const canonHeaderRes = await fetch(`${TX_URL}/${canonDraft.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transaction_date: "2026-01-27" }),
  });
  assert.equal(canonHeaderRes.status, 400);
  assert.match((await canonHeaderRes.json()).message, /بندها الأقدم/);

  const canonDraft2Res = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-26",
      transaction_number: "TEST-HDR-4",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(canonDraft2Res.status, 200);
  const canonDraft2 = await canonDraft2Res.json();
  const draftSiblingRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: "2026-01-26",
      transaction_number: "TEST-HDR-4",
      transaction_type: "شراء",
      from_account: supplierAcc.id,
      to_account: mainWarehouse.id,
      item: rawMilk.id,
      unit: qistUnit.id,
      quantity: 1,
      price_list: "سعر شراء",
      status: "مسودة",
    }),
  });
  assert.equal(draftSiblingRes.status, 200);
  const canonMoveRes = await fetch(`${TX_URL}/${canonDraft2.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transaction_date: "2026-01-28" }),
  });
  assert.equal(canonMoveRes.status, 200);
});
