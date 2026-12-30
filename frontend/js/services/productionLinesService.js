import { pbClient } from "../api/pbClient.js";
import { normalizeSearchText, normalizeText } from "../utils/format.js";

/**
 * خدمة إدارة خطوط الإنتاج (Production Lines).
 */

export function validateProductionLinePayload(payload, allProductionLines = [], editingId = null) {
  const name = normalizeText(payload.name);
  const notes = normalizeText(payload.notes);

  if (!name) return "يرجى إدخال اسم خط الإنتاج.";
  if (name.length > 120) return "اسم خط الإنتاج يجب ألا يتجاوز 120 حرفاً.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allProductionLines.find(
    (line) => line.id !== editingId && normalizeText(line.name) === name
  );
  if (duplicateName) return `يوجد خط إنتاج مسجل بالفعل بنفس الاسم (${name}).`;

  const nameNormKey = normalizeSearchText(name);
  const normalizedDup = allProductionLines.find(
    (line) => line.id !== editingId && normalizeSearchText(line.name) === nameNormKey
  );
  if (normalizedDup) {
    return `يوجد خط إنتاج مسجل بالفعل باسم مطابق بعد التطبيع (${normalizedDup.name}).`;
  }

  return null;
}

export const productionLinesService = {
  async list() {
    return pbClient.listAll("productionLines", {
      sort: "-updated",
    });
  },

  async create(data) {
    return pbClient.create("productionLines", {
      name: normalizeText(data.name),
      is_active: data.is_active !== false,
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("productionLines", id, {
      name: normalizeText(data.name),
      is_active: Boolean(data.is_active),
      notes: normalizeText(data.notes),
    });
  },

  async toggleActive(productionLine) {
    return pbClient.update("productionLines", productionLine.id, {
      is_active: !productionLine.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("productionLines", id);
  },
};
