/**
 * محرك الاختصارات المركزي (Centralized Keyboard Shortcut Registry & Engine)
 * متوافق مع تخطيط لوحة المفاتيح العربي والإنجليزي (يدعم e.key و e.code معاً).
 * مصمم وفق أفضل الممارسات العالمية (Scoped Layers, Input Guards, Platform-Aware Display).
 */

const SPECIAL_CODE_MAP = {
  "/": { code: "Slash", shift: false },
  "?": { code: "Slash", shift: true },
  "؟": { code: "Slash", shift: true },
  "[": { code: "BracketLeft", shift: false },
  "]": { code: "BracketRight", shift: false },
  ",": { code: "Comma", shift: false },
  ".": { code: "Period", shift: false },
  escape: { code: "Escape" },
  esc: { code: "Escape" },
  enter: { code: "Enter" },
  space: { code: "Space" },
  " ": { code: "Space" },
  tab: { code: "Tab" },
  delete: { code: "Delete" },
  del: { code: "Delete" },
  backspace: { code: "Backspace" },
  arrowup: { code: "ArrowUp" },
  up: { code: "ArrowUp" },
  arrowdown: { code: "ArrowDown" },
  down: { code: "ArrowDown" },
  arrowleft: { code: "ArrowLeft" },
  left: { code: "ArrowLeft" },
  arrowright: { code: "ArrowRight" },
  right: { code: "ArrowRight" },
  home: { code: "Home" },
  end: { code: "End" },
  pageup: { code: "PageUp" },
  pagedown: { code: "PageDown" },
};

const DISPLAY_KEY_LABELS = {
  ctrl: "Ctrl",
  cmd: "⌘",
  alt: "Alt",
  shift: "Shift",
  enter: "Enter ↵",
  escape: "Esc",
  esc: "Esc",
  space: "Space",
  delete: "Del",
  del: "Del",
  backspace: "⌫",
  arrowup: "↑",
  up: "↑",
  arrowdown: "↓",
  down: "↓",
  arrowleft: "←",
  left: "←",
  arrowright: "→",
  right: "→",
  pageup: "PgUp",
  pagedown: "PgDn",
  tab: "Tab",
};

export function detectMacPlatform() {
  if (typeof navigator === "undefined") return false;
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function isTextInputElement(target) {
  if (!target || typeof target !== "object") return false;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = String(target.type || "text").toLowerCase();
    return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color"].includes(type);
  }
  return Boolean(target.isContentEditable);
}

export function parseShortcut(combo, { isMac = detectMacPlatform() } = {}) {
  const raw = String(combo || "").trim();
  if (!raw) return null;

  // Split by '+' while preserving a literal '+' key if ever used
  const parts = raw === "+" ? ["+"] : raw.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const spec = {
    raw,
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
    key: "",
    code: "",
    explicitShift: false,
  };

  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    const lower = token.toLowerCase();
    const isLast = i === parts.length - 1;

    if (!isLast || ["ctrl", "control", "alt", "option", "shift", "meta", "cmd", "mod"].includes(lower)) {
      if (lower === "ctrl" || lower === "control") spec.ctrl = true;
      else if (lower === "alt" || lower === "option") spec.alt = true;
      else if (lower === "shift") {
        spec.shift = true;
        spec.explicitShift = true;
      } else if (lower === "meta" || lower === "cmd") spec.meta = true;
      else if (lower === "mod") {
        if (isMac) spec.meta = true;
        else spec.ctrl = true;
      }
      if (!isLast) continue;
    }

    spec.key = lower;
    if (/^[a-z]$/.test(lower)) {
      spec.code = `Key${lower.toUpperCase()}`;
    } else if (/^[0-9]$/.test(lower)) {
      spec.code = `Digit${lower}`;
    } else if (/^f([1-9]|1[0-2])$/.test(lower)) {
      spec.code = lower.toUpperCase();
    } else if (SPECIAL_CODE_MAP[lower]) {
      const mapped = SPECIAL_CODE_MAP[lower];
      spec.code = mapped.code;
      if (mapped.shift === true && !spec.explicitShift) {
        spec.shift = true;
      }
    }
  }

  return spec;
}

export function matchesShortcutEvent(event, combo, options = {}) {
  if (!event) return false;
  const spec = typeof combo === "string" ? parseShortcut(combo, options) : combo;
  if (!spec || (!spec.key && !spec.code)) return false;

  if (Boolean(event.ctrlKey) !== spec.ctrl) return false;
  if (Boolean(event.metaKey) !== spec.meta) return false;
  if (Boolean(event.altKey) !== spec.alt) return false;

  // For '?' (and Arabic '؟'), some keyboards produce '?' directly with Shift
  const eventKeyLower = String(event.key || "").toLowerCase();
  if (spec.key === "?" && (eventKeyLower === "?" || eventKeyLower === "؟")) {
    return true;
  }

  if (Boolean(event.shiftKey) !== spec.shift) return false;

  if (spec.code && event.code === spec.code) {
    return true;
  }
  if (spec.key && eventKeyLower === spec.key) {
    return true;
  }
  if (spec.key === "space" && event.key === " ") {
    return true;
  }
  return false;
}

