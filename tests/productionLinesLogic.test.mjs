import test from "node:test";
import assert from "node:assert/strict";
import { validateProductionLinePayload } from "../frontend/js/services/productionLinesService.js";

const SAMPLE_PRODUCTION_LINES = [
  { id: "pl_main", name: "خط الإنتاج الرئيسي", is_active: true, notes: "" },
  { id: "pl_pack", name: "خط التعبئة والتغليف", is_active: true, notes: "" },
  { id: "pl_qc", name: "خط الفحص والجودة", is_active: true, notes: "" },
];

test("validateProductionLinePayload enforces required fields, lengths, and uniqueness", () => {
  assert.ok(validateProductionLinePayload({
    name: "   ",
    notes: "",
  }, SAMPLE_PRODUCTION_LINES));

  assert.match(validateProductionLinePayload({
    name: "خ".repeat(121),
    notes: "",
  }, SAMPLE_PRODUCTION_LINES), /120/);

  assert.match(validateProductionLinePayload({
    name: "خط بملاحظة طويلة",
    notes: "م".repeat(501),
  }, SAMPLE_PRODUCTION_LINES), /500/);

  assert.match(validateProductionLinePayload({
    name: "  خط الإنتاج الرئيسي  ",
    notes: "",
  }, SAMPLE_PRODUCTION_LINES), /بنفس الاسم/);

  // Editing an existing production line with its own name is allowed
  assert.equal(validateProductionLinePayload({
    name: "خط الإنتاج الرئيسي",
    notes: "ملاحظة محدثة",
  }, SAMPLE_PRODUCTION_LINES, "pl_main"), null);

  // Creating a valid new production line is allowed
  assert.equal(validateProductionLinePayload({
    name: "خط التشكيل الحراري",
    is_active: true,
    notes: "خط مخصص لعمليات التشكيل الحراري",
  }, SAMPLE_PRODUCTION_LINES), null);
});
