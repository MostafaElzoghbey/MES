import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  INLINE_CREATE_ENTITIES,
  createInlineCreateConfig,
  emitEntityCreated,
  getInlineCreateEntity,
  listInlineCreateEntityKeys,
  onEntityCreated,
  openInlineCreate,
} from "../frontend/js/services/inlineCreateRegistry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const EXPECTED_ENTITIES = [
  "unit",
  "itemSet",
  "itemFamily",
  "uomGroup",
  "item",
  "itemUnitRelation",
  "accountSet",
  "account",
  "productionLine",
  "operationType",
  "productionRecipe",
];

test("inlineCreateRegistry exposes all 11 master/recipe entities with Arabic labels and Alt+C", () => {
  const keys = listInlineCreateEntityKeys();
  for (const key of EXPECTED_ENTITIES) {
    assert.ok(keys.includes(key), `Missing inline-create entity: ${key}`);
    const def = getInlineCreateEntity(key);
    assert.equal(def, INLINE_CREATE_ENTITIES[key]);
    assert.equal(def.shortcut, "Alt+C");
    assert.equal(typeof def.label, "string");
    assert.ok(def.label.trim().length > 0, `Empty Arabic label for ${key}`);
    assert.equal(typeof def.open, "function");
  }
});

test("createInlineCreateConfig and openInlineCreate validate entity keys and honor overrides", () => {
  assert.throws(() => createInlineCreateConfig({ entity: "doesNotExist" }), /Unknown inline-create entity/);
  assert.throws(() => openInlineCreate("doesNotExist"), /Unknown inline-create entity/);

  const cfg = createInlineCreateConfig({
    entity: "item",
    allowEditSelected: true,
    onEditSelected: () => {},
  });
  assert.equal(cfg.entity, "item");
  assert.equal(cfg.shortcut, "Alt+C");
  assert.equal(cfg.allowEditSelected, true);
  assert.equal(typeof cfg.onCreate, "function");
  assert.equal(typeof cfg.onEditSelected, "function");
});

test("emitEntityCreated delivers events to subscribers and unsubscribe stops delivery", () => {
  const seen = [];
  const off = onEntityCreated((evt) => seen.push(evt));
  emitEntityCreated({ entity: "unit", record: { id: "u1", name: "كيلو" } });
  off();
  emitEntityCreated({ entity: "unit", record: { id: "u2", name: "جرام" } });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].record.id, "u1");
});

