import test from "node:test";
import assert from "node:assert/strict";
import { normalizePhone, validateAccountPayload } from "../frontend/js/services/accountsService.js";

const SAMPLE_ACCOUNTS = [
  {
    id: "acc_cash",
    name: "الخزينة الرئيسية",
    account_set: "set_assets",
    contact_name: "أمين الخزينة",
    phone: "01000000001",
    address: "مقر المصنع الرئيسي",
    is_active: true,
    notes: "",
  },
  {
    id: "acc_supplier",
    name: "مزارع النيل لتوريد الألبان",
    account_set: "set_liab",
    contact_name: "أحمد عبد الرحمن",
    phone: "01012345678",
    address: "كفر الزيات",
    is_active: true,
    notes: "",
  },
];

test("validateAccountPayload enforces required fields, lengths, and uniqueness", () => {
  assert.ok(
    validateAccountPayload(
      {
        name: "   ",
        account_set: "set_assets",
        contact_name: "",
        phone: "",
        address: "",
        notes: "",
      },
      SAMPLE_ACCOUNTS
    )
  );

  assert.match(
    validateAccountPayload(
      {
        name: "أ".repeat(121),
        account_set: "set_assets",
        notes: "",
      },
      SAMPLE_ACCOUNTS
    ),
    /120/
  );

  assert.match(
    validateAccountPayload(
      {
        name: "حساب جديد",
        account_set: "",
        notes: "",
      },
      SAMPLE_ACCOUNTS
    ),
    /فئة الحساب/
  );

  assert.match(
    validateAccountPayload(
      {
        name: "حساب جديد",
        account_set: "set_assets",
        contact_name: "ع".repeat(121),
      },
      SAMPLE_ACCOUNTS
    ),
    /120/
  );

  assert.match(
    validateAccountPayload(
      {
        name: "حساب جديد",
        account_set: "set_assets",
        phone: "1".repeat(41),
      },
      SAMPLE_ACCOUNTS
    ),
    /40/
  );

  assert.match(
    validateAccountPayload(
      {
        name: "حساب جديد",
        account_set: "set_assets",
        address: "م".repeat(251),
      },
      SAMPLE_ACCOUNTS
    ),
    /250/
  );

  assert.match(
    validateAccountPayload(
      {
        name: "حساب جديد",
        account_set: "set_assets",
        notes: "م".repeat(501),
      },
      SAMPLE_ACCOUNTS
    ),
    /500/
  );

  assert.match(
    validateAccountPayload(
      {
        name: "  الخزينة   الرئيسية  ",
        account_set: "set_assets",
        notes: "",
      },
      SAMPLE_ACCOUNTS
    ),
    /بنفس الاسم/
  );

  // Editing existing account with its own name is allowed
  assert.equal(
    validateAccountPayload(
      {
        name: "الخزينة الرئيسية",
        account_set: "set_assets",
        contact_name: "مسؤول الخزينة",
        phone: "٠١٠٠٠٠٠٠٠٠١",
        address: "الإدارة المالية",
        notes: "ملاحظة محدثة",
      },
      SAMPLE_ACCOUNTS,
      "acc_cash"
    ),
    null
  );

  // Creating a valid new account is allowed
  assert.equal(
    validateAccountPayload(
      {
        name: "شركة النور للتوريدات",
        account_set: "set_liab",
        contact_name: "سعيد محمود",
        phone: "٠١١٢٢٣٣٤٤٥٥",
        address: "العاشر من رمضان",
        is_active: true,
        notes: "مورد خامات",
      },
      SAMPLE_ACCOUNTS
    ),
    null
  );
});

test("normalizePhone converts Arabic digits and trims extra whitespace", () => {
  assert.equal(normalizePhone("  ٠١٠ ١٢٣٤٥٦٧٨  "), "010 12345678");
  assert.equal(normalizePhone(null), "");
});
