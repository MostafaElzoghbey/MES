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
import { resolveStorage } from "../utils/storage.js";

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

const SETTINGS_FIELDS = [
  "modal_style",
  "theme_id",
  "kpis_visible_default",
  "show_shortcut_hints",
  "enable_row_navigation",
];

/**
 * يستخرج من أي `patch` الحقول الصالحة فقط، بالقيم بعد التحقق.
 * يُستخدم لإرسال الحقول المتغيرة فقط عند التعديل (PATCH)، حتى لا
 * تطغى لقطة قديمة كاملة على خيارات غيّرها متصفح آخر في هذه الأثناء.
 */
export function validateSettingsPatch(patch = {}) {
  const safePatch = patch && typeof patch === "object" ? patch : {};
  const validated = {};
  if (isValidModalStyleId(safePatch.modal_style)) validated.modal_style = safePatch.modal_style;
  if (isValidThemeId(safePatch.theme_id)) validated.theme_id = safePatch.theme_id;
  if (typeof safePatch.kpis_visible_default === "boolean") {
    validated.kpis_visible_default = safePatch.kpis_visible_default;
  }
  if (typeof safePatch.show_shortcut_hints === "boolean") {
    validated.show_shortcut_hints = safePatch.show_shortcut_hints;
  }
  if (typeof safePatch.enable_row_navigation === "boolean") {
    validated.enable_row_navigation = safePatch.enable_row_navigation;
  }
  return validated;
}

export function getLocalSystemSettings(storage = undefined) {
  storage = resolveStorage(storage);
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
    storage = undefined,
    persist = true,
  } = {}
) {
  storage = resolveStorage(storage);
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
  storage = undefined,
} = {}) {
  const resolvedStorage = resolveStorage(storage);
  let cachedRecordId = null;
  let saveSeq = 0;
  let saveChain = Promise.resolve();
  let hasUnsyncedLocalChanges = false;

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
    const seqAtStart = saveSeq;
    try {
      const record = await fetchDefaultRecord();
      if (!record) {
        return { settings: getLocalSystemSettings(resolvedStorage), synced: false, missing: true };
      }
      // لا تطغى استجابة خادم أبطأ/أقدم على:
      // - حفظ محلي حدث أثناء الطلب (saveSeq تغيّر)، أو
      // - تغيير محلي لم يُزامن بعد لفشل حفظ سابق (المتصفح هو المالك الاحتياطي).
      if (seqAtStart !== saveSeq || hasUnsyncedLocalChanges) {
        return {
          settings: getLocalSystemSettings(resolvedStorage),
          synced: false,
          missing: false,
          pending: hasUnsyncedLocalChanges,
          stale: seqAtStart !== saveSeq,
        };
      }
      const normalized = normalizeSystemSettings(record, getLocalSystemSettings(resolvedStorage));
      if (syncDom) {
        applySettingsToDom(normalized, { root, storage: resolvedStorage, persist: true });
      }
      return { settings: normalized, synced: true, missing: false };
    } catch (err) {
      return { settings: getLocalSystemSettings(resolvedStorage), synced: false, error: err };
    }
  }

  async function saveSettings(patch = {}, { applyImmediately = true } = {}) {
    const seq = ++saveSeq;
    const current = getLocalSystemSettings(resolvedStorage);
    const validatedPatch = validateSettingsPatch(patch);
    const merged = normalizeSystemSettings(
      { ...current, ...validatedPatch, key: SETTINGS_KEY },
      DEFAULT_SYSTEM_SETTINGS
    );

    // تحديث الواجهة محليًا فورًا — لا ينتظر شبكة أو تسلسل الطلبات.
    if (applyImmediately) {
      applySettingsToDom(merged, { root, storage: resolvedStorage, persist: true });
    }

    // PATCH: الحقول المتغيرة الصالحة فقط. POST (إنشاء السجل): الجسم الكامل.
    const patchBody = JSON.stringify(validatedPatch);
    const createBody = JSON.stringify({
      key: SETTINGS_KEY,
      modal_style: merged.modal_style,
      theme_id: merged.theme_id,
      kpis_visible_default: merged.kpis_visible_default,
      show_shortcut_hints: merged.show_shortcut_hints,
      enable_row_navigation: merged.enable_row_navigation,
    });

    const runSave = async () => {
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
            body: patchBody,
          });
        } else {
          savedRecord = await client.request(`/api/collections/${COLLECTION}/records`, {
            method: "POST",
            body: createBody,
          });
        }

        if (savedRecord?.id) cachedRecordId = savedRecord.id;
        hasUnsyncedLocalChanges = false;
        const normalized = normalizeSystemSettings(savedRecord, merged);
        if (seq === saveSeq) {
          applySettingsToDom(normalized, { root, storage: resolvedStorage, persist: true });
        }
        return { settings: normalized, synced: true };
      } catch (err) {
        // لا إعادة محاولة تلقائية هنا؛ يُبلَّغ المستدعي أن التغيير محلي فقط
        // ويُحتفظ به محليًا (لا يُستبدل برد خادم لاحق) حتى يعيد المستخدم الحفظ.
        hasUnsyncedLocalChanges = true;
        return { settings: merged, synced: false, error: err };
      }
    };

    // تسلسل كتابات نفس السجل: لا يبدأ طلب حتى ينتهي ما قبله،
    // وفشل طلب لا يمنع ما بعده من التنفيذ.
    const resultPromise = saveChain.then(runSave, runSave);
    saveChain = resultPromise.then(
      () => undefined,
      () => undefined
    );
    return resultPromise;
  }

  async function resetSettings() {
    return saveSettings({ ...DEFAULT_SYSTEM_SETTINGS });
  }

  return {
    getSettings,
    saveSettings,
    resetSettings,
    getLocalSettings: () => getLocalSystemSettings(resolvedStorage),
    applySettingsToDom: (s, opts) => applySettingsToDom(s, { root, storage: resolvedStorage, ...opts }),
  };
}

export const systemSettingsService = createSystemSettingsService();
