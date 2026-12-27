import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveDetailRowNavState } from "../frontend/js/components/dataTable.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const FRONTEND_JS = path.join(ROOT, "frontend", "js");

function listJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsFiles(full));
    } else if (entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

function parseModuleExports(filePath, cache) {
  if (cache.has(filePath)) return cache.get(filePath);
  const src = fs.readFileSync(filePath, "utf8");
  const exportsSet = new Set();

  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
    exportsSet.add(m[1]);
  }
  for (const m of src.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(",")) {
      const clean = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (clean) exportsSet.add(clean);
    }
  }
  if (/export\s+default\b/.test(src)) {
    exportsSet.add("default");
  }

  cache.set(filePath, exportsSet);
  return exportsSet;
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function parseStaticImports(src) {
  const cleaned = stripComments(src);
  const imports = [];

  // 1. Imports with a `from "..."` clause: default, named, namespace, or combinations.
  const fromImportRe = /\bimport\s+([\s\S]*?)\s+from\s*["']([^"']+)["']/g;
  for (const m of cleaned.matchAll(fromImportRe)) {
    const clause = m[1].trim();
    const specifier = m[2];
    const requestedExports = [];

    if (clause.startsWith("type ")) continue;

    // Named imports `{ a, b as c }`
    const namedMatch = clause.match(/\{([\s\S]*?)\}/);
    if (namedMatch) {
      for (const spec of namedMatch[1].split(",")) {
        const importedName = spec.trim().split(/\s+as\s+/)[0]?.trim();
        if (importedName) requestedExports.push(importedName);
      }
    }

    // Default import (`foo` before `{`, `*`, or end of clause)
    const withoutBraces = clause.replace(/\{[\s\S]*?\}/, "").trim();
    if (withoutBraces && !withoutBraces.startsWith("*")) {
      const defaultIdent = withoutBraces.split(",")[0]?.trim();
      if (/^[A-Za-z0-9_$]+$/.test(defaultIdent)) {
        requestedExports.push("default");
      }
    }

    imports.push({ specifier, requestedExports });
  }

  // 2. Side-effect imports: `import "./module.js"`
  const sideEffectRe = /(?:^|[;\n])\s*import\s*["']([^"']+)["']/g;
  for (const m of cleaned.matchAll(sideEffectRe)) {
    imports.push({ specifier: m[1], requestedExports: [] });
  }

  return imports;
}

test("all static ES module imports across frontend/js and index.html importmap resolve to valid exports", () => {
  const jsFiles = listJsFiles(FRONTEND_JS);
  const exportCache = new Map();
  const problems = [];

  for (const filePath of jsFiles) {
    const src = fs.readFileSync(filePath, "utf8");
    for (const { specifier, requestedExports } of parseStaticImports(src)) {
      if (!specifier.startsWith(".")) continue;
      const targetPath = path.resolve(path.dirname(filePath), specifier);
      if (!fs.existsSync(targetPath)) {
        problems.push(`Missing file: ${path.relative(ROOT, filePath)} imports "${specifier}"`);
        continue;
      }
      if (requestedExports.length === 0) continue;
      const targetExports = parseModuleExports(targetPath, exportCache);
      for (const importedName of requestedExports) {
        if (!targetExports.has(importedName)) {
          problems.push(
            `Missing export: "${importedName}" requested by ${path.relative(ROOT, filePath)} from "${specifier}"`
          );
        }
      }
    }
  }

  assert.deepEqual(problems, []);

  const indexHtml = fs.readFileSync(path.join(ROOT, "frontend", "index.html"), "utf8");
  const importMapMatch = indexHtml.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  assert.ok(importMapMatch, "index.html must define importmap");
  const importMap = JSON.parse(importMapMatch[1]);
  for (const targetUrl of Object.values(importMap.imports || {})) {
    const cleanRel = String(targetUrl).split("?")[0];
    const absTarget = path.join(ROOT, "frontend", cleanRel);
    assert.ok(fs.existsSync(absTarget), `Importmap target must exist: ${cleanRel}`);
  }
});

