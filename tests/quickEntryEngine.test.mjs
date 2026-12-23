import test from "node:test";
import assert from "node:assert/strict";
import {
  applyQuickEntryPasteMatrix,
  buildQuickEntryDefaults,
  clearQuickEntryRange,
  coerceQuickEntryValue,
  deleteQuickEntryRows,
  deriveQuickEntryFields,
  fillDownQuickEntryRange,
  isCellInRange,
  isQuickEntryRowEmpty,
  normalizeSelectionRange,
  parseClipboardGridText,
  resolveQuickEntryEnumOption,
  runConcurrentBatchSave,
  serializeQuickEntryRangeTsv,
  validateQuickEntryBatch,
} from "../frontend/js/utils/quickEntryEngine.js";

const SAMPLE_COLUMNS = [
  { key: "name", label: "الاسم", type: "text", required: true, unique: true },
  { key: "symbol", label: "الرمز", type: "text", required: true, unique: true },
  { key: "notes", label: "ملاحظات", type: "text" },
  { key: "is_active", label: "الحالة", type: "boolean", defaultValue: true },
];

test("multi-enum fields coerce labels/ids, paste, and carry over as independent arrays", () => {
  const fields = [
    {
      key: "allowed_sets",
      label: "الفئات",
      type: "multi-enum",
      carryOver: true,
      options: [
        { value: "set_a", label: "فئة أ" },
        { value: "set_b", label: "فئة ب" },
        { value: "set_c", label: "فئة ج" },
      ],
    },
  ];

  assert.deepEqual(buildQuickEntryDefaults(fields), { allowed_sets: [] });
  assert.deepEqual(coerceQuickEntryValue(fields[0], ["set_a"]), ["set_a"]);
  assert.deepEqual(coerceQuickEntryValue(fields[0], "فئة أ، set_c"), ["set_a", "set_c"]);
  assert.deepEqual(coerceQuickEntryValue(fields[0], ""), []);

  const prev = { allowed_sets: ["set_a", "set_b"] };
  const carried = buildQuickEntryDefaults(fields, prev, { carryOver: true });
  assert.deepEqual(carried.allowed_sets, ["set_a", "set_b"]);
  assert.notEqual(carried.allowed_sets, prev.allowed_sets);

  const rows = [buildQuickEntryDefaults(fields)];
  applyQuickEntryPasteMatrix(rows, fields, [["فئة ب, فئة ج"]]);
  assert.deepEqual(rows[0].allowed_sets, ["set_b", "set_c"]);

  const cleared = clearQuickEntryRange(rows, fields, { r1: 0, r2: 0, c1: 0, c2: 0 });
  assert.equal(cleared, 1);
  assert.deepEqual(rows[0].allowed_sets, []);

  assert.equal(isQuickEntryRowEmpty({ allowed_sets: ["set_a"] }, fields), false);

  // An explicit false default overrides the engine's boolean-true default
  // (accountsSets quick entry must not mark new categories stock-holding)
  assert.deepEqual(
    buildQuickEntryDefaults([{ key: "is_stock_holding", type: "boolean", defaultValue: false }]),
    { is_stock_holding: false }
  );
  assert.equal(
    coerceQuickEntryValue({ key: "is_stock_holding", type: "boolean", defaultValue: false }, ""),
    false
  );
  // Pasting the exported false label preserves the classification
  assert.equal(
    coerceQuickEntryValue({ key: "is_stock_holding", type: "boolean", defaultValue: false }, "لا يحمل مخزوناً"),
    false
  );
  assert.equal(
    coerceQuickEntryValue({ key: "is_stock_holding", type: "boolean", defaultValue: false }, "يحمل مخزوناً"),
    true
  );
});

test("deriveQuickEntryFields & buildQuickEntryDefaults handle carry-over vs unique fields", () => {
  const fields = deriveQuickEntryFields(SAMPLE_COLUMNS);
  assert.deepEqual(fields.map((f) => f.key), ["name", "symbol", "notes"]);

  const prev = { name: "كيلوجرام", symbol: "كجم", notes: "مخزن الخامات" };
  const withCarry = buildQuickEntryDefaults(fields, prev, { carryOver: true });
  assert.equal(withCarry.name, "");
  assert.equal(withCarry.symbol, "");
  assert.equal(withCarry.notes, "مخزن الخامات");

  const withoutCarry = buildQuickEntryDefaults(fields, prev, { carryOver: false });
  assert.equal(withoutCarry.notes, "");
});

