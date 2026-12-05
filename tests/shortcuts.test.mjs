import test from "node:test";
import assert from "node:assert/strict";
import {
  createShortcutRegistry,
  formatShortcutTokens,
  isTextInputElement,
  matchesShortcutEvent,
  parseShortcut,
} from "../frontend/js/utils/shortcuts.js";

test("parseShortcut & matchesShortcutEvent handle English and Arabic keyboard layouts via e.code", () => {
  const spec = parseShortcut("Ctrl+Shift+K");
  assert.equal(spec.ctrl, true);
  assert.equal(spec.shift, true);
  assert.equal(spec.code, "KeyK");

  // English keyboard
  assert.equal(
    matchesShortcutEvent({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }, "Ctrl+Shift+K"),
    true
  );

  // Arabic keyboard layout where e.key is 'ن' or '،' while e.code is still 'KeyK'
  assert.equal(
    matchesShortcutEvent({ key: "،", code: "KeyK", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }, "Ctrl+Shift+K"),
    true
  );

  // Question mark works for both '?' and Arabic '؟'
  assert.equal(
    matchesShortcutEvent({ key: "؟", code: "Slash", ctrlKey: false, shiftKey: true, altKey: false, metaKey: false }, "?"),
    true
  );
  assert.equal(
    matchesShortcutEvent({ key: "?", code: "Slash", ctrlKey: false, shiftKey: true, altKey: false, metaKey: false }, "?"),
    true
  );
});

test("formatShortcutTokens formats platform-aware keycaps cleanly", () => {
  assert.deepEqual(formatShortcutTokens("Mod+Enter", { isMac: false }), ["Ctrl", "Enter ↵"]);
  assert.deepEqual(formatShortcutTokens("Mod+Enter", { isMac: true }), ["⌘", "Enter ↵"]);
  assert.deepEqual(formatShortcutTokens("Alt+N", { isMac: false }), ["Alt", "N"]);
});

test("isTextInputElement distinguishes text inputs from checkboxes and buttons", () => {
  assert.equal(isTextInputElement({ tagName: "INPUT", type: "text" }), true);
  assert.equal(isTextInputElement({ tagName: "TEXTAREA" }), true);
  assert.equal(isTextInputElement({ tagName: "SELECT" }), true);
  assert.equal(isTextInputElement({ tagName: "INPUT", type: "checkbox" }), false);
  assert.equal(isTextInputElement({ tagName: "BUTTON" }), false);
});

test("createShortcutRegistry respects scopes, overlays, input guards, and when predicates", () => {
  let overlayOpen = false;
  const registry = createShortcutRegistry({ isOverlayOpen: () => overlayOpen });

  let calls = [];
  registry.register("page.new", {
    keys: "N",
    label: "جديد",
    scope: "table",
    handler: () => calls.push("new"),
  });
  registry.register("global.search", {
    keys: "Ctrl+K",
    label: "بحث",
    scope: "global",
    allowInInput: true,
    handler: () => calls.push("search"),
  });
  registry.register("modal.save", {
    keys: "Ctrl+Enter",
    label: "حفظ",
    scope: "modal",
    allowInInput: true,
    handler: () => calls.push("modalSave"),
  });

  // Normal state: 'N' works outside input, ignored inside input
  assert.equal(
    registry.handleKeyDown({ key: "n", code: "KeyN", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: { tagName: "BODY" } }),
    true
  );
  assert.equal(
    registry.handleKeyDown({ key: "n", code: "KeyN", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: { tagName: "INPUT", type: "text" } }),
    false
  );

  // Ctrl+K works even inside input
  assert.equal(
    registry.handleKeyDown({ key: "k", code: "KeyK", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, target: { tagName: "INPUT", type: "text" } }),
    true
  );

  // Overlay open: table shortcuts blocked, modal shortcuts active
  overlayOpen = true;
  assert.equal(
    registry.handleKeyDown({ key: "n", code: "KeyN", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, target: { tagName: "BODY" } }),
    false
  );
  assert.equal(
    registry.handleKeyDown({ key: "Enter", code: "Enter", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, target: { tagName: "INPUT", type: "text" } }),
    true
  );

  assert.deepEqual(calls, ["new", "search", "modalSave"]);
});
