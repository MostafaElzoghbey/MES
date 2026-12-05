import test from "node:test";
import assert from "node:assert/strict";
import { validateUnitPayload } from "../frontend/js/services/unitsService.js";
import { formatNumber, normalizeText, toWesternDigits } from "../frontend/js/utils/format.js";

const SAMPLE_UNITS = [
  { id: "u_kg", name: "كيلوجرام", is_active: true, notes: "" },
  { id: "u_ton", name: "طن", is_active: true, notes: "" },
  { id: "u_pcs", name: "قطعة", is_active: true, notes: "" },
];

test("toWesternDigits & normalizeText handle Arabic numerals and extra spaces", () => {
  assert.equal(toWesternDigits("١٢٥.٥٠"), "125.50");
  assert.equal(normalizeText("  شيكارة   ٥٠   كجم "), "شيكارة ٥٠ كجم");
  assert.equal(formatNumber(1250.5, 2), "1,250.5");
});

test("validateUnitPayload enforces required fields, lengths, and uniqueness", () => {
  assert.ok(validateUnitPayload({
    name: "   ",
    notes: "",
  }, SAMPLE_UNITS));

  assert.match(validateUnitPayload({
    name: "أ".repeat(81),
    notes: "",
  }, SAMPLE_UNITS), /80/);

  assert.match(validateUnitPayload({
    name: "وحدة بملاحظة طويلة",
    notes: "م".repeat(501),
  }, SAMPLE_UNITS), /500/);

  assert.match(validateUnitPayload({
    name: "  كيلوجرام  ",
    notes: "",
  }, SAMPLE_UNITS), /بنفس الاسم/);

  // Editing an existing unit with its own name is allowed
  assert.equal(validateUnitPayload({
    name: "كيلوجرام",
    notes: "ملاحظة محدثة",
  }, SAMPLE_UNITS, "u_kg"), null);

  // Creating a valid new unit is allowed
  assert.equal(validateUnitPayload({
    name: "شيكارة 50 كجم",
    is_active: true,
    notes: "تعبئة الخامات",
  }, SAMPLE_UNITS), null);
});
