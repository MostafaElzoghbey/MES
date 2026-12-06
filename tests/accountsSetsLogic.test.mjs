import test from "node:test";
import assert from "node:assert/strict";
import { validateAccountSetPayload } from "../frontend/js/services/accountsSetsService.js";

const SAMPLE_ACCOUNT_SETS = [
  { id: "a_assets", name: "الأصول", is_active: true, notes: "" },
  { id: "a_liab", name: "الالتزامات", is_active: true, notes: "" },
  { id: "a_exp", name: "المصروفات", is_active: true, notes: "" },
];

test("validateAccountSetPayload enforces required fields, lengths, and uniqueness", () => {
  assert.ok(validateAccountSetPayload({
    name: "   ",
    notes: "",
  }, SAMPLE_ACCOUNT_SETS));

  assert.match(validateAccountSetPayload({
    name: "أ".repeat(121),
    notes: "",
  }, SAMPLE_ACCOUNT_SETS), /120/);

  assert.match(validateAccountSetPayload({
    name: "فئة بملاحظة طويلة",
    notes: "م".repeat(501),
  }, SAMPLE_ACCOUNT_SETS), /500/);

  assert.match(validateAccountSetPayload({
    name: "  الأصول  ",
    notes: "",
  }, SAMPLE_ACCOUNT_SETS), /بنفس الاسم/);

  // Editing an existing account set with its own name is allowed
  assert.equal(validateAccountSetPayload({
    name: "الأصول",
    notes: "ملاحظة محدثة",
  }, SAMPLE_ACCOUNT_SETS, "a_assets"), null);

  // Creating a valid new account set is allowed
  assert.equal(validateAccountSetPayload({
    name: "حسابات بنكية",
    is_active: true,
    notes: "الحسابات الجارية والودائع",
  }, SAMPLE_ACCOUNT_SETS), null);
});
