import { pbClient } from "../api/pbClient.js";
import { normalizeSearchText, normalizeText } from "../utils/format.js";

/**
 * خدمة إدارة فئات الحسابات (Accounts Sets).
 */

// Seeded display names of stock-holding sets, used only as a legacy fallback
// for set records that predate the stable `is_stock_holding` flag.
export const LEGACY_STOCK_HOLDING_SET_NAMES = ["مخزن", "منفذ بيع", "سيارة"];

/**
 * تصنيف «الفئة تحمل مخزوناً» بالعلم الثابت `is_stock_holding` لا بالاسم
 * القابل للتعديل؛ وبالأسماء المزروعة الأصلية فقط عند غياب العلم من السجل.
 */
export function isStockHoldingAccountSet(set) {
  if (!set) return false;
  if (set.is_stock_holding !== undefined && set.is_stock_holding !== null) {
    return Boolean(set.is_stock_holding);
  }
  return LEGACY_STOCK_HOLDING_SET_NAMES.includes(normalizeText(set.name));
}

export function validateAccountSetPayload(payload, allAccountSets = [], editingId = null) {
  const name = normalizeText(payload.name);
  const notes = normalizeText(payload.notes);

  if (!name) return "يرجى إدخال اسم فئة الحساب.";
  if (name.length > 120) return "اسم فئة الحساب يجب ألا يتجاوز 120 حرفاً.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allAccountSets.find((s) => s.id !== editingId && normalizeText(s.name) === name);
  if (duplicateName) return `يوجد فئة حساب مسجلة بالفعل بنفس الاسم (${name}).`;

  const nameNormKey = normalizeSearchText(name);
  const normalizedDup = allAccountSets.find(
    (s) => s.id !== editingId && normalizeSearchText(s.name) === nameNormKey
  );
  if (normalizedDup) {
    return `توجد فئة حساب مسجلة بالفعل باسم مطابق بعد التطبيع (${normalizedDup.name}).`;
  }

  return null;
}

export const accountsSetsService = {
  async list() {
    return pbClient.listAll("accountsSets", {
      sort: "-updated",
    });
  },

  async create(data) {
    return pbClient.create("accountsSets", {
      name: normalizeText(data.name),
      is_active: data.is_active !== false,
      is_stock_holding: Boolean(data.is_stock_holding),
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("accountsSets", id, {
      name: normalizeText(data.name),
      is_active: Boolean(data.is_active),
      // Omit when the caller did not supply it (bulk edits, toggles) so a
      // partial update never silently clears the classification.
      ...(Object.prototype.hasOwnProperty.call(data, "is_stock_holding")
        ? { is_stock_holding: Boolean(data.is_stock_holding) }
        : {}),
      notes: normalizeText(data.notes),
    });
  },

  async toggleActive(accountSet) {
    return pbClient.update("accountsSets", accountSet.id, {
      is_active: !accountSet.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("accountsSets", id);
  },
};
