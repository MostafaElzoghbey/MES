import test from "node:test";
import assert from "node:assert/strict";
import {
  convertBetweenUnits,
  validateUnitPayload,
} from "../frontend/js/services/unitsService.js";
import { formatNumber, normalizeText, toWesternDigits } from "../frontend/js/utils/format.js";

const SAMPLE_UNITS = [
  { id: "u_kg", name: "كيلوجرام", symbol: "كجم", category: "weight", base_unit: "", conversion_factor: 1 },
  { id: "u_ton", name: "طن", symbol: "طن", category: "weight", base_unit: "u_kg", conversion_factor: 1000 },
  { id: "u_gram", name: "جرام", symbol: "جم", category: "weight", base_unit: "u_kg", conversion_factor: 0.001 },
  { id: "u_pcs", name: "قطعة", symbol: "قطعة", category: "count", base_unit: "", conversion_factor: 1 },
];

test("toWesternDigits & normalizeText handle Arabic numerals and extra spaces", () => {
  assert.equal(toWesternDigits("١٢٥.٥٠"), "125.50");
  assert.equal(normalizeText("  شيكارة   ٥٠   كجم "), "شيكارة ٥٠ كجم");
  assert.equal(formatNumber(1250.5, 2), "1,250.5");
});

test("convertBetweenUnits converts quantities and unit cost accurately", () => {
  const ton = SAMPLE_UNITS[1];
  const kg = SAMPLE_UNITS[0];
  const gram = SAMPLE_UNITS[2];

  const tonToKg = convertBetweenUnits({
    quantity: "2.5",
    fromUnit: ton,
    toUnit: kg,
    unitPrice: "40000",
  });
  assert.equal(tonToKg.ok, true);
  assert.equal(tonToKg.convertedQty, 2500);
  assert.equal(tonToKg.convertedUnitPrice, 40);

  const tonToGram = convertBetweenUnits({
    quantity: "١",
    fromUnit: ton,
    toUnit: gram,
    unitPrice: "40000",
  });
  assert.equal(tonToGram.ok, true);
  assert.equal(tonToGram.convertedQty, 1000000);
  assert.ok(Math.abs(tonToGram.convertedUnitPrice - 0.04) < 1e-9);
});

test("convertBetweenUnits blocks cross-category conversions", () => {
  const res = convertBetweenUnits({
    quantity: "5",
    fromUnit: SAMPLE_UNITS[0],
    toUnit: SAMPLE_UNITS[3],
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /فئتي قياس مختلفتين/);
});

test("validateUnitPayload enforces base/sub-unit rules and uniqueness", () => {
  assert.ok(validateUnitPayload({
    name: "   ",
    symbol: "س",
    category: "weight",
    base_unit: "",
    conversion_factor: 1,
    allow_decimal: true,
    decimal_places: 2,
  }, SAMPLE_UNITS));

  assert.match(validateUnitPayload({
    name: "ميجاجرام",
    symbol: "مج",
    category: "weight",
    base_unit: "",
    conversion_factor: 10,
    allow_decimal: true,
    decimal_places: 2,
  }, SAMPLE_UNITS), /يساوي|مساوياً للرقم 1/);

  assert.match(validateUnitPayload({
    name: "صندوق",
    symbol: "صند",
    category: "count",
    base_unit: "u_kg",
    conversion_factor: 10,
    allow_decimal: false,
    decimal_places: 0,
  }, SAMPLE_UNITS), /نفس فئة القياس/);

  assert.match(validateUnitPayload({
    name: "شيكارة",
    symbol: "شيكارة",
    category: "weight",
    base_unit: "u_ton",
    conversion_factor: 0.05,
    allow_decimal: true,
    decimal_places: 2,
  }, SAMPLE_UNITS), /وحدة أساسية مباشرة/);

  assert.equal(validateUnitPayload({
    name: "شيكارة 50 كجم",
    symbol: "شيكارة",
    category: "weight",
    base_unit: "u_kg",
    conversion_factor: 50,
    allow_decimal: true,
    decimal_places: 2,
  }, SAMPLE_UNITS), null);
});
