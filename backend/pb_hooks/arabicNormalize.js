/// <reference path="../pb_data/types.d.ts" />

/**
 * Shared Arabic text normalization & normalized-duplicate guard for PocketBase hooks.
 * Mirrors `frontend/js/utils/format.js` `normalizeSearchText` so server and client
 * consistently reject names that collide after Arabic normalization
 * (e.g., "شيكارة" vs "شيكاره", "ألبان" vs "البان", Arabic vs Western digits, extra spaces).
 */

function normalizeText(val) {
  return String(val || "").trim().replace(/\s+/g, " ");
}

function toWesternDigits(val) {
  return String(val || "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function normalizeSearchKey(value) {
  return normalizeText(toWesternDigits(String(value || "")))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ء/g, "")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}

/**
 * Throws BadRequestError if another record in `collectionName` has the same
 * normalized Arabic name (excluding literal exact match which DB unique index handles too).
 */
function assertUniqueNormalizedName(appInstance, collectionName, candidateName, excludeId, entityLabel) {
  const cleanName = normalizeText(candidateName);
  const candidateKey = normalizeSearchKey(cleanName);
  if (!candidateKey) return;

  let records = [];
  try {
    records = appInstance.findAllRecords(collectionName);
  } catch (err) {
    const msg = String((err && err.message) || err || "").toLowerCase();
    const missingCol =
      msg.includes("no rows")
      || msg.includes("not found")
      || msg.includes("wasn't found")
      || msg.includes("doesn't exist");
    if (missingCol) return;
    throw new BadRequestError(`تعذر التحقق من عدم تكرار اسم ${entityLabel} بسبب خطأ في قاعدة البيانات.`);
  }

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    if (excludeId && rec.id === excludeId) continue;
    const existingName = normalizeText(rec.getString("name"));
    if (!existingName) continue;
    if (normalizeSearchKey(existingName) === candidateKey) {
      throw new BadRequestError(
        `يوجد ${entityLabel} مسجل بالفعل باسم مطابق بعد التطبيع (${existingName}).`
      );
    }
  }
}

module.exports = {
  normalizeText,
  toWesternDigits,
  normalizeSearchKey,
  assertUniqueNormalizedName,
};
