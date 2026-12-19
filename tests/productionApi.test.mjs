import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachLogTail, waitForHealth } from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18104;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_production_test");
const PD_URL = `${BASE_URL}/api/collections/productionDetails/records`;
const TX_URL = `${BASE_URL}/api/collections/dailyTransactions/records`;
const ACCOUNTS_URL = `${BASE_URL}/api/collections/accounts/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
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

  t.after(() => {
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
  const [pdJson, accountsJson, itemsJson, reorderJson] = await Promise.all([
    fetch(`${PD_URL}?perPage=50`).then((r) => r.json()),
    fetch(`${ACCOUNTS_URL}?perPage=100`).then((r) => r.json()),
    fetch(`${ITEMS_URL}?perPage=50`).then((r) => r.json()),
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

  // 3. Post input & output with price_list: "يدوي" and unit_price: 0 (no costing engine yet)
  const inputLine = recipe.input_items[0];
  const issueRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: todayIso,
      transaction_number: "AUTO",
      transaction_type: "صرف خامات للإنتاج",
      from_account: inputLine.from_account,
      to_account: inputLine.to_account,
      item: inputLine.item,
      unit: inputLine.unit,
      quantity: inputLine.default_quantity,
      price_list: "يدوي",
      unit_price: 0,
      status: "معتمد",
      notes: "[وصفة: سمن جاموسي صفيحة 16 كجم | مدخلات]",
    }),
  });
  assert.equal(issueRes.status, 200);
  const issueTx = await issueRes.json();
  assert.equal(issueTx.total_quantity, 25);
  assert.equal(issueTx.total_price, 0);

  const outputLine = recipe.output_items[0];
  const outputRes = await fetch(TX_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transaction_date: todayIso,
      transaction_number: "AUTO",
      transaction_type: "إنتاج",
      from_account: outputLine.from_account,
      to_account: outputLine.to_account,
      item: outputLine.item,
      unit: outputLine.unit,
      quantity: outputLine.default_quantity,
      price_list: "يدوي",
      unit_price: 0,
      status: "معتمد",
      notes: "[وصفة: سمن جاموسي صفيحة 16 كجم | مخرجات]",
    }),
  });
  assert.equal(outputRes.status, 200);
  const outputTx = await outputRes.json();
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

  const stockAfterBadBatchRow = await (await fetch(`${REORDER_URL}/${milkReorderBefore.id}`)).json();
  assert.equal(Number(stockAfterBadBatchRow.current_stock), stockBeforeBadBatch);
});
