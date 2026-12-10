import { pbClient } from "../api/pbClient.js";
import { normalizeText, toWesternDigits } from "../utils/format.js";

/**
 * خدمة إدارة حدود الطلب للمخازن (Reorder Levels).
 */

export const WAREHOUSE_TYPES = [
  { value: "طلب شراء", label: "طلب شراء" },
  { value: "سحب من مخزن آخر", label: "سحب من مخزن آخر" },
];

export const ALERT_STATUS_OPTIONS = [
  { value: "critical", label: "حرج / نفاد (أحمر)" },
  { value: "warning", label: "تحت حد الطلب (أصفر)" },
  { value: "ok", label: "مستوى آمن (أخضر)" },
  { value: "inactive", label: "معطل" },
];

export function parseThresholdNumber(value) {
  if (value === null || value === undefined || value === "") return NaN;
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const cleaned = toWesternDigits(String(value)).replace(/,/g, "").trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

export function parseOptionalThresholdNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && !value.trim()) return null;
  return parseThresholdNumber(value);
}

/**
 * حساب حالة التنبيه اللونية (أخضر / أصفر / أحمر) والكمية المقترحة للاستعواض
 * وفق معايير أنظمة إدارة المخزون العالمية.
 */
export function computeStockAlertStatus(record) {
  if (!record || record.is_active === false) {
    return {
      level: "inactive",
      label: "معطل",
      shortLabel: "معطل",
      tone: "neutral",
      deficit: 0,
      suggestedQty: 0,
      actionLabel: "—",
    };
  }

  const reorderPoint = Number(record.reorder_point);
  const safetyStock = Number(record.safety_stock);
  const currentStock = Number(record.current_stock);
  const maxStock = Number(record.max_stock);

  const safeReorder = Number.isFinite(reorderPoint) && reorderPoint > 0 ? reorderPoint : 0;
  const safeSafety = Number.isFinite(safetyStock) && safetyStock > 0 ? safetyStock : 0;
  const safeCurrent = Number.isFinite(currentStock) && currentStock >= 0 ? currentStock : 0;
  const safeMax = Number.isFinite(maxStock) && maxStock > 0 ? maxStock : 0;

  const criticalThreshold = safeSafety > 0 ? safeSafety : 0;

  let level = "ok";
  let label = "مستوى آمن";
  let shortLabel = "آمن";
  let tone = "success";

  if (safeReorder > 0 && safeCurrent <= criticalThreshold) {
    level = "critical";
    label = safeCurrent <= 0 ? "نفاد المخزون (حرج)" : "دون حد الأمان (حرج)";
    shortLabel = safeCurrent <= 0 ? "نفاد" : "حرج";
    tone = "danger";
  } else if (safeReorder > 0 && safeCurrent <= safeReorder) {
    level = "warning";
    label = "وصل لحد الطلب (تحذير)";
    shortLabel = "تحت الحد";
    tone = "warning";
  }

  const deficit = safeReorder > safeCurrent ? safeReorder - safeCurrent : 0;
  let suggestedQty = 0;
  if (level === "critical" || level === "warning") {
    const targetLevel = safeMax > safeCurrent ? safeMax : safeReorder;
    suggestedQty = Math.max(0, targetLevel - safeCurrent);
  }

  const actionLabel =
    level === "critical" || level === "warning"
      ? record.warehouse_type === "سحب من مخزن آخر"
        ? "تحويل مخزني"
        : "أمر شراء"
      : "—";

  return {
    level,
    label,
    shortLabel,
    tone,
    deficit,
    suggestedQty,
    actionLabel,
  };
}

