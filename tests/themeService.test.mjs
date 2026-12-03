import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_THEME_ID,
  THEMES,
  THEME_STORAGE_KEY,
  applyTheme,
  getStoredThemeId,
  getThemeById,
  isValidThemeId,
} from "../frontend/js/services/themeService.js";

test("THEMES provides unique valid professional themes including light and dark modes", () => {
  assert.ok(THEMES.length >= 6);
  const ids = new Set(THEMES.map((t) => t.id));
  assert.equal(ids.size, THEMES.length);
  assert.ok(THEMES.some((t) => t.mode === "light"));
  assert.ok(THEMES.some((t) => t.mode === "dark"));
  assert.equal(isValidThemeId(DEFAULT_THEME_ID), true);
  assert.equal(isValidThemeId("non-existent"), false);
  assert.equal(getThemeById("unknown").id, DEFAULT_THEME_ID);
});

test("getStoredThemeId and applyTheme persist and restore theme safely", () => {
  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
  };

  let attrTheme = null;
  let metaContent = null;
  const mockMeta = {
    setAttribute: (k, v) => {
      if (k === "content") metaContent = v;
    },
  };
  const mockRoot = {
    setAttribute: (k, v) => {
      if (k === "data-theme") attrTheme = v;
    },
    querySelector: (selector) => (selector === 'meta[name="theme-color"]' ? mockMeta : null),
  };

  assert.equal(getStoredThemeId(mockStorage), DEFAULT_THEME_ID);

  const applied = applyTheme("obsidian-amber", { root: mockRoot, storage: mockStorage });
  assert.equal(applied.id, "obsidian-amber");
  assert.equal(attrTheme, "obsidian-amber");
  assert.equal(metaContent, "#0c0b0e");
  assert.equal(store.get(THEME_STORAGE_KEY), "obsidian-amber");
  assert.equal(getStoredThemeId(mockStorage), "obsidian-amber");

  // Falls back gracefully for invalid stored values
  store.set(THEME_STORAGE_KEY, "invalid-theme");
  assert.equal(getStoredThemeId(mockStorage), DEFAULT_THEME_ID);
});
