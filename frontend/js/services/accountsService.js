import { pbClient } from "../api/pbClient.js";
import { normalizeSearchText, normalizeText, toWesternDigits } from "../utils/format.js";

/**
 * خدمة إدارة الحسابات (Accounts).
 */

export function normalizePhone(value) {
  if (value === null || value === undefined) return "";
  return normalizeText(toWesternDigits(String(value)));
}

export function validateAccountPayload(payload, allAccounts = [], editingId = null) {
  const name = normalizeText(payload.name);
  const accountSet = normalizeText(payload.account_set);
  const contactName = normalizeText(payload.contact_name);
  const phone = normalizePhone(payload.phone);
  const address = normalizeText(payload.address);
  const notes = normalizeText(payload.notes);

  if (!name) return "يرجى إدخال اسم الحساب.";
  if (name.length > 120) return "اسم الحساب يجب ألا يتجاوز 120 حرفاً.";
  if (!accountSet) return "يرجى اختيار فئة الحساب.";
  if (contactName.length > 120) return "اسم المسؤول يجب ألا يتجاوز 120 حرفاً.";
  if (phone.length > 40) return "رقم الهاتف يجب ألا يتجاوز 40 حرفاً.";
  if (address.length > 250) return "العنوان يجب ألا يتجاوز 250 حرفاً.";
  if (notes.length > 500) return "الملاحظات يجب ألا تتجاوز 500 حرف.";

  const duplicateName = allAccounts.find(
    (account) => account.id !== editingId && normalizeText(account.name) === name
  );
  if (duplicateName) return `يوجد حساب مسجل بالفعل بنفس الاسم (${name}).`;

  const nameNormKey = normalizeSearchText(name);
  const normalizedDup = allAccounts.find(
    (account) => account.id !== editingId && normalizeSearchText(account.name) === nameNormKey
  );
  if (normalizedDup) {
    return `يوجد حساب مسجل بالفعل باسم مطابق بعد التطبيع (${normalizedDup.name}).`;
  }

  return null;
}

export const accountsService = {
  async list() {
    return pbClient.listAll("accounts", {
      sort: "-updated",
      expand: "account_set",
    });
  },

  async create(data) {
    return pbClient.create("accounts", {
      name: normalizeText(data.name),
      account_set: normalizeText(data.account_set),
      contact_name: normalizeText(data.contact_name),
      phone: normalizePhone(data.phone),
      address: normalizeText(data.address),
      is_active: data.is_active !== false,
      notes: normalizeText(data.notes),
    });
  },

  async update(id, data) {
    return pbClient.update("accounts", id, {
      name: normalizeText(data.name),
      account_set: normalizeText(data.account_set),
      contact_name: normalizeText(data.contact_name),
      phone: normalizePhone(data.phone),
      address: normalizeText(data.address),
      is_active: Boolean(data.is_active),
      notes: normalizeText(data.notes),
    });
  },

  async toggleActive(account) {
    return pbClient.update("accounts", account.id, {
      is_active: !account.is_active,
    });
  },

  async remove(id) {
    return pbClient.remove("accounts", id);
  },
};
