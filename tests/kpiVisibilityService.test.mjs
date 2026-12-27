import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_KPIS_VISIBLE,
  KPI_VISIBILITY_ATTR,
  KPI_VISIBILITY_STORAGE_KEY,
  applyKpisVisible,
  getStoredKpisVisible,
  isKpisVisible,
  toggleKpisVisible,
} from "../frontend/js/services/kpiVisibilityService.js";

test("KPIs default to hidden and toggle/persist safely", () => {
  assert.equal(DEFAULT_KPIS_VISIBLE, false);

  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
  };

  let attrValue = null;
  const mockRoot = {
    getAttribute: (k) => (k === KPI_VISIBILITY_ATTR ? attrValue : null),
    setAttribute: (k, v) => {
      if (k === KPI_VISIBILITY_ATTR) attrValue = v;
    },
  };

  // Default state when nothing is stored
  assert.equal(getStoredKpisVisible(mockStorage), false);
  assert.equal(isKpisVisible({ root: mockRoot, storage: mockStorage }), false);

  // Applying false sets attribute and persists "0"
  assert.equal(applyKpisVisible(false, { root: mockRoot, storage: mockStorage }), false);
  assert.equal(attrValue, "false");
  assert.equal(store.get(KPI_VISIBILITY_STORAGE_KEY), "0");

  // Toggle shows KPIs and persists "1"
  assert.equal(toggleKpisVisible({ root: mockRoot, storage: mockStorage }), true);
  assert.equal(attrValue, "true");
  assert.equal(store.get(KPI_VISIBILITY_STORAGE_KEY), "1");
  assert.equal(getStoredKpisVisible(mockStorage), true);
  assert.equal(isKpisVisible({ root: mockRoot, storage: mockStorage }), true);

  // Toggle again hides KPIs and persists "0"
  assert.equal(toggleKpisVisible({ root: mockRoot, storage: mockStorage }), false);
  assert.equal(attrValue, "false");
  assert.equal(store.get(KPI_VISIBILITY_STORAGE_KEY), "0");
  assert.equal(getStoredKpisVisible(mockStorage), false);

  // Falls back safely for invalid stored values
  store.set(KPI_VISIBILITY_STORAGE_KEY, "invalid");
  assert.equal(getStoredKpisVisible(mockStorage), false);

  // Respects persist: false
  applyKpisVisible(true, { root: mockRoot, storage: mockStorage, persist: false });
  assert.equal(attrValue, "true");
  assert.equal(store.get(KPI_VISIBILITY_STORAGE_KEY), "invalid");
});

test("KPI visibility helpers tolerate unavailable storage gracefully", () => {
  const brokenStorage = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };

  let attrValue = null;
  const mockRoot = {
    getAttribute: (k) => (k === KPI_VISIBILITY_ATTR ? attrValue : null),
    setAttribute: (k, v) => {
      if (k === KPI_VISIBILITY_ATTR) attrValue = v;
    },
  };

  assert.equal(getStoredKpisVisible(brokenStorage), false);
  assert.equal(applyKpisVisible(true, { root: mockRoot, storage: brokenStorage }), true);
  assert.equal(attrValue, "true");
  assert.equal(toggleKpisVisible({ root: mockRoot, storage: brokenStorage }), false);
  assert.equal(attrValue, "false");
});