test("parseClipboardGridText parses Excel TSV multi-row pastes accurately", () => {
  const tsv = "كيلوجرام\tكجم\tوزن\r\nجرام\tجم\tوزن دقيق\r\n";
  const matrix = parseClipboardGridText(tsv);
  assert.deepEqual(matrix, [
    ["كيلوجرام", "كجم", "وزن"],
    ["جرام", "جم", "وزن دقيق"],
  ]);
});

test("validateQuickEntryBatch detects both existing DB duplicates and in-batch duplicates", () => {
  const fields = deriveQuickEntryFields(SAMPLE_COLUMNS);
  const existing = [{ id: "1", name: "كيلوجرام", symbol: "كجم" }];

  const rows = [
    { name: "لتر", symbol: "ل", notes: "" },
    { name: "كيلوجرام", symbol: "كج", notes: "" }, // duplicates existing DB
    { name: "لتر", symbol: "لتر2", notes: "" }, // duplicates row 0 in same batch
    { name: "", symbol: "", notes: "" }, // empty row
  ];

  const results = validateQuickEntryBatch(rows, { fields, existingRows: existing });
  assert.equal(results[0].valid, true);
  assert.equal(results[1].valid, false);
  assert.equal(results[2].valid, false);
  assert.equal(results[3].empty, true);
  assert.equal(isQuickEntryRowEmpty(rows[3], fields), true);
});

test("runConcurrentBatchSave processes items concurrently, reports progress, and isolates failures", async () => {
  const items = [
    { index: 0, record: { name: "A" } },
    { index: 1, record: { name: "FAIL" } },
    { index: 2, record: { name: "B" } },
    { index: 3, record: { name: "C" } },
  ];

  const progressUpdates = [];
  const res = await runConcurrentBatchSave(
    items,
    async (record) => {
      if (record.name === "FAIL") throw new Error("Server rejected");
      return record;
    },
    {
      concurrency: 2,
      onProgress: (p) => progressUpdates.push(p.completed),
    }
  );

  assert.equal(res.created, 3);
  assert.equal(res.failed, 1);
  assert.equal(res.errors[0].index, 1);
  assert.equal(progressUpdates.length, 4);
  assert.equal(progressUpdates[3], 4);
});

test("resolveQuickEntryEnumOption and applyQuickEntryPasteMatrix match select labels/IDs and report missing options", () => {
  const enumFields = [
    { key: "name", label: "اسم الصنف", type: "text", required: true, unique: true },
    {
      key: "item_set",
      label: "فئة الصنف",
      type: "enum",
      required: true,
      options: [
        { value: "set_fg", label: "منتج تام" },
        { value: "set_raw", label: "مواد خام" },
      ],
    },
    {
      key: "item_family",
      label: "عائلة الصنف",
      type: "enum",
      required: false,
      options: [
        { value: "fam_romy", label: "رومي" },
        { value: "fam_white", label: "جبن أبيض" },
      ],
    },
    { key: "net_weight", label: "الوزن الصافي", type: "number", required: true },
  ];

  // Match by Arabic label (including extra whitespace) and by ID
  assert.deepEqual(resolveQuickEntryEnumOption(enumFields[1], "  منتج   تام "), {
    matched: true,
    value: "set_fg",
    label: "منتج تام",
  });
  assert.deepEqual(resolveQuickEntryEnumOption(enumFields[1], "set_raw"), {
    matched: true,
    value: "set_raw",
    label: "مواد خام",
  });
  assert.deepEqual(resolveQuickEntryEnumOption(enumFields[2], "شيدر"), {
    matched: false,
    value: "",
    raw: "شيدر",
  });

  const rows = [buildQuickEntryDefaults(enumFields)];
  const matrix = parseClipboardGridText(
    "رومي وسط\tمنتج تام\tرومي\t10\r\n" +
    "رومي جديد\tفئة غير موجودة\tشيدر\t12\r\n"
  );

  const { unmatched } = applyQuickEntryPasteMatrix(rows, enumFields, matrix, 0, 0);

  assert.equal(rows[0].name, "رومي وسط");
  assert.equal(rows[0].item_set, "set_fg");
  assert.equal(rows[0].item_family, "fam_romy");
  assert.equal(rows[0].net_weight, "10");

  assert.equal(rows[1].name, "رومي جديد");
  assert.equal(rows[1].item_set, "");
  assert.equal(rows[1].item_family, "");
  assert.equal(unmatched.length, 2);
  assert.deepEqual(unmatched[0], {
    rowNumber: 2,
    fieldKey: "item_set",
    fieldLabel: "فئة الصنف",
    rawValue: "فئة غير موجودة",
  });
  assert.deepEqual(unmatched[1], {
    rowNumber: 2,
    fieldKey: "item_family",
    fieldLabel: "عائلة الصنف",
    rawValue: "شيدر",
  });
});

