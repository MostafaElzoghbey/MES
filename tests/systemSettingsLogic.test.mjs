import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SYSTEM_SETTINGS,
  SETTINGS_KEY,
  applySettingsToDom,
  createSystemSettingsService,
  normalizeSystemSettings,
} from "../frontend/js/services/systemSettingsService.js";
import { MODAL_STYLE_ATTR } from "../frontend/js/services/modalStyleService.js";
import { KPI_VISIBILITY_ATTR } from "../frontend/js/services/kpiVisibilityService.js";

function createMockStorage() {
  const store = new Map();
  return {
    store,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
  };
}

function createMockRoot() {
  const attrs = new Map();
  return {
    attrs,
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    querySelector: () => null,
  };
}

test("normalizeSystemSettings enforces valid values and defaults", () => {
  const clean = normalizeSystemSettings({
    modal_style: "not-valid",
    theme_id: "unknown-theme",
    kpis_visible_default: "yes",
    show_shortcut_hints: false,
  });
  assert.equal(clean.key, SETTINGS_KEY);
  assert.equal(clean.modal_style, "executive-dialog");
  assert.equal(clean.theme_id, "industrial-teal");
  assert.equal(clean.kpis_visible_default, false);
  assert.equal(clean.show_shortcut_hints, false);
  assert.equal(clean.enable_row_navigation, true);
});