export function validateReorderLevelPayload(payload, allRecords = [], editingId = null) {
  const warehouse = normalizeText(payload.warehouse);
  const warehouseType = normalizeText(payload.warehouse_type);
  const item = normalizeText(payload.item);
  const unit = normalizeText(payload.unit);
  const sourceWarehouse = normalizeText(payload.source_warehouse);
  const notes = normalizeText(payload.notes);

  const reorderPoint = parseThresholdNumber(payload.reorder_point);
  const safetyStock = parseOptionalThresholdNumber(payload.safety_stock);
  const currentStock = parseOptionalThresholdNumber(payload.current_stock);
  const maxStock = parseOptionalThresholdNumber(payload.max_stock);

  if (!warehouse) return "يرجى اختيار المخزن.";
  if (!warehouseType || !WAREHOUSE_TYPES.some((t) => t.value === warehouseType)) {
    return "يرجى اختيار نوع المخزن (طلب شراء أو سحب من مخزن آخر).";
  }
  if (!item) return "يرجى اختيار الصنف.";
  if (!unit) return "يرجى اختيار الوحدة.";

  if (Number.isNaN(reorderPoint) || reorderPoint < 0) {
    return "يرجى إدخال حد طلب صالح (أكبر من أو يساوي 0).";
  }

  if (safetyStock !== null && (Number.isNaN(safetyStock) || safetyStock < 0)) {
    return "حد الأمان الحرج يجب أن يكون رقماً موجباً أو صفراً.";
  }

  if (safetyStock !== null && reorderPoint > 0 && safetyStock > reorderPoint) {
    return "حد الأمان الحرج يجب ألا يتجاوز حد الطلب.";
  }

  if (currentStock !== null && (Number.isNaN(currentStock) || currentStock < 0)) {
    return "الرصيد الحالي يجب أن يكون رقماً موجباً أو صفراً.";
  }

  if (maxStock !== null && (Number.isNaN(maxStock) || maxStock < 0)) {
    return "الحد الأقصى للمخزون يجب أن يكون رقماً موجباً أو صفراً.";
  }

  if (maxStock !== null && maxStock > 0 && maxStock < reorderPoint) {
    return "الحد الأقصى للمخزون يجب أن يكون أكبر من أو يساوي حد الطلب.";
  }

  if (warehouseType === "سحب من مخزن آخر" && sourceWarehouse && sourceWarehouse === warehouse) {
    return "لا يمكن أن يكون المخزن الممول هو نفس المخزن المحدد.";
  }

  if (notes.length > 500) {
    return "الملاحظات يجب ألا تتجاوز 500 حرف.";
  }

  const duplicate = allRecords.find(
    (rec) =>
      rec.id !== editingId &&
      normalizeText(rec.warehouse) === warehouse &&
      normalizeText(rec.item) === item
  );
  if (duplicate) {
    return "تم تعيين حد طلب لهذا الصنف في نفس المخزن مسبقاً.";
  }

  return null;
}

function buildReorderBody(data, { isUpdate = false } = {}) {
  const warehouseType = normalizeText(data.warehouse_type);
  const reorderPoint = parseThresholdNumber(data.reorder_point);
  const safetyStock = parseOptionalThresholdNumber(data.safety_stock);
  const currentStock = parseOptionalThresholdNumber(data.current_stock);
  const maxStock = parseOptionalThresholdNumber(data.max_stock);

  return {
    warehouse: normalizeText(data.warehouse),
    warehouse_type: warehouseType,
    item: normalizeText(data.item),
    unit: normalizeText(data.unit),
    reorder_point: reorderPoint,
    safety_stock: safetyStock === null ? 0 : safetyStock,
    current_stock: currentStock === null ? 0 : currentStock,
    max_stock: maxStock === null ? 0 : maxStock,
    source_warehouse: warehouseType === "سحب من مخزن آخر" ? normalizeText(data.source_warehouse) : "",
    is_active: isUpdate ? Boolean(data.is_active) : data.is_active !== false,
    notes: normalizeText(data.notes),
  };
}

export const reorderLevelsService = {
  async list() {
    return pbClient.listAll("reorderLevels", {
      sort: "-updated",
      expand: "warehouse,item,unit,source_warehouse",
    });
  },

  async create(data) {
    return pbClient.create("reorderLevels", buildReorderBody(data, { isUpdate: false }));
  },

  async update(id, data) {
    return pbClient.update("reorderLevels", id, buildReorderBody(data, { isUpdate: true }));
  },

  async toggleActive(record) {
    return pbClient.update("reorderLevels", record.id, {
      is_active: !record.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("reorderLevels", id);
  },
};
