import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPrintDocumentHtml,
  describePrintFilters,
  describePrintSort,
  escapePrintHtml,
  formatPrintCellValue,
  getDefaultPrintOrientation,
  readStoredPrintPrefs,
  resolvePrintTableMetrics,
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

test("print preferences default showMeta to false and persist/degrade safely when storage fails", () => {
  const store = new Map();
  const mockStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  assert.equal(readStoredPrintPrefs(mockStorage).showMeta, false);

  writeStoredPrintPrefs(
    { density: "compact", showRowNumbers: false, showMeta: true, showDateTime: false, showSignatures: true },
    mockStorage
  );
  assert.deepEqual(readStoredPrintPrefs(mockStorage), {
    density: "compact",
    showRowNumbers: false,
    showMeta: true,
    showDateTime: false,
    showSignatures: true,
  });

  const brokenStorage = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  };
  assert.doesNotThrow(() => writeStoredPrintPrefs({ density: "comfortable" }, brokenStorage));
  assert.equal(readStoredPrintPrefs(brokenStorage).density, "normal");
});
