import test from "node:test";
import assert from "node:assert/strict";
import { validateItemPayload } from "../frontend/js/services/itemsService.js";

const SAMPLE_ITEMS = [
  {
    id: "itm_milk",
    name: "لبن جاموسي خام",
    item_set: "set_raw",
    net_weight: 1,
    is_active: true,
    notes: "",
  },
  {
    id: "itm_cheese",
    name: "جبن أبيض طازج 500 جم",
    item_set: "set_fg",
    net_weight: 0.5,
    is_active: true,
    notes: "",
  },
];

test("validateItemPayload enforces required fields, lengths, numeric weight, and uniqueness", () => {
  assert.ok(validateItemPayload({
    name: "   ",
    item_set: "set_raw",
    net_weight: 1,
    notes: "",
  }, SAMPLE_ITEMS));

  assert.match(validateItemPayload({
    name: "أ".repeat(121),
    item_set: "set_raw",
    net_weight: 1,
    notes: "",
  }, SAMPLE_ITEMS), /120/);

  // Item category and net weight are optional now.
  assert.equal(validateItemPayload({
    name: "صنف بدون فئة",
    item_set: "",
    net_weight: "",
    notes: "",
  }, SAMPLE_ITEMS), null);

  assert.equal(validateItemPayload({
    name: "صنف بوزن فارغ",
    item_set: "set_raw",
    net_weight: null,
    notes: "",
  }, SAMPLE_ITEMS), null);

  assert.match(validateItemPayload({
    name: "صنف جديد",
    item_set: "set_raw",
    net_weight: -2,
    notes: "",
  }, SAMPLE_ITEMS), /وزن صافي/);

  assert.match(validateItemPayload({
    name: "صنف جديد",
    item_set: "set_raw",
    net_weight: "١.٥",
    notes: "م".repeat(501),
  }, SAMPLE_ITEMS), /500/);

  assert.match(validateItemPayload({
    name: "  لبن جاموسي خام  ",
    item_set: "set_raw",
    net_weight: 1,
    notes: "",
  }, SAMPLE_ITEMS), /بنفس الاسم/);

  // Editing existing item with its own name is allowed
  assert.equal(validateItemPayload({
    name: "لبن جاموسي خام",
    item_set: "set_raw",
    net_weight: "٢.٥",
    notes: "ملاحظة محدثة",
  }, SAMPLE_ITEMS, "itm_milk"), null);

  // Creating a valid new item is allowed (including Arabic numerals for weight)
  assert.equal(validateItemPayload({
    name: "قشطة بلدي 250 جم",
    item_set: "set_fg",
    net_weight: "٠.٢٥",
    is_active: true,
    notes: "منتج طازج",
  }, SAMPLE_ITEMS), null);
});
