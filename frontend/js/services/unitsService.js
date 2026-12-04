import { pbClient } from "../api/pbClient.js";
import { normalizeText } from "../utils/format.js";

/**
 * خدمة إدارة وحدات القياس.
 */

export function validateUnitPayload(payload, allUnits = [], editingId = null) {
  const name = normalizeText(payload.name);
  const symbol = normalizeText(payload.symbol);
  const notes = normalizeText(payload.notes);

  if (!name) return "يرجى إدخال اسم الوحدة.";
  if (name.length > 80) return "اسم الوحدة يجب ألا يتجاوز 80 حرفاً.";
  if (!symbol) return "يرجى إدخال رمز الوحدة المختصر.";
  if (symbol.length > 20) return "رمز الوحدة يجب ألا يتجاوز 20 حرفاً.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allUnits.find((u) => u.id !== editingId && normalizeText(u.name) === name);
  if (duplicateName) return `يوجد وحدة مسجلة بالفعل بنفس الاسم (${name}).`;

  const duplicateSymbol = allUnits.find((u) => u.id !== editingId && normalizeText(u.symbol) === symbol);
  if (duplicateSymbol) return `يوجد وحدة مسجلة بالفعل بنفس الرمز (${symbol}).`;

  return null;
}

export const unitsService = {
  async list() {
    return pbClient.listAll("units", {
      sort: "name",
    });
  },

  async create(data) {
    return pbClient.create("units", {
      name: normalizeText(data.name),
      symbol: normalizeText(data.symbol),
      is_active: data.is_active !== false,
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("units", id, {
      name: normalizeText(data.name),
      symbol: normalizeText(data.symbol),
      is_active: Boolean(data.is_active),
      notes: normalizeText(data.notes),
    });
  },

  async toggleActive(unit) {
    return pbClient.update("units", unit.id, {
      is_active: !unit.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("units", id);
  },
};
