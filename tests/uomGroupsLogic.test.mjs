import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanSubUnitsPayload,
  parseSubUnits,
  validateUomGroupPayload,
} from "../frontend/js/services/uomGroupsService.js";

test("parseSubUnits and cleanSubUnitsPayload normalize valid entries and drop blank lines", () => {
  assert.deepEqual(parseSubUnits(JSON.stringify([{ unit: "u2", conversion_factor: 24 }])), [
    { unit: "u2", conversion_factor: 24 },
  ]);
  assert.deepEqual(parseSubUnits("invalid-json"), []);

  const cleaned = cleanSubUnitsPayload([
    { unit: "", conversion_factor: "", notes: "" },
    { unit: " u2 ", conversion_factor: "٢٤", notes: " كرتونة " },
    { unit: "u3", conversion_factor: "0.001", notes: "" },
  ]);
  assert.deepEqual(cleaned, [
    { unit: "u2", conversion_factor: 24, notes: "كرتونة" },
    { unit: "u3", conversion_factor: 0.001, notes: "" },
  ]);
});

test("validateUomGroupPayload enforces required fields, uniqueness, and distinct positive sub-units", () => {
  const existing = [{ id: "g1", name: "أوزان قياسية", base_unit: "u1", sub_units: [] }];

  assert.ok(validateUomGroupPayload({ name: "", base_unit: "u1" }, existing));
  assert.ok(validateUomGroupPayload({ name: "أوزان قياسية", base_unit: "u1" }, existing));
  assert.equal(
    validateUomGroupPayload({ name: "أوزان قياسية", base_unit: "u1" }, existing, "g1"),
    null
  );
  assert.ok(validateUomGroupPayload({ name: "تعبئة 12", base_unit: "" }, existing));
  assert.ok(
    validateUomGroupPayload(
      { name: "تعبئة 12", base_unit: "u1", sub_units: [{ unit: "u1", conversion_factor: 12 }] },
      existing
    )
  );
  assert.ok(
    validateUomGroupPayload(
      {
        name: "تعبئة 12",
        base_unit: "u1",
        sub_units: [
          { unit: "u2", conversion_factor: 12 },
          { unit: "u2", conversion_factor: 24 },
        ],
      },
      existing
    )
  );
  assert.ok(
    validateUomGroupPayload(
      { name: "تعبئة 12", base_unit: "u1", sub_units: [{ unit: "u2", conversion_factor: 0 }] },
      existing
    )
  );
  assert.ok(
    validateUomGroupPayload(
      { name: "تعبئة 12", base_unit: "u1", sub_units: [{ unit: "u2", conversion_factor: -5 }] },
      existing
    )
  );
  assert.equal(
    validateUomGroupPayload(
      {
        name: "تعبئة 12",
        base_unit: "u1",
        sub_units: [
          { unit: "u2", conversion_factor: 12 },
          { unit: "u3", conversion_factor: 0.25 },
        ],
      },
      existing
    ),
    null
  );
});
