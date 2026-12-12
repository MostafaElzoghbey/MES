import { pbClient } from "../api/pbClient.js";
import { normalizeText, toWesternDigits } from "../utils/format.js";

/**
 * خدمة إدارة الأصناف (Items).
 */

export function parseNetWeight(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const cleaned = toWesternDigits(String(value)).replace(/,/g, "").trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

function normalizeNetWeightForSave(value) {
  const parsed = parseNetWeight(value);
  return parsed === null || Number.isNaN(parsed) ? 0 : parsed;
}

export function validateItemPayload(payload, allItems = [], editingId = null) {
  const name = normalizeText(payload.name);
  const notes = normalizeText(payload.notes);
  const netWeight = parseNetWeight(payload.net_weight);

  if (!name) return "يرجى إدخال اسم الصنف.";
  if (name.length > 120) return "اسم الصنف يجب ألا يتجاوز 120 حرفاً.";
  if (netWeight !== null && (Number.isNaN(netWeight) || netWeight < 0)) {
    return "يرجى إدخال وزن صافي صالح (أكبر من أو يساوي 0).";
  }
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allItems.find((item) => item.id !== editingId && normalizeText(item.name) === name);
  if (duplicateName) return `يوجد صنف مسجل بالفعل بنفس الاسم (${name}).`;

  return null;
}

export const itemsService = {
  async list() {
    return pbClient.listAll("items", {
      sort: "-updated",
      expand: "item_set,item_family",
    });
  },

  async create(data) {
    return pbClient.create("items", {
      name: normalizeText(data.name),
      item_set: normalizeText(data.item_set),
      item_family: normalizeText(data.item_family) || "",
      net_weight: normalizeNetWeightForSave(data.net_weight),
      is_active: data.is_active !== false,
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("items", id, {
      name: normalizeText(data.name),
      item_set: normalizeText(data.item_set),
      item_family: normalizeText(data.item_family) || "",
      net_weight: normalizeNetWeightForSave(data.net_weight),
      is_active: Boolean(data.is_active),
      notes: normalizeText(data.notes),
    });
  },

  async toggleActive(item) {
    return pbClient.update("items", item.id, {
      is_active: !item.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("items", id);
  },
};
