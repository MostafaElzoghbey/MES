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

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      conversion_factor: 0.001,
      special_price: -3,
    }, SAMPLE_RELATIONS),
    /سعر خاص/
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

  // Creating a base unit manually is rejected
  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_cheese",
      unit: "unit_piece",
      is_base: true,
      conversion_factor: 1,
    }, SAMPLE_RELATIONS),
    /لا يمكن إضافة وحدة أساسية يدوياً/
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
      special_price: "",
      notes: "تحويل بالجرام",
    }, SAMPLE_RELATIONS),
    null
  );

  // Valid with only special_price entered
  assert.equal(
    validateItemUnitRelationPayload({
      item: "itm_cheese",
      unit: "unit_piece",
      is_base: false,
      conversion_factor: 12,
      purchase_price: "",
      retail_price: "",
      wholesale_price: "",
      special_price: "٦٥.٥",
    }, SAMPLE_RELATIONS),
    null
  );

  // Editing existing base relation: cannot change is_base to false, cannot change factor, cannot change item
  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_kg",
      is_base: false,
      conversion_factor: 1,
    }, SAMPLE_RELATIONS, "rel_milk_kg"),
    /لا يمكن تغيير الوحدة الأساسية إلى فرعية/
  );

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_kg",
      is_base: true,
      conversion_factor: 2,
    }, SAMPLE_RELATIONS, "rel_milk_kg"),
    /ثابت ويساوي 1/
  );

  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_cheese",
      unit: "unit_kg",
      is_base: true,
      conversion_factor: 1,
    }, SAMPLE_RELATIONS, "rel_milk_kg"),
    /لا يمكن تغيير الصنف/
  );

  // Editing existing sub relation: cannot convert to base
  assert.match(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_ton",
      is_base: true,
      conversion_factor: 1000,
    }, SAMPLE_RELATIONS, "rel_milk_ton"),
    /لا يمكن تحويل الوحدة الفرعية إلى وحدة أساسية/
  );

  // Editing existing base relation: updating unit & prices (including special_price) is allowed
  assert.equal(
    validateItemUnitRelationPayload({
      item: "itm_milk",
      unit: "unit_gram",
      is_base: true,
      conversion_factor: 1,
      purchase_price: 29,
      special_price: 31,
    }, SAMPLE_RELATIONS, "rel_milk_kg"),
    null
  );
});
