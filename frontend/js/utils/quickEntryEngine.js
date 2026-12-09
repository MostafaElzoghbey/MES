import { normalizeText, toWesternDigits } from "./format.js";

/**
 * محرك الإدخال السريع العام (Generic Rapid Data Entry Engine)
 * دوال نقية قابلة لإعادة الاستخدام في كافة الجداول والشاشات المستقبلية:
 * - اشتقاق حقول الإدخال السريع من أعمدة الجدول تلقائياً
 * - تحليل اللصق المتعدد من Excel / Google Sheets (TSV / CSV)
 * - تكرار القيم المشتركة (Carry-over) مع تفريغ الحقول الفريدة
 * - التحقق الجماعي (Batch Validation) واكتشاف التكرار داخل الدفعة نفسها
 * - الحفظ المتوازي السريع مع تتبع التقدم (Concurrent Batch Save)
 */

export function deriveQuickEntryFields(columns = [], explicitFields = null) {
  if (Array.isArray(explicitFields) && explicitFields.length > 0) {
    return explicitFields.map((f) => ({
      ...f,
      type: f.type || "text",
      carryOver: f.carryOver !== undefined ? Boolean(f.carryOver) : !f.unique,
    }));
  }

  return columns
    .filter((c) => !c.hideInQuickEntry && c.key && c.type !== "boolean")
    .map((c) => ({
      key: c.key,
      label: c.label,
      type: c.type || "text",
      required: Boolean(c.required),
      unique: Boolean(c.unique),
      maxLength: c.maxLength || (c.type === "text" ? 120 : undefined),
      options: c.filterOptions || c.options || null,
      defaultValue: c.defaultValue,
      placeholder: c.placeholder || c.label,
      carryOver: c.carryOver !== undefined ? Boolean(c.carryOver) : !c.unique,
    }));
}

export function buildQuickEntryDefaults(fields = [], previousRow = null, { carryOver = false } = {}) {
  const draft = {};
  for (const field of fields) {
    if (carryOver && previousRow && field.carryOver && !field.unique) {
      draft[field.key] = previousRow[field.key] ?? "";
    } else if (field.defaultValue !== undefined) {
      draft[field.key] = field.defaultValue;
    } else if (field.type === "boolean") {
      draft[field.key] = true;
    } else {
      draft[field.key] = "";
    }
  }
  return draft;
}

export function isQuickEntryRowEmpty(row, fields = []) {
  if (!row || typeof row !== "object") return true;
  for (const field of fields) {
    if (field.type === "boolean") continue;
    const raw = row[field.key];
    if (raw !== undefined && raw !== null && normalizeText(raw) !== "") {
      return false;
    }
  }
  return true;
}

export function resolveQuickEntryEnumOption(field, rawValue) {
  const norm = normalizeText(rawValue);
  if (!norm) {
    return { matched: true, value: "" };
  }
  if (!Array.isArray(field?.options)) {
    return { matched: true, value: norm };
  }

  const lower = norm.toLowerCase();
  const matched =
    field.options.find((opt) => normalizeText(opt.value) === norm || normalizeText(opt.label) === norm) ||
    field.options.find(
      (opt) =>
        normalizeText(opt.value).toLowerCase() === lower ||
        normalizeText(opt.label).toLowerCase() === lower
    );

  if (matched) {
    return { matched: true, value: String(matched.value), label: matched.label };
  }

  return { matched: false, value: "", raw: norm };
}

export function coerceQuickEntryValue(field, rawValue) {
  if (field.type === "boolean") {
    if (typeof rawValue === "boolean") return rawValue;
    const norm = normalizeText(rawValue).toLowerCase();
    if (!norm) return field.defaultValue !== undefined ? Boolean(field.defaultValue) : true;
    return !["0", "false", "no", "لا", "معطل", "معطلة", "غير نشط", "فرعي", "فرعية", "غير أساسي", "غير أساسية"].includes(norm);
  }
  if (field.type === "enum" && Array.isArray(field.options)) {
    const resolved = resolveQuickEntryEnumOption(field, rawValue);
    return resolved.matched ? resolved.value : "";
  }
  if (field.type === "number") {
    const western = toWesternDigits(rawValue).replace(/,/g, "").trim();
    if (!western) return "";
    const num = Number(western);
    return Number.isFinite(num) ? num : rawValue;
  }
  return normalizeText(rawValue);
}

/**
 * تطبيق مصفوفة خلايا منسوخة من الحافظة على صفوف الإدخال السريع
 * مع مطابقة حقول القوائم المنسدلة (enum) بالاسم أو المعرّف وإرجاع القيم غير المطابقة.
 */
