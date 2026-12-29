import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  attachLogTail,
  authedFetch,
  loginAppUser,
  loginSuperuser,
  waitForHealth,
} from "./pbTestServer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const TEST_PORT = 18096;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_items_test");
const ITEMS_URL = `${BASE_URL}/api/collections/items/records`;
const SETS_URL = `${BASE_URL}/api/collections/itemsSets/records`;

test("PocketBase items API, hooks, migrations, and static frontend", async (t) => {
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

  // Collection rules now require an authenticated request, so this suite talks
  // to the API exactly the way the app does: signed in.
  const apiFetch = authedFetch(await loginAppUser(BASE_URL));

  // 1. Frontend static files served cleanly
  for (const rel of [
    "frontend/js/pages/itemsPage.js",
    "frontend/js/services/itemsService.js",
  ]) {
    const urlPath = rel.slice("frontend".length);
    const res = await fetch(`${BASE_URL}${urlPath}`);
    assert.equal(res.status, 200, `Static file ${urlPath} should be served`);
  }

  // 2. Seeded items exist (12 items, expanded with item_set)
  const listRes = await apiFetch(`${ITEMS_URL}?perPage=50&sort=name&expand=item_set`);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.totalItems, 12);

  const rawMilk = listJson.items.find((i) => i.name === "لبن جاموسي خام");
  assert.ok(rawMilk, "Seeded item لبن جاموسي خام should exist");
  assert.equal("item_type" in rawMilk, false, "Column item_type should be removed from items");
  assert.equal(rawMilk.net_weight, 1);
  assert.equal(rawMilk.is_active, true);
  assert.equal(rawMilk.expand?.item_set?.name, "مواد خام");

  const setsRes = await apiFetch(`${SETS_URL}?perPage=50`);
  const setsJson = await setsRes.json();
  const fgSet = setsJson.items.find((s) => s.name === "منتج تام");
  assert.ok(fgSet, "منتج تام itemSet should exist");

  // 3. Reject empty name, negative weight, and duplicate name
  const emptyNameRes = await apiFetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "   ",
      item_set: fgSet.id,
      net_weight: 1,
      is_active: true,
    }),
  });
  assert.equal(emptyNameRes.status, 400);

  const negWeightRes = await apiFetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "صنف بوزن سالب",
      item_set: fgSet.id,
      net_weight: -5,
      is_active: true,
    }),
  });
  assert.equal(negWeightRes.status, 400);

  const dupNameRes = await apiFetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "لبن جاموسي خام",
      item_set: fgSet.id,
      net_weight: 1,
      is_active: true,
    }),
  });
  assert.equal(dupNameRes.status, 400);

  // 3b. Item category and net weight are optional
  const optionalFieldsRes = await apiFetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "صنف بدون فئة أو وزن",
      is_active: true,
    }),
  });
  assert.equal(optionalFieldsRes.status, 200);
  const optionalItem = await optionalFieldsRes.json();
  assert.equal(optionalItem.item_set, "");
  assert.equal(optionalItem.net_weight, 0);

  const delOptionalRes = await apiFetch(`${ITEMS_URL}/${optionalItem.id}`, {
    method: "DELETE",
  });
  assert.equal(delOptionalRes.status, 204);

  // 4. Create, update, and delete an item
  const createRes = await apiFetch(ITEMS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "  قشطة   فلاحي   250 جم ",
      item_set: fgSet.id,
      net_weight: 0.25,
      notes: "  وصف   تجريبي ",
      is_active: true,
    }),
  });
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.name, "قشطة فلاحي 250 جم");
  assert.equal(created.item_set, fgSet.id);
  assert.equal("item_type" in created, false, "Column item_type should be removed from items");
  assert.equal(created.net_weight, 0.25);
  assert.equal(created.notes, "وصف تجريبي");
  assert.equal(created.is_active, true);

  const patchRes = await apiFetch(`${ITEMS_URL}/${created.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ net_weight: 0.3, is_active: false, notes: "ملاحظة محدثة" }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.net_weight, 0.3);
  assert.equal(patched.is_active, false);
  assert.equal(patched.notes, "ملاحظة محدثة");

  const delRes = await apiFetch(`${ITEMS_URL}/${created.id}`, {
    method: "DELETE",
  });
  assert.equal(delRes.status, 204);
});
