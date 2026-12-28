import { pbClient } from "../api/pbClient.js";
import { normalizeSearchText, normalizeText } from "../utils/format.js";

/**
 * خدمة إدارة عائلات الأصناف (Item Families).
 */

export function validateItemFamilyPayload(payload, allFamilies = [], editingId = null) {
  const name = normalizeText(payload.name);
  const notes = normalizeText(payload.notes);

  if (!name) return "يرجى إدخال اسم عائلة الصنف.";
  if (name.length > 120) return "اسم عائلة الصنف يجب ألا يتجاوز 120 حرفاً.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allFamilies.find((f) => f.id !== editingId && normalizeText(f.name) === name);
  if (duplicateName) return `توجد عائلة صنف مسجلة بالفعل بنفس الاسم (${name}).`;

  const nameNormKey = normalizeSearchText(name);
  const normalizedDup = allFamilies.find(
    (f) => f.id !== editingId && normalizeSearchText(f.name) === nameNormKey
  );
  if (normalizedDup) {
    return `توجد عائلة صنف مسجلة بالفعل باسم مطابق بعد التطبيع (${normalizedDup.name}).`;
  }

  return null;
}

export const itemFamiliesService = {
  async list() {
    return pbClient.listAll("itemFamilies", {
      sort: "-updated",
    });
  },

  async create(data) {
    return pbClient.create("itemFamilies", {
      name: normalizeText(data.name),
      is_active: data.is_active !== false,
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("itemFamilies", id, {
      name: normalizeText(data.name),
      is_active: Boolean(data.is_active),
      notes: normalizeText(data.notes),
    });
  },

  async toggleActive(family) {
    return pbClient.update("itemFamilies", family.id, {
      is_active: !family.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("itemFamilies", id);
  },
};
