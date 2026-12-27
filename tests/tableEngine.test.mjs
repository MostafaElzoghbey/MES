import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDuplicateDraft,
  formatFilterChipLabel,
  getBulkMatchingFields,
  getDistinctColumnValues,
  getPaginationRange,
  paginateItems,
  processTableData,
} from "../frontend/js/utils/tableEngine.js";

const COLUMNS = [
  { key: "name", label: "الاسم", type: "text", sortable: true, filterable: true, searchable: true },
  { key: "symbol", label: "الرمز", type: "text", sortable: true, filterable: true, searchable: true },
  { key: "qty", label: "الكمية", type: "number", sortable: true, filterable: true, searchable: true },
  { key: "created_date", label: "التاريخ", type: "date", sortable: true, filterable: true, searchable: false },
  {
    key: "is_active",
    label: "الحالة",
    type: "boolean",
    sortable: true,
    filterable: true,
    searchable: false,
    filterOptions: [
      { value: true, label: "نشطة" },
      { value: false, label: "معطلة" },
    ],
  },
];

const ROWS = [
  { id: 1, name: "كيلوجرام", symbol: "كجم", qty: 100, created_date: "2026-01-10", is_active: true },
  { id: 2, name: "جرام", symbol: "جم", qty: 25, created_date: "2026-02-15", is_active: false },
  { id: 3, name: "طن متري", symbol: "طن", qty: 1000, created_date: "2026-03-01", is_active: true },
  { id: 4, name: "لتر", symbol: "", qty: null, created_date: "", is_active: false },
];

test("processTableData filters across text, number, date, boolean, and global search", () => {
  // Global search respects Arabic text and ignores searchable: false
  const searchRes = processTableData(ROWS, {
    columns: COLUMNS,
    search: "كجم",
  });
  assert.deepEqual(searchRes.items.map((r) => r.id), [1]);

  // Searching a non-searchable column value returns empty
  const nonSearchableRes = processTableData(ROWS, {
    columns: COLUMNS,
    search: "2026-02-15",
  });
  assert.equal(nonSearchableRes.filteredCount, 0);

  // Text operators: empty & notEmpty & startsWith
  const emptySymbol = processTableData(ROWS, {
    columns: COLUMNS,
    filters: { symbol: { operator: "empty" } },
  });
  assert.deepEqual(emptySymbol.items.map((r) => r.id), [4]);

  const startsWithRes = processTableData(ROWS, {
    columns: COLUMNS,
    filters: { name: { operator: "startsWith", value: "كيلو" } },
  });
  assert.deepEqual(startsWithRes.items.map((r) => r.id), [1]);

  // Number operators: between & Arabic digits
  const betweenNum = processTableData(ROWS, {
    columns: COLUMNS,
    filters: { qty: { operator: "between", value: "٢٠", valueTo: "200" } },
  });
  assert.deepEqual(betweenNum.items.map((r) => r.id), [1, 2]);

  // Date operators: after
  const afterDate = processTableData(ROWS, {
    columns: COLUMNS,
    filters: { created_date: { operator: "after", value: "2026-02-01" } },
  });
  assert.deepEqual(afterDate.items.map((r) => r.id), [2, 3]);

  // Boolean filter
  const inactiveOnly = processTableData(ROWS, {
    columns: COLUMNS,
    filters: { is_active: { operator: "in", values: [false] } },
  });
  assert.deepEqual(inactiveOnly.items.map((r) => r.id), [2, 4]);
});

test("processTableData sorts numbers, dates, booleans, and text with empty values last", () => {
  const ascQty = processTableData(ROWS, {
    columns: COLUMNS,
    sort: { key: "qty", direction: "asc" },
  });
  assert.deepEqual(ascQty.items.map((r) => r.id), [2, 1, 3, 4]);

  const descQty = processTableData(ROWS, {
    columns: COLUMNS,
    sort: { key: "qty", direction: "desc" },
  });
  assert.deepEqual(descQty.items.map((r) => r.id), [3, 1, 2, 4]);

  const ascSymbol = processTableData(ROWS, {
    columns: COLUMNS,
    sort: { key: "symbol", direction: "asc" },
  });
  // Row 4 has empty symbol, so it stays last
  assert.equal(ascSymbol.items[ascSymbol.items.length - 1].id, 4);

  const descActive = processTableData(ROWS, {
    columns: COLUMNS,
    sort: { key: "is_active", direction: "desc" },
  });
  assert.deepEqual(descActive.items.slice(0, 2).map((r) => r.is_active), [true, true]);
});

