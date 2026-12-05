import test from "node:test";
import assert from "node:assert/strict";
import { validateItemSetPayload } from "../frontend/js/services/itemsSetsService.js";
import { formatNumber, normalizeText, toWesternDigits } from "../frontend/js/utils/format.js";

const SAMPLE_ITEM_SETS = [
  { id: "s_raw", name: "مواد خام", is_active: true, notes: "" },
  { id: "s_fg", name: "منتجات تامة", is_active: true, notes: "" },
  { id: "s_pkg", name: "مواد تعبئة", is_active: true, notes: "" },
];

test("toWesternDigits & normalizeText handle Arabic numerals and extra spaces", () => {
  assert.equal(toWesternDigits("١٢٥.٥٠"), "125.50");
  assert.equal(normalizeText("  شيكارة   ٥٠   كجم "), "شيكارة ٥٠ كجم");
  assert.equal(formatNumber(1250.5, 2), "1,250.5");
});

test("validateItemSetPayload enforces required fields, lengths, and uniqueness", () => {
  assert.ok(validateItemSetPayload({
    name: "   ",
    notes: "",
  }, SAMPLE_ITEM_SETS));

  assert.match(validateItemSetPayload({
    name: "أ".repeat(121),
    notes: "",
  }, SAMPLE_ITEM_SETS), /120/);

  assert.match(validateItemSetPayload({
    name: "فئة بملاحظة طويلة",
    notes: "م".repeat(501),
  }, SAMPLE_ITEM_SETS), /500/);

  assert.match(validateItemSetPayload({
    name: "  مواد خام  ",
    notes: "",
  }, SAMPLE_ITEM_SETS), /بنفس الاسم/);

  // Editing an existing item set with its own name is allowed
  assert.equal(validateItemSetPayload({
    name: "مواد خام",
    notes: "ملاحظة محدثة",
  }, SAMPLE_ITEM_SETS, "s_raw"), null);

  // Creating a valid new item set is allowed
  assert.equal(validateItemSetPayload({
    name: "فئة مستلزمات",
    is_active: true,
    notes: "تعبئة الخامات",
  }, SAMPLE_ITEM_SETS), null);
});
