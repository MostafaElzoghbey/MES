import { pbClient } from "../api/pbClient.js";
import {
  DEFAULT_KPIS_VISIBLE,
  applyKpisVisible,
  getStoredKpisVisible,
} from "./kpiVisibilityService.js";
import {
  DEFAULT_MODAL_STYLE_ID,
  DEFAULT_ROW_NAVIGATION,
  DEFAULT_SHORTCUT_HINTS,
  applyModalStyle,
  applyRowNavigation,
  applyShortcutHints,
  getStoredModalStyleId,
  getStoredRowNavigation,
  getStoredShortcutHints,
  isValidModalStyleId,
} from "./modalStyleService.js";
import {
  DEFAULT_THEME_ID,
  applyTheme,
  getStoredThemeId,
  isValidThemeId,
} from "./themeService.js";

const COLLECTION = "systemSettings";
export const SETTINGS_KEY = "default";

export const DEFAULT_SYSTEM_SETTINGS = Object.freeze({
  key: SETTINGS_KEY,
  modal_style: DEFAULT_MODAL_STYLE_ID,
  theme_id: DEFAULT_THEME_ID,
  kpis_visible_default: DEFAULT_KPIS_VISIBLE,
  show_shortcut_hints: DEFAULT_SHORTCUT_HINTS,
  enable_row_navigation: DEFAULT_ROW_NAVIGATION,
});

export function normalizeSystemSettings(raw = null, fallback = DEFAULT_SYSTEM_SETTINGS) {
  const base = fallback || DEFAULT_SYSTEM_SETTINGS;
  const modalStyle = isValidModalStyleId(raw?.modal_style)
    ? raw.modal_style
    : isValidModalStyleId(base.modal_style)
      ? base.modal_style
      : DEFAULT_MODAL_STYLE_ID;

  const themeId = isValidThemeId(raw?.theme_id)
    ? raw.theme_id
    : isValidThemeId(base.theme_id)
      ? base.theme_id
      : DEFAULT_THEME_ID;

  const asBool = (val, def) => (typeof val === "boolean" ? val : Boolean(def));

  return {
    id: raw?.id || base.id || null,
    key: String(raw?.key || SETTINGS_KEY).trim() || SETTINGS_KEY,
    modal_style: modalStyle,
    theme_id: themeId,
    kpis_visible_default: asBool(raw?.kpis_visible_default, base.kpis_visible_default),
    show_shortcut_hints: asBool(raw?.show_shortcut_hints, base.show_shortcut_hints),
    enable_row_navigation: asBool(raw?.enable_row_navigation, base.enable_row_navigation),
    updated: raw?.updated || null,
  };
}

export function getLocalSystemSettings(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  return normalizeSystemSettings({
    key: SETTINGS_KEY,
    modal_style: getStoredModalStyleId(storage),
    theme_id: getStoredThemeId(storage),
    kpis_visible_default: getStoredKpisVisible(storage),
    show_shortcut_hints: getStoredShortcutHints(storage),
    enable_row_navigation: getStoredRowNavigation(storage),
  });
}

export function applySettingsToDom(
  settings,
  {
    root = typeof document !== "undefined" ? document.documentElement : null,
    storage = typeof localStorage !== "undefined" ? localStorage : null,
    persist = true,
  } = {}
) {
  const normalized = normalizeSystemSettings(settings, DEFAULT_SYSTEM_SETTINGS);
  applyModalStyle(normalized.modal_style, { root, storage, persist });
  applyTheme(normalized.theme_id, { root, storage, persist });
  applyKpisVisible(normalized.kpis_visible_default, { root, storage, persist });
  applyShortcutHints(normalized.show_shortcut_hints, { root, storage, persist });
  applyRowNavigation(normalized.enable_row_navigation, { storage, persist });

  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent("mes:settings-changed", { detail: normalized }));
    } catch (_) {
      // ignore in limited environments
    }
  }

  return normalized;
}

export function createSystemSettingsService({
  client = pbClient,
  root = typeof document !== "undefined" ? document.documentElement : null,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
} = {}) {
  let cachedRecordId = null;
  let saveSeq = 0;

  async function fetchDefaultRecord() {
    const query = new URLSearchParams({
      filter: `key = "${SETTINGS_KEY}"`,
      perPage: "1",
    });
    const res = await client.request(`/api/collections/${COLLECTION}/records?${query.toString()}`);
    const record = Array.isArray(res?.items) ? res.items[0] || null : null;
    if (record?.id) cachedRecordId = record.id;
    return record;
  }

  async function getSettings({ syncDom = false } = {}) {
    const local = getLocalSystemSettings(storage);
    const seqAtStart = saveSeq;
    try {
      const record = await fetchDefaultRecord();
      if (!record) {
        return { settings: local, synced: false, missing: true };
      }
      const normalized = normalizeSystemSettings(record, local);
      if (syncDom && seqAtStart === saveSeq) {
        applySettingsToDom(normalized, { root, storage, persist: true });
      }
      return { settings: normalized, synced: true, missing: false };
    } catch (err) {
      return { settings: local, synced: false, error: err };
    }
  }

  async function saveSettings(patch = {}, { applyImmediately = true } = {}) {
    const seq = ++saveSeq;
    const current = getLocalSystemSettings(storage);
    const merged = normalizeSystemSettings({ ...current, ...patch, key: SETTINGS_KEY }, DEFAULT_SYSTEM_SETTINGS);

    if (applyImmediately) {
      applySettingsToDom(merged, { root, storage, persist: true });
    }

    const body = JSON.stringify({
      key: SETTINGS_KEY,
      modal_style: merged.modal_style,
      theme_id: merged.theme_id,
      kpis_visible_default: merged.kpis_visible_default,
      show_shortcut_hints: merged.show_shortcut_hints,
      enable_row_navigation: merged.enable_row_navigation,
    });

    try {
      let recordId = cachedRecordId || merged.id;
      if (!recordId) {
        const existing = await fetchDefaultRecord();
        recordId = existing?.id || null;
      }

      let savedRecord;
      if (recordId) {
        savedRecord = await client.request(`/api/collections/${COLLECTION}/records/${recordId}`, {
          method: "PATCH",
          body,
        });
      } else {
        savedRecord = await client.request(`/api/collections/${COLLECTION}/records`, {
          method: "POST",
          body,
        });
      }

      if (savedRecord?.id) cachedRecordId = savedRecord.id;
      const normalized = normalizeSystemSettings(savedRecord, merged);
      if (seq === saveSeq) {
        applySettingsToDom(normalized, { root, storage, persist: true });
      }
      return { settings: normalized, synced: true };
    } catch (err) {
      return { settings: merged, synced: false, error: err };
    }
  }

  async function resetSettings() {
    return saveSettings({ ...DEFAULT_SYSTEM_SETTINGS });
  }

  return {
    getSettings,
    saveSettings,
    resetSettings,
    getLocalSettings: () => getLocalSystemSettings(storage),
    applySettingsToDom: (s, opts) => applySettingsToDom(s, { root, storage, ...opts }),
  };
}

export const systemSettingsService = createSystemSettingsService();
