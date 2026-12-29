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
const TEST_PORT = 18105;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA_DIR = path.join(ROOT, "backend", "pb_data_test_sysset");

test("PocketBase systemSettings API, migration seed, validation, and delete protection", async (t) => {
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

  // 1. Seeded default record exists with executive-dialog as default modal style
  const listRes = await apiFetch(`${BASE_URL}/api/collections/systemSettings/records?filter=${encodeURIComponent('key = "default"')}`);
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.items.length, 1);
  const def = listData.items[0];
  assert.equal(def.key, "default");
  assert.equal(def.modal_style, "executive-dialog");
  assert.equal(def.theme_id, "industrial-teal");
  assert.equal(def.kpis_visible_default, false);
  assert.equal(def.show_shortcut_hints, true);
  assert.equal(def.enable_row_navigation, true);

  // 2. Updating valid settings persists
  const patchRes = await apiFetch(`${BASE_URL}/api/collections/systemSettings/records/${def.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      modal_style: "side-drawer",
      theme_id: "midnight-dark",
      kpis_visible_default: true,
      show_shortcut_hints: false,
      enable_row_navigation: true,
    }),
  });
  assert.equal(patchRes.status, 200);
  const updated = await patchRes.json();
  assert.equal(updated.modal_style, "side-drawer");
  assert.equal(updated.theme_id, "midnight-dark");
  assert.equal(updated.kpis_visible_default, true);
  assert.equal(updated.show_shortcut_hints, false);

  // 3. Invalid modal_style and theme_id are rejected
  const badStyleRes = await apiFetch(`${BASE_URL}/api/collections/systemSettings/records/${def.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modal_style: "non-existent" }),
  });
  assert.equal(badStyleRes.status, 400);

  const badThemeRes = await apiFetch(`${BASE_URL}/api/collections/systemSettings/records/${def.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme_id: "non-existent-theme" }),
  });
  assert.equal(badThemeRes.status, 400);

  // 4. Deleting default singleton record is blocked (deleteRule is null).
  // A denied response alone is not enough (404 could also mean "record is
  // missing"), so verify the seeded record still exists afterwards.
  const delRes = await apiFetch(`${BASE_URL}/api/collections/systemSettings/records/${def.id}`, {
    method: "DELETE",
  });
  assert.ok([400, 403, 404].includes(delRes.status), `delete must be denied, got HTTP ${delRes.status}`);
  const afterDeleteRes = await apiFetch(`${BASE_URL}/api/collections/systemSettings/records/${def.id}`);
  assert.equal(afterDeleteRes.status, 200);
  const afterDelete = await afterDeleteRes.json();
  assert.equal(afterDelete.id, def.id);
  assert.equal(afterDelete.key, "default");

  // 5. Static CSS and JS assets for new settings page are served cleanly
  const cssRes = await fetch(`${BASE_URL}/css/modals.css`);
  assert.equal(cssRes.status, 200);
  const pageRes = await fetch(`${BASE_URL}/js/pages/systemSettingsPage.js`);
  assert.equal(pageRes.status, 200);
});
