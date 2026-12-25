import test from "node:test";
import assert from "node:assert/strict";
import {
  PRINT_FONT_SIZE_DEFAULT,
  PRINT_FONT_SIZE_MAX,
  PRINT_FONT_SIZE_MIN,
  buildPrintDocumentHtml,
  describePrintFilters,
  describePrintSort,
  escapePrintHtml,
  formatPrintCellValue,
  getDefaultPrintOrientation,
  normalizePrintFontSize,
  readStoredPrintPrefs,
  resolvePrintTableMetrics,
  validatePrintFontSizeInput,
  writeStoredPrintPrefs,
} from "../frontend/js/utils/printEngine.js";

test("escapePrintHtml prevents HTML/script injection", () => {
  assert.equal(
    escapePrintHtml(`<script>alert("x&'y")</script>`),
    "&lt;script&gt;alert(&quot;x&amp;&#39;y&quot;)&lt;/script&gt;"
  );
});

test("formatPrintCellValue formats accessor, getValue, searchValue, boolean, date, number, and enum labels accurately", () => {
  const row = {
    id: "r1",
    name: "شيكارة دقيق",
    account_set: "set_1",
    qty: 1250.5,
    is_active: true,
    tx_date: "2026-12-24",
    status: "ok",
    input_items: [{ item: "i1" }],
    empty_field: "",
  };

  assert.equal(formatPrintCellValue(row, { key: "name", type: "text" }), "شيكارة دقيق");
  assert.equal(formatPrintCellValue(row, { key: "empty_field", type: "text" }), "—");
  assert.equal(
    formatPrintCellValue(row, { key: "account_set", type: "enum", accessor: () => "عملاء جملة" }),
    "عملاء جملة"
  );
  assert.equal(
    formatPrintCellValue(row, { key: "computed", type: "text", getValue: () => "قيمة محسوبة" }),
    "قيمة محسوبة"
  );
  assert.equal(
    formatPrintCellValue(row, { key: "input_items", type: "text", searchValue: () => "قمح 10 كجم" }),
    "قمح 10 كجم"
  );
  assert.equal(formatPrintCellValue(row, { key: "is_active", type: "boolean" }), "نشطة");
  assert.equal(formatPrintCellValue(row, { key: "tx_date", type: "date" }), "24/12/2026");
  assert.equal(formatPrintCellValue(row, { key: "qty", type: "number" }), "1,250.5");
  assert.equal(
    formatPrintCellValue(row, {
      key: "status",
      type: "enum",
      filterOptions: [{ value: "ok", label: "آمن" }],
    }),
    "آمن"
  );
  assert.equal(
    formatPrintCellValue(row, { key: "qty", type: "number", printValue: (r) => `${r.qty} كجم` }),
    "1250.5 كجم"
  );
});

test("describePrintSort, describePrintFilters, and getDefaultPrintOrientation produce accurate RTL metadata", () => {
  const cols = [
    { key: "a", label: "الاسم", type: "text" },
    { key: "b", label: "التاريخ", type: "date" },
    { key: "c", label: "الكمية", type: "number" },
    { key: "d", label: "المخزن", type: "text" },
    { key: "e", label: "الصنف", type: "text" },
    { key: "f", label: "الحالة", type: "boolean", filterOptions: [{ value: true, label: "نشطة" }] },
  ];

  assert.equal(describePrintSort(cols, null), "الترتيب الافتراضي");
  assert.equal(describePrintSort(cols, { key: "b", direction: "desc" }), "التاريخ (تنازلي)");
  assert.deepEqual(
    describePrintFilters(cols, { f: { operator: "in", values: [true] } }, "دقيق"),
    ['بحث: "دقيق"', "الحالة: نشطة"]
  );
  assert.equal(getDefaultPrintOrientation(cols.slice(0, 5)), "portrait");
  assert.equal(getDefaultPrintOrientation(cols), "landscape");
});

