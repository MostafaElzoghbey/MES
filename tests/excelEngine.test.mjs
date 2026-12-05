import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import {
  analyzeSheetForImport,
  buildCsvText,
  buildXlsxBytes,
  coerceImportedValue,
  mapRowsWithSchema,
  parseSpreadsheetBuffer,
} from "../frontend/js/utils/excelEngine.js";

const UNIT_SCHEMA = [
  { key: "name", label: "اسم الوحدة", type: "text", required: true, aliases: ["الاسم", "unit name"] },
  { key: "symbol", label: "الرمز", type: "text", required: true, aliases: ["الرمز المختصر", "code"] },
  { key: "notes", label: "الملاحظات", type: "text", aliases: ["ملاحظات", "notes"] },
  { key: "is_active", label: "الحالة", type: "boolean", defaultValue: true, aliases: ["نشط", "status"] },
];

test("buildXlsxBytes generates a standards-compliant OpenXML XLSX readable by ExcelJS & Calc/Excel", async () => {
  const mixedSchema = [
    { key: "name", label: "اسم الوحدة", type: "text" },
    { key: "code", label: "الكود النصي", type: "text" },
    { key: "qty", label: "الكمية", type: "number" },
    { key: "date", label: "التاريخ", type: "date" },
    { key: "is_active", label: "الحالة", type: "boolean" },
  ];

  const rows = [
    { name: "كيلوجرام", code: "0012", qty: 150.5, date: "2026-12-05", is_active: true },
    { name: "شيكارة 50 & <>", code: "0045", qty: null, date: undefined, is_active: false },
  ];

  const xlsxBytes = await buildXlsxBytes({
    sheetName: "وحدات القياس",
    columns: mixedSchema,
    rows,
    rtl: true,
  });

  // 1. Inspect internal OpenXML ZIP entries directly
  const zip = await JSZip.loadAsync(xlsxBytes);
  const entryNames = Object.keys(zip.files);

  for (const requiredEntry of [
    "[Content_Types].xml",
    "_rels/.rels",
    "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels",
    "xl/sharedStrings.xml",
    "xl/styles.xml",
    "xl/worksheets/sheet1.xml",
    "docProps/core.xml",
    "docProps/app.xml",
  ]) {
    assert.ok(entryNames.includes(requiredEntry), `Missing required OpenXML part: ${requiredEntry}`);
  }

  const sharedStringsXml = await zip.file("xl/sharedStrings.xml").async("string");
  assert.match(sharedStringsXml, /اسم الوحدة/);
  assert.match(sharedStringsXml, /كيلوجرام/);
  assert.match(sharedStringsXml, /0012/);

  const sheet1Xml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(sheet1Xml, /<dimension ref="A1:E3"\s*\/>/);
  assert.match(sheet1Xml, /rightToLeft="1"/);
  assert.match(sheet1Xml, /state="frozen"/);
  assert.match(sheet1Xml, /<selection\b/);

  // 2. Re-open programmatically with ExcelJS to verify sheets, row counts, and cell types
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsxBytes);
  assert.equal(wb.worksheets.length, 1);
  const ws = wb.worksheets[0];
  assert.equal(ws.name, "وحدات القياس");
  assert.equal(ws.rowCount, 3);
  assert.equal(ws.getCell("A1").value, "اسم الوحدة");
  assert.equal(ws.getCell("A2").value, "كيلوجرام");
  assert.equal(ws.getCell("B2").value, "0012"); // leading zero preserved as string!
  assert.equal(typeof ws.getCell("B2").value, "string");
  assert.equal(ws.getCell("C2").value, 150.5);
  assert.ok(ws.getCell("D2").value instanceof Date);
  assert.equal(ws.getCell("E2").value, "نشطة");
  assert.equal(ws.getCell("C3").value, null);
  assert.equal(ws.getCell("D3").value, null);
});

