import { pbClient } from "../api/pbClient.js";
import { normalizeSearchText, normalizeText } from "../utils/format.js";

/**
 * خدمة إدارة فئات الأصناف (Items Sets).
 */

export function validateItemSetPayload(payload, allItemSets = [], editingId = null) {
  const name = normalizeText(payload.name);
  const notes = normalizeText(payload.notes);

  if (!name) return "يرجى إدخال اسم الصنف.";
  if (name.length > 120) return "اسم الصنف يجب ألا يتجاوز 120 حرفاً.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allItemSets.find((s) => s.id !== editingId && normalizeText(s.name) === name);
  if (duplicateName) return `يوجد صنف مسجل بالفعل بنفس الاسم (${name}).`;

  const nameNormKey = normalizeSearchText(name);
  const normalizedDup = allItemSets.find(
    (s) => s.id !== editingId && normalizeSearchText(s.name) === nameNormKey
  );
  if (normalizedDup) {
    return `توجد فئة صنف مسجلة بالفعل باسم مطابق بعد التطبيع (${normalizedDup.name}).`;
  }

  return null;
}

export const itemsSetsService = {
  async list() {
    return pbClient.listAll("itemsSets", {
      sort: "-updated",
    });
  },

  async create(data) {
    return pbClient.create("itemsSets", {
      name: normalizeText(data.name),
      is_active: data.is_active !== false,
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("itemsSets", id, {
      name: normalizeText(data.name),
      is_active: Boolean(data.is_active),
      notes: normalizeText(data.notes),
    });
  },

  async toggleActive(itemSet) {
    return pbClient.update("itemsSets", itemSet.id, {
      is_active: !itemSet.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("itemsSets", id);
  },
};