test("getDistinctColumnValues and formatFilterChipLabel produce clean outputs", () => {
  const statusOptions = getDistinctColumnValues(ROWS, COLUMNS[4]);
  assert.deepEqual(statusOptions, [
    { value: true, label: "نشطة" },
    { value: false, label: "معطلة" },
  ]);

  const distinctSymbols = getDistinctColumnValues(ROWS, COLUMNS[1]);
  assert.equal(distinctSymbols.length, 3);

  assert.equal(
    formatFilterChipLabel(COLUMNS[4], { operator: "in", values: [true] }),
    "الحالة: نشطة"
  );
  assert.equal(
    formatFilterChipLabel(COLUMNS[2], { operator: "between", value: "10", valueTo: "50" }),
    "الكمية: من 10 إلى 50"
  );
});

test("getBulkMatchingFields unlocks only identical non-unique fields across selected rows", () => {
  const fields = [
    { key: "name", label: "الاسم", type: "text", unique: true },
    { key: "notes", label: "الملاحظات", type: "text" },
    { key: "is_active", label: "الحالة", type: "boolean" },
  ];

  // Two rows with identical notes & identical is_active
  const sameNotesAndStatus = getBulkMatchingFields(
    [
      { id: 1, name: "كيلوجرام", notes: "وزن", is_active: true },
      { id: 2, name: "جرام", notes: "  وزن  ", is_active: true },
    ],
    fields
  );
  assert.equal(sameNotesAndStatus[0].editable, false); // unique: true
  assert.equal(sameNotesAndStatus[1].editable, true);  // matching notes
  assert.equal(sameNotesAndStatus[2].editable, true);  // matching is_active

  // Two rows with different is_active and different notes -> nothing editable
  const allDiff = getBulkMatchingFields(
    [
      { id: 1, name: "كيلوجرام", notes: "وزن", is_active: true },
      { id: 3, name: "لتر", notes: "حجم", is_active: false },
    ],
    fields
  );
  assert.equal(allDiff.every((f) => !f.editable), true);

  // Single selected row allows editing all fields
  const singleRow = getBulkMatchingFields(
    [{ id: 1, name: "كيلوجرام", notes: "وزن", is_active: true }],
    fields
  );
  assert.equal(singleRow.every((f) => f.editable), true);

  // Multi-enum arrays compare as sets (order-independent) and are copied, not shared
  const multiFields = [{ key: "allowed_from_sets", label: "الفئات", type: "multi-enum" }];
  const multiRows = [
    { id: 1, allowed_from_sets: ["a", "b"] },
    { id: 2, allowed_from_sets: ["b", "a", "b"] },
  ];
  const multiMatch = getBulkMatchingFields(multiRows, multiFields)[0];
  assert.equal(multiMatch.editable, true);
  assert.deepEqual(multiMatch.sharedValue, ["a", "b"]);
  assert.notEqual(multiMatch.sharedValue, multiRows[0].allowed_from_sets);

  const multiDiff = getBulkMatchingFields(
    [
      { id: 1, allowed_from_sets: ["a", "b"] },
      { id: 2, allowed_from_sets: ["a", "c"] },
    ],
    multiFields
  )[0];
  assert.equal(multiDiff.editable, false);
});

test("paginateItems and getPaginationRange handle boundaries and ellipses accurately", () => {
  const items = Array.from({ length: 25 }, (_, i) => i + 1);
  const p1 = paginateItems(items, { page: 1, pageSize: 10 });
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.pageItems.length, 10);
  assert.equal(p1.startIndex, 0);
  assert.equal(p1.endIndex, 10);

  const p3 = paginateItems(items, { page: 99, pageSize: 10 });
  assert.equal(p3.page, 3);
  assert.deepEqual(p3.pageItems, [21, 22, 23, 24, 25]);

  assert.deepEqual(getPaginationRange(1, 10, 1), [1, 2, "...", 10]);
  assert.deepEqual(getPaginationRange(5, 10, 1), [1, "...", 4, 5, 6, "...", 10]);
  assert.deepEqual(getPaginationRange(2, 5, 1), [1, 2, 3, 4, 5]);
});

test("buildDuplicateDraft copies non-unique fields and clears unique fields with originals", () => {
  const unitCols = [
    { key: "name", label: "اسم الوحدة", unique: true },
    { key: "symbol", label: "الرمز", unique: true },
    { key: "notes", label: "الملاحظات" },
    { key: "is_active", label: "الحالة", defaultValue: true },
  ];

  const source = {
    id: "u1",
    name: "كيلوجرام",
    symbol: "كجم",
    notes: "وحدة وزن قياسية",
    is_active: false,
  };

  const res = buildDuplicateDraft(source, unitCols);
  assert.equal(res.draft.name, "");
  assert.equal(res.draft.symbol, "");
  assert.equal(res.draft.notes, "وحدة وزن قياسية");
  assert.equal(res.draft.is_active, false);
  assert.deepEqual(res.copiedKeys, ["notes", "is_active"]);
  assert.deepEqual(res.skippedUnique, [
    { key: "name", label: "اسم الوحدة", originalValue: "كيلوجرام" },
    { key: "symbol", label: "الرمز", originalValue: "كجم" },
  ]);
});

