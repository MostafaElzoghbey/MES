import { pbClient } from "../api/pbClient.js";
import { normalizeSearchText, normalizeText, toWesternDigits } from "../utils/format.js";

/**
 * خدمة إدارة قوالب/مجموعات وحدات القياس (UoM Groups).
 */

export function parseSubUnits(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }
  return [];
}

function parsePositiveFactor(raw) {
  const cleaned = toWesternDigits(String(raw ?? "")).replace(/,/g, "").trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num * 1e6) / 1e6 : NaN;
}

export function cleanSubUnitsPayload(rawSubUnits = []) {
  const list = parseSubUnits(rawSubUnits);
  const out = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const unit = normalizeText(row.unit);
    const factorStr = String(row.conversion_factor ?? "").trim();
    const notes = normalizeText(row.notes);
    if (!unit && !factorStr && !notes) continue;
    out.push({
      unit,
      conversion_factor: parsePositiveFactor(row.conversion_factor),
      notes,
    });
  }
  return out;
}

export function validateUomGroupPayload(payload, allGroups = [], editingId = null) {
  const name = normalizeText(payload?.name);
  const baseUnit = normalizeText(payload?.base_unit);
  const notes = normalizeText(payload?.notes);

  if (!name) return "يرجى إدخال اسم قالب الوحدات.";
  if (name.length > 100) return "اسم قالب الوحدات يجب ألا يتجاوز 100 حرف.";
  if (!baseUnit) return "يرجى اختيار الوحدة الأساسية للقالب.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicate = (allGroups || []).find(
    (g) => g.id !== editingId && normalizeText(g.name) === name
  );
  if (duplicate) {
    return `يوجد قالب وحدات مسجل بالفعل بنفس الاسم (${name}).`;
  }

  const nameNormKey = normalizeSearchText(name);
  const normalizedDup = (allGroups || []).find(
    (g) => g.id !== editingId && normalizeSearchText(g.name) === nameNormKey
  );
  if (normalizedDup) {
    return `يوجد قالب وحدات مسجل بالفعل باسم مطابق بعد التطبيع (${normalizedDup.name}).`;
  }

  const subUnits = parseSubUnits(payload?.sub_units);
  const seenUnits = new Set([baseUnit]);
  for (let i = 0; i < subUnits.length; i++) {
    const row = subUnits[i];
    if (!row || typeof row !== "object") continue;
    const unit = normalizeText(row.unit);
    const rawFactor = row.conversion_factor;
    const hasFactor = rawFactor !== null && rawFactor !== undefined && String(rawFactor).trim() !== "";
    if (!unit && !hasFactor) continue;
    if (!unit) return `يرجى اختيار الوحدة في السطر الفرعي رقم ${i + 1}.`;
    if (unit === baseUnit) {
      return `الوحدة في السطر الفرعي رقم ${i + 1} هي نفس الوحدة الأساسية للقالب.`;
    }
    if (seenUnits.has(unit)) {
      return `الوحدة في السطر الفرعي رقم ${i + 1} مكررة أكثر من مرة داخل القالب.`;
    }
    const factor = parsePositiveFactor(rawFactor);
    if (!Number.isFinite(factor) || factor <= 0) {
      return `معامل التحويل في السطر الفرعي رقم ${i + 1} يجب أن يكون رقماً موجباً أكبر من الصفر.`;
    }
    if (normalizeText(row.notes).length > 200) {
      return `ملاحظات السطر الفرعي رقم ${i + 1} يجب ألا تتجاوز 200 حرف.`;
    }
    seenUnits.add(unit);
  }

  return null;
}

export const uomGroupsService = {
  async list() {
    return pbClient.listAll("uomGroups", {
      sort: "-updated",
      expand: "base_unit",
    });
  },

  async create(data) {
    return pbClient.create("uomGroups", {
      name: normalizeText(data.name),
      base_unit: normalizeText(data.base_unit),
      sub_units: cleanSubUnitsPayload(data.sub_units),
      notes: normalizeText(data.notes),
      is_active: data.is_active !== false,
    });
  },

  async update(id, data) {
    return pbClient.update("uomGroups", id, {
      name: normalizeText(data.name),
      base_unit: normalizeText(data.base_unit),
      sub_units: cleanSubUnitsPayload(data.sub_units),
      notes: normalizeText(data.notes),
      ...(Object.prototype.hasOwnProperty.call(data, "is_active")
        ? { is_active: Boolean(data.is_active) }
        : {}),
    });
  },

  async toggleActive(group) {
    return pbClient.update("uomGroups", group.id, {
      is_active: !group.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("uomGroups", id);
  },
};