test("systemSettingsService saves to backend, updates DOM/cache, resets, and falls back offline", async () => {
  const storage = createMockStorage();
  const root = createMockRoot();
  const dbRecord = { id: "rec_default_1", ...DEFAULT_SYSTEM_SETTINGS };
  const requests = [];

  const mockClient = {
    async request(url, opts = {}) {
      requests.push({ url, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
      if ((opts.method || "GET") === "GET") {
        return { items: [{ ...dbRecord }] };
      }
      if (opts.method === "PATCH") {
        Object.assign(dbRecord, JSON.parse(opts.body));
        return { ...dbRecord, updated: "2026-12-25 00:15:00.000Z" };
      }
      throw new Error("unexpected request");
    },
  };

  const svc = createSystemSettingsService({ client: mockClient, root, storage });

  // Fetch & sync DOM
  const fetched = await svc.getSettings({ syncDom: true });
  assert.equal(fetched.synced, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "GET");
  assert.match(requests[0].url, /\/api\/collections\/systemSettings\/records\?filter=key(%20|\+|%3D).*default/);
  assert.equal(requests[0].body, null);
  assert.equal(root.getAttribute(MODAL_STYLE_ATTR), "executive-dialog");
  assert.equal(root.getAttribute("data-theme"), "industrial-teal");
  assert.equal(root.getAttribute(KPI_VISIBILITY_ATTR), "false");

  // Save partial patch
  const saved = await svc.saveSettings({
    modal_style: "compact-workbench",
    theme_id: "obsidian-amber",
    kpis_visible_default: true,
  });
  assert.equal(saved.synced, true);
  // PATCH sends only the validated fields the caller changed — not a full snapshot.
  const patchRequest = requests.at(-1);
  assert.equal(patchRequest.method, "PATCH");
  assert.equal(patchRequest.url, "/api/collections/systemSettings/records/rec_default_1");
  assert.deepEqual(patchRequest.body, {
    modal_style: "compact-workbench",
    theme_id: "obsidian-amber",
    kpis_visible_default: true,
  });
  assert.equal(saved.settings.modal_style, "compact-workbench");
  assert.equal(root.getAttribute(MODAL_STYLE_ATTR), "compact-workbench");
  assert.equal(root.getAttribute("data-theme"), "obsidian-amber");
  assert.equal(root.getAttribute(KPI_VISIBILITY_ATTR), "true");
  assert.equal(dbRecord.modal_style, "compact-workbench");

  // Reset to defaults
  const reset = await svc.resetSettings();
  assert.equal(reset.synced, true);
  assert.deepEqual(requests.at(-1).body, {
    modal_style: DEFAULT_SYSTEM_SETTINGS.modal_style,
    theme_id: DEFAULT_SYSTEM_SETTINGS.theme_id,
    kpis_visible_default: DEFAULT_SYSTEM_SETTINGS.kpis_visible_default,
    show_shortcut_hints: DEFAULT_SYSTEM_SETTINGS.show_shortcut_hints,
    enable_row_navigation: DEFAULT_SYSTEM_SETTINGS.enable_row_navigation,
  });
  assert.equal(reset.settings.modal_style, "executive-dialog");
  assert.equal(reset.settings.theme_id, "industrial-teal");
  assert.equal(root.getAttribute(MODAL_STYLE_ATTR), "executive-dialog");

  // Offline fallback still updates DOM & localStorage gracefully
  const offlineSvc = createSystemSettingsService({
    client: {
      async request() {
        throw new Error("offline");
      },
    },
    root,
    storage,
  });
  const offlineSave = await offlineSvc.saveSettings({ modal_style: "side-drawer" });
  assert.equal(offlineSave.synced, false);
  assert.equal(offlineSave.settings.modal_style, "side-drawer");
  assert.equal(root.getAttribute(MODAL_STYLE_ATTR), "side-drawer");

  // applySettingsToDom works directly
  applySettingsToDom({ modal_style: "split-receipt", theme_id: "midnight-dark" }, { root, storage });
  assert.equal(root.getAttribute(MODAL_STYLE_ATTR), "split-receipt");
  assert.equal(root.getAttribute("data-theme"), "midnight-dark");
});

test("systemSettingsService serializes writes, rejects invalid PATCH fields, and keeps unsynced local changes on later reads", async () => {
  const storage = createMockStorage();
  const root = createMockRoot();
  const dbRecord = { id: "rec_default_1", ...DEFAULT_SYSTEM_SETTINGS };
  const events = [];
  const patchBodies = [];
  let releaseFirstPatch;
  const firstPatchGate = new Promise((resolve) => {
    releaseFirstPatch = resolve;
  });
  let patchCount = 0;

  const svc = createSystemSettingsService({
    client: {
      async request(url, opts = {}) {
        const method = opts.method || "GET";
        events.push(`start:${method}:${url}`);
        if (method === "GET") {
          events.push(`end:${method}:${url}`);
          return { items: [{ ...dbRecord }] };
        }
        patchCount += 1;
        patchBodies.push(JSON.parse(opts.body));
        if (patchCount === 1) await firstPatchGate;
        Object.assign(dbRecord, JSON.parse(opts.body));
        events.push(`end:${method}:${url}`);
        return { ...dbRecord };
      },
    },
    root,
    storage,
  });

  // Fire two saves back-to-back; the second PATCH must not start until the first ends.
  const first = svc.saveSettings({ theme_id: "midnight-dark", modal_style: "bogus" });
  const second = svc.saveSettings({ modal_style: "side-drawer" });

  // Local UI updates immediately for both saves (second save already applied locally).
  assert.equal(svc.getLocalSettings().theme_id, "midnight-dark");
  assert.equal(svc.getLocalSettings().modal_style, "side-drawer");

  await new Promise((resolve) => setTimeout(resolve, 20));
  releaseFirstPatch();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.synced, true);
  assert.equal(secondResult.synced, true);
  assert.equal(dbRecord.theme_id, "midnight-dark");
  assert.equal(dbRecord.modal_style, "side-drawer");
  // Invalid modal_style in the first patch was dropped before reaching the server.
  assert.deepEqual(patchBodies, [{ theme_id: "midnight-dark" }, { modal_style: "side-drawer" }]);

  const patchEvents = events.filter((e) => e.includes(":PATCH:"));
  assert.deepEqual(patchEvents, [
    "start:PATCH:/api/collections/systemSettings/records/rec_default_1",
    "end:PATCH:/api/collections/systemSettings/records/rec_default_1",
    "start:PATCH:/api/collections/systemSettings/records/rec_default_1",
    "end:PATCH:/api/collections/systemSettings/records/rec_default_1",
  ]);

  // A failed save stays local: a later server read must not overwrite it.
  let online = false;
  const flapSvc = createSystemSettingsService({
    client: {
      async request(url, opts = {}) {
        if (!online) throw new Error("offline");
        return { items: [{ ...dbRecord }] };
      },
    },
    root,
    storage,
  });
  const failed = await flapSvc.saveSettings({ theme_id: "obsidian-amber" });
  assert.equal(failed.synced, false);
  assert.equal(failed.settings.theme_id, "obsidian-amber");

  online = true;
  const reread = await flapSvc.getSettings({ syncDom: true });
  assert.equal(reread.synced, false);
  assert.equal(reread.settings.theme_id, "obsidian-amber");
  assert.equal(root.getAttribute("data-theme"), "obsidian-amber");
});
