import { pbClient } from "../api/pbClient.js";
import { normalizeText, toWesternDigits } from "../utils/format.js";

/**
 * خدمة إدارة الأصناف (Items).
 */

export const ITEM_TYPES = [
  "مادة خام",
  "منتج تام",
  "منتج نصف مصنع",
  "مادة تعبئة وتغليف",
  "مستلزمات تشغيل وصيانة",
  "منتج تجاري",
];

export function parseNetWeight(value) {
  if (value === null || value === undefined || value === "") return NaN;
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const cleaned = toWesternDigits(String(value)).replace(/,/g, "").trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

export function validateItemPayload(payload, allItems = [], editingId = null) {
  const name = normalizeText(payload.name);
  const itemSet = normalizeText(payload.item_set);
  const itemType = normalizeText(payload.item_type);
  const notes = normalizeText(payload.notes);
  const netWeight = parseNetWeight(payload.net_weight);

  if (!name) return "يرجى إدخال اسم الصنف.";
  if (name.length > 120) return "اسم الصنف يجب ألا يتجاوز 120 حرفاً.";
  if (!itemSet) return "يرجى اختيار فئة الصنف.";
  if (!itemType) return "يرجى اختيار أو إدخال نوع الصنف.";
  if (itemType.length > 120) return "نوع الصنف يجب ألا يتجاوز 120 حرفاً.";
  if (Number.isNaN(netWeight) || netWeight < 0) {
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
      sort: "name",
      expand: "item_set",
    });
  },

  async create(data) {
    return pbClient.create("items", {
      name: normalizeText(data.name),
      item_set: normalizeText(data.item_set),
      item_type: normalizeText(data.item_type),
      net_weight: parseNetWeight(data.net_weight),
      is_active: data.is_active !== false,
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("items", id, {
      name: normalizeText(data.name),
      item_set: normalizeText(data.item_set),
      item_type: normalizeText(data.item_type),
      net_weight: parseNetWeight(data.net_weight),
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