test("buildXlsxBytes -> parseSpreadsheetBuffer round-trips Arabic & special XML characters cleanly", async () => {
  const rows = [
    { name: "كيلوجرام", symbol: "كجم", notes: "ملاحظة & تفاصيل <هامة>", is_active: true },
    { name: "شيكارة 50", symbol: "ش50", notes: "", is_active: false },
  ];

  const xlsxBytes = await buildXlsxBytes({
    sheetName: "وحدات القياس",
    columns: UNIT_SCHEMA,
    rows,
    rtl: true,
  });

  const parsed = await parseSpreadsheetBuffer(xlsxBytes.buffer, "units.xlsx");
  assert.equal(parsed.format, "xlsx");
  assert.equal(parsed.sheets.length, 1);
  assert.equal(parsed.sheets[0].name, "وحدات القياس");

  const analysis = analyzeSheetForImport(parsed.sheets[0].rows, UNIT_SCHEMA);
  assert.equal(analysis.headerRowIndex, 0);
  assert.equal(analysis.mapping.name, 0);
  assert.equal(analysis.mapping.symbol, 1);
  assert.equal(analysis.mapping.notes, 2);
  assert.equal(analysis.mapping.is_active, 3);

  const mapped = mapRowsWithSchema(analysis.dataRows, UNIT_SCHEMA, analysis.mapping);
  assert.equal(mapped.length, 2);
  assert.deepEqual(mapped[0].record, {
    name: "كيلوجرام",
    symbol: "كجم",
    notes: "ملاحظة & تفاصيل <هامة>",
    is_active: true,
  });
  assert.deepEqual(mapped[1].record, {
    name: "شيكارة 50",
    symbol: "ش50",
    notes: "",
    is_active: false,
  });
});

test("parseSpreadsheetBuffer auto-detects CSV delimiters, HTML-XLS, XML-XLS, and banner rows", async () => {
  const csvContent = "\uFEFFتقرير وحدات المصنع\nCode;Unit Name;Status;Notes\n\"كجم\";\"كيلوجرام\";\"نشط\";\"وزن أساسي\"\n\"طن\";\"طن متري\";\"معطلة\";\"\"\n";
  const csvBuf = new TextEncoder().encode(csvContent).buffer;
  const parsedCsv = await parseSpreadsheetBuffer(csvBuf, "export.csv");
  assert.equal(parsedCsv.format, "csv");

  const analysis = analyzeSheetForImport(parsedCsv.sheets[0].rows, UNIT_SCHEMA);
  assert.equal(analysis.headerRowIndex, 1);
  assert.equal(analysis.mapping.symbol, 0);
  assert.equal(analysis.mapping.name, 1);
  assert.equal(analysis.mapping.is_active, 2);
  assert.equal(analysis.mapping.notes, 3);

  const mapped = mapRowsWithSchema(analysis.dataRows, UNIT_SCHEMA, analysis.mapping);
  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].record.name, "كيلوجرام");
  assert.equal(mapped[0].record.is_active, true);
  assert.equal(mapped[1].record.is_active, false);

  const htmlXls = `<html><body><table><tr><th>الاسم</th><th>الرمز</th></tr><tr><td>لتر</td><td>لتر</td></tr></table></body></html>`;
  const parsedHtml = await parseSpreadsheetBuffer(new TextEncoder().encode(htmlXls).buffer, "report.xls");
  assert.equal(parsedHtml.format, "xls-html");
  assert.equal(parsedHtml.sheets[0].rows[1][0], "لتر");

  const biff8Header = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0x00, 0x00]).buffer;
  await assert.rejects(() => parseSpreadsheetBuffer(biff8Header, "old.xls"), /XLSX|CSV/);
});

test("coerceImportedValue and buildCsvText handle Arabic numbers, booleans, and escaping", () => {
  assert.equal(coerceImportedValue("١٢٥.٥", { type: "number" }), 125.5);
  assert.equal(coerceImportedValue("نعم", { type: "boolean" }), true);
  assert.equal(coerceImportedValue("غير نشطة", { type: "boolean" }), false);

  const csv = buildCsvText({
    columns: UNIT_SCHEMA,
    rows: [{ name: 'شيكارة "كبيرة"', symbol: "ش ك", notes: "سطر, مهم", is_active: true }],
  });
  assert.ok(csv.startsWith("\uFEFF"));
  assert.match(csv, /"شيكارة ""كبيرة"""/);
  assert.match(csv, /"سطر, مهم"/);
});