test("Excel-like range helpers support normalization, fill-down, TSV copy, clear, and row deletion", () => {
  const fields = [
    { key: "name", label: "اسم الصنف", type: "text", required: true, unique: true },
    {
      key: "item_set",
      label: "فئة الصنف",
      type: "enum",
      options: [{ value: "set_fg", label: "منتج تام" }],
    },
    { key: "net_weight", label: "الوزن", type: "number" },
  ];

  const range = normalizeSelectionRange({ row: 2, col: 2 }, { row: 0, col: 1 });
  assert.deepEqual(range, { r1: 0, r2: 2, c1: 1, c2: 2 });
  assert.equal(isCellInRange(1, 1, range), true);
  assert.equal(isCellInRange(1, 0, range), false);

  const rows = [
    { name: "صنف 1", item_set: "set_fg", net_weight: 5 },
    { name: "صنف 2", item_set: "", net_weight: "" },
    { name: "صنف 3", item_set: "", net_weight: "" },
  ];

  // Fill down item_set and net_weight from row 0 to rows 1..2
  const filled = fillDownQuickEntryRange(rows, fields, range);
  assert.equal(filled, 4);
  assert.equal(rows[1].item_set, "set_fg");
  assert.equal(rows[2].net_weight, 5);

  // Serialize range to TSV (uses enum labels for Excel compatibility)
  const tsv = serializeQuickEntryRangeTsv(rows, fields, { r1: 0, r2: 1, c1: 0, c2: 2 });
  assert.equal(tsv, "صنف 1\tمنتج تام\t5\nصنف 2\tمنتج تام\t5");

  // Clear selected columns/rows
  const cleared = clearQuickEntryRange(rows, fields, { r1: 1, r2: 2, c1: 1, c2: 2 });
  assert.equal(cleared, 4);
  assert.equal(rows[1].item_set, "");
  assert.equal(rows[2].net_weight, "");
  assert.equal(rows[1].name, "صنف 2");

  // Delete rows 1..2
  deleteQuickEntryRows(rows, fields, 1, 2);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "صنف 1");

  // Deleting all rows leaves 1 clean default row
  deleteQuickEntryRows(rows, fields, 0, 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "");
});

test("lines fields deep-clone nested row objects on defaults/carryOver/fillDown and serialize cleanly", () => {
  const fields = [
    { key: "name", label: "الاسم", type: "text", unique: true, required: true },
    {
      key: "input_items",
      label: "المدخلات",
      type: "lines",
      carryOver: true,
      defaultValue: () => [],
      isEmpty: (raw) => !Array.isArray(raw) || raw.length === 0,
      formatSummary: (raw) => `${Array.isArray(raw) ? raw.length : 0} خامات`,
    },
  ];

  const prev = {
    name: "جبن أبيض",
    input_items: [{ item: "milk", unit: "kg", default_quantity: 10 }],
  };
  const carried = buildQuickEntryDefaults(fields, prev, { carryOver: true });
  assert.equal(carried.name, "");
  assert.deepEqual(carried.input_items, prev.input_items);
  assert.notEqual(carried.input_items, prev.input_items);
  assert.notEqual(carried.input_items[0], prev.input_items[0]);

  carried.input_items[0].default_quantity = 20;
  assert.equal(prev.input_items[0].default_quantity, 10);

  assert.equal(isQuickEntryRowEmpty({ name: "", input_items: [] }, fields), true);
  assert.equal(isQuickEntryRowEmpty(prev, fields), false);

  const gridRows = [
    { name: "وصفة 1", input_items: [{ item: "a", default_quantity: 5 }] },
    buildQuickEntryDefaults(fields),
  ];
  const filled = fillDownQuickEntryRange(gridRows, fields, { r1: 0, r2: 1, c1: 1, c2: 1 });
  assert.equal(filled, 1);
  assert.deepEqual(gridRows[1].input_items, [{ item: "a", default_quantity: 5 }]);
  assert.notEqual(gridRows[1].input_items[0], gridRows[0].input_items[0]);

  const tsv = serializeQuickEntryRangeTsv(gridRows, fields, { r1: 0, r2: 0, c1: 0, c2: 1 });
  assert.equal(tsv, 'وصفة 1\t[{"item":"a","default_quantity":5}]');

  const cleared = clearQuickEntryRange(gridRows, fields, { r1: 1, r2: 1, c1: 1, c2: 1 });
  assert.equal(cleared, 1);
  assert.deepEqual(gridRows[1].input_items, []);
});

