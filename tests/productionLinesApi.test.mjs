import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18095;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_production_lines_test");
const COLLECTION_URL = `${BASE_URL}/api/collections/productionLines/records`;

const SEEDS = [
  { name: "لبن جاموسى أكياس" },
  { name: "قشطة لف" },
  { name: "جبن قريش" },
  { name: "أرز بلبن" },
  { name: "جبن ابيض طازة" },
  { name: "صب زبادى" },
  { name: "ثلاجة أكياس" },
  { name: "ثلاجة علب" },
  { name: "زبدة جاموسى" },
  { name: "سمن جاموسى" },
  { name: "المورتة" },
  { name: "زبدة بقرى" },
  { name: "سمن بقرى" },
  { name: "رومى" },
  { name: "لبنة" },
  { name: "مش" },
  { name: "براميلى" },
  { name: "موتزاريلا" },
  { name: "تعبئة موتزاريلا" },
  { name: "تقطيع الرومى" },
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

test("PocketBase productionLines API, hooks, migrations, and static frontend", async (t) => {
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

  for (const rel of [
    "frontend/js/pages/productionLinesPage.js",
    "frontend/js/services/productionLinesService.js",
  ]) {
    const urlPath = rel.slice("frontend".length);
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `Static file ${urlPath} should be served`);
  }

  // 2. Seeded production lines exist (exactly 20, sorted by name)
  const listRes = await fetch(`${COLLECTION_URL}?perPage=50&sort=name`);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, 20);

  for (const seed of SEEDS) {
    const rec = listJson.items.find((item) => item.name === seed.name);
    assert.ok(rec, `Seeded production line ${seed.name} should exist`);
    assert.equal(rec.name, seed.name);
    assert.equal(rec.is_active, true);
  }

  // 3. Reject empty name and duplicate name
  const emptyNameRes = await fetch(COLLECTION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "   ", is_active: true }),
  });
  assert.equal(emptyNameRes.status, 400);

  const dupNameRes = await fetch(COLLECTION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "موتزاريلا", is_active: true }),
  });
  assert.equal(dupNameRes.status, 400);

  // 4. Create, update, and delete a production line
  const createRes = await fetch(COLLECTION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "  خط   التشكيل  الحراري ",
      notes: "  وصف   تجريبي ",
      is_active: true,
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.name, "خط التشكيل الحراري");
  assert.equal(created.notes, "وصف تجريبي");
  assert.equal(created.is_active, true);

  const patchRes = await fetch(`${COLLECTION_URL}/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false, notes: "ملاحظة محدثة" }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.is_active, false);
  assert.equal(patched.notes, "ملاحظة محدثة");

  const delCreatedRes = await fetch(`${COLLECTION_URL}/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(delCreatedRes.status, 204);
});
