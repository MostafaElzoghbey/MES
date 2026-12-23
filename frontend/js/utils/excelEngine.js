import { normalizeText, parseDateToIso, toWesternDigits } from "./format.js";

/**
 * محرك استيراد وتصدير ملفات الإكسل والجداول الديناميكي.
 * - يستخدم مكتبة ExcelJS القياسية لتوليد وقراءة ملفات XLSX المتوافقة كلياً مع OpenXML
 *   (xl/sharedStrings.xml، وسم <dimension>، docProps/core.xml، docProps/app.xml،
 *   _rels/.rels، xl/_rels/workbook.xml.rels، وتجميد صف العناوين، واتجاه RTL).
 * - يدعم استيراد كافة الصيغ الأخرى تلقائياً: CSV / TSV / ODS / HTML-XLS / XML-XLS
 *   مع اكتشاف الفاصل والترميز تلقائياً (UTF-8 و Windows-1256 للعربية).
 */

async function getExcelJS() {
  if (typeof globalThis !== "undefined" && globalThis.ExcelJS) {
    return globalThis.ExcelJS;
  }
  const mod = await import("exceljs");
  return mod.default || mod;
}

/* -------------------------------------------------------------------------- */
/* Lightweight ZIP & XML Helpers (for ODS / HTML-XLS / XML-XLS / CSV Import)  */
/* -------------------------------------------------------------------------- */

function readUint16LE(view, offset) {
  return view.getUint16(offset, true);
}

function readUint32LE(view, offset) {
  return view.getUint32(offset, true);
}

async function inflateRawBytes(compressedBytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("المتصفح الحالي لا يدعم فك ضغط ملفات الجداول المضغوطة.");
  }
  const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

async function unzipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("ملف الأرشيف المضغوط غير صالح أو تالف.");
  }

  const totalEntries = readUint16LE(view, eocdOffset + 10);
  const cdOffset = readUint32LE(view, eocdOffset + 16);
  const decoder = new TextDecoder("utf-8");
  const entries = new Map();

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries && ptr + 46 <= bytes.length; idx++) {
    const sig = readUint32LE(view, ptr);
    if (sig !== 0x02014b50) break;

    const method = readUint16LE(view, ptr + 10);
    const compSize = readUint32LE(view, ptr + 20);
    const nameLen = readUint16LE(view, ptr + 28);
    const extraLen = readUint16LE(view, ptr + 30);
    const commentLen = readUint16LE(view, ptr + 32);
    const localHeaderOffset = readUint32LE(view, ptr + 42);

    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/") || localHeaderOffset + 30 > bytes.length) continue;

    const lfhNameLen = readUint16LE(view, localHeaderOffset + 26);
    const lfhExtraLen = readUint16LE(view, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compSize);

    let raw;
    if (method === 0) {
      raw = compressed;
    } else if (method === 8) {
      raw = await inflateRawBytes(compressed);
    } else {
      throw new Error(`طريقة ضغط غير مدعومة (${method}).`);
    }

    entries.set(name.replace(/^\/+/, ""), raw);
  }

  return entries;
}

function decodeXmlEntities(str) {
  return String(str ?? "").replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g,
    (_, entity) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      if (entity === "nbsp") return " ";
      if (entity.startsWith("#x")) return String.fromCodePoint(parseInt(entity.slice(2), 16));
      if (entity.startsWith("#")) return String.fromCodePoint(parseInt(entity.slice(1), 10));
      return _;
    }
  );
}

function getAttr(attrStr, attrName) {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const match = re.exec(attrStr);
  return match ? decodeXmlEntities(match[1] ?? match[2] ?? "") : null;
}

