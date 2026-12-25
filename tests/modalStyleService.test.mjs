import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MODAL_STYLE_ID,
  DEFAULT_ROW_NAVIGATION,
  DEFAULT_SHORTCUT_HINTS,
  MODAL_STYLES,
  MODAL_STYLE_ATTR,
  MODAL_STYLE_STORAGE_KEY,
  ROW_NAVIGATION_STORAGE_KEY,
  SHORTCUT_HINTS_ATTR,
  SHORTCUT_HINTS_STORAGE_KEY,
  applyModalStyle,
  applyRowNavigation,
  applyShortcutHints,
  getModalStyleById,
  getStoredModalStyleId,
  getStoredRowNavigation,
  getStoredShortcutHints,
  isValidModalStyleId,
} from "../frontend/js/services/modalStyleService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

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
  };
}

test("MODAL_STYLES defines all 4 unique styles with executive-dialog as default", () => {
  assert.equal(MODAL_STYLES.length, 4);
  const ids = MODAL_STYLES.map((s) => s.id);
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(new Set(ids), new Set([
    "executive-dialog",
    "side-drawer",
    "split-receipt",
    "compact-workbench",
  ]));
  assert.equal(DEFAULT_MODAL_STYLE_ID, "executive-dialog");
  assert.equal(isValidModalStyleId("executive-dialog"), true);
  assert.equal(isValidModalStyleId("side-drawer"), true);
  assert.equal(isValidModalStyleId("split-receipt"), true);
  assert.equal(isValidModalStyleId("compact-workbench"), true);
  assert.equal(isValidModalStyleId("invalid-style"), false);
  assert.equal(getModalStyleById("unknown").id, "executive-dialog");
});

test("modal style, shortcut hints, and row navigation persist and fall back safely", () => {
  const storage = createMockStorage();
  const root = createMockRoot();

  assert.equal(getStoredModalStyleId(storage), "executive-dialog");
  assert.equal(getStoredShortcutHints(storage), DEFAULT_SHORTCUT_HINTS);
  assert.equal(getStoredRowNavigation(storage), DEFAULT_ROW_NAVIGATION);

  const applied = applyModalStyle("split-receipt", { root, storage });
  assert.equal(applied.id, "split-receipt");
  assert.equal(root.getAttribute(MODAL_STYLE_ATTR), "split-receipt");
  assert.equal(storage.store.get(MODAL_STYLE_STORAGE_KEY), "split-receipt");
  assert.equal(getStoredModalStyleId(storage), "split-receipt");

  // Invalid stored value safely resets to executive-dialog
  storage.store.set(MODAL_STYLE_STORAGE_KEY, "bogus");
  assert.equal(getStoredModalStyleId(storage), "executive-dialog");

  applyShortcutHints(false, { root, storage });
  assert.equal(root.getAttribute(SHORTCUT_HINTS_ATTR), "false");
  assert.equal(storage.store.get(SHORTCUT_HINTS_STORAGE_KEY), "0");
  assert.equal(getStoredShortcutHints(storage), false);

  applyRowNavigation(false, { storage });
  assert.equal(storage.store.get(ROW_NAVIGATION_STORAGE_KEY), "0");
  assert.equal(getStoredRowNavigation(storage), false);
});

test("modal engine, dataTable overflow routing, Enter navigation, and modals.css wiring stay intact", () => {
  const modalSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/modal.js"), "utf8");
  const dtSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/dataTable.js"), "utf8");
  const indexHtml = fs.readFileSync(path.join(ROOT, "frontend/index.html"), "utf8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "frontend/css/modals.css"), "utf8");
  const ssSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/searchableSelect.js"), "utf8");

  // index.html loads modals.css and defaults data-modal-style to executive-dialog
  assert.match(indexHtml, /href="\.\/css\/modals\.css/);
  assert.match(indexHtml, /data-modal-style="executive-dialog"/);

  // modal.js supports Enter / Shift+Enter field navigation, visible autofocus, rowNav focus restore, and mes:field-commit
  assert.match(modalSrc, /function advanceFromControl\(/);
  assert.match(modalSrc, /mes:field-commit/);
  assert.match(modalSrc, /function createOverflowMenuControl\(/);
  assert.match(modalSrc, /variant: "confirm"/);
  assert.match(modalSrc, /initialRestoreFocus/);
  assert.match(modalSrc, /\.find\(isElementVisible\)/);

  // systemSettingsPage preserves original style when switching preview tabs
  const settingsPageSrc = fs.readFileSync(path.join(ROOT, "frontend/js/pages/systemSettingsPage.js"), "utf8");
  assert.match(settingsPageSrc, /restoreStyle = null/);
  assert.match(settingsPageSrc, /switchingTab/);

  // searchableSelect emits mes:field-commit on Enter selection and advances when filled in modal form
  assert.match(ssSrc, /mes:field-commit/);

  // dataTable routes danger and explicit overflow actions into overflow menu, supports audit pairing, and omits footer close button
  assert.match(dtSrc, /function partitionDetailActions\(/);
  assert.match(dtSrc, /Boolean\(a\.danger \|\| a\.overflow\)/);
  assert.match(dtSrc, /detailShowStatusBadge/);
  assert.match(dtSrc, /تاريخ الإضافة\|تاريخ التسجيل\|آخر تحديث/);
  assert.match(dtSrc, /detail-spec-list/);
  assert.match(dtSrc, /detail-notes-block/);
  assert.doesNotMatch(dtSrc, /text:\s*"إغلاق"\s*\},\s*\n\s*el\("kbd"/);
  assert.match(dtSrc, /overflowActions,/);
  assert.match(dtSrc, /data-row-inspecting/);

  // dailyTransactions disables redundant is_active badge, routes reversal to overflow menu, and omits duplicate op number from eyebrow
  const dtxSrc = fs.readFileSync(path.join(ROOT, "frontend/js/pages/dailyTransactionsPage.js"), "utf8");
  assert.match(dtxSrc, /detailShowStatusBadge:\s*false/);
  assert.match(dtxSrc, /id:\s*"reverse"[\s\S]{0,160}overflow:\s*true/);
  assert.doesNotMatch(dtxSrc, /دفتر الحركات اليومية • \$\{initialTxNumber\}/);
  assert.doesNotMatch(dtxSrc, /footerStart:\s*\[cancelBtn\]/);

  // systemSettingsPage preserves style across preview tabs and updates in place without jumping scroll
  assert.match(settingsPageSrc, /function syncSettingsUi\(/);
  assert.doesNotMatch(cssSrc, /\.settings-page\s*\{[^}]*max-width:\s*1180px/);
  assert.match(cssSrc, /hover:\s*none\)\s*and\s*\(pointer:\s*coarse\)/);
  assert.match(cssSrc, /\.modal-dialog--variant-form\.modal-dialog--has-summary \.tx-live-summary__receipt-rows\s*\{\s*display:\s*none\s*!important;/);

  // modals.css defines all 4 styles + mobile bottom-sheet unification
  for (const styleId of ["side-drawer", "executive-dialog", "split-receipt", "compact-workbench"]) {
    assert.ok(cssSrc.includes(`data-modal-style="${styleId}"`), `modals.css must style ${styleId}`);
  }
});
