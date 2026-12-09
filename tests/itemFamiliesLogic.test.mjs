import test from "node:test";
import assert from "node:assert/strict";
import { validateItemFamilyPayload } from "../frontend/js/services/itemFamiliesService.js";

const SAMPLE_FAMILIES = [
  { id: "f_romy", name: "رومي", is_active: true, notes: "" },
  { id: "f_white", name: "جبن أبيض", is_active: true, notes: "" },
  { id: "f_milk", name: "ألبان خام", is_active: true, notes: "" },
];

test("validateItemFamilyPayload enforces required fields, lengths, and uniqueness", () => {
  assert.ok(validateItemFamilyPayload({
    name: "   ",
    notes: "",
  }, SAMPLE_FAMILIES));

  assert.match(validateItemFamilyPayload({
    name: "أ".repeat(121),
    notes: "",
  }, SAMPLE_FAMILIES), /120/);

  assert.match(validateItemFamilyPayload({
    name: "شيدر",
    notes: "م".repeat(501),
  }, SAMPLE_FAMILIES), /500/);

  assert.match(validateItemFamilyPayload({
    name: "  رومي  ",
    notes: "",
  }, SAMPLE_FAMILIES), /بنفس الاسم/);

  // Editing an existing family with its own name is allowed
  assert.equal(validateItemFamilyPayload({
    name: "رومي",
    notes: "ملاحظة محدثة",
  }, SAMPLE_FAMILIES, "f_romy"), null);

  // Creating a valid new family is allowed
  assert.equal(validateItemFamilyPayload({
    name: "شيدر",
    is_active: true,
    notes: "عائلة أجبان الشيدر",
  }, SAMPLE_FAMILIES), null);
});