test("every frontend JS file parses as a valid ES module (node --check)", () => {
  const problems = [];
  for (const filePath of listJsFiles(FRONTEND_JS)) {
    const res = spawnSync(process.execPath, ["--check", filePath], { encoding: "utf8" });
    if (res.status !== 0) {
      problems.push(`${path.relative(ROOT, filePath)}: ${(res.stderr || res.stdout || "").trim().split("\n")[0]}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("dataTable enforces unified filter/sort/search contract and fixes setSearch & renderBulkBar", () => {
  const dtSrc = fs.readFileSync(path.join(FRONTEND_JS, "components", "dataTable.js"), "utf8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "frontend", "css", "components.css"), "utf8");
  const msSrc = fs.readFileSync(path.join(FRONTEND_JS, "components", "multiSelect.js"), "utf8");

  // Bug fix #1: setSearch is defined AND present in the factory's returned API object.
  // Anchor the check to that returned object segment so merely declaring the
  // function somewhere in the file (without returning it) cannot pass.
  assert.match(dtSrc, /function\s+setSearch\s*\(/);
  const returnedApiMatch = dtSrc.match(/\n  return \{\n    get element\(\)[\s\S]*?\n  \};\n\}/);
  assert.ok(returnedApiMatch, "createDataTable must return its public API object");
  assert.match(returnedApiMatch[0], /^\s{4}setSearch,$/m);

  // Bug fix #2: renderBulkBar declares selectedRows BEFORE both guard calls.
  const bulkBarMatch = dtSrc.match(/function renderBulkBar\([\s\S]*?\n  function renderPaginationBar/);
  assert.ok(bulkBarMatch, "renderBulkBar must exist");
  const bulkBarSrc = bulkBarMatch[0];
  const selectedRowsDeclIdx = bulkBarSrc.indexOf("const selectedRows = getSelectedRows();");
  const canEditIdx = bulkBarSrc.indexOf("bulkEdit.canEdit(selectedRows)");
  const canBulkDeleteIdx = bulkBarSrc.indexOf("canBulkDelete(selectedRows)");
  assert.ok(selectedRowsDeclIdx >= 0, "renderBulkBar must declare selectedRows");
  assert.ok(canEditIdx > selectedRowsDeclIdx, "selectedRows must be declared before bulkEdit.canEdit guard");
  assert.ok(canBulkDeleteIdx > selectedRowsDeclIdx, "selectedRows must be declared before canBulkDelete guard");

  // Unified Solution 1 contract checks
  assert.doesNotMatch(dtSrc, /col-filter-sort-row/, "sort row must not be duplicated inside column filter popover");
  assert.doesNotMatch(cssSrc, /\.col-filter-sort-row/, "dead col-filter-sort-row CSS must be removed");
  assert.doesNotMatch(dtSrc, /بحث:\s*"\$\{state\.search\}"/, "search text must not be duplicated as an active filter chip");
  assert.match(dtSrc, /toolbar-quick-filter/, "quick filters must use unified multi-select pill triggers");
  assert.match(dtSrc, /clearLabel:\s*"إلغاء الكل"/, "quick filters must label clear action as إلغاء الكل");
  assert.doesNotMatch(dtSrc, /الكل \(مسح\)/, "old clear label must be removed");
  assert.doesNotMatch(dtSrc, /advancedFilterableColumns/, "toolbar filter popover must include all filterable columns");
  assert.doesNotMatch(dtSrc, /advancedActiveCount/, "filter badge and clear button must count all active filters uniformly");
  assert.doesNotMatch(dtSrc, /active-filters-clear/, "clear-all button must not be duplicated inside active-filters bar");
  assert.doesNotMatch(dtSrc, /مسح الفلاتر/, "unified clear label must be إلغاء التصفية");
  assert.match(dtSrc, /text:\s*"إلغاء التصفية"/, "toolbar must provide unified إلغاء التصفية button");
  assert.match(dtSrc, /"toolbar-controls"[\s\S]*?clearFiltersBtnEl,\s*cardsSelectAllWrap/, "clear button must sit between search and filters");
  assert.match(dtSrc, /filterBtnEl,\s*columnsBtnEl,\s*sortControlWrap/, "sort control must sit after filter button in cards view");
  assert.match(cssSrc, /\.toolbar-controls\s*>\s*\.toolbar-clear-filters-btn\s*\{\s*order:\s*0;/, "mobile clear button must sit between search and filters");
  assert.match(dtSrc, /distinct\.length\s*>\s*6/, "column filter checklist must show search input when options exceed 6");
  assert.match(dtSrc, /col-filter-search-input/, "column filter checklist search input must exist");
  assert.match(dtSrc, /naturalH\s*=\s*popover\.scrollHeight/, "sort menu positioning must clamp using full height");
  assert.match(cssSrc, /\.sort-menu-popover\s*\{[^}]*overflow-y:\s*auto/, "sort menu must scroll if taller than viewport");
  assert.match(dtSrc, /filter-chip-edit/, "active filter chips must be clickable to edit directly");
  assert.match(dtSrc, /toolbar--table|toolbar--\$\{state\.viewMode\}/, "toolbar must expose viewMode class for adaptive sort");
  assert.match(cssSrc, /\.toolbar--table\s+\.joined-sort-control\s*\{\s*display:\s*none;/, "desktop table view must hide redundant toolbar sort control");
  assert.match(dtSrc, /toolbarOpen:\s*false/, "toolbar must start collapsed by default (Solution 4)");
  assert.match(dtSrc, /header-utils-group/, "header must group secondary utility icons compactly");
  assert.match(dtSrc, /header-util-dot/, "search/filter icon must display an active indicator dot");
  assert.match(dtSrc, /text:\s*"إدخال متعدد"/, "header must expose batch quick entry directly");
  assert.match(dtSrc, /setToolbarOpen\(true,\s*\{\s*focusSearch:\s*true\s*\}\)/, "search shortcut must auto-open collapsed toolbar");
  assert.match(cssSrc, /\.toolbar\[hidden\]\s*\{\s*display:\s*none;/, "collapsed toolbar must stay hidden");
  assert.match(cssSrc, /\.header-util-dot\[hidden\]\s*\{\s*display:\s*none;/, "hidden active dot must stay hidden");
  assert.match(cssSrc, /@media\s*\(hover:\s*hover\)\s*and\s*\(pointer:\s*fine\)\s*\{\s*\.header-util-btn:hover/, "header utility hover must be scoped to fine pointers to avoid sticky mobile states");
  const tooltipSrc = fs.readFileSync(path.join(FRONTEND_JS, "components", "tooltip.js"), "utf8");
  assert.match(tooltipSrc, /if\s*\(lastPointerType === "touch"\)\s*return;/, "tooltips must not stick on touch focus");

  // Print integration contract checks
  assert.match(dtSrc, /openPrintPreviewModal/, "dataTable must integrate printModal for all screens");
  assert.match(dtSrc, /getSelectedRowsOrdered/, "selected rows must print in current sort order");
  assert.match(dtSrc, /text:\s*"طباعة المحدد"/, "bulk action bar must offer طباعة المحدد");
  assert.match(dtSrc, /keys:\s*"P"/, "dataTable must register P print shortcut");
  assert.match(dtSrc, /openPrintModal/, "dataTable must expose openPrintModal");
  const pmSrc = fs.readFileSync(path.join(FRONTEND_JS, "components", "printModal.js"), "utf8");
  assert.doesNotMatch(pmSrc, /print-preview-badge ltr-num/, "print preview badge must stay RTL with isolated numbers");
  assert.match(pmSrc, /attachShadow\(\{\s*mode:\s*"open"\s*\}\)/, "live preview must use isolated Shadow DOM to eliminate nested iframe scroll traps");
  assert.doesNotMatch(pmSrc, /<iframe|el\("iframe"/, "print preview must not nest a scrollable iframe");
  // Scoped to the mobile (max-width: 960px) block: a matching rule elsewhere
  // in the stylesheet must not satisfy this assertion.
  const mobilePrintBlock = cssSrc.match(/@media\s*\(max-width:\s*960px\)\s*\{[\s\S]*?(?=\n@media\s*\(max-width:\s*540px\))/);
  assert.ok(mobilePrintBlock, "mobile print-preview media block (max-width: 960px) must exist");
  assert.match(mobilePrintBlock[0], /\.print-preview-canvas\s*\{[^}]*overflow-x:\s*auto;\s*[^}]*overflow-y:\s*hidden;/, "mobile preview must only scroll horizontally so vertical scroll never traps the modal");
  assert.doesNotMatch(mobilePrintBlock[0], /\.print-preview-canvas\s*\{[^}]*overflow-y:\s*visible;/, "mobile preview must not compute overflow-y:visible to auto and trap vertical scrolling");
  assert.match(pmSrc, /onPreviewPointerDown/, "print preview must support direct mouse drag horizontal scrolling");
  assert.doesNotMatch(pmSrc, /e\.pointerType !== "mouse" \|\| !e\.shiftKey/, "direct mouse drag must work without Shift");
  assert.match(pmSrc, /onPreviewWheel/, "print preview must support Shift+MouseWheel horizontal scrolling");
  assert.match(cssSrc, /\.print-preview-canvas\.is-panning/, "print preview must style active drag-to-pan cursor");
  assert.match(pmSrc, /role:\s*"spinbutton"/, "print font size input must expose spinbutton ARIA role");
  assert.match(pmSrc, /validatePrintFontSizeInput/, "print modal must validate font size within practical range");
  assert.match(pmSrc, /fontBold/, "print modal must expose bold toggle");
  assert.match(cssSrc, /\.print-font-size-control\.is-invalid/, "print font size control must style invalid state");
  assert.match(msSrc, /showSearch\s*=\s*true/, "multiSelect must support showSearch option");
  assert.match(msSrc, /showSearch === "auto"/, "multiSelect must support auto search visibility");
  assert.match(msSrc, /close\(\)\s*\{/, "multiSelect must expose close() for sibling popover coordination");
  assert.match(cssSrc, /\.multi-select__search-wrap\[hidden\]\s*\{\s*display:\s*none;/, "hidden multiSelect search wrap must stay hidden");
});

test("resolveDetailRowNavState recomputes modal navigation from live rows and marks removed rows", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];

  // Middle row: both directions available, counter reflects the live position.
  assert.deepEqual(resolveDetailRowNavState(rows, "b"), {
    exists: true,
    currentIndex: 1,
    total: 3,
    canPrev: true,
    canNext: true,
  });

  // After the set shrinks, the same row id repositions instead of keeping a
  // stale modal-open snapshot (buttons and counter follow current state).
  assert.deepEqual(resolveDetailRowNavState([{ id: "b" }, { id: "c" }], "c"), {
    exists: true,
    currentIndex: 1,
    total: 2,
    canPrev: true,
    canNext: false,
  });

  // A removed row is reported as not existing so the open modal can close.
  assert.deepEqual(resolveDetailRowNavState([{ id: "a" }, { id: "c" }], "b"), {
    exists: false,
    currentIndex: -1,
    total: 2,
    canPrev: false,
    canNext: false,
  });

  // Edges and empty input never enable navigation.
  assert.deepEqual(resolveDetailRowNavState(rows, "a"), {
    exists: true,
    currentIndex: 0,
    total: 3,
    canPrev: false,
    canNext: true,
  });
  assert.equal(resolveDetailRowNavState([], "a").exists, false);
  assert.equal(resolveDetailRowNavState(rows, null).exists, false);
});
