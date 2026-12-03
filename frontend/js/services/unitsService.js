import { pbClient } from "../api/pbClient.js";
import { normalizeText, toWesternDigits } from "../utils/format.js";

/**
 * خدمة إدارة وحدات القياس وقواعد التحويل بينها.
 */

export const UNIT_CATEGORIES = {
  weight: { key: "weight", label: "الوزن", hint: "كيلوجرام، جرام، طن..." },
  volume: { key: "volume", label: "الحجم والسوائل", hint: "لتر، ملليلتر، جالون..." },
  count: { key: "count", label: "العدد والتعبئة", hint: "قطعة، دستة، كرتونة..." },
  length: { key: "length", label: "الطول", hint: "متر، سنتيمتر، لفة..." },
  area: { key: "area", label: "المساحة", hint: "متر مربع، لوح..." },
  time: { key: "time", label: "الوقت والتشغيل", hint: "ساعة، دقيقة، وردية..." },
};

export function getCategoryLabel(category) {
  return UNIT_CATEGORIES[category]?.label || "غير محدد";
}

export function validateUnitPayload(payload, allUnits = [], editingId = null) {
  const name = normalizeText(payload.name);
  const symbol = normalizeText(payload.symbol);
  const category = payload.category;
  const isSubUnit = Boolean(payload.base_unit);
  const factor = Number(toWesternDigits(payload.conversion_factor));
  const allowDecimal = Boolean(payload.allow_decimal);
  const decimalPlaces = allowDecimal ? Number(toWesternDigits(payload.decimal_places ?? 2)) : 0;

  if (!name) return "يرجى إدخال اسم الوحدة.";
  if (name.length > 80) return "اسم الوحدة يجب ألا يتجاوز 80 حرفاً.";
  if (!symbol) return "يرجى إدخال رمز الوحدة المختصر.";
  if (symbol.length > 20) return "رمز الوحدة يجب ألا يتجاوز 20 حرفاً.";
  if (!UNIT_CATEGORIES[category]) return "يرجى اختيار فئة قياس صالحة.";

  if (!Number.isFinite(factor) || factor <= 0) {
    return "معامل التحويل يجب أن يكون رقماً موجباً أكبر من الصفر.";
  }

  if (!isSubUnit && Math.abs(factor - 1) > 1e-9) {
    return "الوحدة الأساسية يجب أن يكون معامل تحويلها مساوياً للرقم 1.";
  }

  if (isSubUnit) {
    if (editingId && payload.base_unit === editingId) {
      return "لا يمكن ربط الوحدة بنفسها كوحدة أساسية.";
    }
    const base = allUnits.find((u) => u.id === payload.base_unit);
    if (!base) return "الوحدة الأساسية المختارة غير موجودة.";
    if (base.category !== category) {
      return "يجب أن تنتمي الوحدة الأساسية لنفس فئة القياس.";
    }
    if (base.base_unit) {
      return "يجب اختيار وحدة أساسية مباشرة غير تابعة لوحدة أخرى.";
    }
  }

  if (allowDecimal && (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6)) {
    return "عدد الخانات العشرية يجب أن يكون رقماً صحيحاً بين 0 و 6.";
  }

  const duplicateName = allUnits.find((u) => u.id !== editingId && normalizeText(u.name) === name);
  if (duplicateName) return `يوجد وحدة مسجلة بالفعل بنفس الاسم (${name}).`;

  const duplicateSymbol = allUnits.find((u) => u.id !== editingId && normalizeText(u.symbol) === symbol);
  if (duplicateSymbol) return `يوجد وحدة مسجلة بالفعل بنفس الرمز (${symbol}).`;

  return null;
}

/**
 * تحويل كمية وسعر اختياري بين أي وحدتين من نفس الفئة.
 */
export function convertBetweenUnits({ quantity, fromUnit, toUnit, unitPrice = null }) {
  if (!fromUnit || !toUnit) {
    return { ok: false, error: "اختر وحدة المصدر والوحدة المستهدفة." };
  }
  if (fromUnit.category !== toUnit.category) {
    return { ok: false, error: "لا يمكن التحويل بين فئتي قياس مختلفتين." };
  }

  const qty = Number(toWesternDigits(quantity));
  if (!Number.isFinite(qty) || qty < 0) {
    return { ok: false, error: "أدخل كمية رقمية صالحة." };
  }

  const fromFactor = fromUnit.base_unit ? Number(fromUnit.conversion_factor) : 1;
  const toFactor = toUnit.base_unit ? Number(toUnit.conversion_factor) : 1;

  if (!Number.isFinite(fromFactor) || fromFactor <= 0 || !Number.isFinite(toFactor) || toFactor <= 0) {
    return { ok: false, error: "معامل التحويل لإحدى الوحدتين غير صالح." };
  }

  const ratio = fromFactor / toFactor;
  const convertedQty = qty * ratio;

  let convertedUnitPrice = null;
  if (unitPrice !== null && unitPrice !== "" && Number.isFinite(Number(toWesternDigits(unitPrice)))) {
    const price = Number(toWesternDigits(unitPrice));
    if (price >= 0) {
      convertedUnitPrice = price / ratio;
    }
  }

  return {
    ok: true,
    ratio,
    convertedQty,
    convertedUnitPrice,
  };
}

export const unitsService = {
  async list() {
    return pbClient.listAll("units", {
      sort: "category,base_unit,name",
      expand: "base_unit",
    });
  },

  async create(data) {
    return pbClient.create("units", {
      name: normalizeText(data.name),
      symbol: normalizeText(data.symbol),
      category: data.category,
      base_unit: data.base_unit || "",
      conversion_factor: data.base_unit ? Number(toWesternDigits(data.conversion_factor)) : 1,
      allow_decimal: Boolean(data.allow_decimal),
      decimal_places: data.allow_decimal ? Number(toWesternDigits(data.decimal_places ?? 2)) : 0,
      is_active: data.is_active !== false,
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("units", id, {
      name: normalizeText(data.name),
      symbol: normalizeText(data.symbol),
      category: data.category,
      base_unit: data.base_unit || "",
      conversion_factor: data.base_unit ? Number(toWesternDigits(data.conversion_factor)) : 1,
      allow_decimal: Boolean(data.allow_decimal),
      decimal_places: data.allow_decimal ? Number(toWesternDigits(data.decimal_places ?? 2)) : 0,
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
