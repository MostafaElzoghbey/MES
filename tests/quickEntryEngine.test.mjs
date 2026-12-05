import test from "node:test";
import assert from "node:assert/strict";
import {
  buildQuickEntryDefaults,
  deriveQuickEntryFields,
  isQuickEntryRowEmpty,
  parseClipboardGridText,
  runConcurrentBatchSave,
  validateQuickEntryBatch,
} from "../frontend/js/utils/quickEntryEngine.js";

const SAMPLE_COLUMNS = [
  { key: "name", label: "الاسم", type: "text", required: true, unique: true },
  { key: "symbol", label: "الرمز", type: "text", required: true, unique: true },
  { key: "notes", label: "ملاحظات", type: "text" },
  { key: "is_active", label: "الحالة", type: "boolean", defaultValue: true },
];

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
