import { pbClient } from "../api/pbClient.js";
import { normalizeSearchText, normalizeText, toWesternDigits } from "../utils/format.js";
import { normalizeBarcodeValue } from "../utils/fuzzyArabic.js";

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
  const itemCode = normalizeText(toWesternDigits(payload.item_code || ""));
  const barcode = normalizeBarcodeValue(payload.barcode || "");
  const netWeight = parseNetWeight(payload.net_weight);

  if (!name) return "يرجى إدخال اسم الصنف.";
  if (name.length > 120) return "اسم الصنف يجب ألا يتجاوز 120 حرفاً.";
  if (itemCode.length > 60) return "كود الصنف (SKU) يجب ألا يتجاوز 60 حرفاً.";
  if (barcode.length > 80) return "الباركود يجب ألا يتجاوز 80 حرفاً.";
  if (netWeight !== null && (Number.isNaN(netWeight) || netWeight < 0)) {
    return "يرجى إدخال وزن صافي صالح (أكبر من أو يساوي 0).";
  }
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allItems.find((item) => item.id !== editingId && normalizeText(item.name) === name);
  if (duplicateName) return `يوجد صنف مسجل بالفعل بنفس الاسم (${name}).`;

  const nameNormKey = normalizeSearchText(name);
  const normalizedDup = allItems.find(
    (item) => item.id !== editingId && normalizeSearchText(item.name) === nameNormKey
  );
  const original = editingId && allItems.find((item) => item.id === editingId);
  if (normalizedDup && (!original || normalizeText(original.name) !== name)) {
    return `يوجد صنف مسجل بالفعل باسم مطابق بعد التطبيع (${normalizedDup.name}).`;
  }

  if (itemCode) {
    const dupCode = allItems.find(
      (item) => item.id !== editingId && normalizeText(toWesternDigits(item.item_code || "")) === itemCode
    );
    if (dupCode) return `كود الصنف "${itemCode}" مستخدم بالفعل للصنف (${dupCode.name}).`;
  }

  if (barcode) {
    const dupBarcode = allItems.find(
      (item) => item.id !== editingId && normalizeBarcodeValue(item.barcode || "") === barcode
    );
    if (dupBarcode) return `الباركود "${barcode}" مستخدم بالفعل للصنف (${dupBarcode.name}).`;
  }

  return null;
}

export const itemsService = {
  async list() {
    return pbClient.listAll("items", {
      sort: "-updated",
      expand: "item_set,item_family,uom_group",
    });
  },

  async create(data) {
    return pbClient.create("items", {
      name: normalizeText(data.name),
      item_set: normalizeText(data.item_set),
      item_family: normalizeText(data.item_family) || "",
      uom_group: normalizeText(data.uom_group) || "",
      item_code: normalizeText(toWesternDigits(data.item_code || "")),
      barcode: normalizeBarcodeValue(data.barcode || ""),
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
      ...(Object.prototype.hasOwnProperty.call(data, "uom_group")
        ? { uom_group: normalizeText(data.uom_group) || "" }
        : {}),
      ...(Object.prototype.hasOwnProperty.call(data, "item_code")
        ? { item_code: normalizeText(toWesternDigits(data.item_code || "")) }
        : {}),
      ...(Object.prototype.hasOwnProperty.call(data, "barcode")
        ? { barcode: normalizeBarcodeValue(data.barcode || "") }
        : {}),
      net_weight: normalizeNetWeightForSave(data.net_weight),
      is_active: Boolean(data.is_active),
      notes: normalizeText(data.notes),
    });
  },

  async saveWithUnits({
    existingItemId = null,
    item = {},
    baseUnit = null,
    subUnits = undefined,
    expectedSubUnitIds,
    expectedBaseUnitId,
  } = {}) {
    const hasOwn = (obj, key) =>
      Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined);
    const isEdit = Boolean(existingItemId);

    const cleanItem = {};
    if (!isEdit || hasOwn(item, "name")) cleanItem.name = normalizeText(item.name);
    if (!isEdit || hasOwn(item, "item_set")) cleanItem.item_set = normalizeText(item.item_set);
    if (!isEdit || hasOwn(item, "item_family")) cleanItem.item_family = normalizeText(item.item_family) || "";
    if (!isEdit || hasOwn(item, "uom_group")) cleanItem.uom_group = normalizeText(item.uom_group) || "";
    if (!isEdit || hasOwn(item, "item_code")) cleanItem.item_code = normalizeText(toWesternDigits(item.item_code || ""));
    if (!isEdit || hasOwn(item, "barcode")) cleanItem.barcode = normalizeBarcodeValue(item.barcode || "");
    if (!isEdit || hasOwn(item, "net_weight")) cleanItem.net_weight = normalizeNetWeightForSave(item.net_weight);
    if (hasOwn(item, "notes")) cleanItem.notes = normalizeText(item.notes);
    if (hasOwn(item, "is_active")) cleanItem.is_active = Boolean(item.is_active);

    const cleanRelationFields = (src, { includeId = false, includeFactor = false, allowPartial = false } = {}) => {
      const out = {};
      if (includeId && hasOwn(src, "id") && src.id) out.id = normalizeText(src.id);
      if (includeId && hasOwn(src, "expectedUnit")) out.expectedUnit = normalizeText(src.expectedUnit);
      if (includeId && hasOwn(src, "expectedUpdated")) out.expectedUpdated = String(src.expectedUpdated || "");
      if (!allowPartial || hasOwn(src, "unit")) out.unit = normalizeText(src.unit);
      if (includeFactor && (!allowPartial || hasOwn(src, "conversion_factor"))) {
        out.conversion_factor = src.conversion_factor;
      }
      for (const pk of ["purchase_price", "retail_price", "wholesale_price", "special_price"]) {
        if (hasOwn(src, pk)) out[pk] = src[pk];
      }
      if (hasOwn(src, "barcode")) out.barcode = normalizeBarcodeValue(src.barcode || "");
      if (hasOwn(src, "notes")) out.notes = normalizeText(src.notes);
      return out;
    };

    const cleanBase = baseUnit
      ? cleanRelationFields(baseUnit, { allowPartial: isEdit })
      : null;

    let cleanSubs = undefined;
    if (subUnits !== undefined) {
      if (!Array.isArray(subUnits)) {
        throw new Error("قائمة الوحدات الفرعية (subUnits) يجب أن تكون مصفوفة صالحة.");
      }
      cleanSubs = subUnits.map((s) =>
        cleanRelationFields(s, {
          includeId: true,
          includeFactor: true,
          allowPartial: Boolean(isEdit && s && s.id),
        })
      );
    }

    const req = { existingItemId, item: cleanItem };
    if (cleanBase && Object.keys(cleanBase).length > 0) req.baseUnit = cleanBase;
    if (expectedSubUnitIds !== undefined) req.expectedSubUnitIds = expectedSubUnitIds;
    if (expectedBaseUnitId !== undefined) req.expectedBaseUnitId = expectedBaseUnitId;
    if (cleanSubs !== undefined) req.subUnits = cleanSubs;
    return pbClient.saveItemWithUnits(req);
  },

  async getUnitUsage(itemId) {
    return pbClient.getItemUnitUsage(itemId);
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
