import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18091;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_test");

async function waitForHealth(timeoutMs = 10000) {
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
  throw new Error("PocketBase test server did not become healthy in time.");
}

test("PocketBase units API, hooks, migrations, and static frontend", async (t) => {
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });

  const pb = spawn(
    path.join(ROOT, "backend", "pocketbase"),
    [
      "serve",
      `--http=127.0.0.1:${TEST_PORT}`,
      `--dir=${TEST_DATA_DIR}`,
      `--migrationsDir=${path.join(ROOT, "backend", "pb_migrations")}`,
      `--hooksDir=${path.join(ROOT, "backend", "pb_hooks")}`,
      `--publicDir=${path.join(ROOT, "frontend")}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  t.after(() => {
    pb.kill("SIGTERM");
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  });

  await waitForHealth();

  // 1. Frontend static files served cleanly
  const htmlRes = await fetch(`${BASE_URL}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /lang="ar" dir="rtl"/);
  assert.match(html, /وحدات القياس/);

  const jsRes = await fetch(`${BASE_URL}/js/pages/unitsPage.js`);
  assert.equal(jsRes.status, 200);

  // 2. Seeded units exist
  const listRes = await fetch(`${BASE_URL}/api/collections/units/records?perPage=50`);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, 12);

  const kg = listJson.items.find((u) => u.symbol === "كجم");
  const ton = listJson.items.find((u) => u.symbol === "طن");
  assert.ok(kg, "Seeded kg unit should exist");
  assert.ok(ton, "Seeded ton unit should exist");
  assert.equal(ton.base_unit, kg.id);
  assert.equal(ton.conversion_factor, 1000);

  // 3. Reject invalid base unit with conversion_factor != 1
  const badBaseRes = await fetch(`${BASE_URL}/api/collections/units/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "وحدة خاطئة",
      symbol: "خطأ",
      category: "weight",
      base_unit: "",
      conversion_factor: 5,
      allow_decimal: true,
      decimal_places: 2,
      is_active: true,
    }),
  });
  assert.equal(badBaseRes.status, 400);

  // 4. Reject chained sub-unit (referencing ton instead of kg)
  const badChainRes = await fetch(`${BASE_URL}/api/collections/units/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "ربط متسلسل",
      symbol: "سلسل",
      category: "weight",
      base_unit: ton.id,
      conversion_factor: 2,
      allow_decimal: true,
      decimal_places: 2,
      is_active: true,
    }),
  });
  assert.equal(badChainRes.status, 400);

  // 5. Reject deleting base unit that has dependents
  const delBaseRes = await fetch(`${BASE_URL}/api/collections/units/records/${kg.id}`, {
    method: "DELETE",
  });
  assert.equal(delBaseRes.status, 400);

  // 6. Create, update, and delete a valid sub-unit
  const createRes = await fetch(`${BASE_URL}/api/collections/units/records`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "شيكارة 50 كجم",
      symbol: "شيكارة50",
      category: "weight",
      base_unit: kg.id,
      conversion_factor: 50,
      allow_decimal: false,
      decimal_places: 2,
      is_active: true,
      notes: "تعبئة الدقيق والأسمنت",
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.decimal_places, 0); // auto-normalized when allow_decimal is false

  const patchRes = await fetch(`${BASE_URL}/api/collections/units/records/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.is_active, false);

  const delOkRes = await fetch(`${BASE_URL}/api/collections/units/records/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(delOkRes.status, 204);
});
