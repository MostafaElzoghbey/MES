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
  assert.equal(saved.settings.modal_style, "compact-workbench");
  assert.equal(root.getAttribute(MODAL_STYLE_ATTR), "compact-workbench");
  assert.equal(root.getAttribute("data-theme"), "obsidian-amber");
  assert.equal(root.getAttribute(KPI_VISIBILITY_ATTR), "true");
  assert.equal(dbRecord.modal_style, "compact-workbench");

  // Reset to defaults
  const reset = await svc.resetSettings();
  assert.equal(reset.synced, true);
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