function indexToColLetters(index) {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function extractTagTexts(xmlFragment, tagName = "t") {
  const re = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tagName}>`,
    "g"
  );
  let out = "";
  let m;
  while ((m = re.exec(xmlFragment)) !== null) {
    out += decodeXmlEntities(m[1]);
  }
  return out;
}

function trimTrailingEmptyRows(rows) {
  const cleaned = rows.map((r) => {
    const copy = [...r];
    while (
      copy.length > 0 &&
      (copy[copy.length - 1] === "" || copy[copy.length - 1] === null || copy[copy.length - 1] === undefined)
    ) {
      copy.pop();
    }
    return copy;
  });
  while (cleaned.length > 0 && cleaned[cleaned.length - 1].length === 0) {
    cleaned.pop();
  }
  return cleaned;
}

/* -------------------------------------------------------------------------- */
/* ExcelJS XLSX Reader                                                        */
/* -------------------------------------------------------------------------- */

function unwrapExcelJsCellValue(raw) {
  if (raw === null || raw === undefined) return "";
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return "";
    return raw.toISOString().slice(0, 10);
  }
  if (typeof raw === "object") {
    if (Array.isArray(raw.richText)) {
      return raw.richText.map((part) => part?.text ?? "").join("");
    }
    if ("result" in raw) {
      return unwrapExcelJsCellValue(raw.result);
    }
    if ("text" in raw) {
      return String(raw.text ?? "");
    }
    if ("error" in raw) {
      return "";
    }
    return String(raw);
  }
  return raw;
}

async function parseXlsxWithExcelJS(arrayBuffer) {
  const ExcelJS = await getExcelJS();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(arrayBuffer);

  const sheets = [];
  for (const worksheet of workbook.worksheets) {
    const rows = [];
    worksheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
      const rowArr = [];
      const values = row.values; // 1-indexed array in ExcelJS
      if (Array.isArray(values)) {
        for (let c = 1; c < values.length; c++) {
          rowArr.push(unwrapExcelJsCellValue(values[c]));
        }
      }
      while (rows.length < rowNumber - 1) {
        rows.push([]);
      }
      rows[rowNumber - 1] = rowArr;
    });
    sheets.push({
      name: worksheet.name || `ورقة ${sheets.length + 1}`,
      rows: trimTrailingEmptyRows(rows),
    });
  }

  if (sheets.length === 0) {
    throw new Error("لا يحتوي ملف الإكسل على أي أوراق عمل قابلة للقراءة.");
  }

  return { format: "xlsx", sheets };
}

function parseOdsContentXml(xml) {
  if (!xml) throw new Error("ملف ODS غير صالح.");
  const sheets = [];
  const tableRe = /<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g;
  let tMatch;
  let idx = 1;

  while ((tMatch = tableRe.exec(xml)) !== null) {
    const name = getAttr(tMatch[1], "table:name") || `ورقة ${idx++}`;
    const rows = [];
    const rowRe = /<table:table-row\b([^>]*)>([\s\S]*?)<\/table:table-row>/g;
    let rMatch;

    while ((rMatch = rowRe.exec(tMatch[2])) !== null) {
      const repeatRow = Math.min(50, Number(getAttr(rMatch[1], "table:number-rows-repeated")) || 1);
      const rowArr = [];
      const cellRe = /<table:table-cell\b([^>]*)(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g;
      let cMatch;

      while ((cMatch = cellRe.exec(rMatch[2])) !== null) {
        const repeatCol = Math.min(50, Number(getAttr(cMatch[1], "table:number-columns-repeated")) || 1);
        const valueAttr = getAttr(cMatch[1], "office:value");
        const valType = getAttr(cMatch[1], "office:value-type");
        let cellVal = extractTagTexts(cMatch[2] || "", "p");
        if (!cellVal && valueAttr !== null) {
          cellVal = valType === "float" ? Number(valueAttr) : valueAttr;
        }
        for (let c = 0; c < repeatCol; c++) {
          rowArr.push(cellVal);
        }
      }

      const trimmed = trimTrailingEmptyRows([rowArr])[0] || [];
      if (trimmed.length === 0 && repeatRow > 5) continue;
      for (let r = 0; r < repeatRow; r++) {
        rows.push([...trimmed]);
      }
    }

    sheets.push({ name, rows: trimTrailingEmptyRows(rows) });
  }

  if (sheets.length === 0) {
    throw new Error("تعذر استخراج بيانات من ملف ODS.");
  }
  return { format: "ods", sheets };
}

/* -------------------------------------------------------------------------- */
/* Text Encoding, SpreadsheetML XML, HTML-XLS, and CSV/TSV Parsers            */
/* -------------------------------------------------------------------------- */

export function decodeSpreadsheetText(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (_) {
    try {
      return new TextDecoder("windows-1256").decode(bytes);
    } catch (__) {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}

function parseSpreadsheetML(xml) {
  const sheets = [];
  const wsRe = /<(?:ss:)?Worksheet\b([^>]*)>([\s\S]*?)<\/(?:ss:)?Worksheet>/gi;
  let wsMatch;
  let idx = 1;

  while ((wsMatch = wsRe.exec(xml)) !== null) {
    const name = getAttr(wsMatch[1], "ss:Name") || getAttr(wsMatch[1], "Name") || `ورقة ${idx++}`;
    const rows = [];
    const rowRe = /<(?:ss:)?Row\b[^>]*>([\s\S]*?)<\/(?:ss:)?Row>/gi;
    let rMatch;

    while ((rMatch = rowRe.exec(wsMatch[2])) !== null) {
      const rowArr = [];
      const cellRe = /<(?:ss:)?Cell\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:ss:)?Cell>)/gi;
      let cMatch;
      while ((cMatch = cellRe.exec(rMatch[1])) !== null) {
        const idxAttr = Number(getAttr(cMatch[1], "ss:Index") || getAttr(cMatch[1], "Index"));
        if (Number.isFinite(idxAttr) && idxAttr > 0) {
          while (rowArr.length < idxAttr - 1) rowArr.push("");
        }
        const dataMatch = /<(?:ss:)?Data\b[^>]*>([\s\S]*?)<\/(?:ss:)?Data>/i.exec(cMatch[2] || "");
        const val = dataMatch ? decodeXmlEntities(dataMatch[1].replace(/<[^>]+>/g, "")) : "";
        rowArr.push(val);
      }
      rows.push(rowArr);
    }

    sheets.push({ name, rows: trimTrailingEmptyRows(rows) });
  }

  return { format: "xls-xml", sheets };
}

function parseHtmlTableSpreadsheet(html) {
  const sheets = [];
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tMatch;
  let idx = 1;

  while ((tMatch = tableRe.exec(html)) !== null) {
    const rows = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trMatch;

    while ((trMatch = trRe.exec(tMatch[1])) !== null) {
      const rowArr = [];
      const cellRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
      let cMatch;
      while ((cMatch = cellRe.exec(trMatch[1])) !== null) {
        const colspan = Math.min(20, Number(getAttr(cMatch[2], "colspan")) || 1);
        const text = decodeXmlEntities(
          cMatch[3]
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]+>/g, "")
        ).trim();
        rowArr.push(text);
        for (let k = 1; k < colspan; k++) rowArr.push("");
      }
      rows.push(rowArr);
    }

    const cleaned = trimTrailingEmptyRows(rows);
    if (cleaned.length > 0) {
      sheets.push({ name: `جدول ${idx++}`, rows: cleaned });
    }
  }

  if (sheets.length === 0) {
    throw new Error("لم يتم العثور على جدول بيانات داخل الملف.");
  }
  return { format: "xls-html", sheets };
}

export function detectDelimiter(text) {
  const candidates = [",", ";", "\t", "|"];
  const sampleLines = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 10);

  if (sampleLines.length === 0) return ",";

  let bestDelim = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => {
      let count = 0;
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (ch === delim && !inQuotes) count++;
      }
      return count;
    });

    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;
    const minC = Math.min(...nonZero);
    const maxC = Math.max(...nonZero);
    const consistencyBonus = minC === maxC ? 10 : 0;
    const score = nonZero.length * 5 + minC + consistencyBonus;
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

export function parseDelimitedText(text, delimiter = null) {
  const sep = delimiter || detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return trimTrailingEmptyRows(rows);
}

/**
 * الدالة الموحدة لتحليل أي ملف جدول بيانات أو إكسل مهما كان شكله أو صيغته.
 */
export async function parseSpreadsheetBuffer(arrayBuffer, filename = "") {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length === 0) {
    throw new Error("الملف المحدد فارغ.");
  }

  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new Error(
      "ملف XLS الثنائي القديم (Excel 97-2003) غير مدعوم مباشرة؛ يرجى حفظه من Excel بصيغة XLSX أو CSV ثم إعادة المحاولة."
    );
  }

  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const ext = String(filename || "").split(".").pop()?.toLowerCase();
    if (ext === "ods") {
      const entries = await unzipEntries(arrayBuffer);
      const xml = entries.has("content.xml") ? new TextDecoder("utf-8").decode(entries.get("content.xml")) : null;
      return parseOdsContentXml(xml);
    }
    try {
      return await parseXlsxWithExcelJS(arrayBuffer);
    } catch (xlsxErr) {
      const entries = await unzipEntries(arrayBuffer).catch(() => null);
      if (entries && entries.has("content.xml") && !entries.has("xl/workbook.xml")) {
        return parseOdsContentXml(new TextDecoder("utf-8").decode(entries.get("content.xml")));
      }
      throw xlsxErr;
    }
  }

  const text = decodeSpreadsheetText(arrayBuffer);
  const trimmed = text.trimStart();

  if (/<\?mso-application/i.test(trimmed) || /<(?:ss:)?Workbook\b/i.test(trimmed)) {
    return parseSpreadsheetML(text);
  }

  if (/<table\b/i.test(trimmed) || /<html\b/i.test(trimmed)) {
    return parseHtmlTableSpreadsheet(text);
  }

  const ext = String(filename || "").split(".").pop()?.toLowerCase();
  const delim = ext === "tsv" ? "\t" : detectDelimiter(text);
  const rows = parseDelimitedText(text, delim);
  if (rows.length === 0) {
    throw new Error("لم يتم العثور على صفوف بيانات في الملف.");
  }

  return {
    format: ext === "tsv" ? "tsv" : "csv",
    sheets: [{ name: "البيانات", rows }],
  };
}

/* -------------------------------------------------------------------------- */
/* Dynamic Header Detection, Auto-Mapping & Value Normalization               */
/* -------------------------------------------------------------------------- */

function normalizeHeaderToken(value) {
  return toWesternDigits(String(value ?? ""))
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[*:#()[\]{}\-_\\/]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function getColumnMatchTokens(col) {
  const tokens = [col.key, col.label, ...(Array.isArray(col.aliases) ? col.aliases : [])];
  return tokens.map(normalizeHeaderToken).filter(Boolean);
}

/**
 * يكتشف تلقائياً صف العناوين الأنسب ويربط الأعمدة ديناميكياً بمخطط الجدول.
 */
export function analyzeSheetForImport(rawRows = [], schemaColumns = []) {
  const nonEmptyIndexed = [];
  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (Array.isArray(row) && row.some((cell) => normalizeText(cell) !== "")) {
      nonEmptyIndexed.push({ index: i, row });
    }
  }

  if (nonEmptyIndexed.length === 0) {
    return {
      headerRowIndex: -1,
      headers: [],
      dataRows: [],
      mapping: {},
    };
  }

  const scanLimit = Math.min(8, nonEmptyIndexed.length);
  let bestCandidate = nonEmptyIndexed[0];
  let bestScore = -1;

  for (let c = 0; c < scanLimit; c++) {
    const candidate = nonEmptyIndexed[c];
    const matchedCols = new Set();
    let score = 0;

    for (const cell of candidate.row) {
      const token = normalizeHeaderToken(cell);
      if (!token) continue;
      for (const col of schemaColumns) {
        if (matchedCols.has(col.key)) continue;
        const colTokens = getColumnMatchTokens(col);
        if (colTokens.includes(token)) {
          matchedCols.add(col.key);
          score += 10;
          break;
        }
        if (colTokens.some((ct) => ct.length >= 3 && (token.includes(ct) || ct.includes(token)))) {
          matchedCols.add(col.key);
          score += 5;
          break;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestCandidate = candidate;
    }
  }

  const headerRowIdx = bestCandidate.index;
  const maxWidth = Math.max(
    bestCandidate.row.length,
    ...rawRows.slice(headerRowIdx + 1).map((r) => (Array.isArray(r) ? r.length : 0))
  );

  const headers = [];
  for (let c = 0; c < maxWidth; c++) {
    const rawH = normalizeText(bestCandidate.row[c]);
    headers.push(rawH || `عمود ${indexToColLetters(c)}`);
  }

  const mapping = {};
  const usedIndices = new Set();

  for (const col of schemaColumns) {
    const colTokens = getColumnMatchTokens(col);
    for (let c = 0; c < headers.length; c++) {
      if (usedIndices.has(c)) continue;
      if (colTokens.includes(normalizeHeaderToken(headers[c]))) {
        mapping[col.key] = c;
        usedIndices.add(c);
        break;
      }
    }
  }

  for (const col of schemaColumns) {
    if (mapping[col.key] !== undefined) continue;
    const colTokens = getColumnMatchTokens(col);
    for (let c = 0; c < headers.length; c++) {
      if (usedIndices.has(c)) continue;
      const hToken = normalizeHeaderToken(headers[c]);
      if (!hToken) continue;
      if (colTokens.some((ct) => ct.length >= 3 && (hToken.includes(ct) || ct.includes(hToken)))) {
        mapping[col.key] = c;
        usedIndices.add(c);
        break;
      }
    }
  }

  const dataRows = [];
  const dataRowNumbers = [];
  for (let i = headerRowIdx + 1; i < rawRows.length; i++) {
    const r = rawRows[i];
    if (Array.isArray(r) && r.some((cell) => normalizeText(cell) !== "")) {
      dataRows.push(r);
      dataRowNumbers.push(i + 1);
    }
  }

  return {
    headerRowIndex: headerRowIdx,
    headers,
    dataRows,
    dataRowNumbers,
    mapping,
  };
}

const TRUTHY_TOKENS = new Set([
  "1", "true", "yes", "y", "on", "active", "enabled", "ok", "✓", "✔",
  "نعم", "صح", "نشط", "نشطه", "نشطة", "مفعل", "مفعله", "مفعلة", "متاح", "متاحه", "فعال", "فعاله",
]);

const FALSY_TOKENS = new Set([
  "0", "false", "no", "n", "off", "inactive", "disabled", "✗", "✘",
  "لا", "خطا", "خطأ", "غير نشط", "غير نشطه", "غير نشطة", "معطل", "معطله", "معطلة", "موقوف", "غير مفعل",
  // Export label of accountsSets.is_stock_holding = false (normalized form)
  "لا يحمل مخزونا",
]);

export function coerceImportedValue(raw, col) {
  const type = col?.type || "text";
  if (raw === undefined || raw === null || normalizeText(raw) === "") {
    if (col?.defaultValue !== undefined) return col.defaultValue;
    return type === "boolean" ? true : "";
  }

  if (type === "boolean") {
    if (typeof raw === "boolean") return raw;
    const token = normalizeHeaderToken(raw);
    if (TRUTHY_TOKENS.has(token)) return true;
    if (FALSY_TOKENS.has(token)) return false;
    return true;
  }

  if (type === "number") {
    if (typeof raw === "number") return raw;
    const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : NaN;
  }

  if (type === "date") {
    if (raw instanceof Date) {
      return parseDateToIso(raw);
    }
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 20000 && raw < 100000) {
      // Excel serial date (days since 1899-12-30)
      const utcMs = Math.round((raw - 25569) * 86400 * 1000);
      return parseDateToIso(new Date(utcMs));
    }
    return parseDateToIso(raw) || normalizeText(raw);
  }

  if (type === "enum" && Array.isArray(col.filterOptions)) {
    const token = normalizeHeaderToken(raw);
    const matched = col.filterOptions.find(
      (opt) => normalizeHeaderToken(opt.value) === token || normalizeHeaderToken(opt.label) === token
    );
    return matched ? matched.value : normalizeText(raw);
  }

  if (col?.preserveNewlines) {
    return String(raw ?? "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .trim();
  }

  return normalizeText(raw);
}

/**
 * يحوّل صفوف البيانات الخام إلى كائنات مطابقة لمخطط الجدول حسب ربط الأعمدة.
 */
export function mapRowsWithSchema(dataRows = [], schemaColumns = [], mapping = {}, dataRowNumbers = null) {
  return dataRows.map((row, idx) => {
    const record = {};
    for (const col of schemaColumns) {
      const colIdx = mapping[col.key];
      const rawVal = colIdx !== undefined && colIdx !== null && colIdx >= 0 ? row[colIdx] : undefined;
      record[col.key] = coerceImportedValue(rawVal, col);
    }
    const excelRowNumber = Array.isArray(dataRowNumbers) && Number.isFinite(dataRowNumbers[idx])
      ? dataRowNumbers[idx]
      : idx + 1;
    return {
      rowNumber: idx + 1,
      excelRowNumber,
      record,
    };
  });
}

/**
 * يستخرج رسالة خطأ واضحة من أخطاء الحفظ أو الخادم أثناء الاستيراد.
 */
export function extractImportErrorMessage(err) {
  if (!err) return "حدث خطأ غير معروف أثناء الحفظ.";
  if (typeof err === "string") return err.trim() || "حدث خطأ غير معروف أثناء الحفظ.";
  if (typeof err.message === "string" && err.message.trim()) return err.message.trim();
  return "حدث خطأ غير متوقع أثناء الحفظ.";
}

/**
 * يجهز بيانات وأعمدة ملف Excel للسطور التي فشلت أو احتوت على أخطاء لتسهيل مراجعتها وإعادة استيرادها.
 */
export function buildFailedImportRowsDataset(reportRows = [], schemaColumns = []) {
  const failedItems = reportRows.filter((r) => r.status === "failed" || r.status === "error");
  const columns = [
    { key: "__excel_row", label: "رقم الصف في الملف الأصلي", type: "number" },
    { key: "__error_stage", label: "مرحلة الفشل", type: "text" },
    { key: "__error_reason", label: "سبب الفشل / الخطأ", type: "text" },
    ...schemaColumns,
  ];
  const rows = failedItems.map((item) => ({
    __excel_row: item.excelRowNumber ?? item.rowNumber,
    __error_stage: item.status === "failed" ? "فشل الحفظ" : "خطأ فحص مسبق",
    __error_reason: item.reason || "خطأ غير محدد",
    ...(item.record || {}),
  }));
  return { columns, rows };
}

/* -------------------------------------------------------------------------- */
/* Standard OpenXML XLSX Exporter (via ExcelJS) & CSV Exporter                */
/* -------------------------------------------------------------------------- */

function resolveRawExportValue(row, col) {
  if (typeof col.exportValue === "function") {
    return col.exportValue(row);
  }
  return typeof col.accessor === "function" ? col.accessor(row) : row?.[col.key];
}

function formatCsvCellValue(row, col) {
  const raw = resolveRawExportValue(row, col);
  if (raw === null || raw === undefined) return "";
  if (col.type === "boolean") {
    if (Array.isArray(col.exportLabels)) {
      return raw ? col.exportLabels[0] : col.exportLabels[1];
    }
    return raw ? "نشطة" : "معطلة";
  }
  return raw;
}

function formatXlsxCellSpec(row, col) {
  const raw = resolveRawExportValue(row, col);
  if (raw === null || raw === undefined || raw === "") {
    return { value: null, isText: false, isDate: false };
  }

  const colType = col.type || "text";

  if (colType === "boolean") {
    const label = Array.isArray(col.exportLabels)
      ? (raw ? col.exportLabels[0] : col.exportLabels[1])
      : (raw ? "نشطة" : "معطلة");
    return { value: String(label), isText: true, isDate: false };
  }

  if (colType === "number") {
    if (typeof raw === "number") {
      return Number.isFinite(raw) ? { value: raw, isText: false, isDate: false } : { value: null, isText: false, isDate: false };
    }
    const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
    const num = Number(cleaned);
    return Number.isFinite(num) ? { value: num, isText: false, isDate: false } : { value: String(raw), isText: true, isDate: false };
  }

  if (colType === "date") {
    if (raw instanceof Date) {
      return Number.isNaN(raw.getTime()) ? { value: null, isText: false, isDate: false } : { value: raw, isText: false, isDate: true };
    }
    const str = String(raw).trim();
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
    if (isoMatch) {
      const dt = new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])));
      return { value: dt, isText: false, isDate: true };
    }
    return { value: str, isText: true, isDate: false };
  }

  // Text & Code columns: ALWAYS keep exact string (prevents stripping leading zeros like "0012")
  return { value: String(raw), isText: true, isDate: false };
}

export function buildCsvText({ columns = [], rows = [] }) {
  const headers = columns.map((c) => c.label);
  const escapeCsv = (val) => {
    const str = String(val ?? "");
    if (/[",\r\n;]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [headers.map(escapeCsv).join(",")];
  for (const row of rows) {
    lines.push(columns.map((col) => escapeCsv(formatCsvCellValue(row, col))).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}`;
}