export function formatShortcutTokens(combo, { isMac = detectMacPlatform() } = {}) {
  const raw = String(combo || "").trim();
  if (!raw) return [];
  const parts = raw === "+" ? ["+"] : raw.split("+").map((p) => p.trim()).filter(Boolean);
  return parts.map((part) => {
    const lower = part.toLowerCase();
    if (lower === "mod") return isMac ? "⌘" : "Ctrl";
    if (lower === "alt") return isMac ? "⌥" : "Alt";
    if (lower === "shift") return isMac ? "⇧" : "Shift";
    if (DISPLAY_KEY_LABELS[lower]) return DISPLAY_KEY_LABELS[lower];
    if (lower.length === 1) return lower.toUpperCase();
    return part;
  });
}

export function formatShortcutText(combo, options = {}) {
  return formatShortcutTokens(combo, options).join("+");
}

const SCOPE_PRIORITY = {
  modal: 4,
  popover: 3,
  table: 2,
  page: 1,
  global: 0,
};

export function createShortcutRegistry({ isOverlayOpen = null } = {}) {
  const shortcuts = new Map();
  let attachedTarget = null;

  function register(id, config) {
    if (!id || !config || typeof config.handler !== "function") {
      return () => {};
    }
    const entry = {
      id,
      keys: config.keys || "",
      altKeys: Array.isArray(config.altKeys) ? config.altKeys : config.altKeys ? [config.altKeys] : [],
      label: config.label || id,
      description: config.description || "",
      category: config.category || "عام",
      scope: config.scope || "global",
      allowInInput: Boolean(config.allowInInput),
      allowInOverlay: Boolean(config.allowInOverlay),
      hidden: Boolean(config.hidden),
      priority: Number.isFinite(config.priority) ? config.priority : (SCOPE_PRIORITY[config.scope || "global"] ?? 0),
      when: typeof config.when === "function" ? config.when : null,
      handler: config.handler,
    };
    shortcuts.set(id, entry);
    return () => {
      if (shortcuts.get(id) === entry) {
        shortcuts.delete(id);
      }
    };
  }

  function unregister(id) {
    shortcuts.delete(id);
  }

  function get(id) {
    return shortcuts.get(id) || null;
  }

  function getAll() {
    return [...shortcuts.values()];
  }

  function getDisplayText(id, options = {}) {
    const entry = shortcuts.get(id);
    if (!entry || !entry.keys) return "";
    return formatShortcutText(entry.keys, options);
  }

  function getByCategory() {
    const groups = new Map();
    for (const entry of shortcuts.values()) {
      if (entry.hidden) continue;
      const cat = entry.category || "عام";
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(entry);
    }
    return [...groups.entries()].map(([category, items]) => ({ category, items }));
  }

  function handleKeyDown(event) {
    if (!event || event.defaultPrevented || event.isComposing) return false;

    const overlayActive = typeof isOverlayOpen === "function"
      ? Boolean(isOverlayOpen())
      : (typeof document !== "undefined" && document.body?.classList?.contains("has-overlay-open"));

    const inInput = isTextInputElement(event.target);

    const candidates = [...shortcuts.values()].sort((a, b) => b.priority - a.priority);

    for (const entry of candidates) {
      if (overlayActive && entry.scope !== "modal" && !entry.allowInOverlay) {
        continue;
      }
      if (!overlayActive && entry.scope === "modal") {
        continue;
      }
      if (inInput && !entry.allowInInput) {
        continue;
      }
      if (entry.when && !entry.when(event)) {
        continue;
      }

      const combos = [entry.keys, ...entry.altKeys].filter(Boolean);
      const matched = combos.some((combo) => matchesShortcutEvent(event, combo));
      if (!matched) continue;

      const result = entry.handler(event);
      if (result !== false) {
        if (typeof event.preventDefault === "function") {
          event.preventDefault();
        }
        return true;
      }
    }

    return false;
  }

  function attach(target = typeof document !== "undefined" ? document : null) {
    if (!target || attachedTarget === target) return;
    detach();
    attachedTarget = target;
    attachedTarget.addEventListener("keydown", handleKeyDown);
  }

  function detach() {
    if (attachedTarget) {
      attachedTarget.removeEventListener("keydown", handleKeyDown);
      attachedTarget = null;
    }
  }

  return {
    register,
    unregister,
    get,
    getAll,
    getByCategory,
    getDisplayText,
    handleKeyDown,
    attach,
    detach,
  };
}

export const shortcutManager = createShortcutRegistry();
