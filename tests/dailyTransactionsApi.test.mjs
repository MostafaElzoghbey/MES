import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

async function waitForHealth(timeoutMs = 10000, readLog = () => "") {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch (_) {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const tail = String(readLog() || "").trim().slice(-2048);
  throw new Error(
    "PocketBase test server did not become healthy in time." +
      (tail ? `\n--- pocketbase output (tail) ---\n${tail}` : "")
  );
}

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

  const serverLog = [];
  let serverLogBytes = 0;
  const captureServerLog = (chunk) => {
    serverLog.push(chunk);
    serverLogBytes += chunk.length;
    while (serverLogBytes > 2048 && serverLog.length > 1) {
      serverLogBytes -= serverLog.shift().length;
    }
  };
  pb.stdout.on("data", captureServerLog);
  pb.stderr.on("data", captureServerLog);

  t.after(() => {
    pb.kill("SIGTERM");
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });

  await waitForHealth(10000, () => Buffer.concat(serverLog).toString("utf8"));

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

  // Duplicate reversal rejected
  assert.equal(
    (
      await fetch(TX_URL, {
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
      })
    ).status,
    400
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
});