test("buildPrintDocumentHtml generates safe RTL A4 print HTML with repeating headers, metadata, and opt-in totals", () => {
  const cols = [
    { key: "name", label: "الصنف", type: "text" },
    { key: "total", label: "الإجمالي", type: "number", printTotal: true, printDecimals: 2 },
  ];
  const rows = [
    { name: "<سكر> أبيض", total: 100.25 },
    { name: "دقيق فاخر", total: 249.75 },
  ];

  const html = buildPrintDocumentHtml({
    title: "تقرير المخزون",
    subtitle: "جرد نهاية اليوم",
    scopeLabel: "الصفوف المحددة",
    rows,
    columns: cols,
    filters: { name: { operator: "contains", value: "دقيق" } },
    search: "أبيض",
    sort: { key: "total", direction: "desc" },
    orientation: "landscape",
    density: "compact",
    showRowNumbers: true,
    showMeta: true,
    showDateTime: true,
    showSignatures: true,
  });

  assert.match(html, /<html lang="ar" dir="rtl">/);
  assert.match(html, /size:\s*A4 landscape;/);
  assert.match(html, /display:\s*table-header-group;/);
  assert.match(html, /break-inside:\s*avoid;/);
  assert.match(html, /&lt;سكر&gt; أبيض/);
  assert.doesNotMatch(html, /<سكر>/);
  // Scope / row-count pills and printed-total footer must NOT appear in printed output
  assert.doesNotMatch(html, /كافة السجلات/);
  assert.doesNotMatch(html, /عدد السجلات/);
  assert.doesNotMatch(html, /إجمالي السجلات المطبوعة/);
  assert.doesNotMatch(html, /الصفوف المحددة/);
  assert.match(html, /الإجمالي \(تنازلي\)/);
  assert.match(html, /جرد نهاية اليوم/);
  assert.match(html, /معايير التصفية:/);
  assert.match(html, /350/); // opt-in total 100.25 + 249.75
  assert.match(html, /class="signatures"/);

  // Default showMeta: false omits meta-row and filters-strip completely
  const cleanHtml = buildPrintDocumentHtml({ title: "تقرير", rows, columns: cols });
  assert.doesNotMatch(cleanHtml, /class="meta-row"/);
  assert.doesNotMatch(cleanHtml, /class="filters-strip"/);
  assert.doesNotMatch(cleanHtml, /report-footer-note/);
  assert.doesNotMatch(cleanHtml, /<footer\b/);
  // Default showMeta: false explicitly
  const defaultMetaHtml = buildPrintDocumentHtml({ title: "تقرير", rows, columns: cols, showMeta: false });
  assert.doesNotMatch(defaultMetaHtml, /class="meta-row"/);
  assert.doesNotMatch(defaultMetaHtml, /class="filters-strip"/);
});

