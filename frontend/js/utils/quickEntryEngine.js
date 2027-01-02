import { formatDateDmy, normalizeText, parseDateToIso, toWesternDigits } from "./format.js";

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

export function getQuickEntryFieldOptions(field, row = null) {
  if (typeof field?.getOptions === "function") {
    const opts = field.getOptions(row);
    return Array.isArray(opts) ? opts : [];
  }
  return Array.isArray(field?.options) ? field.options : [];
}

export function isQuickEntryFieldReadOnly(field, row = null) {
  if (typeof field?.isReadOnly === "function") {
    return Boolean(field.isReadOnly(row));
  }
  return Boolean(field?.readOnly);
}

function resolveFieldDefault(field, previousRow = null) {
  if (typeof field?.defaultValue === "function") {
    return field.defaultValue(previousRow);
  }
  return field?.defaultValue;
}

function cloneQuickEntryValue(value) {
  // True deep clone for plain data (arrays/plain objects). Class instances
  // and functions are returned as-is rather than mangled into plain objects.
  if (Array.isArray(value)) {
    return value.map((entry) => cloneQuickEntryValue(entry));
  }
  if (value && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out = {};
      for (const key of Object.keys(value)) out[key] = cloneQuickEntryValue(value[key]);
      return out;
    }
  }
  return value;
}

function cloneOrEmptyForField(field, value) {
  if (value === undefined || value === null) {
    return field.type === "multi-enum" || field.type === "lines" ? [] : "";
  }
  return cloneQuickEntryValue(value);
}

