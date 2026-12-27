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
import {
  getOverflowMenuKeyAction,
  resolveFieldAdvanceTarget,
  resolveTabTrapTarget,
} from "../frontend/js/components/modal.js";
import { isDetailNoteField } from "../frontend/js/components/dataTable.js";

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

  // modal.js wiring contracts (behavior itself is exercised by the pure-logic
  // tests below: Enter/Shift+Enter advance, Tab trap, overflow-menu keys).
  assert.match(modalSrc, /mes:field-commit/);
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

  // Segmented pills stay keyboard-reachable (roving tabindex) and expose
  // their selected state to screen readers.
  const pillsSegment = dtxSrc.match(/function renderSelectPills\([\s\S]*?\n    \}\n\n    const typeSegGroup/);
  assert.ok(pillsSegment, "renderSelectPills must exist");
  assert.match(pillsSegment[0], /"aria-pressed":\s*String\(isActive\)/, "segmented pills must expose aria-pressed");
  assert.match(pillsSegment[0], /tabIndex:\s*isActive \? 0 : -1/, "segmented pills must use roving tabindex");

  // systemSettingsPage preserves style across preview tabs and updates in place without jumping scroll
  assert.match(settingsPageSrc, /function syncSettingsUi\(/);
  assert.doesNotMatch(cssSrc, /\.settings-page\s*\{[^}]*max-width:\s*1180px/);
  assert.match(cssSrc, /hover:\s*none\)\s*and\s*\(pointer:\s*coarse\)/);
  assert.match(cssSrc, /\.modal-dialog--variant-form\.modal-dialog--has-summary \.tx-live-summary__receipt-rows\s*\{\s*display:\s*none\s*!important;/);

  // modals.css defines all 4 styles + mobile bottom-sheet unification
  for (const styleId of ["side-drawer", "executive-dialog", "split-receipt", "compact-workbench"]) {
    assert.ok(cssSrc.includes(`data-modal-style="${styleId}"`), `modals.css must style ${styleId}`);
  }

  // Scroll locking applies to both html and body via shared syncOverlayLock()
  // with zero touch-action: none blocking nested scroll containers.
  const baseCssSrc = fs.readFileSync(path.join(ROOT, "frontend/css/base.css"), "utf8");
  const domSrc = fs.readFileSync(path.join(ROOT, "frontend/js/utils/dom.js"), "utf8");
  assert.match(domSrc, /export function syncOverlayLock\(/);
  assert.match(baseCssSrc, /html\.has-overlay-open,\s*\nbody\.has-overlay-open/);
  assert.doesNotMatch(baseCssSrc, /body\.has-overlay-open\s*\{[^}]*touch-action:\s*none/);
  assert.match(modalSrc, /syncOverlayLock\(\)/);

  // Account flow (from -> to) stays on a single line across all 4 styles and mobile.
  assert.match(cssSrc, /\.form-account-pair/);
  assert.match(
    cssSrc,
    /data-modal-style="side-drawer"[\s\S]*?\.form-flow-box[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/
  );
  const mobileBlock = cssSrc.match(/@media\s*\(max-width:\s*760px\)\s*\{[\s\S]*$/);
  assert.ok(mobileBlock, "mobile media block must exist in modals.css");
  assert.match(
    mobileBlock[0],
    /\.form-flow-box,\s*\.form-account-pair,\s*\.detail-route-box\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\);/
  );

  // No Add/Edit modal renders an is_active switch or checkbox (use toggle action instead).
  const opSrc = fs.readFileSync(path.join(ROOT, "frontend/js/pages/operationTypesPage.js"), "utf8");
  assert.doesNotMatch(opSrc, /const activeCheckbox\s*=/);
  assert.doesNotMatch(opSrc, /quickEntry[\s\S]*?key:\s*"is_active"/);
  assert.match(opSrc, /className:\s*"form-account-pair form-field--full"/);

  // Recipe note-field classifier must exclude "الوصفة" (contains "الوصف")
  // while still matching genuine note/description/cancellation-reason labels.
  assert.equal(isDetailNoteField({ label: "اسم الوصفة" }), false);
  assert.equal(isDetailNoteField({ label: "وصفة التصنيع" }), false);
  assert.equal(isDetailNoteField({ label: "الوصفة" }), false);
  assert.equal(isDetailNoteField({ label: "ملاحظات" }), true);
  assert.equal(isDetailNoteField({ label: "الملاحظات" }), true);
  assert.equal(isDetailNoteField({ label: "سبب الإلغاء الموثق" }), true);
  assert.equal(isDetailNoteField({ label: "الوصف" }), true);
  assert.equal(isDetailNoteField({ label: "الوصف:" }), true);

  // .modal-backdrop must use flex (not implicit grid tracks that collapse
  // container-query modals on mobile).
  const compCssSrc = fs.readFileSync(path.join(ROOT, "frontend/css/components.css"), "utf8");
  assert.match(compCssSrc, /\.modal-backdrop\s*\{[^}]*display:\s*flex;/);
  assert.match(mobileBlock[0], /\.modal-backdrop\s*\{[^}]*display:\s*flex\s*!important;/);

  // Unified modal CSS custom properties keep the 4 styles DRY.
  assert.match(cssSrc, /--modal-max-w:/);
  assert.match(cssSrc, /--modal-section-pad:/);
  assert.match(cssSrc, /--modal-icon-btn-size:/);

  // Theme-harmonious --prod-tone-* tokens live in tokens.css and all 3 text tokens are consumed.
  const tokensSrc = fs.readFileSync(path.join(ROOT, "frontend/css/tokens.css"), "utf8");
  assert.match(tokensSrc, /\[data-theme="midnight-dark"\][\s\S]*?--prod-tone-input:/);
  assert.match(tokensSrc, /\[data-theme="obsidian-amber"\][\s\S]*?--prod-tone-input:/);
  assert.doesNotMatch(compCssSrc, /--prod-tone-input:\s*#/);
  assert.match(compCssSrc, /var\(--prod-tone-input-text\)/);
  assert.match(compCssSrc, /var\(--prod-tone-output-text\)/);
  assert.match(compCssSrc, /var\(--prod-tone-packaging-text\)/);

  // Mobile remove-button touch target (40px) beats shared modal density rule.
  assert.match(
    cssSrc,
    /@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\.pd-remove-line-btn\s*\{[\s\S]*?width:\s*40px;[\s\S]*?height:\s*40px;/
  );

  // Overlay lock recomputes scrollbar compensation on resize.
  assert.match(domSrc, /addEventListener\("resize",\s*overlayResizeHandler\)/);
  assert.match(domSrc, /removeEventListener\("resize",\s*overlayResizeHandler\)/);

  // renderCurrency inserts an explicit space text node inside a non-flex container
  // so the space renders visually AND stays intact for copy/assistive tech.
  assert.match(domSrc, /el\("span",\s*\{\s*className:\s*"ltr-num",\s*text:\s*amount\s*\}\),\s*" ",/);
  assert.match(baseCssSrc, /\.currency-value\s*\{[^}]*display:\s*inline-block;/);
  assert.doesNotMatch(baseCssSrc, /\.qty-with-unit,\s*\.currency-value\s*\{\s*display:\s*inline-flex;/);

  // operationTypes preserves duplicateFrom.is_active when duplicating an inactive operation.
  assert.match(opSrc, /isDuplicate\s*\?\s*duplicateFrom\.is_active\s*!==\s*false\s*:\s*true/);

  // All basic entity pages also preserve duplicateFrom.is_active on duplicate
  // (itemsPage delegates its form modal to the Unified Item Card).
  for (const relPath of [
    "frontend/js/pages/accountsPage.js",
    "frontend/js/pages/accountsSetsPage.js",
    "frontend/js/pages/itemFamiliesPage.js",
    "frontend/js/pages/itemsSetsPage.js",
    "frontend/js/pages/productionLinesPage.js",
    "frontend/js/pages/unitsPage.js",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
    assert.match(
      src,
      /isDuplicate\s*\?\s*duplicateFrom\.is_active\s*!==\s*false\s*:\s*true/,
      `${relPath} must preserve duplicateFrom.is_active on duplicate`
    );
  }
  const itemsPageSrc = fs.readFileSync(path.join(ROOT, "frontend/js/pages/itemsPage.js"), "utf8");
  const itemCardSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/itemCardModal.js"), "utf8");
  assert.match(itemsPageSrc, /openItemCardModal\(/, "itemsPage must delegate add/edit/duplicate to itemCardModal");
  assert.match(
    itemCardSrc,
    /inheritDuplicateActive\s*\?\s*duplicateFrom\.is_active\s*!==\s*false\s*:\s*true/,
    "itemCardModal must preserve duplicateFrom.is_active on first duplicate save"
  );
  assert.match(
    itemCardSrc,
    /keepOpenAfterSave = false;\s*\n\s*inheritDuplicateActive = false;/,
    "itemCardModal must reset inheritDuplicateActive after save-and-add-another"
  );

  // searchableSelect restores focus without scrolling when closing a scrolled-out trigger.
  assert.match(ssSrc, /restoreFocusWithoutScroll/);
  assert.match(ssSrc, /preventScroll:\s*true/);

  // Non-financial modals (recipes & operation types) supply live summary & detailHero for split-receipt.
  const pdSrc = fs.readFileSync(path.join(ROOT, "frontend/js/pages/productionDetailsPage.js"), "utf8");
  const recipeModalSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/recipeFormModal.js"), "utf8");
  assert.match(recipeModalSrc, /summary:\s*recipeLiveSummaryEl/);
  assert.match(pdSrc, /detailHero:\s*\(r\)\s*=>/);
  assert.match(opSrc, /summary:\s*opLiveSummaryEl/);
  assert.match(opSrc, /detailHero:\s*\(r\)\s*=>/);

  // Mobile unification note is surfaced in system settings.
  assert.match(settingsPageSrc, /settings-mobile-note/);

  // Transaction number row gets full width and protects OP-YYYYMMDD-NNN from clipping.
  assert.match(compCssSrc, /\.tx-number-row\s*\{[^}]*minmax\(175px,\s*1fr\)/);
  assert.doesNotMatch(dtxSrc, /placeholder:\s*"أدخل سعر الوحدة\.\.\."/);

  // Currency BiDi structure keeps number LTR and currency label RTL outside .ltr-num.
  assert.match(baseCssSrc, /\.currency-value/);
  assert.match(baseCssSrc, /input\.ltr-num::placeholder\s*\{\s*unicode-bidi:\s*plaintext;/);
  assert.match(domSrc, /export function renderCurrency\(/);
  assert.doesNotMatch(dtxSrc, /className:\s*"ltr-num",\s*text:\s*formatCurrency\(/);
  assert.doesNotMatch(settingsPageSrc, /ltr-num[^}]*10,880\.00 ج\.م/);
  const kpiSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/kpiGrid.js"), "utf8");
  assert.match(kpiSrc, /item\.value instanceof Node/);
});

test("modal pure navigation logic: Enter advance, field-commit target, Tab trap, and overflow-menu keys", () => {
  // Enter moves to the next field; Shift+Enter moves back.
  assert.deepEqual(resolveFieldAdvanceTarget({ currentIndex: 0, fieldCount: 3, direction: 1 }), { action: "focus", index: 1 });
  assert.deepEqual(resolveFieldAdvanceTarget({ currentIndex: 2, fieldCount: 3, direction: -1 }), { action: "focus", index: 1 });
  // Advancing past the last field targets the primary footer action (field-commit end state).
  assert.deepEqual(resolveFieldAdvanceTarget({ currentIndex: 2, fieldCount: 3, direction: 1 }), { action: "primary" });
  // Boundaries and invalid input never move focus.
  assert.deepEqual(resolveFieldAdvanceTarget({ currentIndex: 0, fieldCount: 3, direction: -1 }), { action: "none" });
  assert.deepEqual(resolveFieldAdvanceTarget({ currentIndex: -1, fieldCount: 3, direction: 1 }), { action: "none" });
  assert.deepEqual(resolveFieldAdvanceTarget({ currentIndex: 0, fieldCount: 0, direction: 1 }), { action: "none" });
  assert.deepEqual(resolveFieldAdvanceTarget({ currentIndex: 5, fieldCount: 3, direction: 1 }), { action: "none" });

  // Tab trap wraps only at the edges (or when focus is outside the dialog).
  assert.equal(resolveTabTrapTarget({ activeIndex: 2, count: 3, shiftKey: false, inside: true }), 0);
  assert.equal(resolveTabTrapTarget({ activeIndex: 0, count: 3, shiftKey: true, inside: true }), 2);
  assert.equal(resolveTabTrapTarget({ activeIndex: 1, count: 3, shiftKey: false, inside: true }), null);
  assert.equal(resolveTabTrapTarget({ activeIndex: 1, count: 3, shiftKey: true, inside: true }), null);
  assert.equal(resolveTabTrapTarget({ activeIndex: -1, count: 3, shiftKey: false, inside: false }), 0);
  assert.equal(resolveTabTrapTarget({ activeIndex: -1, count: 3, shiftKey: true, inside: false }), 2);
  assert.equal(resolveTabTrapTarget({ activeIndex: 0, count: 0, shiftKey: false, inside: true }), null);

  // Overflow menu: Tab closes the menu (focus trap then handles the Tab),
  // Escape closes and restores focus, arrows move within the menu.
  assert.equal(getOverflowMenuKeyAction("Tab"), "close");
  assert.equal(getOverflowMenuKeyAction("Escape"), "close-restore");
  assert.equal(getOverflowMenuKeyAction("ArrowDown"), "next");
  assert.equal(getOverflowMenuKeyAction("ArrowUp"), "prev");
  assert.equal(getOverflowMenuKeyAction("Enter"), null);
});
