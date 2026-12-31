import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { attachLogTail, waitForHealth } from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18116;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_vouchers_test");
const BATCH_URL = `${BASE_URL}/api/transaction-batches`;
const TX_URL = `${BASE_URL}/api/collections/dailyTransactions/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const UNITS_URL = `${BASE_URL}/api/collections/units/records`;
const REL_URL = `${BASE_URL}/api/collections/itemUnitsRelations/records`;
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const SETS_URL = `${BASE_URL}/api/collections/accountsSets/records`;
const REORDER_URL = `${BASE_URL}/api/collections/reorderLevels/records`;

test("PocketBase transaction-batches API: atomic create, idempotency, draft edit, append, approve, cancel, retention & 500-line benchmark", async (t) => {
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
  let activePb = pb;

  t.after(() => {
    activePb?.kill("SIGTERM");
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });

  await waitForHealth(BASE_URL, 10000, readLog);

  // 1. Static Phase 3 assets served cleanly
  for (const asset of [
    "/css/vouchers.css",
    "/js/services/vouchersService.js",
    "/js/utils/voucherPrintHelper.js",
    "/js/components/voucherGrid.js",
    "/js/pages/vouchersPage.js",
  ]) {
    const res = await fetch(`${BASE_URL}${asset}`);
    assert.equal(res.status, 200, `${asset} should be served`);
  }

  // 2. Setup fresh isolated supplier, warehouse, customer, unit, item, and reorderLevel
  const sets = (await (await fetch(`${SETS_URL}?perPage=100`)).json()).items;
  const accounts = (await (await fetch(`${ACCOUNTS_URL}?perPage=100`)).json()).items;
  const units = (await (await fetch(`${UNITS_URL}?perPage=50`)).json()).items;

  const whSet = sets.find((s) => s.name === "مخزن");
  const supSet = sets.find((s) => s.name === "مورد");
  const cusSet = sets.find((s) => s.name === "عميل");
  assert.ok(whSet && supSet && cusSet);

  const mkAcc = async (name, account_set) => {
    const r = await fetch(ACCOUNTS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, account_set, is_active: true }),
    });
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  };

  const wh = await mkAcc("مخزن اختبار الفواتير", whSet.id);
  const sup = await mkAcc("مورد اختبار الفواتير", supSet.id);
  const cus = await mkAcc("عميل اختبار الفواتير", cusSet.id);
  const unit = units[0];

  const bundleRes = await fetch(`${BASE_URL}/api/items-with-units`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: { name: "صنف اختبار الفواتير الذرية" },
      baseUnit: { unit: unit.id, purchase_price: 10, wholesale_price: 15 },
      subUnits: [],
    }),
  });
  assert.equal(bundleRes.status, 200, await bundleRes.clone().text());
  const { item } = await bundleRes.json();

  const rlRes = await fetch(REORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      warehouse: wh.id,
      item: item.id,
      unit: unit.id,
      warehouse_type: "طلب شراء",
      reorder_point: 5,
      safety_stock: 2,
    }),
  });
  assert.equal(rlRes.status, 200, await rlRes.clone().text());
  const reorderRec = await rlRes.json();

  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const buyHeader = {
    transaction_date: todayIso,
    transaction_type: "شراء",
    from_account: sup.id,
    to_account: wh.id,
    status: "معتمد",
  };
  const sellHeader = {
    transaction_date: todayIso,
    transaction_type: "بيع",
    from_account: wh.id,
    to_account: cus.id,
    status: "معتمد",
  };

  // 3. Atomic create (5 lines) under ONE shared OP number + idempotency replay + 409 mismatch
  const key1 = "vouch-idemp-001";
  const buyLines = Array.from({ length: 5 }, (_, idx) => ({
    item: item.id,
    unit: unit.id,
    quantity: 2,
    price_list: "يدوي",
    unit_price: 10,
    notes: `سطر شراء ${idx + 1}`,
  }));

  const createRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key1 },
    body: JSON.stringify({ mode: "create", header: buyHeader, lines: buyLines }),
  });
  assert.equal(createRes.status, 200, await createRes.clone().text());
  const createJson = await createRes.json();
  assert.equal(createJson.replayed, false);
  assert.equal(createJson.lineCount, 5);
  assert.ok(createJson.transactionNumber.startsWith("OP-"));
  for (const r of createJson.createdRecords) {
    assert.equal(r.transaction_number, createJson.transactionNumber);
  }
  const stockAfterBuy = Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock);
  assert.equal(stockAfterBuy, 10);

  // Replay with header-only Idempotency-Key -> zero double stock movement
  const replayRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key1 },
    body: JSON.stringify({ mode: "create", header: buyHeader, lines: buyLines }),
  });
  assert.equal(replayRes.status, 200);
  const replayJson = await replayRes.json();
  assert.equal(replayJson.replayed, true);
  assert.equal(replayJson.transactionNumber, createJson.transactionNumber);
  assert.equal(replayJson.createdRecords.length, 5);
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), 10);

  // Mismatch with same key -> 409
  const mismatchRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key1 },
    body: JSON.stringify({
      mode: "create",
      header: buyHeader,
      lines: [{ ...buyLines[0], quantity: 99 }],
    }),
  });
  assert.equal(mismatchRes.status, 409);

  // 4. Rollback on failing line #10 (index 9) returns exact lineIndex / lineNumber / field
  const tenLinesWithBadTenth = Array.from({ length: 10 }, (_, idx) => ({
    item: idx === 9 ? "nonexistent_item" : item.id,
    unit: unit.id,
    quantity: 1,
    price_list: "يدوي",
    unit_price: 10,
    notes: "اختبار تراجع سطر 10",
  }));
  const badTenRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "create", header: buyHeader, lines: tenLinesWithBadTenth }),
  });
  assert.equal(badTenRes.status, 400);
  const badTenJson = await badTenRes.json();
  assert.equal(badTenJson.lineIndex, 9);
  assert.equal(badTenJson.lineNumber, 10);
  assert.equal(badTenJson.field, "item");
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), 10);

  // 5. Negative stock is ALLOWED with non-blocking structured warnings (stock = 10, sell 6 then 6 -> balance = -2 + warning!)
  const oversellRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "create",
      header: sellHeader,
      lines: [
        { item: item.id, unit: unit.id, quantity: 6, price_list: "يدوي", unit_price: 15 },
        { item: item.id, unit: unit.id, quantity: 6, price_list: "يدوي", unit_price: 15 },
      ],
    }),
  });
  assert.equal(oversellRes.status, 200, await oversellRes.clone().text());
  const oversellJson = await oversellRes.json();
  assert.equal(oversellJson.lineCount, 2);
  assert.ok(Array.isArray(oversellJson.warnings) && oversellJson.warnings.length >= 1);
  assert.equal(oversellJson.warnings[0].code, "NEGATIVE_STOCK");
  assert.equal(oversellJson.warnings[0].balance, -2);
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), -2);

  // Replenish +12 via atomic buy so stock is back at 10 for subsequent assertions
  const replenishRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "create",
      header: buyHeader,
      lines: [{ item: item.id, unit: unit.id, quantity: 12, price_list: "يدوي", unit_price: 10 }],
    }),
  });
  assert.equal(replenishRes.status, 200);
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), 10);

  // 6. Append mode adds line to live voucher; approved voucher rejects edit & cancel
  const appendRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "append",
      transactionNumber: createJson.transactionNumber,
      header: buyHeader,
      lines: [{ item: item.id, unit: unit.id, quantity: 3, price_list: "يدوي", unit_price: 10, notes: "ملحق" }],
    }),
  });
  assert.equal(appendRes.status, 200, await appendRes.clone().text());
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), 13);

  const editApprovedRes = await fetch(`${BATCH_URL}/${encodeURIComponent(createJson.transactionNumber)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      header: buyHeader,
      lines: [{ item: item.id, unit: unit.id, quantity: 1, price_list: "يدوي", unit_price: 10 }],
    }),
  });
  assert.equal(editApprovedRes.status, 400);

  const cancelApprovedRes = await fetch(`${BATCH_URL}/${encodeURIComponent(createJson.transactionNumber)}/cancel-draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cancel_reason: "محاولة إلغاء معتمد" }),
  });
  assert.equal(cancelApprovedRes.status, 400);

  // 7. Create pure draft voucher -> edit with header change (change type + swap accounts + delete canonical line + update line + add line!)
  const draftKey = "vouch-draft-001";
  const draftCreateRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": draftKey },
    body: JSON.stringify({
      mode: "create",
      header: { ...buyHeader, status: "مسودة" },
      lines: [
        { item: item.id, unit: unit.id, quantity: 4, price_list: "يدوي", unit_price: 10, notes: "أول بند" },
        { item: item.id, unit: unit.id, quantity: 5, price_list: "يدوي", unit_price: 10, notes: "ثاني بند" },
      ],
    }),
  });
  assert.equal(draftCreateRes.status, 200, await draftCreateRes.clone().text());
  const draftJson = await draftCreateRes.json();
  const draftTxNo = draftJson.transactionNumber;
  const [d1, d2] = draftJson.createdRecords;

  // Stale expectedUpdatedMap -> 409 VERSION_CONFLICT
  const staleRes = await fetch(`${BATCH_URL}/${encodeURIComponent(draftTxNo)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      header: { ...sellHeader, status: "مسودة" },
      expectedUpdatedMap: { [d1.id]: "2000-01-01 00:00:00.000Z", [d2.id]: d2.updated },
      lines: [{ id: d2.id, item: item.id, unit: unit.id, quantity: 6, price_list: "يدوي", unit_price: 15 }],
    }),
  });
  assert.equal(staleRes.status, 409);

  // Valid edit: delete original canonical d1, keep d2 with new qty, add new line, switch from buy -> sell!
  const expectedMap = { [d1.id]: d1.updated, [d2.id]: d2.updated };
  const editDraftRes = await fetch(`${BATCH_URL}/${encodeURIComponent(draftTxNo)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      header: { ...sellHeader, status: "مسودة" },
      expectedUpdatedMap: expectedMap,
      targetStatus: "مسودة",
      lines: [
        { id: d2.id, item: item.id, unit: unit.id, quantity: 6, price_list: "يدوي", unit_price: 15, notes: "معدل" },
        { item: item.id, unit: unit.id, quantity: 2, price_list: "يدوي", unit_price: 15, notes: "مضاف" },
      ],
    }),
  });
  assert.equal(editDraftRes.status, 200, await editDraftRes.clone().text());
  const editedJson = await editDraftRes.json();
  assert.equal(editedJson.lineCount, 2);
  assert.equal(editedJson.deletedIds.length, 1);
  assert.equal(editedJson.deletedIds[0], d1.id);
  assert.ok(editedJson.records.some((r) => r.id === d2.id));
  assert.equal(editedJson.records[0].transaction_type, "بيع");

  // Invalid targetStatus must be rejected (never silently coerced to draft)
  const updatedMap2 = Object.fromEntries(editedJson.records.map((r) => [r.id, r.updated]));
  const badStatusRes = await fetch(`${BATCH_URL}/${encodeURIComponent(draftTxNo)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      header: { ...sellHeader, status: "مسودة" },
      expectedUpdatedMap: updatedMap2,
      targetStatus: "approved",
      lines: [
        { id: d2.id, item: item.id, unit: unit.id, quantity: 6, price_list: "يدوي", unit_price: 15, notes: "معدل" },
      ],
    }),
  });
  assert.equal(badStatusRes.status, 400);

  // Edit-phase rollback: invalid item rejected while replacing draft lines
  const failEditLine = await fetch(`${BATCH_URL}/${encodeURIComponent(draftTxNo)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      header: { ...sellHeader, status: "مسودة" },
      expectedUpdatedMap: updatedMap2,
      targetStatus: "مسودة",
      lines: [
        { id: d2.id, item: item.id, unit: unit.id, quantity: 3, price_list: "يدوي", unit_price: 15, notes: "معدل" },
        { item: "nonexistent_item", unit: unit.id, quantity: 1, price_list: "يدوي", unit_price: 15 },
      ],
    }),
  });
  assert.equal(failEditLine.status, 400);
  const stillDraftAfterEditFail = await (await fetch(`${TX_URL}?filter=${encodeURIComponent(`transaction_number='${draftTxNo}'`)}`)).json();
  assert.equal(stillDraftAfterEditFail.items.length, 2);
  assert.ok(stillDraftAfterEditFail.items.every((r) => r.status === "مسودة"));

  // True approval-phase rollback: disable the item so draft edit succeeds in steps 2-3
  // and fails in step 4 (approval), proving full transaction rollback!
  const disableItemRes = await fetch(`${ITEMS_URL}/${item.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  assert.equal(disableItemRes.status, 200);
  try {
    const failApproveStep = await fetch(`${BATCH_URL}/${encodeURIComponent(draftTxNo)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        header: { ...sellHeader, status: "معتمد" },
        expectedUpdatedMap: updatedMap2,
        targetStatus: "معتمد",
        lines: [
          { id: d2.id, item: item.id, unit: unit.id, quantity: 3, price_list: "يدوي", unit_price: 15, notes: "تجربة تراجع اعتماد" },
        ],
      }),
    });
    assert.equal(failApproveStep.status, 400, "Approval of disabled item must fail");
    const stillDraft = await (await fetch(`${TX_URL}?filter=${encodeURIComponent(`transaction_number='${draftTxNo}'`)}`)).json();
    assert.equal(stillDraft.items.length, 2, "Rolled-back save+approve must preserve original 2 draft lines");
    assert.ok(stillDraft.items.every((r) => r.status === "مسودة"));
    const restoredD2 = stillDraft.items.find((r) => r.id === d2.id);
    assert.equal(Number(restoredD2.quantity), 6, "Rolled-back save+approve must restore original quantity");
  } finally {
    const reenableRes = await fetch(`${ITEMS_URL}/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_active: true }),
    });
    assert.equal(reenableRes.status, 200);
  }

  // Approve draft batch cleanly (6 + 2 = 8 <= 13 stock -> stock becomes 5)
  const approveRes = await fetch(`${BATCH_URL}/${encodeURIComponent(draftTxNo)}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedUpdatedMap: updatedMap2 }),
  });
  assert.equal(approveRes.status, 200, await approveRes.clone().text());
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), 5);

  // 8. Cancel-draft flow + reject append to fully cancelled invoice
  const cancelTargetRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "create",
      header: { ...buyHeader, status: "مسودة" },
      lines: [{ item: item.id, unit: unit.id, quantity: 1, price_list: "يدوي", unit_price: 10 }],
    }),
  });
  const cancelTargetJson = await cancelTargetRes.json();
  const cancelTxNo = cancelTargetJson.transactionNumber;

  const missingReasonRes = await fetch(`${BATCH_URL}/${encodeURIComponent(cancelTxNo)}/cancel-draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cancel_reason: "" }),
  });
  assert.equal(missingReasonRes.status, 400);

  const cancelledRes = await fetch(`${BATCH_URL}/${encodeURIComponent(cancelTxNo)}/cancel-draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cancel_reason: "إلغاء اختبار موثق" }),
  });
  assert.equal(cancelledRes.status, 200);

  const appendToCancelled = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "append",
      transactionNumber: cancelTxNo,
      header: buyHeader,
      lines: [{ item: item.id, unit: unit.id, quantity: 1, price_list: "يدوي", unit_price: 10 }],
    }),
  });
  assert.equal(appendToCancelled.status, 400);

  // 9. Performance benchmark: 200-line & 500-line atomic voucher posts
  const makeBuyBatch = (count) =>
    Array.from({ length: count }, (_, idx) => ({
      item: item.id,
      unit: unit.id,
      quantity: 1,
      price_list: "يدوي",
      unit_price: 10,
      notes: `benchmark ${idx + 1}`,
    }));

  const t200 = Date.now();
  const res200 = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "create", header: buyHeader, lines: makeBuyBatch(200) }),
  });
  const ms200 = Date.now() - t200;
  assert.equal(res200.status, 200, await res200.clone().text());
  const json200 = await res200.json();
  assert.equal(json200.lineCount, 200);

  const t500 = Date.now();
  const res500 = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "create", header: buyHeader, lines: makeBuyBatch(500) }),
  });
  const ms500 = Date.now() - t500;
  assert.equal(res500.status, 200, await res500.clone().text());
  const json500 = await res500.json();
  assert.equal(json500.lineCount, 500);
  assert.notEqual(json200.transactionNumber, json500.transactionNumber);
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), 705);
  console.log(`[BENCHMARK] transaction-batches: 200 lines = ${ms200}ms | 500 lines = ${ms500}ms`);

  // 9b. Replay preserves original NEGATIVE_STOCK warnings even after stock is replenished
  const warnKey = "voucher-warn-replay-001";
  const negPayload = {
    mode: "create",
    idempotencyKey: warnKey,
    header: sellHeader,
    lines: [{ item: item.id, unit: unit.id, quantity: 800, price_list: "يدوي", unit_price: 15 }],
  };
  const negFirstRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(negPayload),
  });
  assert.equal(negFirstRes.status, 200, await negFirstRes.clone().text());
  const negFirstJson = await negFirstRes.json();
  assert.equal(negFirstJson.replayed, false);
  assert.equal(negFirstJson.warnings.length, 1);
  assert.equal(negFirstJson.warnings[0].code, "NEGATIVE_STOCK");
  assert.equal(Number(negFirstJson.warnings[0].balance), -95);
  assert.equal(negFirstJson.warnings[0].minDate, negFirstJson.warnings[0].date);

  // Replenish stock so ledger is back positive before retrying
  const warnReplenishRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "create",
      header: buyHeader,
      lines: [{ item: item.id, unit: unit.id, quantity: 100, price_list: "يدوي", unit_price: 10 }],
    }),
  });
  assert.equal(warnReplenishRes.status, 200);
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), 5);

  // Retry original negative batch -> must replay original saved warning
  const negReplayRes = await fetch(BATCH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(negPayload),
  });
  assert.equal(negReplayRes.status, 200);
  const negReplayJson = await negReplayRes.json();
  assert.equal(negReplayJson.replayed, true);
  assert.equal(negReplayJson.warnings.length, 1);
  assert.equal(negReplayJson.warnings[0].code, "NEGATIVE_STOCK");
  assert.equal(Number(negReplayJson.warnings[0].balance), -95);
  assert.equal(Number((await (await fetch(`${REORDER_URL}/${reorderRec.id}`)).json()).current_stock), 5);

  // 10. Retention cleanup on bootstrap for voucherBatchRequests
  const pbStop = new Promise((resolve) => pb.once("exit", resolve));
  pb.kill("SIGTERM");
  await pbStop;

  const dbPath = path.join(TEST_DATA_DIR, "data.db");
  const db = new DatabaseSync(dbPath);
  const pbUtc = (daysAgo) =>
    new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString().replace("T", " ");
  try {
    db.prepare("UPDATE voucherBatchRequests SET created = ? WHERE idempotency_key = ?").run(pbUtc(10), key1);
    db.prepare("UPDATE voucherBatchRequests SET created = ? WHERE idempotency_key = ?").run(pbUtc(40), draftKey);
  } finally {
    db.close();
  }

  const pb2 = spawn(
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
  activePb = pb2;
  const readLog2 = attachLogTail(pb2);
  await waitForHealth(BASE_URL, 10000, readLog2);

  const dbVerify = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const idxRow = dbVerify
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_vbr_created'")
      .get();
    assert.ok(idxRow, "idx_vbr_created index should exist");

    const compacted = dbVerify
      .prepare("SELECT response_snapshot FROM voucherBatchRequests WHERE idempotency_key = ?")
      .get(key1);
    assert.ok(compacted);
    assert.equal(compacted.response_snapshot, "[]");

    const expired = dbVerify
      .prepare("SELECT id FROM voucherBatchRequests WHERE idempotency_key = ?")
      .get(draftKey);
    assert.equal(expired, undefined);
  } finally {
    dbVerify.close();
  }
});
