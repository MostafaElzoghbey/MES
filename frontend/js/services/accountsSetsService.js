import { pbClient } from "../api/pbClient.js";
import { normalizeText } from "../utils/format.js";

/**
 * خدمة إدارة فئات الحسابات (Accounts Sets).
 */

export function validateAccountSetPayload(payload, allAccountSets = [], editingId = null) {
  const name = normalizeText(payload.name);
  const notes = normalizeText(payload.notes);

  if (!name) return "يرجى إدخال اسم فئة الحساب.";
  if (name.length > 120) return "اسم فئة الحساب يجب ألا يتجاوز 120 حرفاً.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allAccountSets.find((s) => s.id !== editingId && normalizeText(s.name) === name);
  if (duplicateName) return `يوجد فئة حساب مسجلة بالفعل بنفس الاسم (${name}).`;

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
