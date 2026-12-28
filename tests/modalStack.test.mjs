import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MAX_MODAL_DEPTH,
  MODAL_BASE_Z_INDEX,
  MODAL_Z_STEP,
  canPushModalLayer,
  getModalStackDepth,
  getTopOverlayZIndex,
  hasModalStackKey,
  resolveModalLayerZIndex,
} from "../frontend/js/components/modal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("modal stack z-index progression and guard helpers enforce layer safety", () => {
  assert.equal(resolveModalLayerZIndex(0), MODAL_BASE_Z_INDEX);
  assert.equal(resolveModalLayerZIndex(1), MODAL_BASE_Z_INDEX + MODAL_Z_STEP);
  assert.equal(resolveModalLayerZIndex(2), MODAL_BASE_Z_INDEX + MODAL_Z_STEP * 2);
  assert.equal(resolveModalLayerZIndex(-5), MODAL_BASE_Z_INDEX);

  assert.deepEqual(
    canPushModalLayer({ stackKeys: [], stackKey: "quick-create:item", depth: 0 }),
    { allowed: true, reason: null }
  );
  assert.deepEqual(
    canPushModalLayer({ stackKeys: ["quick-create:item"], stackKey: "quick-create:unit", depth: 1 }),
    { allowed: true, reason: null }
  );
  assert.deepEqual(
    canPushModalLayer({ stackKeys: ["quick-create:item"], stackKey: "quick-create:item", depth: 1 }),
    { allowed: false, reason: "duplicate_key" }
  );
  assert.deepEqual(
    canPushModalLayer({ stackKeys: [], stackKey: "quick-create:unit", depth: DEFAULT_MAX_MODAL_DEPTH }),
    { allowed: false, reason: "max_depth" }
  );

  assert.equal(getModalStackDepth(), 0);
  assert.equal(hasModalStackKey("quick-create:item"), false);
  assert.equal(getTopOverlayZIndex(), 1100);
});

test("modal stack, combobox inlineCreate, and overlay layering contracts stay intact", () => {
  const modalSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/modal.js"), "utf8");
  const ssSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/searchableSelect.js"), "utf8");
  const msSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/multiSelect.js"), "utf8");
  const amSrc = fs.readFileSync(path.join(ROOT, "frontend/js/components/actionMenu.js"), "utf8");
  const sysSrc = fs.readFileSync(path.join(ROOT, "frontend/js/pages/systemSettingsPage.js"), "utf8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "frontend/css/modals.css"), "utf8");
  const compCssSrc = fs.readFileSync(path.join(ROOT, "frontend/css/components.css"), "utf8");

  assert.match(modalSrc, /const modalStack = \[\];/);
  assert.match(modalSrc, /layer\.backdrop\.inert = true;/);
  assert.match(modalSrc, /if \(!isTopLayer\(\) \|\| closed\) return;/);
  assert.match(modalSrc, /export function closeAllModals/);

  assert.match(ssSrc, /inlineCreate = null/);
  assert.match(ssSrc, /Alt\+C/);
  assert.match(ssSrc, /Alt\+E/);
  assert.match(ssSrc, /opt\.searchText/);
  assert.match(ssSrc, /getTopOverlayZIndex\(\)/);

  assert.match(msSrc, /inlineCreate = null/);
  assert.match(msSrc, /getTopOverlayZIndex\(\)/);

  assert.match(amSrc, /getTopOverlayZIndex\(\)/);
  assert.match(sysSrc, /replace:\s*true/);
  assert.match(cssSrc, /\.toast-container\s*\{\s*z-index:\s*3000;/);
  assert.match(compCssSrc, /\.mes-tooltip\s*\{[^}]*z-index:\s*2900;/);
  assert.match(cssSrc, /\.modal-dialog--nested/);
});