export async function buildXlsxBytes({
  sheetName = "البيانات",
  columns = [],
  rows = [],
  rtl = true,
} = {}) {
  const ExcelJS = await getExcelJS();
  const safeSheetName = String(sheetName || "Sheet1")
    .replace(/[\\/?*[\]:]/g, " ")
    .trim()
    .slice(0, 31) || "Sheet1";

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "نظام إدارة التصنيع الذكي (MES)";
  workbook.lastModifiedBy = "MES";
  workbook.created = new Date();
  workbook.modified = new Date();
  workbook.company = "MES";
  workbook.title = safeSheetName;

  const worksheet = workbook.addWorksheet(safeSheetName, {
    views: [
      {
        state: "frozen",
        ySplit: 1,
        topLeftCell: "A2",
        activeCell: "A1",
        rightToLeft: Boolean(rtl),
        showGridLines: true,
      },
    ],
    properties: {
      defaultRowHeight: 22,
    },
  });

  // Compute column widths cleanly from header + data values
  const colConfigs = columns.map((col) => {
    let maxLen = String(col.label || "").length + 5;
    for (const row of rows.slice(0, 500)) {
      const display = formatCsvCellValue(row, col);
      const len = String(display ?? "").length + 3;
      if (len > maxLen) maxLen = len;
    }
    return {
      header: String(col.label ?? col.key ?? ""),
      key: col.key,
      width: Math.max(14, Math.min(54, maxLen)),
    };
  });

  worksheet.columns = colConfigs;

  // Style frozen header row (Row 1)
  const headerRow = worksheet.getRow(1);
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
    cell.alignment = { vertical: "middle", horizontal: rtl ? "right" : "left" };
    cell.border = {
      top: { style: "thin", color: { argb: "FFCBD5E1" } },
      left: { style: "thin", color: { argb: "FFCBD5E1" } },
      bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
      right: { style: "thin", color: { argb: "FFCBD5E1" } },
    };
  });

  // Add data rows with strict type preservation
  for (const rowData of rows) {
    const rowValues = columns.map((col) => formatXlsxCellSpec(rowData, col));
    const addedRow = worksheet.addRow(rowValues.map((spec) => spec.value));
    addedRow.height = 21;

    rowValues.forEach((spec, idx) => {
      const cell = addedRow.getCell(idx + 1);
      cell.font = { name: "Calibri", size: 11 };
      cell.alignment = {
        vertical: "middle",
        horizontal: spec.isText ? (rtl ? "right" : "left") : "center",
      };
      cell.border = {
        top: { style: "thin", color: { argb: "FFE2E8F0" } },
        left: { style: "thin", color: { argb: "FFE2E8F0" } },
        bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
        right: { style: "thin", color: { argb: "FFE2E8F0" } },
      };

      if (spec.isText && spec.value !== null) {
        cell.numFmt = "@";
      } else if (spec.isDate && spec.value instanceof Date) {
        cell.numFmt = "yyyy-mm-dd";
      }
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer);
}

export function triggerFileDownload(blobOrBytes, filename, mimeType) {
  const blob = blobOrBytes instanceof Blob ? blobOrBytes : new Blob([blobOrBytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