export function applyQuickEntryPasteMatrix(rows, fields, matrix, startRow = 0, startCol = 0) {
  const neededRows = startRow + matrix.length;
  while (rows.length < neededRows) {
    rows.push(buildQuickEntryDefaults(fields));
  }

  const unmatched = [];
  for (let r = 0; r < matrix.length; r++) {
    const targetRow = rows[startRow + r];
    const cells = matrix[r];
    for (let c = 0; c < cells.length; c++) {
      const colIdx = startCol + c;
      if (colIdx >= fields.length) break;
      const field = fields[colIdx];
      const rawCell = cells[c];

      if (field.type === "enum") {
        const resolved = resolveQuickEntryEnumOption(field, rawCell);
        if (resolved.matched) {
          targetRow[field.key] = resolved.value;
        } else {
          targetRow[field.key] = "";
          unmatched.push({
            rowNumber: startRow + r + 1,
            fieldKey: field.key,
            fieldLabel: field.label,
            rawValue: resolved.raw,
          });
        }
      } else if (field.type === "boolean") {
        targetRow[field.key] = coerceQuickEntryValue(field, rawCell);
      } else {
        targetRow[field.key] = rawCell;
      }
    }
  }

  return { unmatched };
}

/**
 * تحليل نص منسوخ من Excel / Google Sheets (Tab-separated أو أسطر متعددة).
 */
export function parseClipboardGridText(text) {
  const raw = String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!raw.trim()) return [];

  const lines = raw.split("\n");
  // Trim trailing empty lines caused by Excel copy
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines.map((line) => line.split("\t").map((cell) => cell.trim()));
}

/**
 * التحقق من دفعة صفوف كاملة ضد قاعدة البيانات الحالية وضد الصفوف السابقة في نفس الدفعة.
 */
export function validateQuickEntryBatch(rows = [], { fields = [], existingRows = [], validateRecord = null } = {}) {
  const virtualList = Array.isArray(existingRows) ? [...existingRows] : [];
  const results = [];

  for (let i = 0; i < rows.length; i++) {
    const rawRow = rows[i];
    if (isQuickEntryRowEmpty(rawRow, fields)) {
      results.push({ index: i, empty: true, valid: true, error: null, record: null });
      continue;
    }

    const record = {};
    for (const field of fields) {
      record[field.key] = coerceQuickEntryValue(field, rawRow[field.key]);
    }
    // Preserve default is_active if not explicitly in fields
    if (!("is_active" in record)) {
      record.is_active = true;
    }

    let error = null;
    if (typeof validateRecord === "function") {
      error = validateRecord(record, virtualList, null);
    } else {
      for (const field of fields) {
        const val = record[field.key];
        if (field.required && (val === "" || val === null || val === undefined)) {
          error = `يرجى إدخال "${field.label}".`;
          break;
        }
        if (field.unique && val !== "" && val !== null && val !== undefined) {
          const normVal = normalizeText(val);
          const dup = virtualList.find((r) => normalizeText(r?.[field.key]) === normVal);
          if (dup) {
            error = `القيمة "${normVal}" في حقل "${field.label}" مكررة.`;
            break;
          }
        }
      }
    }

    if (error) {
      results.push({ index: i, empty: false, valid: false, error, record });
    } else {
      virtualList.push({ ...record, id: `__batch_${i}` });
      results.push({ index: i, empty: false, valid: true, error: null, record });
    }
  }

  return results;
}

/**
 * تنفيذ الحفظ المتوازي السريع لمئات أو آلاف السطور مع تتبع التقدم.
 */
export async function runConcurrentBatchSave(items = [], saveFn, { concurrency = 6, onProgress = null } = {}) {
  const total = items.length;
  if (total === 0) {
    return { created: 0, failed: 0, errors: [] };
  }

  let cursor = 0;
  let completed = 0;
  let created = 0;
  let failed = 0;
  const errors = [];

  async function worker() {
    while (cursor < total) {
      const idx = cursor++;
      const item = items[idx];
      try {
        await saveFn(item.record, item.index);
        created++;
      } catch (err) {
        failed++;
        errors.push({
          index: item.index,
          record: item.record,
          message: err?.message || "تعذر حفظ السجل.",
        });
      } finally {
        completed++;
        if (typeof onProgress === "function") {
          onProgress({ completed, total, created, failed });
        }
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, total));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return { created, failed, errors };
}
