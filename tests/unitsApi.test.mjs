import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18091;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_test");

const REMOVED_COLUMNS = [
  "category",
  "conversion_factor",
  "allow_decimal",
  "decimal_places",
  "base_unit",
];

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

test("PocketBase units API, hooks, migrations, and static frontend", async (t) => {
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
  const htmlRes = await fetch(`${BASE_URL}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /lang="ar" dir="rtl"/);
  assert.match(html, /الحركات اليومية/);

  const jsRes = await fetch(`${BASE_URL}/js/pages/unitsPage.js`);
  assert.equal(jsRes.status, 200);

  // 2. Seeded units exist and removed columns are absent from schema
  const listRes = await fetch(`${BASE_URL}/api/collections/units/records?perPage=100&sort=name`);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, 39);

  const kg = listJson.items.find((u) => u.name === "كيلو");
  assert.ok(kg, "Seeded kg unit should exist");
  assert.equal(kg.name, "كيلو");
  assert.equal(kg.is_active, true);
  for (const col of REMOVED_COLUMNS) {
    assert.equal(col in kg, false, `Column ${col} should be removed from units`);
  }
  assert.equal("symbol" in kg, false, "Column symbol should be removed from units");

  // 3. Reject empty name and duplicate name
  const emptyNameRes = await fetch(`${BASE_URL}/api/collections/units/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "   ",
      is_active: true,
    }),
  });
  assert.equal(emptyNameRes.status, 400);

  const dupNameRes = await fetch(`${BASE_URL}/api/collections/units/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "كيلو",
      is_active: true,
    }),
  });
  assert.equal(dupNameRes.status, 400);

  // 4. Create, update, and delete a unit
  const createRes = await fetch(`${BASE_URL}/api/collections/units/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "  شيكارة   50 كجم ",
      is_active: true,
      notes: "  تعبئة الدقيق   والأسمنت ",
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.name, "شيكارة 50 كجم");
  assert.equal("symbol" in created, false, "Column symbol should be removed from units");
  assert.equal(created.notes, "تعبئة الدقيق والأسمنت");
  assert.equal(created.is_active, true);

  const patchRes = await fetch(`${BASE_URL}/api/collections/units/records/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false, notes: "ملاحظة محدثة" }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.is_active, false);
  assert.equal(patched.notes, "ملاحظة محدثة");

  const delCreatedRes = await fetch(`${BASE_URL}/api/collections/units/records/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(delCreatedRes.status, 204);

  // 5. Previously-base units (like kg) can now be deleted freely since base_unit was removed
  const delKgRes = await fetch(`${BASE_URL}/api/collections/units/records/${kg.id}`, {
    method: "DELETE",
  });
  assert.equal(delKgRes.status, 204);
});
