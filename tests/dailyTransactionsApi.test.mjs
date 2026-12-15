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

  // 8. Documented cancellation of revTx requires cancel_reason and restores stock to 140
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
  const cancelRes = await fetch(`${TX_URL}/${revTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "اختبار إلغاء موثق" }),
  });
  assert.equal(cancelRes.status, 200);
  const rlAfterCancel = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterCancel.items[0].current_stock, 140);

  // 8b. A cancelled reversal frees the original: a replacement reversal for the
  // same original succeeds and coexists with the cancelled one (140 - 20 = 120)
  const replacementRevRes = await fetch(TX_URL, {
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
      notes: "حركة عكسية بديلة بعد إلغاء الأولى",
    }),
  });
  assert.equal(replacementRevRes.status, 200);
  const replacementRevTx = await replacementRevRes.json();
  assert.equal(replacementRevTx.reversed_transaction, draftTx.id);
  assert.equal(replacementRevTx.status, "معتمد");
  const rlAfterReplacement = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterReplacement.items[0].current_stock, 120);

  // Cancel the replacement so the stock is back to 140 for the next section
  const cancelReplacementRes = await fetch(`${TX_URL}/${replacementRevTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "اختبار إلغاء الحركة العكسية البديلة" }),
  });
  assert.equal(cancelReplacementRes.status, 200);
  const rlAfterCancelReplacement = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterCancelReplacement.items[0].current_stock, 140);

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

  // 9. Negative stock balance sync succeeds & stores negative number for error alert (140 - 160 = -20)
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
  const rlAfterOverIssue = await (
    await fetch(`${REORDER_URL}?filter=(warehouse='${mainWarehouse.id}'%26%26item='${rawMilk.id}')`)
  ).json();
  assert.equal(rlAfterOverIssue.items[0].current_stock, -20);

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
  assert.equal((await fetch(`${TX_URL}/${tempDraft.id}`, { method: "DELETE" })).status, 204);

  // 11. Legacy linked reversal: created while its accounts are enabled with
  // accounts that do not match its target's swapped accounts. After one of
  // its accounts is disabled, a status-only documented cancellation must
  // still succeed because its own accounts did not change.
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
  assert.equal(legacyRevRes.status, 200);
  const legacyRevTx = await legacyRevRes.json();
  assert.equal(legacyRevTx.reversed_transaction, legacyTargetTx.id);

  const disableAccAgainRes = await fetch(`${ACCOUNTS_URL}/${tempAcc.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  assert.equal(disableAccAgainRes.status, 200);

  const cancelLegacyRevRes = await fetch(`${TX_URL}/${legacyRevTx.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "ملغى", cancel_reason: "اختبار إلغاء حركة عكسية قديمة" }),
  });
  assert.equal(cancelLegacyRevRes.status, 200);

  // Fake reversal: disabled account + link to a transaction with no active
  // reversal (the legacy one is now cancelled), but the accounts are not
  // the swap of the target, so the disabled-account rule applies normally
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
});
