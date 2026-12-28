import { pbClient } from "../api/pbClient.js";
import { normalizeSearchText, normalizeText } from "../utils/format.js";

/**
 * خدمة إدارة أنواع العمليات وقواعد التوجيه والحسابات الافتراضية (Operation Types).
 */

export const OPERATION_TONES = [
  { value: "purchase", label: "أخضر", color: "#16a34a" },
  { value: "sale", label: "أزرق", color: "#2563eb" },
  { value: "production", label: "بنفسجي", color: "#9333ea" },
  { value: "issue", label: "برتقالي", color: "#ea580c" },
  { value: "transfer", label: "سماوي", color: "#0891b2" },
  { value: "return-purchase", label: "كهرماني", color: "#d97706" },
  { value: "return-sale", label: "وردي", color: "#db2777" },
  { value: "adjustment", label: "رمادي", color: "#64748b" },
  { value: "scrap", label: "أحمر", color: "#dc2626" },
  { value: "opening", label: "تركواز", color: "#0d9488" },
];

export const OPERATION_TONE_LABELS = Object.fromEntries(
  OPERATION_TONES.map((t) => [t.value, t.label])
);

export const DEFAULT_PRICE_LIST_CHOICES = [
  "",
  "سعر شراء",
  "سعر جملة",
  "سعر قطاعي",
  "سعر خاص",
  "يدوي",
];

function normalizeIdArray(val) {
  if (!Array.isArray(val)) return [];
  return [...new Set(val.map((id) => normalizeText(id)).filter(Boolean))];
}

/**
 * تصفية الحسابات المتاحة حسب قائمة فئات الحسابات المسموحة في نوع العملية.
 */
export function filterAccountsByAllowedSetIds(accounts = [], allowedSetIds = [], includeId = null) {
  const allowed = normalizeIdArray(allowedSetIds);
  const incId = normalizeText(includeId);

  return (accounts || []).filter((acc) => {
    if (!acc) return false;
    if (acc.id === incId) return true;
    if (acc.is_active === false) return false;
    // No allowed sets configured yet: not "everything permitted" — only an
    // explicitly retained account (already stored on the record) remains.
    if (allowed.length === 0) return false;
    return allowed.includes(acc.account_set);
  });
}

/**
 * التحقق من صحة بيانات نوع العملية قبل الحفظ.
 */
