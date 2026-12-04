import test from "node:test";
import assert from "node:assert/strict";
import { validateUnitPayload } from "../frontend/js/services/unitsService.js";
import { formatNumber, normalizeText, toWesternDigits } from "../frontend/js/utils/format.js";

const SAMPLE_UNITS = [
  { id: "u_kg", name: "كيلوجرام", symbol: "كجم", is_active: true, notes: "" },
  { id: "u_ton", name: "طن", symbol: "طن", is_active: true, notes: "" },
  { id: "u_pcs", name: "قطعة", symbol: "قطعة", is_active: true, notes: "" },
];

test("toWesternDigits & normalizeText handle Arabic numerals and extra spaces", () => {
  assert.equal(toWesternDigits("١٢٥.٥٠"), "125.50");
  assert.equal(normalizeText("  شيكارة   ٥٠   كجم "), "شيكارة ٥٠ كجم");
  assert.equal(formatNumber(1250.5, 2), "1,250.5");
});

test("validateUnitPayload enforces required fields, lengths, and uniqueness", () => {
  assert.ok(validateUnitPayload({
    name: "   ",
    symbol: "س",
    notes: "",
  }, SAMPLE_UNITS));

  assert.ok(validateUnitPayload({
    name: "جرام",
    symbol: "   ",
    notes: "",
  }, SAMPLE_UNITS));

  assert.match(validateUnitPayload({
    name: "أ".repeat(81),
    symbol: "س",
    notes: "",
  }, SAMPLE_UNITS), /80/);

  assert.match(validateUnitPayload({
    name: "وحدة طويلة",
    symbol: "س".repeat(21),
    notes: "",
  }, SAMPLE_UNITS), /20/);

  assert.match(validateUnitPayload({
    name: "وحدة بملاحظة طويلة",
    symbol: "ملح",
    notes: "م".repeat(501),
  }, SAMPLE_UNITS), /500/);

  assert.match(validateUnitPayload({
    name: "  كيلوجرام  ",
    symbol: "كج",
    notes: "",
  }, SAMPLE_UNITS), /بنفس الاسم/);

  assert.match(validateUnitPayload({
    name: "كيلو جديد",
    symbol: "  كجم ",
    notes: "",
  }, SAMPLE_UNITS), /بنفس الرمز/);

  // Editing an existing unit with its own name and symbol is allowed
  assert.equal(validateUnitPayload({
    name: "كيلوجرام",
    symbol: "كجم",
    notes: "ملاحظة محدثة",
  }, SAMPLE_UNITS, "u_kg"), null);

  // Creating a valid new unit is allowed
  assert.equal(validateUnitPayload({
    name: "شيكارة 50 كجم",
    symbol: "شيكارة",
    is_active: true,
    notes: "تعبئة الخامات",
  }, SAMPLE_UNITS), null);
});