test("portrait wide tables auto-fit using fixed layout, wrapping headers, and scaled typography", () => {
  const widePortrait = resolvePrintTableMetrics({
    density: "normal",
    orientation: "portrait",
    columnCount: 10,
    showRowNumbers: true,
  });
  assert.equal(widePortrait.useFixedLayout, true);
  assert.ok(widePortrait.scale < 1, "wide portrait tables must scale down to fit A4 width");

  const narrowPortrait = resolvePrintTableMetrics({
    density: "normal",
    orientation: "portrait",
    columnCount: 3,
    showRowNumbers: true,
  });
  assert.equal(narrowPortrait.useFixedLayout, false);
  assert.equal(narrowPortrait.scale, 1);

  const manyCols = Array.from({ length: 9 }, (_, i) => ({ key: `c${i}`, label: `عمود طويل ${i}`, type: "text" }));
  const html = buildPrintDocumentHtml({
    title: "جدول عريض",
    rows: [Object.fromEntries(manyCols.map((c) => [c.key, "قيمة طويلة نسبياً"]))],
    columns: manyCols,
    orientation: "portrait",
  });
  assert.match(html, /size:\s*A4 portrait;/);
  assert.match(html, /table-layout:\s*fixed;/);
  assert.doesNotMatch(html, /\.print-table th\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(html, /@media screen\s*\{[\s\S]*?min-width:\s*700px;/, "screen preview must preserve readable A4 width on mobile");
  assert.match(html, /@media print\s*\{[\s\S]*?min-width:\s*0;/, "print media must reset preview min-width for real paper");
  assert.match(html, /touch-action:\s*pan-x pan-y;/, "screen preview must enable smooth 2D touch scrolling");
  assert.doesNotMatch(html, /word-break:\s*break-word;/, "Arabic words must not break mid-letter");
});

test("print font size validation and normalization enforce practical range with Arabic digit support", () => {
  assert.equal(PRINT_FONT_SIZE_MIN, 7);
  assert.equal(PRINT_FONT_SIZE_MAX, 20);
  assert.equal(PRINT_FONT_SIZE_DEFAULT, 11);

  // Normalization & clamping
  assert.equal(normalizePrintFontSize(11), 11);
  assert.equal(normalizePrintFontSize("10.5"), 10.5);
  assert.equal(normalizePrintFontSize("10.3"), 10.5);
  assert.equal(normalizePrintFontSize("9.2"), 9);
  assert.equal(normalizePrintFontSize("3"), PRINT_FONT_SIZE_MIN);
  assert.equal(normalizePrintFontSize("99"), PRINT_FONT_SIZE_MAX);
  assert.equal(normalizePrintFontSize("١٨"), 18);
  assert.equal(normalizePrintFontSize("١٠٫٥"), 10.5);
  assert.equal(normalizePrintFontSize("abc"), PRINT_FONT_SIZE_DEFAULT);
  assert.equal(normalizePrintFontSize(""), PRINT_FONT_SIZE_DEFAULT);

  // Validation
  assert.deepEqual(validatePrintFontSizeInput("12"), { valid: true, value: 12, message: "" });
  assert.deepEqual(validatePrintFontSizeInput("20"), { valid: true, value: 20, message: "" });
  assert.deepEqual(validatePrintFontSizeInput("١٢٫٥"), { valid: true, value: 12.5, message: "" });
  assert.equal(validatePrintFontSizeInput("").valid, false);
  assert.equal(validatePrintFontSizeInput("").reason, "empty");
  assert.equal(validatePrintFontSizeInput("12px").valid, false);
  assert.equal(validatePrintFontSizeInput("12px").reason, "nan");
  assert.equal(validatePrintFontSizeInput("4").valid, false);
  assert.equal(validatePrintFontSizeInput("4").reason, "low");
  assert.equal(validatePrintFontSizeInput("24").valid, false);
  assert.equal(validatePrintFontSizeInput("24").reason, "high");
});

test("resolvePrintTableMetrics and buildPrintDocumentHtml apply custom fontSizePt and fontBold cleanly", () => {
  const cols = [
    { key: "name", label: "الصنف", type: "text" },
    { key: "qty", label: "الكمية", type: "number" },
  ];
  const rows = [{ name: "سكر أبيض", qty: 50 }];

  const defaultMetrics = resolvePrintTableMetrics({
    density: "normal",
    fontSizePt: PRINT_FONT_SIZE_DEFAULT,
    fontBold: false,
    orientation: "portrait",
    columnCount: 2,
    showRowNumbers: true,
  });
  assert.equal(defaultMetrics.fontSizePt, 11);
  assert.equal(defaultMetrics.effectiveFontPt, 11);
  assert.equal(defaultMetrics.fontSize, "14.67px");
  assert.equal(defaultMetrics.fontBold, false);
  assert.equal(defaultMetrics.fontWeight, 400);

  const largeBoldMetrics = resolvePrintTableMetrics({
    density: "normal",
    fontSizePt: 20,
    fontBold: true,
    orientation: "portrait",
    columnCount: 2,
    showRowNumbers: true,
  });
  assert.equal(largeBoldMetrics.fontSizePt, 20);
  assert.equal(largeBoldMetrics.fontSize, "26.67px");
  assert.equal(largeBoldMetrics.fontBold, true);
  assert.equal(largeBoldMetrics.fontWeight, 700);
  assert.ok(Number.parseFloat(largeBoldMetrics.rowNumWidth) >= 50, "large font must widen row number column");

  const wideScaled = resolvePrintTableMetrics({
    density: "normal",
    fontSizePt: 10,
    fontBold: false,
    orientation: "portrait",
    columnCount: 9,
    showRowNumbers: true,
  });
  assert.equal(wideScaled.fontSizePt, 10);
  assert.ok(wideScaled.effectiveFontPt < wideScaled.fontSizePt, "wide portrait table must report reduced effectiveFontPt");

  const normalHtml = buildPrintDocumentHtml({ title: "عادي", rows, columns: cols, fontSizePt: 9, fontBold: false });
  assert.match(normalHtml, /\.print-table td\s*\{[^}]*font-weight:\s*400;/);
  assert.match(normalHtml, /\.print-table td\.col-num\s*\{[^}]*font-weight:\s*600;/);
  assert.match(normalHtml, /table\.print-table\s*\{[^}]*font-size:\s*12px;/);

  const boldHtml = buildPrintDocumentHtml({ title: "عريض", rows, columns: cols, fontSizePt: 12, fontBold: true });
  assert.match(boldHtml, /\.print-table td\s*\{[^}]*font-weight:\s*700;/);
  assert.match(boldHtml, /\.print-table td\.col-num\s*\{[^}]*font-weight:\s*700;/);
  assert.match(boldHtml, /table\.print-table\s*\{[^}]*font-size:\s*16px;/);

  // Mid-word break prevention & content-aware colgroup
  assert.doesNotMatch(normalHtml, /overflow-wrap:\s*break-word;/);
  assert.doesNotMatch(normalHtml, /word-break:\s*break-word;/);
  assert.match(normalHtml, /\.print-table th\s*\{[^}]*overflow-wrap:\s*normal;/);
  assert.match(normalHtml, /\.print-table td\s*\{[^}]*overflow-wrap:\s*normal;/);
  assert.match(normalHtml, /\.print-table th\s*\{[^}]*hyphens:\s*none;/);
  assert.match(normalHtml, /\.print-table td\.col-align-num\.ltr-num\s*\{[^}]*white-space:\s*nowrap;/);

  const mixedCols = [
    { key: "status", label: "حالة", type: "boolean" },
    { key: "tx_date", label: "التاريخ", type: "date" },
    { key: "notes", label: "الملاحظات والتفاصيل", type: "text" },
    { key: "warehouse", label: "المستودعات", type: "text" },
    { key: "item", label: "الصنف", type: "text" },
    { key: "qty", label: "الكمية", type: "number" },
  ];
  const mixedRows = [
    {
      status: true,
      tx_date: "2026-12-24",
      notes: "ملاحظة تشغيلية طويلة لخط الإنتاج الأول في الوردية الصباحية",
      warehouse: "المستودع الرئيسي",
      item: "شيكارة دقيق فاخر 50 كجم",
      qty: 1250.5,
    },
  ];
  const smartHtml = buildPrintDocumentHtml({
    title: "تقرير ذكي",
    rows: mixedRows,
    columns: mixedCols,
    orientation: "portrait",
    fontSizePt: 11,
  });
  assert.match(smartHtml, /<colgroup>[\s\S]*?<\/colgroup>/, "fixed layout must render smart colgroup widths");
  const smartMetrics = resolvePrintTableMetrics({
    density: "normal",
    fontSizePt: 11,
    orientation: "portrait",
    columns: mixedCols,
    rows: mixedRows,
    showRowNumbers: true,
  });
  const totalPct =
    smartMetrics.columnWidths.rowNumPct +
    smartMetrics.columnWidths.colPcts.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(totalPct - 100) < 0.05, `colgroup widths must sum to 100%, got ${totalPct}`);
  assert.ok(
    smartMetrics.columnWidths.colPcts[2] > smartMetrics.columnWidths.colPcts[0],
    "long notes column must receive more width than short status column"
  );

  // Oversized 20pt on dense portrait table scales cleanly so words never break mid-letter
  const maxFontDense = resolvePrintTableMetrics({
    density: "normal",
    fontSizePt: 20,
    orientation: "portrait",
    columns: mixedCols,
    rows: mixedRows,
    showRowNumbers: true,
  });
  assert.ok(
    maxFontDense.effectiveFontPt < maxFontDense.fontSizePt,
    "20pt on dense portrait table must auto-scale to preserve unbroken Arabic words"
  );
});

test("print preferences default showMeta to false and persist/degrade safely when storage fails", () => {
  const store = new Map();
  const mockStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  assert.equal(readStoredPrintPrefs(mockStorage).showMeta, false);
  assert.equal(readStoredPrintPrefs(mockStorage).fontSizePt, PRINT_FONT_SIZE_DEFAULT);
  assert.equal(readStoredPrintPrefs(mockStorage).fontBold, false);

  writeStoredPrintPrefs(
    {
      density: "compact",
      fontSizePt: 11.5,
      fontBold: true,
      showRowNumbers: false,
      showMeta: true,
      showDateTime: false,
      showSignatures: true,
    },
    mockStorage
  );
  assert.deepEqual(readStoredPrintPrefs(mockStorage), {
    density: "compact",
    fontSizePt: 11.5,
    fontBold: true,
    showRowNumbers: false,
    showMeta: true,
    showDateTime: false,
    showSignatures: true,
  });

  // Out-of-range stored font size and invalid bold type degrade safely
  store.set(
    "mes_print_prefs_v2",
    JSON.stringify({ density: "normal", fontSizePt: 40, fontBold: "yes", showRowNumbers: true })
  );
  const sanitized = readStoredPrintPrefs(mockStorage);
  assert.equal(sanitized.fontSizePt, PRINT_FONT_SIZE_MAX);
  assert.equal(sanitized.fontBold, false);

  // Legacy prefs without fontSizePt/fontBold fall back to defaults
  store.set(
    "mes_print_prefs_v2",
    JSON.stringify({ density: "comfortable", showRowNumbers: false, showMeta: false, showDateTime: true, showSignatures: false })
  );
  const legacy = readStoredPrintPrefs(mockStorage);
  assert.equal(legacy.density, "comfortable");
  assert.equal(legacy.fontSizePt, PRINT_FONT_SIZE_DEFAULT);
  assert.equal(legacy.fontBold, false);

  const brokenStorage = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  };
  assert.doesNotThrow(() => writeStoredPrintPrefs({ density: "comfortable", fontSizePt: 12, fontBold: true }, brokenStorage));
  assert.equal(readStoredPrintPrefs(brokenStorage).density, "normal");
  assert.equal(readStoredPrintPrefs(brokenStorage).fontSizePt, PRINT_FONT_SIZE_DEFAULT);
  assert.equal(readStoredPrintPrefs(brokenStorage).fontBold, false);
});

test("buildPrintDocumentHtml escapes malicious title, subtitle, system name, column labels, filters, search, and cell values", () => {
  const imgPayload = `<img src=x onerror="alert(1)">`;
  const scriptPayload = `<script>alert(2)</script>`;
  const svgPayload = `<svg onload="alert(3)">`;
  const attrPayload = `" onclick="alert(4)`;

  const html = buildPrintDocumentHtml({
    title: imgPayload,
    subtitle: scriptPayload,
    systemName: svgPayload,
    rows: [{ name: scriptPayload }],
    columns: [{ key: "name", label: `<b onclick="alert(5)">الصنف</b>`, type: "text" }],
    filters: { name: { operator: "contains", value: attrPayload } },
    search: imgPayload,
    sort: { key: "name", direction: "asc" },
    showMeta: true,
  });

  // No raw tags or attributes from user-controlled values anywhere in the document.
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert\(2\)<\/script>/);
  assert.doesNotMatch(html, /<svg onload=/);
  assert.doesNotMatch(html, /<b onclick=/);
  assert.doesNotMatch(html, /onerror="alert\(1\)"/);
  assert.doesNotMatch(html, /onclick="alert\(4\)"/);

  // The same values are present only in escaped form.
  assert.match(html, /<title>&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;<\/title>/);
  assert.match(html, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
  assert.match(html, /&lt;svg onload=&quot;alert\(3\)&quot;&gt;/);
  assert.match(html, /&lt;b onclick=&quot;alert\(5\)&quot;&gt;الصنف&lt;\/b&gt;/);
  assert.match(html, /&quot; onclick=&quot;alert\(4\)&quot;/);
});

test("buildPrintDocumentHtml renders quantity+unit cells number-first instead of reversed unit-before-number", () => {
  const html = buildPrintDocumentHtml({
    title: "سجل الإنتاج",
    rows: [{ quantity: 4, plain: 12.5 }],
    columns: [
      {
        key: "quantity",
        label: "الكمية والوحدة",
        type: "number",
        printValue: (r) => `${r.quantity} كيلو`,
      },
      { key: "plain", label: "قيمة", type: "number" },
    ],
    showRowNumbers: false,
  });

  // DOM order inside the RTL flex row: number span first, unit span second.
  assert.match(
    html,
    /<span class="qty-with-unit"><span class="ltr-num">4<\/span><span class="qty-unit-name">كيلو<\/span><\/span>/
  );
  assert.match(html, /\.qty-with-unit\s*\{[^}]*display:\s*inline-flex;/);
  // Plain numeric cells are untouched.
  assert.match(html, /<td class="col-align-num ltr-num">12\.5<\/td>/);
});

test("buildPrintDocumentHtml keeps structured quantity+unit rendering for digit-containing units", () => {
  const html = buildPrintDocumentHtml({
    title: "سجل الإنتاج",
    rows: [{ quantity: 4, viaText: 7 }],
    columns: [
      {
        key: "quantity",
        label: "الكمية والوحدة",
        type: "number",
        // Structured-only case: a digit-LEADING unit ("25ك") is rejected by the
        // regex fallback (which requires the unit to start with a letter), so if
        // the printQtyUnit branch regressed this cell would render as plain LTR
        // text and the assertion below would fail.
        printQtyUnit: () => ({ quantity: "4", unit: "25ك" }),
      },
      {
        key: "viaText",
        label: "كمية نصية",
        type: "number",
        // Regex-fallback case: letter-leading unit that contains digits later.
        printValue: () => "7 شيكارة25ك",
      },
    ],
    showRowNumbers: false,
  });

  // Structured path renders number-first even for digit-leading units.
  assert.match(
    html,
    /<span class="qty-with-unit"><span class="ltr-num">4<\/span><span class="qty-unit-name">25ك<\/span><\/span>/
  );
  // Regex fallback still splits letter-leading digit-containing units.
  assert.match(
    html,
    /<span class="qty-with-unit"><span class="ltr-num">7<\/span><span class="qty-unit-name">شيكارة25ك<\/span><\/span>/
  );
  // Neither cell uses the plain LTR fallback for the combined text.
  assert.doesNotMatch(html, /<td class="col-align-num ltr-num">4 25ك<\/td>/);
  assert.doesNotMatch(html, /<td class="col-align-num ltr-num">7 شيكارة25ك<\/td>/);
});
