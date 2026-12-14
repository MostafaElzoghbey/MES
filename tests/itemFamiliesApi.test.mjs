import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18098;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_item_families_test");
const FAMILIES_URL = `${BASE_URL}/api/collections/itemFamilies/records`;
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const SETS_URL = `${BASE_URL}/api/collections/itemsSets/records`;

const SEEDS = [
  "رومي",
  "جبن أبيض",
  "جبن قريش",
  "موتزاريلا",
  "ألبان خام",
  "زبدة وسمن",
  "تعبئة وتغليف",
  "خامات مساعدة",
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

test("PocketBase itemFamilies API, hooks, migrations, items link, and static frontend", async (t) => {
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
    "frontend/js/pages/itemFamiliesPage.js",
    "frontend/js/services/itemFamiliesService.js",
  ]) {
    const urlPath = rel.slice("frontend".length);
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `Static file ${urlPath} should be served`);
  }

  // 2. Seeded item families exist (exactly 8, sorted by name)
  const listRes = await fetch(`${FAMILIES_URL}?perPage=50&sort=name`);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, SEEDS.length);

  for (const name of SEEDS) {
    const rec = listJson.items.find((f) => f.name === name);
    assert.ok(rec, `Seeded item family ${name} should exist`);
    assert.equal(rec.is_active, true);
  }

  // 3. Reject empty name and duplicate name
  const emptyNameRes = await fetch(FAMILIES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "   ", is_active: true }),
  });
  assert.equal(emptyNameRes.status, 400);

  const dupNameRes = await fetch(FAMILIES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "رومي", is_active: true }),
  });
  assert.equal(dupNameRes.status, 400);

  // 4. Create, update, link to an item, and delete an item family
  const createRes = await fetch(FAMILIES_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "  شيدر   مستورد ",
      notes: "  عائلة   أجبان الشيدر ",
      is_active: true,
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.name, "شيدر مستورد");
  assert.equal(created.notes, "عائلة أجبان الشيدر");
  assert.equal(created.is_active, true);

  const patchRes = await fetch(`${FAMILIES_URL}/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active: false, notes: "ملاحظة محدثة" }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.is_active, false);
  assert.equal(patched.notes, "ملاحظة محدثة");

  // 5. Verify seeded items are linked to item_family and items can be created with item_family
  const romyItemRes = await fetch(
    `${ITEMS_URL}?filter=${encodeURIComponent('name="جبن رومي قديم قرص"')}&expand=item_set,item_family`
  );
  assert.equal(romyItemRes.status, 200);
  const romyItemJson = await romyItemRes.json();
  assert.equal(romyItemJson.items.length, 1);
  assert.equal(romyItemJson.items[0].expand?.item_family?.name, "رومي");

  const setsRes = await fetch(`${SETS_URL}?perPage=50`);
  const setsJson = await setsRes.json();
  const fgSet = setsJson.items.find((s) => s.name === "منتج تام");
  const romyFamily = listJson.items.find((f) => f.name === "رومي");

  const createItemRes = await fetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "رومي وسط قرص",
      item_set: fgSet.id,
      item_family: romyFamily.id,
      net_weight: 10,
      is_active: true,
    }),
  });
  assert.equal(createItemRes.status, 200);
  const createdItem = await createItemRes.json();
  assert.equal(createdItem.item_family, romyFamily.id);

  // Clean up created records
  const delItemRes = await fetch(`${ITEMS_URL}/${createdItem.id}`, { method: "DELETE" });
  assert.equal(delItemRes.status, 204);

  const delFamilyRes = await fetch(`${FAMILIES_URL}/${created.id}`, { method: "DELETE" });
  assert.equal(delFamilyRes.status, 204);
});
