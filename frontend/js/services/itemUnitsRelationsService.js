import { pbClient } from "../api/pbClient.js";
import { normalizeText, toWesternDigits } from "../utils/format.js";
import { normalizeBarcodeValue } from "../utils/fuzzyArabic.js";

/**
 * خدمة إدارة علاقات الأصناف بالوحدات (Item-Unit Relations).
 */

export function parseNumericInput(value) {
  if (value === null || value === undefined || value === "") return NaN;
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const cleaned = toWesternDigits(String(value)).replace(/,/g, "").trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

export function parseOptionalPrice(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && !value.trim()) return null;
  const num = parseNumericInput(value);
  return num;
}

export function validateItemUnitRelationPayload(payload, allRelations = [], editingId = null) {
  const item = normalizeText(payload.item);
  const unit = normalizeText(payload.unit);
  const notes = normalizeText(payload.notes);
  const isBase = Boolean(payload.is_base);
  const conversionFactor = parseNumericInput(payload.conversion_factor);

  if (!item) return "يرجى اختيار الصنف.";
  if (!unit) return "يرجى اختيار الوحدة.";

  if (Number.isNaN(conversionFactor) || conversionFactor <= 0) {
    return "يرجى إدخال معامل تحويل صالح أكبر من 0.";
  }

  if (!editingId) {
    if (isBase) {
      return "لا يمكن إضافة وحدة أساسية يدوياً؛ تُنشأ تلقائياً مع الصنف، وما يُضاف يدوياً يكون وحدة فرعية فقط.";
    }
  } else {
    const existingRel = allRelations.find((rel) => rel.id === editingId);
    if (existingRel) {
      const origIsBase = Boolean(existingRel.is_base);
      if (origIsBase) {
        if (!isBase) {
          return "لا يمكن تغيير الوحدة الأساسية إلى فرعية.";
        }
        if (normalizeText(existingRel.item) !== item) {
          return "لا يمكن تغيير الصنف للوحدة الأساسية.";
        }
        if (conversionFactor !== 1) {
          return "معامل التحويل للوحدة الأساسية ثابت ويساوي 1.";
        }
      } else if (isBase) {
        return "لا يمكن تحويل الوحدة الفرعية إلى وحدة أساسية.";
      }
    }
  }

  const priceFields = [
    { key: "purchase_price", label: "سعر الشراء" },
    { key: "retail_price", label: "سعر البيع قطاعي" },
    { key: "wholesale_price", label: "سعر البيع جملة" },
    { key: "special_price", label: "سعر خاص" },
  ];

  for (const field of priceFields) {
    const parsed = parseOptionalPrice(payload[field.key]);
    if (parsed !== null && (Number.isNaN(parsed) || parsed < 0)) {
      return `${field.label} يجب أن يكون رقماً موجباً أو صفراً (أو يُترك فارغاً).`;
    }
  }

  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const barcode = normalizeBarcodeValue(payload.barcode || "");
  if (barcode.length > 80) return "باركود الوحدة يجب ألا يتجاوز 80 حرفاً.";
  if (barcode) {
    const dupBarcode = allRelations.find(
      (rel) => rel.id !== editingId && normalizeBarcodeValue(rel.barcode || "") === barcode
    );
    if (dupBarcode) {
      return `باركود الوحدة "${barcode}" مرتبط بالفعل بوحدة أخرى.`;
    }
  }

  const duplicatePair = allRelations.find(
    (rel) =>
      rel.id !== editingId &&
      normalizeText(rel.item) === item &&
      normalizeText(rel.unit) === unit
  );
  if (duplicatePair) {
    return "هذه الوحدة مرتبطة بالفعل بنفس الصنف.";
  }

  if (isBase) {
    const existingBase = allRelations.find(
      (rel) =>
        rel.id !== editingId &&
        normalizeText(rel.item) === item &&
        Boolean(rel.is_base)
    );
    if (existingBase) {
      return "يوجد وحدة أساسية مسجلة بالفعل لهذا الصنف.";
    }
  }

  return null;
}

function buildRelationBody(data, { isUpdate = false } = {}) {
  const purchasePrice = parseOptionalPrice(data.purchase_price);
  const retailPrice = parseOptionalPrice(data.retail_price);
  const wholesalePrice = parseOptionalPrice(data.wholesale_price);
  const specialPrice = parseOptionalPrice(data.special_price);

  const body = {
    item: normalizeText(data.item),
    unit: normalizeText(data.unit),
    is_base: isUpdate ? Boolean(data.is_base) : false,
    conversion_factor: parseNumericInput(data.conversion_factor),
    purchase_price: purchasePrice === null ? 0 : purchasePrice,
    retail_price: retailPrice === null ? 0 : retailPrice,
    wholesale_price: wholesalePrice === null ? 0 : wholesalePrice,
    special_price: specialPrice === null ? 0 : specialPrice,
    barcode: normalizeBarcodeValue(data.barcode || ""),
    notes: normalizeText(data.notes),
  };

  return body;
}

export const itemUnitsRelationsService = {
  async list() {
    return pbClient.listAll("itemUnitsRelations", {
      sort: "-updated",
      expand: "item,unit",
    });
  },

  async create(data) {
    return pbClient.create("itemUnitsRelations", buildRelationBody(data, { isUpdate: false }));
  },

  async update(id, data) {
    return pbClient.update("itemUnitsRelations", id, buildRelationBody(data, { isUpdate: true }));
  },

  async remove(id) {
    return pbClient.remove("itemUnitsRelations", id);
  },
};
