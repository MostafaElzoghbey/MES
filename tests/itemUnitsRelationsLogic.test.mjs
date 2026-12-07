import test from "node:test";
import assert from "node:assert/strict";
import { validateItemUnitRelationPayload } from "../frontend/js/services/itemUnitsRelationsService.js";

const SAMPLE_RELATIONS = [
  {
    id: "rel_milk_kg",
    item: "itm_milk",
    unit: "unit_kg",
    is_base: true,
    conversion_factor: 1,
    purchase_price: 28,
    retail_price: 35,
    wholesale_price: 32,
    is_active: true,
    notes: "",
  },
  {
    id: "rel_milk_ton",
    item: "itm_milk",
    unit: "unit_ton",
    is_base: false,
    conversion_factor: 1000,
    purchase_price: 27500,
    retail_price: 0,
    wholesale_price: 31000,
    is_active: true,
    notes: "",
  },
];

test("validateItemUnitRelationPayload enforces required fields, positive factor, optional prices, and uniqueness", () => {
  assert.match(
    validateItemUnitRelationPayload({
      item: "",
      unit: "unit_gram",
      conversion_factor: 0.001,
    }, SAMPLE_RELATIONS),
    /الصنف/
  );

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "",
      conversion_factor: 0.001,
    }, SAMPLE_RELATIONS),
    /الوحدة/
  );

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      conversion_factor: 0,
    }, SAMPLE_RELATIONS),
    /معامل تحويل/
  );

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      conversion_factor: -0.5,
    }, SAMPLE_RELATIONS),
    /معامل تحويل/
  );

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      conversion_factor: 0.001,
      purchase_price: -10,
    }, SAMPLE_RELATIONS),
    /سعر الشراء/
  );

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      conversion_factor: 0.001,
      retail_price: -5,
    }, SAMPLE_RELATIONS),
    /سعر البيع قطاعي/
  );

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      conversion_factor: 0.001,
      wholesale_price: "abc",
    }, SAMPLE_RELATIONS),
    /سعر البيع جملة/
  );

  // Duplicate (item, unit) pair rejected
  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_kg",
      is_base: false,
      conversion_factor: 1,
    }, SAMPLE_RELATIONS),
    /مرتبطة بالفعل/
  );

  // Duplicate base unit for same item rejected
  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      is_base: true,
      conversion_factor: 0.001,
    }, SAMPLE_RELATIONS),
    /وحدة أساسية مسجلة بالفعل/
  );

  // Valid fractional conversion factor with all prices omitted
  assert.equal(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      is_base: false,
      conversion_factor: "٠.٠٠١",
      purchase_price: "",
      retail_price: "",
      wholesale_price: "",
      notes: "تحويل بالجرام",
    }, SAMPLE_RELATIONS),
    null
  );

  // Valid with only one indicative price entered (retail_price only)
  assert.equal(
    validateItemUnitRelationPayload({
      item: "itm_cheese",
      unit: "unit_piece",
      is_base: true,
      conversion_factor: 1,
      purchase_price: "",
      retail_price: "٦٥.٥",
      wholesale_price: "",
    }, SAMPLE_RELATIONS),
    null
  );

  // Editing existing base relation is allowed
  assert.equal(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_kg",
      is_base: true,
      conversion_factor: 1,
      purchase_price: 29,
    }, SAMPLE_RELATIONS, "rel_milk_kg"),
    null
  );
});