test("Phase 2 inline-create & duplicate guard wiring covers all screens, quickEntryGridModal, and shortcutsModal", () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

  // Fuzzy duplicate warning banners on master screens
  for (const rel of [
    "frontend/js/pages/unitsPage.js",
    "frontend/js/pages/itemsSetsPage.js",
    "frontend/js/pages/itemFamiliesPage.js",
    "frontend/js/pages/accountsSetsPage.js",
    "frontend/js/pages/accountsPage.js",
    "frontend/js/pages/productionLinesPage.js",
    "frontend/js/pages/operationTypesPage.js",
    "frontend/js/components/recipeFormModal.js",
    "frontend/js/components/itemCardModal.js",
  ]) {
    assert.match(read(rel), /createDuplicateWarningBanner/, `${rel} must include fuzzy duplicate warning banner`);
  }

  // Inline quick-create wiring on relational screens & editors
  for (const rel of [
    "frontend/js/pages/dailyTransactionsPage.js",
    "frontend/js/pages/productionPage.js",
    "frontend/js/pages/productionDetailsPage.js",
    "frontend/js/components/recipeFormModal.js",
    "frontend/js/pages/reorderLevelsPage.js",
    "frontend/js/pages/operationTypesPage.js",
    "frontend/js/pages/accountsPage.js",
    "frontend/js/pages/itemsPage.js",
    "frontend/js/pages/itemUnitsRelationsPage.js",
  ]) {
    assert.match(read(rel), /createInlineCreateConfig|openInlineCreate|openUnitQuickModal|openItemCardModal|openRecipeFormModal/, `${rel} must wire inline create`);
  }

  // dailyTransactionsPage puts operationType inline inside dropdown, keeps Alt+E item edit + intact renderSelectPills
  const dtx = read("frontend/js/pages/dailyTransactionsPage.js");
  assert.doesNotMatch(dtx, /inline-create-label-btn/);
  assert.doesNotMatch(dtx, /missingUnitsBanner/);
  assert.match(dtx, /opTypeCombo/);
  assert.match(dtx, /allowEditSelected:\s*true/);
  assert.match(dtx, /entity:\s*"operationType"/);
  assert.match(dtx, /entity:\s*"itemUnitRelation"/);
  assert.match(dtx, /entity:\s*"account"/);
  assert.match(dtx, /entity:\s*"item"/);

  // itemCardModal enforces mandatory base unit and keeps only ONE notes field for the item
  const icm = read("frontend/js/components/itemCardModal.js");
  assert.doesNotMatch(icm, /missingBaseNotice/);
  assert.doesNotMatch(icm, /baseUnitNotesInput/);
  assert.doesNotMatch(icm, /ملاحظات التعبئة/);
  assert.match(icm, /if \(!baseUnitId\)/);

  // itemsPage removes orphan button and wires base_unit + sub_units + saveWithUnits into quickEntry
  const ip = read("frontend/js/pages/itemsPage.js");
  assert.doesNotMatch(ip, /item-unit-missing-btn/);
  assert.doesNotMatch(ip, /تعيين وحدة أساسية/);
  assert.match(ip, /key:\s*"base_unit"/);
  assert.match(ip, /key:\s*"sub_units"/);
  assert.match(ip, /itemsService\.saveWithUnits\(/);

  // quickEntryGridModal & dataTable inline bar use searchableSelect (Alt+C works open & closed) + auto-advance
  const qe = read("frontend/js/components/quickEntryGridModal.js");
  assert.match(qe, /createSearchableSelect\(/);
  assert.match(qe, /gridMode:\s*true/);
  assert.match(qe, /advanceFromCell/);
  assert.match(qe, /qe-col-inline-badge/);
  assert.match(qe, /applyInlineCreateValue/);
  assert.match(qe, /shortcut-hint/);

  const dt = read("frontend/js/components/dataTable.js");
  assert.match(dt, /createSearchableSelect\(/);
  assert.match(dt, /advanceInlineFrom/);
  assert.match(
    dt,
    /if \(field\.type === "lines"\)\s*\{[\s\S]*?qe-lines-trigger[\s\S]*?openModal\(/
  );

  // Shortcut hints setting hides Alt+C badges & .shortcut-hint globally
  const modalsCss = read("frontend/css/modals.css");
  assert.match(modalsCss, /html\[data-shortcut-hints="false"\][\s\S]*?\.searchable-select__create-kbd/);
  assert.match(modalsCss, /html\[data-shortcut-hints="false"\][\s\S]*?\.shortcut-hint/);

  // Checklist bar wraps so + فئة حساب never clips off-screen
  const compCss = read("frontend/css/components.css");
  assert.match(compCss, /\.op-sets-checklist__bar\s*\{[\s\S]*?flex-wrap:\s*wrap;/);

  // searchableSelect & multiSelect cap popover maxHeight and measure actual chrome so Alt+C footer stays inside viewport
  const ss = read("frontend/js/components/searchableSelect.js");
  assert.match(ss, /scheduleAdvanceAfterCreate/);
  assert.match(ss, /gridMode/);
  assert.match(ss, /popover\.style\.maxHeight/);
  const ms = read("frontend/js/components/multiSelect.js");
  assert.match(ms, /popover\.style\.maxHeight/);
  assert.match(compCss, /\.multi-select__list\s*\{[\s\S]*?min-height:\s*0;/);
  assert.match(compCss, /\.searchable-select__list\s*\{[\s\S]*?min-height:\s*0;/);
  assert.match(modalsCss, /\.searchable-select__create-footer\s*\{[\s\S]*?flex-shrink:\s*0;/);

  // shortcutsModal documents Alt+C and Alt+E
  const sc = read("frontend/js/components/shortcutsModal.js");
  assert.match(sc, /"Alt\+C"/);
  assert.match(sc, /"Alt\+E"/);

  // No single-record quick modal exposes is_active checkbox/control
  const mq = read("frontend/js/components/masterQuickModals.js");
  assert.doesNotMatch(mq, /type:\s*"checkbox"[^}]*is_active/i);
  assert.doesNotMatch(mq, /name:\s*"is_active"/i);

  // index.html importmap includes Phase 2 modules
  const html = read("frontend/index.html");
  assert.match(html, /"\/js\/services\/inlineCreateRegistry\.js"/);
  assert.match(html, /"\/js\/components\/recipeFormModal\.js"/);
});