export function validateOperationTypePayload(
  payload,
  allOperationTypes = [],
  accounts = [],
  editingId = null
) {
  const name = normalizeText(payload.name);
  const presetLabel = normalizeText(payload.preset_label);
  const notes = normalizeText(payload.notes);
  const allowedFromSets = normalizeIdArray(payload.allowed_from_sets);
  const allowedToSets = normalizeIdArray(payload.allowed_to_sets);
  const defaultFrom = normalizeText(payload.default_from_account);
  const defaultTo = normalizeText(payload.default_to_account);
  const defaultPriceList = normalizeText(payload.default_price_list);

  if (!name) return "يرجى إدخال اسم نوع العملية.";
  if (name.length > 80) return "اسم نوع العملية يجب ألا يتجاوز 80 حرفاً.";
  if (presetLabel.length > 60) return "اسم الاختصار السريع يجب ألا يتجاوز 60 حرفاً.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicate = (allOperationTypes || []).find(
    (item) => item.id !== editingId && normalizeText(item.name) === name
  );
  if (duplicate) {
    return `يوجد نوع عملية مسجل بالفعل بنفس الاسم (${name}).`;
  }

  const nameNormKey = normalizeSearchText(name);
  const normalizedDup = (allOperationTypes || []).find(
    (item) => item.id !== editingId && normalizeSearchText(item.name) === nameNormKey
  );
  if (normalizedDup) {
    return `يوجد نوع عملية مسجل بالفعل باسم مطابق بعد التطبيع (${normalizedDup.name}).`;
  }

  if (defaultPriceList && !DEFAULT_PRICE_LIST_CHOICES.includes(defaultPriceList)) {
    return "قائمة الأسعار الافتراضية المحددة غير صالحة.";
  }

  // A type with an empty allowed-set list on either side would silently
  // accept any account of that side. Require explicit configuration on
  // create and whenever a submitted list actually changes. Editing a
  // legacy type whose stored lists are unchanged (even if empty) stays
  // possible — the form always submits the lists, so an unchanged
  // resubmission must not trap unrelated edits; partial updates that omit
  // the lists likewise keep the stored configuration. Mirrors the server.
  const submitsFromSets = Object.prototype.hasOwnProperty.call(payload, "allowed_from_sets");
  const submitsToSets = Object.prototype.hasOwnProperty.call(payload, "allowed_to_sets");
  const existingType = editingId
    ? (allOperationTypes || []).find((o) => o && normalizeText(o.id) === normalizeText(editingId)) || null
    : null;
  const sameIdList = (a, b) => {
    const x = normalizeIdArray(a);
    const y = normalizeIdArray(b);
    return x.length === y.length && x.every((id) => y.includes(id));
  };
  const fromUnchanged = Boolean(
    existingType && submitsFromSets && sameIdList(allowedFromSets, existingType.allowed_from_sets)
  );
  const toUnchanged = Boolean(
    existingType && submitsToSets && sameIdList(allowedToSets, existingType.allowed_to_sets)
  );
  if ((!editingId || (submitsFromSets && !fromUnchanged)) && allowedFromSets.length === 0) {
    return "يرجى تحديد فئة واحدة على الأقل لحسابات المصدر المسموحة لنوع العملية.";
  }
  if ((!editingId || (submitsToSets && !toUnchanged)) && allowedToSets.length === 0) {
    return "يرجى تحديد فئة واحدة على الأقل لحسابات الوجهة المسموحة لنوع العملية.";
  }

  if (defaultFrom && defaultTo && defaultFrom === defaultTo) {
    return "لا يمكن أن يكون الحساب الافتراضي للمصدر هو نفس الحساب الافتراضي للوجهة.";
  }

  if (defaultFrom && allowedFromSets.length > 0 && accounts.length > 0) {
    const acc = accounts.find((a) => a.id === defaultFrom);
    if (acc && !allowedFromSets.includes(acc.account_set)) {
      return `الحساب الافتراضي للمصدر (${acc.name}) لا ينتمي إلى فئات "من حساب" المسموحة.`;
    }
  }

  // Gated on the default changing (mirrors the server): an unchanged
  // legacy default whose account was disabled later must not trap edits.
  const fromDefaultChanged =
    !existingType || normalizeText(existingType.default_from_account) !== defaultFrom;
  const toDefaultChanged =
    !existingType || normalizeText(existingType.default_to_account) !== defaultTo;
  if (defaultFrom && fromDefaultChanged && accounts.length > 0) {
    const acc = accounts.find((a) => a.id === defaultFrom);
    if (acc && acc.is_active === false) {
      return `الحساب الافتراضي للمصدر (${acc.name}) معطّل حالياً؛ فعّله أو اختر حساباً آخر.`;
    }
  }

  if (defaultTo && allowedToSets.length > 0 && accounts.length > 0) {
    const acc = accounts.find((a) => a.id === defaultTo);
    if (acc && !allowedToSets.includes(acc.account_set)) {
      return `الحساب الافتراضي للوجهة (${acc.name}) لا ينتمي إلى فئات "إلى حساب" المسموحة.`;
    }
  }

  if (defaultTo && toDefaultChanged && accounts.length > 0) {
    const acc = accounts.find((a) => a.id === defaultTo);
    if (acc && acc.is_active === false) {
      return `الحساب الافتراضي للوجهة (${acc.name}) معطّل حالياً؛ فعّله أو اختر حساباً آخر.`;
    }
  }

  return null;
}

export function buildOperationTypeBody(data) {
  return {
    name: normalizeText(data.name),
    tone: normalizeText(data.tone) || "adjustment",
    allowed_from_sets: normalizeIdArray(data.allowed_from_sets),
    allowed_to_sets: normalizeIdArray(data.allowed_to_sets),
    default_from_account: normalizeText(data.default_from_account) || "",
    default_to_account: normalizeText(data.default_to_account) || "",
    default_price_list: normalizeText(data.default_price_list) || "",
    is_quick_preset: Boolean(data.is_quick_preset),
    preset_label: normalizeText(data.preset_label),
    notes: normalizeText(data.notes),
    is_active: data.is_active !== false,
  };
}

export const operationTypesService = {
  async list() {
    return pbClient.listAll("operationTypes", {
      sort: "name",
      expand: "allowed_from_sets,allowed_to_sets,default_from_account,default_to_account",
    });
  },

  async create(data) {
    return pbClient.create("operationTypes", buildOperationTypeBody(data));
  },

  async update(id, data) {
    return pbClient.update("operationTypes", id, buildOperationTypeBody(data));
  },

  async toggleActive(record) {
    return pbClient.update("operationTypes", record.id, {
      is_active: !record.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("operationTypes", id);
  },
};