test("lines cells paste via parsePastedText and report unmatched instead of storing raw text", () => {
  const fields = [
    {
      key: "input_items",
      label: "المدخلات",
      type: "lines",
      parsePastedText: (raw) =>
        raw.startsWith("[")
          ? JSON.parse(raw)
          : (() => { throw new Error("bad"); })(),
    },
  ];

  const rows = [{ input_items: [] }];
  const ok = applyQuickEntryPasteMatrix(rows, fields, [['[{"item":"a","default_quantity":2}]']]);
  assert.deepEqual(ok.unmatched, []);
  assert.deepEqual(rows[0].input_items, [{ item: "a", default_quantity: 2 }]);

  const rows2 = [{ input_items: [{ item: "keep", default_quantity: 9 }] }];
  const bad = applyQuickEntryPasteMatrix(rows2, fields, [["نص حر لا يُفهم"]]);
  assert.equal(bad.unmatched.length, 1);
  assert.equal(bad.unmatched[0].fieldKey, "input_items");
  assert.deepEqual(rows2[0].input_items, [{ item: "keep", default_quantity: 9 }]);

  // Explicit "[]" is accepted as a deliberate clear
  const clearedByJson = applyQuickEntryPasteMatrix(rows2, fields, [["[]"]]);
  assert.deepEqual(clearedByJson.unmatched, []);
  assert.deepEqual(rows2[0].input_items, []);

  // Without a parser, non-JSON text is reported unmatched and leaves existing value intact.
  const plainFields = [{ key: "input_items", label: "المدخلات", type: "lines" }];
  const rows3 = [{ input_items: [{ item: "keep", default_quantity: 3 }] }];
  const plain = applyQuickEntryPasteMatrix(rows3, plainFields, [["جبن | كيلو | 2"]]);
  assert.equal(plain.unmatched.length, 1);
  assert.deepEqual(rows3[0].input_items, [{ item: "keep", default_quantity: 3 }]);

  // Invalid JSON starting with "[" also leaves existing value intact
  const badJson = applyQuickEntryPasteMatrix(rows3, plainFields, [["[broken"]]);
  assert.equal(badJson.unmatched.length, 1);
  assert.deepEqual(rows3[0].input_items, [{ item: "keep", default_quantity: 3 }]);

  // Deliberate valid "[]" clears the cell even without a custom parser
  const plainClear = applyQuickEntryPasteMatrix(rows3, plainFields, [["[]"]]);
  assert.deepEqual(plainClear.unmatched, []);
  assert.deepEqual(rows3[0].input_items, []);
});

test("carry-over deep-clones nested line data and normalizes null sources", () => {
  const fields = [
    { key: "input_items", label: "المدخلات", type: "lines", carryOver: true },
    { key: "notes", label: "ملاحظات", type: "text", carryOver: true },
  ];
  const prev = { input_items: [{ meta: { tags: ["x"], qty: { n: 1 } } }], notes: null };
  const carried = buildQuickEntryDefaults(fields, prev, { carryOver: true });
  carried.input_items[0].meta.tags.push("y");
  carried.input_items[0].meta.qty.n = 99;
  assert.deepEqual(prev.input_items[0].meta.tags, ["x"]);
  assert.equal(prev.input_items[0].meta.qty.n, 1);
  assert.equal(carried.notes, "");

  const gridRows = [{ input_items: null, notes: null }, { input_items: [], notes: "" }];
  fillDownQuickEntryRange(gridRows, fields, { r1: 0, r2: 1, c1: 0, c2: 1 });
  assert.deepEqual(gridRows[1].input_items, []);
  assert.equal(gridRows[1].notes, "");
});