test("matchesGlobalSearch handles accessor/getValue/searchValue, enum labels, Arabic normalization, dates, multi-word, and avoids ID leaks", () => {
  const cols = [
    {
      key: "account_set",
      label: "فئة الحساب",
      type: "enum",
      accessor: (r) => r.account_set_name,
      filterValue: (r) => r.account_set, // raw PocketBase ID
      filterOptions: [
        { value: "id_xyz999", label: "عملاء جملة" },
      ],
      searchable: true,
    },
    {
      key: "allowed_sets_text",
      label: "الفئات المسموحة",
      type: "text",
      getValue: (r) => r.sets_summary,
      searchable: true,
    },
    {
      key: "input_items",
      label: "المدخلات",
      type: "text",
      searchValue: (r) => r.input_names.join(" "),
      searchable: true,
    },
    {
      // No accessor/searchValue: the raw object value itself reaches the
      // search-string conversion branch (must become "" — never "[object Object]").
      key: "nested_obj",
      label: "كائن خام",
      type: "text",
      searchable: true,
    },
    {
      key: "tx_date",
      label: "التاريخ",
      type: "date",
      accessor: (r) => r.tx_date_dmy,
      filterValue: (r) => r.tx_date,
      searchable: true,
    },
    {
      key: "hidden_id_col",
      label: "المخزن",
      type: "enum",
      filterValue: (r) => r.warehouse_id,
      filterOptions: [{ value: "wh_secret777", label: "مخزن الخامات" }],
      searchable: true,
    },
  ];

  const rows = [
    {
      id: "r1",
      account_set: "id_xyz999",
      account_set_name: "أحمد للنقل",
      sets_summary: "موردو التعبئة",
      input_names: ["شيكارة دقيق", "سكر أبيض"],
      input_items: [{ item: "nested_id" }],
      nested_obj: { item: "nested_id" },
      tx_date: "2026-12-24",
      tx_date_dmy: "24/12/2026",
      hidden_id_col: "مخزن الخامات",
      warehouse_id: "wh_secret777",
    },
  ];

  // Accessor display name works (and normalizes hamza / taa marbuta / diacritics)
  assert.equal(processTableData(rows, { columns: cols, search: "احمد" }).filteredCount, 1);
  // Diacritic-laden query normalizes to the same plain form
  assert.equal(processTableData(rows, { columns: cols, search: "أَحْمَد" }).filteredCount, 1);
  assert.equal(processTableData(rows, { columns: cols, search: "احْمَدٌ" }).filteredCount, 1);
  // getValue works (operationTypesPage pattern)
  assert.equal(processTableData(rows, { columns: cols, search: "التعبئه" }).filteredCount, 1);
  // searchValue works (productionDetailsPage pattern)
  assert.equal(processTableData(rows, { columns: cols, search: "سكر ابيض" }).filteredCount, 1);
  // Enum filterOptions label works
  assert.equal(processTableData(rows, { columns: cols, search: "عملاء جملة" }).filteredCount, 1);
  // Date works in both DMY (including Arabic digits) and ISO
  assert.equal(processTableData(rows, { columns: cols, search: "٢٤/١٢/٢٠٢٦" }).filteredCount, 1);
  assert.equal(processTableData(rows, { columns: cols, search: "2026-12-24" }).filteredCount, 1);
  // Multi-word cross-column search works
  assert.equal(processTableData(rows, { columns: cols, search: "احمد دقيق" }).filteredCount, 1);
  // Does NOT leak raw PocketBase IDs from enum filterValue
  assert.equal(processTableData(rows, { columns: cols, search: "xyz999" }).filteredCount, 0);
  assert.equal(processTableData(rows, { columns: cols, search: "secret777" }).filteredCount, 0);
  // Does NOT falsely match [object Object] — this reaches the raw-object
  // column conversion (nested_obj has no custom searchValue/accessor).
  assert.equal(processTableData(rows, { columns: cols, search: "object" }).filteredCount, 0);
  // Raw object contents are not stringified into searchable text either.
  assert.equal(processTableData(rows, { columns: cols, search: "nested_id" }).filteredCount, 0);
});
