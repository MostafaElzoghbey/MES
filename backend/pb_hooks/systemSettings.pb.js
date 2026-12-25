/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `systemSettings`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const ALLOWED_MODAL_STYLES = [
    "side-drawer",
    "executive-dialog",
    "split-receipt",
    "compact-workbench",
  ];

  const ALLOWED_THEMES = [
    "industrial-teal",
    "executive-royal",
    "emerald-slate",
    "warm-sand",
    "crystal-indigo",
    "midnight-dark",
    "obsidian-amber",
  ];

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const key = normalizeText(record.getString("key")) || "default";
  if (!key) {
    throw new BadRequestError("مفتاح الإعدادات مطلوب ولا يمكن أن يكون فارغاً.");
  }

  const rawModalStyle = normalizeText(record.getString("modal_style"));
  const modalStyle = rawModalStyle || "executive-dialog";
  if (!ALLOWED_MODAL_STYLES.includes(modalStyle)) {
    throw new BadRequestError("نمط النوافذ المحدد غير مدعوم.");
  }

  const rawThemeId = normalizeText(record.getString("theme_id"));
  const themeId = rawThemeId || "industrial-teal";
  if (!ALLOWED_THEMES.includes(themeId)) {
    throw new BadRequestError("مظهر النظام (الثيم) المحدد غير مدعوم.");
  }

  record.set("key", key);
  record.set("modal_style", modalStyle);
  record.set("theme_id", themeId);

  return e.next();
}, "systemSettings");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  const key = String(record.getString("key") || "").trim();
  if (key === "default") {
    throw new BadRequestError("لا يمكن حذف سجل إعدادات النظام الافتراضي.");
  }

  return e.next();
}, "systemSettings");