export function buildQuickEntryDefaults(fields = [], previousRow = null, { carryOver = false } = {}) {
  const draft = {};
  for (const field of fields) {
    const defVal = resolveFieldDefault(field, previousRow);
    if (carryOver && previousRow && field.carryOver && !field.unique && !isQuickEntryFieldReadOnly(field, previousRow)) {
      draft[field.key] = cloneOrEmptyForField(field, previousRow[field.key]);
    } else if (defVal !== undefined) {
      draft[field.key] = cloneOrEmptyForField(field, defVal);
    } else if (field.type === "boolean") {
      draft[field.key] = true;
    } else if (field.type === "multi-enum" || field.type === "lines") {
      draft[field.key] = [];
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
    if (field.readOnly || field.isCalculated) continue;
    const raw = row[field.key];
    if (typeof field.isEmpty === "function") {
      if (!field.isEmpty(raw, row)) return false;
      continue;
    }
    if (Array.isArray(raw)) {
      if (field.type === "lines") {
        const hasFilledLine = raw.some(
          (v) => v && typeof v === "object" && Object.values(v).some(
            (x) => (typeof x === "number" ? x !== 0 : normalizeText(x) !== "")
          )
        );
        if (hasFilledLine) return false;
        continue;
      }
      if (raw.some((v) => normalizeText(v))) return false;
      continue;
    }
    const normRaw = normalizeText(raw);
    if (raw === undefined || raw === null || normRaw === "") continue;
    const defVal = resolveFieldDefault(field, null);
    if (defVal !== undefined && defVal !== null) {
      const normDef = field.type === "date" ? parseDateToIso(defVal) : normalizeText(defVal);
      const normCur = field.type === "date" ? parseDateToIso(raw) : normRaw;
      if (normCur === normDef) continue;
    }
    return false;
  }
  return true;
}

export function resolveQuickEntryEnumOption(field, rawValue, row = null) {
  const norm = normalizeText(rawValue);
  if (!norm) {
    return { matched: true, value: "" };
  }
  const options = getQuickEntryFieldOptions(field, row);
  if (options.length === 0 && !Array.isArray(field?.options) && typeof field?.getOptions !== "function") {
    return { matched: true, value: norm };
  }

  const lower = norm.toLowerCase();
  const matched =
    options.find((opt) => normalizeText(opt.value) === norm || normalizeText(opt.label) === norm) ||
    options.find(
      (opt) =>
        normalizeText(opt.value).toLowerCase() === lower ||
        normalizeText(opt.label).toLowerCase() === lower
    );

  if (matched) {
    return { matched: true, value: String(matched.value), label: matched.label };
  }

  return { matched: false, value: "", raw: norm };
}

export function coerceQuickEntryValue(field, rawValue, row = null) {
  if (typeof field.coerce === "function") {
    return field.coerce(rawValue, row);
  }
  if (field.type === "lines") {
    if (Array.isArray(rawValue)) return cloneQuickEntryValue(rawValue);
    if (typeof rawValue === "string" && rawValue.trim()) {
      try {
        const parsed = JSON.parse(rawValue);
        return Array.isArray(parsed) ? cloneQuickEntryValue(parsed) : [];
      } catch {
        return [];
      }
    }
    return [];
  }
  if (field.type === "boolean") {
    if (typeof rawValue === "boolean") return rawValue;
    const norm = normalizeText(rawValue).toLowerCase();
    if (!norm) return field.defaultValue !== undefined ? Boolean(field.defaultValue) : true;
    return ![
      "0", "false", "no", "لا", "معطل", "معطلة", "غير نشط", "فرعي", "فرعية", "غير أساسي", "غير أساسية",
      // Export label of accountsSets.is_stock_holding = false (with/without tanween)
      "لا يحمل مخزوناً", "لا يحمل مخزونا",
    ].includes(norm);
  }
  if (field.type === "multi-enum") {
    if (Array.isArray(rawValue)) {
      return rawValue.map((v) => String(v ?? "")).filter(Boolean);
    }
    const raw = normalizeText(rawValue);
    if (!raw) return [];
    const options = getQuickEntryFieldOptions(field, row);
    if (options.length === 0) return [raw];
    return raw
      .split(/[،,;|]/)
      .map((part) => normalizeText(part))
      .filter(Boolean)
      .map((part) => {
        const matched = options.find(
          (opt) =>
            normalizeText(opt.value) === part ||
            normalizeText(opt.label) === part
        );
        return matched ? String(matched.value) : "";
      })
      .filter(Boolean);
  }
  if (field.type === "enum" && (Array.isArray(field.options) || typeof field.getOptions === "function")) {
    const resolved = resolveQuickEntryEnumOption(field, rawValue, row);
    return resolved.matched ? resolved.value : "";
  }
  if (field.type === "date") {
    const iso = parseDateToIso(rawValue);
    return iso || normalizeText(rawValue);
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
export function applyQuickEntryPasteMatrix(rows, fields, matrix, startRow = 0, startCol = 0, { onFieldChange = null } = {}) {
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
      if (isQuickEntryFieldReadOnly(field, targetRow)) {
        // Capture pasted non-empty values for dependent enum fields (e.g. `unit` locked
        // only because `item` in the previous column didn't match yet) so the
        // Missing Entities Wizard can still discover and re-bind them in one pass.
        if (field.type === "enum" && !field.isCalculated) {
          const cleanRaw = normalizeText(rawCell);
          if (cleanRaw) {
            unmatched.push({
              rowIndex: startRow + r,
              rowNumber: startRow + r + 1,
              colIndex: colIdx,
              fieldKey: field.key,
              fieldLabel: field.label,
              rawValue: cleanRaw,
              skippedReadOnly: true,
            });
          }
        }
        continue;
      }

      if (field.type === "enum") {
        const resolved = resolveQuickEntryEnumOption(field, rawCell, targetRow);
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
      } else if (field.type === "date") {
        const iso = parseDateToIso(rawCell);
        targetRow[field.key] = iso || rawCell;
      } else if (field.type === "boolean") {
        targetRow[field.key] = coerceQuickEntryValue(field, rawCell, targetRow);
      } else if (field.type === "multi-enum") {
        targetRow[field.key] = coerceQuickEntryValue(field, rawCell, targetRow);
      } else if (field.type === "lines") {
        const rawText = String(rawCell ?? "").trim();
        if (!rawText) {
          targetRow[field.key] = [];
        } else if (typeof field.parsePastedText === "function") {
          let parsed = null;
          let failed = false;
          try {
            parsed = field.parsePastedText(rawText, targetRow);
          } catch (_) {
            failed = true;
          }
          if (!failed && Array.isArray(parsed)) {
            targetRow[field.key] = parsed;
          } else {
            unmatched.push({
              rowNumber: startRow + r + 1,
              fieldKey: field.key,
              fieldLabel: field.label,
              rawValue: rawText,
            });
          }
        } else if (rawText.startsWith("[")) {
          let parsed = null;
          let failed = false;
          try {
            parsed = JSON.parse(rawText);
          } catch (_) {
            failed = true;
          }
          if (!failed && Array.isArray(parsed)) {
            targetRow[field.key] = cloneQuickEntryValue(parsed);
          } else {
            unmatched.push({
              rowNumber: startRow + r + 1,
              fieldKey: field.key,
              fieldLabel: field.label,
              rawValue: rawText,
            });
          }
        } else {
          // Never store raw text into a lines cell or silently clear existing
          // data on an unparseable paste.
          unmatched.push({
            rowNumber: startRow + r + 1,
            fieldKey: field.key,
            fieldLabel: field.label,
            rawValue: rawText,
          });
        }
      } else {
        targetRow[field.key] = rawCell;
      }

      if (typeof onFieldChange === "function") {
        onFieldChange(targetRow, field.key, rows, startRow + r);
      }
    }
  }

  return { unmatched };
}

export function normalizeSelectionRange(anchor, focus) {
  if (!anchor || !focus) return null;
  return {
    r1: Math.min(anchor.row, focus.row),
    r2: Math.max(anchor.row, focus.row),
    c1: Math.min(anchor.col, focus.col),
    c2: Math.max(anchor.col, focus.col),
  };
}

export function isCellInRange(rowIdx, colIdx, range) {
  if (!range) return false;
  return rowIdx >= range.r1 && rowIdx <= range.r2 && colIdx >= range.c1 && colIdx <= range.c2;
}

export function clearQuickEntryRange(rows, fields, range, { onFieldChange = null } = {}) {
  if (!range || !Array.isArray(rows) || !Array.isArray(fields)) return 0;
  let cleared = 0;
  for (let r = range.r1; r <= range.r2; r++) {
    const row = rows[r];
    if (!row) continue;
    for (let c = range.c1; c <= range.c2; c++) {
      const field = fields[c];
      if (!field || isQuickEntryFieldReadOnly(field, row)) continue;
      if (field.type === "boolean") {
        row[field.key] = field.defaultValue !== undefined ? Boolean(field.defaultValue) : true;
      } else if (field.type === "multi-enum" || field.type === "lines") {
        row[field.key] = [];
      } else {
        row[field.key] = "";
      }
      if (typeof onFieldChange === "function") {
        onFieldChange(row, field.key, rows, r);
      }
      cleared++;
    }
  }
  return cleared;
}

export function fillDownQuickEntryRange(rows, fields, range, { onFieldChange = null } = {}) {
  if (!range || range.r2 <= range.r1 || !Array.isArray(rows) || !Array.isArray(fields)) return 0;
  const sourceRow = rows[range.r1];
  if (!sourceRow) return 0;
  let updated = 0;
  for (let r = range.r1 + 1; r <= range.r2; r++) {
    const targetRow = rows[r];
    if (!targetRow) continue;
    for (let c = range.c1; c <= range.c2; c++) {
      const field = fields[c];
      if (!field || isQuickEntryFieldReadOnly(field, targetRow)) continue;
      targetRow[field.key] = cloneOrEmptyForField(field, sourceRow[field.key]);
      if (typeof onFieldChange === "function") {
        onFieldChange(targetRow, field.key, rows, r);
      }
      updated++;
    }
  }
  return updated;
}

export function serializeQuickEntryRangeTsv(rows, fields, range) {
  if (!range || !Array.isArray(rows) || !Array.isArray(fields)) return "";
  const lines = [];
  for (let r = range.r1; r <= range.r2; r++) {
    const row = rows[r];
    if (!row) continue;
    const cells = [];
    for (let c = range.c1; c <= range.c2; c++) {
      const field = fields[c];
      if (!field) continue;
      const raw = row[field.key];
      const options = getQuickEntryFieldOptions(field, row);
      if (field.type === "enum" && options.length > 0) {
        const opt = options.find((o) => String(o.value) === String(raw ?? ""));
        cells.push(opt ? opt.label : String(raw ?? ""));
      } else if (field.type === "multi-enum") {
        const values = Array.isArray(raw) ? raw : [];
        cells.push(
          values
            .map((val) => {
              const opt = options.find((o) => String(o.value) === String(val));
              return opt ? opt.label : String(val);
            })
            .join("، ")
        );
      } else if (field.type === "date") {
        cells.push(formatDateDmy(raw) || String(raw ?? ""));
      } else if (field.type === "boolean") {
        cells.push(raw ? (field.trueLabel || "نعم") : (field.falseLabel || "لا"));
      } else if (field.type === "lines") {
        cells.push(JSON.stringify(Array.isArray(raw) ? raw : []));
      } else if (typeof field.formatSummary === "function") {
        cells.push(String(field.formatSummary(raw, row) ?? ""));
      } else {
        cells.push(String(raw ?? ""));
      }
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}

export function deleteQuickEntryRows(rows, fields, r1, r2) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const start = Math.max(0, r1);
  const count = Math.max(1, r2 - start + 1);
  rows.splice(start, count);
  if (rows.length === 0) {
    rows.push(buildQuickEntryDefaults(fields));
  }
  return rows;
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
      record[field.key] = coerceQuickEntryValue(field, rawRow[field.key], rawRow);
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
        if (field.required && (Array.isArray(val) ? val.length === 0 : (val === "" || val === null || val === undefined))) {
          error = `يرجى إدخال "${field.label}".`;
          break;
        }
        if (field.unique && (Array.isArray(val) ? val.length > 0 : (val !== "" && val !== null && val !== undefined))) {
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
