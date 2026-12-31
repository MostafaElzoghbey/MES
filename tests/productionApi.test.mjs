import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { attachLogTail, waitForHealth } from "./pbTestServer.mjs";
import { pbClient } from "../frontend/js/api/pbClient.js";
import { buildProductionDraftFromRecipe, postProductionBatch } from "../frontend/js/services/productionService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18104;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_production_test");
const PD_URL = `${BASE_URL}/api/collections/productionDetails/records`;
const TX_URL = `${BASE_URL}/api/collections/dailyTransactions/records`;
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const SETS_URL = `${BASE_URL}/api/collections/accountsSets/records`;
const OP_TYPES_URL = `${BASE_URL}/api/collections/operationTypes/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const REL_URL = `${BASE_URL}/api/collections/itemUnitsRelations/records`;
const REORDER_URL = `${BASE_URL}/api/collections/reorderLevels/records`;

test("PocketBase production flow posts zero-price movements from productionDetails into dailyTransactions and updates stock", async (t) => {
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

  const prevBaseUrl = pbClient.baseUrl;
  pbClient.baseUrl = BASE_URL;
  t.after(() => {
    pbClient.baseUrl = prevBaseUrl;
    pb.kill("SIGTERM");
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });

  await waitForHealth(BASE_URL, 10000, readLog);

  // 1. Frontend assets served
  for (const urlPath of [
    "/js/services/productionService.js",
    "/js/pages/productionPage.js",
  ]) {
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `${urlPath} should be served`);
  }

  // 2. Load seeded recipe and master data
  const [pdJson, accountsJson, setsJson, opTypesJson, itemsJson, relsJson, reorderJson] = await Promise.all([
    fetch(`${PD_URL}?perPage=50`).then((r) => r.json()),
    fetch(`${ACCOUNTS_URL}?perPage=100`).then((r) => r.json()),
    fetch(`${SETS_URL}?perPage=100`).then((r) => r.json()),
    fetch(`${OP_TYPES_URL}?perPage=100`).then((r) => r.json()),
    fetch(`${ITEMS_URL}?perPage=50`).then((r) => r.json()),
    fetch(`${REL_URL}?perPage=200`).then((r) => r.json()),
    fetch(`${REORDER_URL}?perPage=100`).then((r) => r.json()),
  ]);

  const recipe = pdJson.items.find((r) => r.name === "سمن جاموسي صفيحة 16 كجم");
  assert.ok(recipe, "Seeded ghee recipe should exist");

  const mainWh = accountsJson.items.find((a) => a.name === "مخزن الخامات والتعبئة الرئيسي");
  const rawMilk = itemsJson.items.find((i) => i.name === "لبن جاموسي خام");

  const milkReorderBefore = reorderJson.items.find(
    (rl) => rl.warehouse === mainWh.id && rl.item === rawMilk.id
  );
  assert.ok(milkReorderBefore);
  const startStock = Number(milkReorderBefore.current_stock);

  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  // 3. Exercise the real frontend production entry path (recipe -> draft -> postProductionBatch -> atomic endpoint)
  const inputLine = recipe.input_items[0];
  const outputLine = recipe.output_items[0];
  const draft = buildProductionDraftFromRecipe(recipe, {
    multiplier: 1,
    operationTypes: opTypesJson.items,
  });
  const posted = await postProductionBatch({
    recipe,
    transactionDate: todayIso,
    status: "معتمد",
    multiplier: 1,
    inputs: draft.inputs,
    outputs: draft.outputs,
    packaging: draft.packaging,
    notes: "اختبار تكامل المسار الحقيقي",
    accounts: accountsJson.items,
    accountSets: setsJson.items,
    items: itemsJson.items,
    itemUnitsRelations: relsJson.items,
    operationTypes: opTypesJson.items,
    dailyTransactions: [],
    enforceStockCheck: true,
  });
  assert.equal(posted.atomic, true, "postProductionBatch should use atomic /api/production-batches");
  assert.equal(posted.createdRecords.length, 2);

  const issueTx = posted.createdRecords.find((r) => r.item === inputLine.item && r.from_account === inputLine.from_account);
  const outputTx = posted.createdRecords.find((r) => r.item === outputLine.item && r.to_account === outputLine.to_account);
  assert.ok(issueTx, "Posted input transaction should exist");
  assert.ok(outputTx, "Posted output transaction should exist");
  assert.equal(issueTx.total_quantity, inputLine.default_quantity);
  assert.equal(issueTx.total_price, 0);
  assert.equal(outputTx.total_quantity, outputLine.default_quantity);
  assert.equal(outputTx.total_price, 0);

  // Verify raw milk reorderLevels.current_stock decreased by 25
  const milkReorderAfter = await (await fetch(`${REORDER_URL}/${milkReorderBefore.id}`)).json();
  assert.equal(Number(milkReorderAfter.current_stock), startStock - 25);

  // 4. Atomic batch endpoint: a valid batch posts completely with one
  // shared OP number for lines sharing the same header.
  const batchUrl = `${BASE_URL}/api/production-batches`;
  const atomicLine = (qty, notes) => ({
    transaction_date: todayIso,
    transaction_number: "AUTO",
    transaction_type: "صرف خامات للإنتاج",
    from_account: inputLine.from_account,
    to_account: inputLine.to_account,
    item: inputLine.item,
    unit: inputLine.unit,
    quantity: qty,
    price_list: "يدوي",
    unit_price: 0,
    status: "معتمد",
    notes,
  });

  const okBatch = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lines: [atomicLine(1, "[اختبار ذري ناجح]"), atomicLine(1, "[اختبار ذري ناجح]")],
    }),
  });
  assert.equal(okBatch.status, 200, await okBatch.clone().text().catch(() => ""));
  const okJson = await okBatch.json();
  assert.equal(okJson.createdRecords.length, 2);
  assert.equal(okJson.transactionNumbers.length, 1);
  assert.equal(okJson.createdRecords[0].transaction_number, okJson.transactionNumbers[0]);
  assert.equal(okJson.createdRecords[1].transaction_number, okJson.transactionNumbers[0]);
  assert.equal(okJson.createdRecords[0].total_quantity, 1);

  // 5. A batch whose second line is invalid must roll back completely:
  // no records created and no stock movement from the first line.
  const stockBeforeBadBatchRow = await (await fetch(`${REORDER_URL}/${milkReorderBefore.id}`)).json();
  const stockBeforeBadBatch = Number(stockBeforeBadBatchRow.current_stock);
  assert.equal(stockBeforeBadBatch, startStock - 27);

  const badLine = { ...atomicLine(1, "[اختبار ذري فاشل]"), item: "missingitem000" };
  const badBatch = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lines: [atomicLine(1, "[اختبار ذري فاشل]"), badLine],
    }),
  });
  assert.equal(badBatch.status, 400);

  const leftover = await (
    await fetch(`${TX_URL}?filter=${encodeURIComponent("notes ~ 'اختبار ذري فاشل'")}`)
  ).json();
  assert.equal(leftover.items.length, 0, "Rolled-back batch must not leave any records");

  // 5b. Idempotency: replaying the exact same request with the same key returns
  // the committed records (replayed: true) with ZERO duplicate ledger rows or
  // extra stock movement; reusing the same key with a different payload returns 409.
  const idempKey = "test-idemp-key-001";
  const idempLine = atomicLine(1, "[اختبار عدم التكرار]");
  const firstIdempRes = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempKey },
    body: JSON.stringify({ idempotencyKey: idempKey, lines: [idempLine] }),
  });
  assert.equal(firstIdempRes.status, 200);
  const firstIdempJson = await firstIdempRes.json();
  assert.equal(firstIdempJson.replayed, false);
  assert.equal(firstIdempJson.createdRecords.length, 1);

  const stockAfterFirstIdemp = Number(
    (await (await fetch(`${REORDER_URL}/${milkReorderBefore.id}`)).json()).current_stock
  );
  assert.equal(stockAfterFirstIdemp, stockBeforeBadBatch - 1);

  const replayRes = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempKey },
    body: JSON.stringify({ idempotencyKey: idempKey, lines: [idempLine] }),
  });
  assert.equal(replayRes.status, 200);
  const replayJson = await replayRes.json();
  assert.equal(replayJson.replayed, true);
  assert.equal(replayJson.createdRecords.length, 1);
  assert.equal(replayJson.createdRecords[0].id, firstIdempJson.createdRecords[0].id);
  assert.deepEqual(replayJson.transactionNumbers, firstIdempJson.transactionNumbers);

  const stockAfterReplay = Number(
    (await (await fetch(`${REORDER_URL}/${milkReorderBefore.id}`)).json()).current_stock
  );
  assert.equal(stockAfterReplay, stockAfterFirstIdemp, "Replay must not move stock again");

  const idempRows = await (
    await fetch(`${TX_URL}?filter=${encodeURIComponent("notes ~ 'اختبار عدم التكرار'")}`)
  ).json();
  assert.equal(idempRows.items.length, 1, "Replay must not create duplicate dailyTransactions");

  const mismatchRes = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempKey },
    body: JSON.stringify({ idempotencyKey: idempKey, lines: [atomicLine(2, "[اختبار عدم التكرار]")] }),
  });
  assert.equal(mismatchRes.status, 409, "Reusing an idempotency key with a different payload must return 409");

  // 5c. Header-only Idempotency-Key (PocketBase normalizes headers to snake_case
  // `idempotency_key`), AND replay returns the original response snapshot even
  // after a draft record is later edited or deleted.
  const headerOnlyKey = "test-header-only-idemp-002";
  const headerDraftLine = {
    ...atomicLine(1, "[اختبار ترويسة فقط]"),
    status: "مسودة",
  };
  const headerFirstRes = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": headerOnlyKey },
    body: JSON.stringify({ lines: [headerDraftLine] }),
  });
  assert.equal(headerFirstRes.status, 200);
  const headerFirstJson = await headerFirstRes.json();
  assert.equal(headerFirstJson.replayed, false);
  assert.equal(headerFirstJson.createdRecords.length, 1);
  const createdDraftId = headerFirstJson.createdRecords[0].id;

  // Delete the draft via dailyTransactions, then replay using header-only key.
  assert.equal((await fetch(`${TX_URL}/${createdDraftId}`, { method: "DELETE" })).status, 204);

  const headerReplayRes = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": headerOnlyKey },
    body: JSON.stringify({ lines: [headerDraftLine] }),
  });
  assert.equal(headerReplayRes.status, 200);
  const headerReplayJson = await headerReplayRes.json();
  assert.equal(headerReplayJson.replayed, true);
  assert.equal(headerReplayJson.createdRecords.length, 1, "Replay must return original snapshot even after draft deletion");
  assert.equal(headerReplayJson.createdRecords[0].id, createdDraftId);

  // 5d. Failed batch must roll back its idempotency key so a corrected retry can succeed.
  const retryKey = "test-idemp-retry-after-fail";
  const failedWithKey = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      idempotencyKey: retryKey,
      lines: [{ ...atomicLine(1, "[اختبار استرداد مفتاح]"), item: "missingitem000" }],
    }),
  });
  assert.equal(failedWithKey.status, 400);

  const fixedWithSameKey = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      idempotencyKey: retryKey,
      lines: [atomicLine(1, "[اختبار استرداد مفتاح]")],
    }),
  });
  assert.equal(fixedWithSameKey.status, 200);
  const fixedJson = await fixedWithSameKey.json();
  assert.equal(fixedJson.replayed, false);
  assert.equal(fixedJson.createdRecords.length, 1);

  // 5e. Request ordering: input and packaging share the same header
  // (صرف خامات للإنتاج, fgWh -> lineWh), with an output line between them
  // that supplies the stock packaging consumes. Grouping all lines of the
  // first header together would move packaging ahead of output and fail!
  const fgWh = accountsJson.items.find((a) => a.name === "مخزن المنتج التام - ثلاجة التبريد");
  const lineWh = accountsJson.items.find((a) => a.name === "مخزن تشغيل خط الجبن الأبيض");
  const opAcc = accountsJson.items.find((a) => a.name === "حساب تشغيل خط الجبن الأبيض");
  const newItemRes = await fetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "صنف اختبار ترتيب الدفعة", is_active: true }),
  });
  assert.equal(newItemRes.status, 200);
  const newItem = await newItemRes.json();
  const unitRes = await fetch(`${BASE_URL}/api/collections/units/records?perPage=5`).then((r) => r.json());
  const firstUnit = unitRes.items[0];
  const relRes = await fetch(REL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item: newItem.id,
      unit: firstUnit.id,
      is_base: false,
      conversion_factor: 1,
    }),
  });
  assert.equal(relRes.status, 200);

  const orderedInput = {
    transaction_date: todayIso,
    transaction_number: "AUTO",
    transaction_type: "صرف خامات للإنتاج",
    from_account: inputLine.from_account,
    to_account: lineWh.id,
    item: inputLine.item,
    unit: inputLine.unit,
    quantity: 1,
    price_list: "يدوي",
    unit_price: 0,
    status: "معتمد",
    notes: "[اختبار ترتيب: مدخل]",
  };
  const orderedOutput = {
    transaction_date: todayIso,
    transaction_number: "AUTO",
    transaction_type: "إنتاج",
    from_account: opAcc.id,
    to_account: fgWh.id,
    item: newItem.id,
    unit: firstUnit.id,
    quantity: 5,
    price_list: "يدوي",
    unit_price: 0,
    status: "معتمد",
    notes: "[اختبار ترتيب: مخرج]",
  };
  const orderedPkg = {
    transaction_date: todayIso,
    transaction_number: "AUTO",
    transaction_type: "صرف خامات للإنتاج",
    from_account: fgWh.id,
    to_account: lineWh.id,
    item: newItem.id,
    unit: firstUnit.id,
    quantity: 5,
    price_list: "يدوي",
    unit_price: 0,
    status: "معتمد",
    notes: "[اختبار ترتيب: تعبئة]",
  };
  const seedInputStockRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...orderedOutput,
      item: newItem.id,
      quantity: 1,
      notes: "[اختبار ترتيب: رصيد أولي]",
    }),
  });
  assert.equal(seedInputStockRes.status, 200);
  const sharedInput = {
    ...orderedInput,
    from_account: fgWh.id,
    item: newItem.id,
    unit: firstUnit.id,
    quantity: 1,
  };
  // fgWh starts with 1 newItem.
  // Line 1 (input, header fgWh->lineWh) consumes 1 -> fgWh = 0.
  // Line 2 (output, header opAcc->fgWh) credits 5 -> fgWh = 5.
  // Line 3 (packaging, header fgWh->lineWh) consumes 5 -> fgWh = 0.
  // If header grouping moved Line 3 ahead of Line 2, fgWh would go -5 and fail!
  const orderedRes = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lines: [sharedInput, orderedOutput, orderedPkg] }),
  });
  assert.equal(orderedRes.status, 200, await orderedRes.clone().text().catch(() => ""));
  const orderedJson = await orderedRes.json();
  assert.equal(orderedJson.createdRecords.length, 3);
  assert.equal(orderedJson.createdRecords[0].transaction_number, orderedJson.createdRecords[2].transaction_number);
  assert.notEqual(orderedJson.createdRecords[0].transaction_number, orderedJson.createdRecords[1].transaction_number);

  const stockAfterBadBatchRow = await (await fetch(`${REORDER_URL}/${milkReorderBefore.id}`)).json();
  assert.equal(Number(stockAfterBadBatchRow.current_stock), stockAfterFirstIdemp - 1);

  // 5f. Idempotent replay preserves original NEGATIVE_STOCK warnings even after ledger recovers positive
  const warnIdempKey = "test-prod-warn-replay-001";
  const overdrawPkg = {
    ...orderedPkg,
    quantity: 50,
    notes: "[اختبار تحذير إعادة]",
  };
  const firstWarnRes = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": warnIdempKey },
    body: JSON.stringify({ idempotencyKey: warnIdempKey, lines: [overdrawPkg] }),
  });
  assert.equal(firstWarnRes.status, 200);
  const firstWarnJson = await firstWarnRes.json();
  assert.equal(firstWarnJson.replayed, false);
  assert.equal(firstWarnJson.warnings.length, 1);
  assert.equal(firstWarnJson.warnings[0].code, "NEGATIVE_STOCK");
  assert.equal(Number(firstWarnJson.warnings[0].balance), -50);
  assert.equal(firstWarnJson.warnings[0].minDate, firstWarnJson.warnings[0].date);

  const replenishProdRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...orderedOutput,
      item: newItem.id,
      quantity: 100,
      notes: "[اختبار تغطية عجز إعادة]",
    }),
  });
  assert.equal(replenishProdRes.status, 200);

  const replayWarnRes = await fetch(batchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": warnIdempKey },
    body: JSON.stringify({ idempotencyKey: warnIdempKey, lines: [overdrawPkg] }),
  });
  assert.equal(replayWarnRes.status, 200);
  const replayWarnJson = await replayWarnRes.json();
  assert.equal(replayWarnJson.replayed, true);
  assert.equal(replayWarnJson.warnings.length, 1);
  assert.equal(replayWarnJson.warnings[0].code, "NEGATIVE_STOCK");
  assert.equal(Number(replayWarnJson.warnings[0].balance), -50);

  // 6. Retention cleanup on bootstrap: snapshots >7d are compacted to [],
  // receipts >30d are deleted completely, and fresh receipts stay intact.
  const pbStop = new Promise((resolve) => pb.once("exit", resolve));
  pb.kill("SIGTERM");
  await pbStop;

  const dbPath = path.join(TEST_DATA_DIR, "data.db");
  const db = new DatabaseSync(dbPath);
  const pbUtc = (daysAgo) =>
    new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString().replace("T", " ");
  try {
    db.prepare(
      "UPDATE productionBatchRequests SET created = ? WHERE idempotency_key = ?"
    ).run(pbUtc(10), idempKey);
    db.prepare(
      "UPDATE productionBatchRequests SET created = ? WHERE idempotency_key = ?"
    ).run(pbUtc(40), headerOnlyKey);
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
  const readLog2 = attachLogTail(pb2);
  t.after(() => {
    pb2.kill("SIGTERM");
  });
  await waitForHealth(BASE_URL, 10000, readLog2);

  const dbVerify = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const idxRow = dbVerify
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_pbr_created'")
      .get();
    assert.ok(idxRow, "idx_pbr_created index should exist on productionBatchRequests");

    const compactedRow = dbVerify
      .prepare("SELECT response_snapshot FROM productionBatchRequests WHERE idempotency_key = ?")
      .get(idempKey);
    assert.ok(compactedRow, "10-day-old receipt should still exist for deduplication");
    assert.equal(compactedRow.response_snapshot, "[]", "10-day-old snapshot should be compacted to []");

    const expiredRow = dbVerify
      .prepare("SELECT id FROM productionBatchRequests WHERE idempotency_key = ?")
      .get(headerOnlyKey);
    assert.equal(expiredRow, undefined, "40-day-old receipt should be pruned completely");

    const freshRow = dbVerify
      .prepare("SELECT response_snapshot FROM productionBatchRequests WHERE idempotency_key = ?")
      .get(retryKey);
    assert.ok(freshRow, "Fresh receipt should remain");
    assert.notEqual(freshRow.response_snapshot, "[]", "Fresh receipt should keep its snapshot");
  } finally {
    dbVerify.close();
  }
});
