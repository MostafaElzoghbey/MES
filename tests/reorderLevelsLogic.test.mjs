import test from "node:test";
import assert from "node:assert/strict";
import {
  computeStockAlertStatus,
  parseOptionalThresholdNumber,
  parseThresholdNumber,
  validateReorderLevelPayload,
} from "../frontend/js/services/reorderLevelsService.js";

const SAMPLE_RECORDS = [
  {
    id: "rl_1",
    warehouse: "wh_main",
    warehouse_type: "طلب شراء",
    item: "itm_milk",
    unit: "unit_can",
    reorder_point: 50,
    safety_stock: 20,
    current_stock: 120,
    max_stock: 250,
    source_warehouse: "",
    is_active: true,
    notes: "",
  },
];

test("validateReorderLevelPayload enforces required fields, thresholds, warehouse rules, and uniqueness", () => {
  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "",
        warehouse_type: "طلب شراء",
        item: "itm_cheese",
        unit: "unit_box",
        reorder_point: 10,
      },
      SAMPLE_RECORDS
    ),
    /المخزن/
  );

  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "wh_main",
        warehouse_type: "نوع خاطئ",
        item: "itm_cheese",
        unit: "unit_box",
        reorder_point: 10,
      },
      SAMPLE_RECORDS
    ),
    /نوع المخزن/
  );

  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "wh_main",
        warehouse_type: "طلب شراء",
        item: "",
        unit: "unit_box",
        reorder_point: 10,
      },
      SAMPLE_RECORDS
    ),
    /الصنف/
  );

  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "wh_main",
        warehouse_type: "طلب شراء",
        item: "itm_cheese",
        unit: "",
        reorder_point: 10,
      },
      SAMPLE_RECORDS
    ),
    /الوحدة/
  );

  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "wh_main",
        warehouse_type: "طلب شراء",
        item: "itm_cheese",
        unit: "unit_box",
        reorder_point: -5,
      },
      SAMPLE_RECORDS
    ),
    /حد طلب صالح/
  );

  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "wh_main",
        warehouse_type: "طلب شراء",
        item: "itm_cheese",
        unit: "unit_box",
        reorder_point: 50,
        safety_stock: 60,
      },
      SAMPLE_RECORDS
    ),
    /حد الأمان/
  );

  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "wh_main",
        warehouse_type: "طلب شراء",
        item: "itm_cheese",
        unit: "unit_box",
        reorder_point: 50,
        max_stock: 30,
      },
      SAMPLE_RECORDS
    ),
    /الحد الأقصى/
  );

  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "wh_sub",
        warehouse_type: "سحب من مخزن آخر",
        source_warehouse: "wh_sub",
        item: "itm_cheese",
        unit: "unit_box",
        reorder_point: 50,
      },
      SAMPLE_RECORDS
    ),
    /المخزن الممول/
  );

  // Duplicate (warehouse, item)
  assert.match(
    validateReorderLevelPayload(
      {
        warehouse: "wh_main",
        warehouse_type: "طلب شراء",
        item: "itm_milk",
        unit: "unit_can",
        reorder_point: 40,
      },
      SAMPLE_RECORDS
    ),
    /مسبقاً/
  );

  // Editing existing record with same (warehouse, item) is allowed
  assert.equal(
    validateReorderLevelPayload(
      {
        warehouse: "wh_main",
        warehouse_type: "طلب شراء",
        item: "itm_milk",
        unit: "unit_can",
        reorder_point: "٦٠",
        safety_stock: "٢٥",
        current_stock: "١٠٠",
        max_stock: "٣٠٠",
      },
      SAMPLE_RECORDS,
      "rl_1"
    ),
    null
  );

  // Valid new transfer warehouse record
  assert.equal(
    validateReorderLevelPayload(
      {
        warehouse: "wh_sub",
        warehouse_type: "سحب من مخزن آخر",
        source_warehouse: "wh_main",
        item: "itm_milk",
        unit: "unit_can",
        reorder_point: 15,
        safety_stock: 5,
        current_stock: 10,
        max_stock: 40,
        notes: "ملاحظة صحيحة",
      },
      SAMPLE_RECORDS
    ),
    null
  );
});

test("computeStockAlertStatus returns green, yellow, and red statuses accurately", () => {
  const safe = computeStockAlertStatus({
    warehouse_type: "طلب شراء",
    reorder_point: 50,
    safety_stock: 20,
    current_stock: 80,
    max_stock: 200,
    is_active: true,
  });
  assert.equal(safe.level, "ok");
  assert.equal(safe.tone, "success");
  assert.equal(safe.suggestedQty, 0);

  const warning = computeStockAlertStatus({
    warehouse_type: "طلب شراء",
    reorder_point: 50,
    safety_stock: 20,
    current_stock: 35,
    max_stock: 200,
    is_active: true,
  });
  assert.equal(warning.level, "warning");
  assert.equal(warning.tone, "warning");
  assert.equal(warning.deficit, 15);
  assert.equal(warning.suggestedQty, 165);
  assert.equal(warning.actionLabel, "أمر شراء");

  const critical = computeStockAlertStatus({
    warehouse_type: "سحب من مخزن آخر",
    reorder_point: 50,
    safety_stock: 20,
    current_stock: 20,
    max_stock: 120,
    is_active: true,
  });
  assert.equal(critical.level, "critical");
  assert.equal(critical.tone, "danger");
  assert.equal(critical.suggestedQty, 100);
  assert.equal(critical.actionLabel, "تحويل مخزني");

  const zeroStockNoSafety = computeStockAlertStatus({
    warehouse_type: "طلب شراء",
    reorder_point: 50,
    safety_stock: 0,
    current_stock: 0,
    max_stock: 0,
    is_active: true,
  });
  assert.equal(zeroStockNoSafety.level, "critical");
  assert.equal(zeroStockNoSafety.suggestedQty, 50);

  // Legacy `is_active: false` no longer suppresses the alert calculation.
  const legacyFlagIgnored = computeStockAlertStatus({
    reorder_point: 50,
    current_stock: 0,
    is_active: false,
  });
  assert.equal(legacyFlagIgnored.level, "critical");
  assert.equal(legacyFlagIgnored.tone, "danger");
});

test("threshold number parsers handle Arabic numerals and empty values", () => {
  assert.equal(parseThresholdNumber("١٢٥.٥"), 125.5);
  assert.equal(parseOptionalThresholdNumber(""), null);
  assert.equal(parseOptionalThresholdNumber("٠"), 0);
});
