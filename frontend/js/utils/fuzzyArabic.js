import { normalizeSearchText, normalizeText, toWesternDigits } from "./format.js";

/**
 * أدوات كشف تشابه الأسماء العربية والمصنعية (Fuzzy Duplicate Guard).
 * نقية 100% وخالية من DOM لتسهيل إعادة الاستخدام في الواجهة والاختبارات.
 *
 * قواعد الدقة الصناعية:
 * 1. تطبيع عربي قياسي (الهمزات، التاء المربوطة، الألف المقصورة، التشكيل، الأرقام العربية).
 * 2. احترام الأرقام والمقاسات: "جبن 250 جم" و"جبن 500 جم" لا يُعدّان متشابهين بشكل مضلل.
 * 3. مجموعات مرادفات الوحدات العربية لاقتراح الدمج دون دمج تلقائي صامت.
 */

export const UNIT_SYNONYM_GROUPS = [
  ["كجم", "كيلو", "كيلوجرام", "كيلو جرام", "كيلوغرام", "kg", "kilogram"],
  ["جم", "جرام", "غرام", "g", "gr", "gram"],
  ["طن", "ton", "tonne", "mt"],
  ["لتر", "ليتر", "ل", "ltr", "liter", "litre"],
  ["مل", "مليلتر", "ملي لتر", "ml"],
  ["كرتونه", "كرتون", "علبه", "صندوق", "ctn", "carton", "box"],
  ["قطعه", "حبه", "واحده", "pcs", "pc", "piece"],
  ["شيكاره", "جوال", "كيس", "bag", "sack"],
  ["جركن", "جالون", "gallon", "jerrycan"],
  ["بالته", "باليته", "طبليه", "pallet"],
  ["قسط", "قسط لبن"],
  ["صفيحه", "تنكه", "tin"],
  ["عبوه", "زجاجه", "برطمان", "jar", "bottle"],
];

const SYNONYM_KEY_TO_GROUP = new Map();
UNIT_SYNONYM_GROUPS.forEach((group, groupIdx) => {
  for (const term of group) {
    const key = compactMatchKey(term);
    if (key) SYNONYM_KEY_TO_GROUP.set(key, groupIdx);
  }
});

export function normalizeBarcodeValue(raw) {
  return toWesternDigits(String(raw ?? ""))
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
}

export function compactMatchKey(value) {
  return normalizeSearchText(value).replace(/\s+/g, "");
}

// Official plan alias
export const buildMatchKey = compactMatchKey;

function stripLeadingAl(token) {
  if (token.length > 3 && token.startsWith("ال")) {
    return token.slice(2);
  }
  return token;
}

export function extractNumericTokens(value) {
  const normalized = toWesternDigits(String(value ?? "")).replace(/\u066b/g, ".");
  const matches = normalized.match(/(?:\d+(?:\.\d+)?|\.\d+)/g);
  if (!matches) return [];
  return matches.map((m) => {
    const withZero = m.startsWith(".") ? `0${m}` : m;
    const [whole, fraction = ""] = withZero.split(".");
    const decimal = fraction.replace(/0+$/, "");
    return whole.replace(/^0+(?=\d)/, "") + (decimal ? "." + decimal : "");
  });
}

function tokenizeNormalized(value) {
  return normalizeText(value)
    .split(/[\s\-_/\\().,،]+/)
    .map((rawTok) => {
      const trimmed = rawTok.trim();
      if (!trimmed) return "";
      // Preserve hamza-initial lexical words (e.g. "ألبان") — only strip bare definite article "ال".
      const hasBareAl = trimmed.length > 3 && trimmed.startsWith("ال");
      const normTok = normalizeSearchText(trimmed);
      if (!normTok) return "";
      return hasBareAl ? stripLeadingAl(normTok) : normTok;
    })
    .filter(Boolean);
}

export function levenshteinDistance(a, b) {
  const s = String(a ?? "");
  const t = String(b ?? "");
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;

  const prev = new Array(t.length + 1);
  const curr = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;

  for (let i = 1; i <= s.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
    }
    for (let j = 0; j <= t.length; j++) prev[j] = curr[j];
  }
  return prev[t.length];
}

function sameNumericSignature(numsA, numsB) {
  if (numsA.length !== numsB.length) return false;
  if (numsA.length === 0) return true;
  return numsA.every((val, idx) => val === numsB[idx]);
}

function tokenJaccardSimilarity(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let overlap = 0;
  for (const tok of setA) {
    if (setB.has(tok)) overlap += 1;
  }
  const union = setA.size + setB.size - overlap;
  return union > 0 ? overlap / union : 0;
}

export function computeNameSimilarity(
  rawA,
  rawB,
  { useUnitSynonyms = false } = {}
) {
  const cleanA = normalizeText(rawA);
  const cleanB = normalizeText(rawB);
  if (!cleanA || !cleanB) {
    return { score: 0, matchType: "none", reason: "" };
  }

  if (cleanA === cleanB) {
    return { score: 1, matchType: "exact", reason: "مطابقة تامة" };
  }

  const normA = normalizeSearchText(cleanA).replace(/\u066b/g, ".").replace(/(^|[^\d.])\.(\d+)/g, "$10.$2");
  const normB = normalizeSearchText(cleanB).replace(/\u066b/g, ".").replace(/(^|[^\d.])\.(\d+)/g, "$10.$2");
  const compactA = normA.replace(/\s+/g, "");
  const compactB = normB.replace(/\s+/g, "");

  const numsA = extractNumericTokens(cleanA);
  const numsB = extractNumericTokens(cleanB);
  const numsMatch = sameNumericSignature(numsA, numsB);

  if (numsMatch && (normA === normB || compactA === compactB)) {
    return { score: 0.98, matchType: "normalized", reason: "تطابق مع اختلاف همزة أو تاء مربوطة أو مسافات" };
  }

  if (useUnitSynonyms && numsMatch) {
    const gA = SYNONYM_KEY_TO_GROUP.get(compactA);
    const gB = SYNONYM_KEY_TO_GROUP.get(compactB);
    if (gA !== undefined && gA === gB) {
      return { score: 0.94, matchType: "synonym", reason: "مرادف شائع لنفس وحدة القياس" };
    }
  }

  const maxLen = Math.max(compactA.length, compactB.length);
  const editScore = maxLen > 0 ? 1 - levenshteinDistance(compactA, compactB) / maxLen : 0;

  const tokensA = tokenizeNormalized(cleanA);
  const tokensB = tokenizeNormalized(cleanB);

  // Token-level unit synonym matching (e.g. "جبن كجم" vs "جبن كيلوجرام").
  let tokenSynonymMatched = false;
  if (useUnitSynonyms && numsMatch && tokensA.length > 0 && tokensB.length > 0) {
    const canonicalizeToken = (tok) => {
      const grp = SYNONYM_KEY_TO_GROUP.get(tok);
      return grp !== undefined ? `__syn_${grp}` : tok;
    };
    const canonA = tokensA.map(canonicalizeToken).sort();
    const canonB = tokensB.map(canonicalizeToken).sort();
    const sameExact =
      canonA.length === canonB.length
      && canonA.every((tok, i) => tok === canonB[i]);
    if (sameExact && (canonA.some((t) => t.startsWith("__syn_")) || canonB.some((t) => t.startsWith("__syn_")))) {
      tokenSynonymMatched = true;
    } else {
      const synJaccard = tokenJaccardSimilarity(canonA, canonB);
      const rawJaccard = tokenJaccardSimilarity(tokensA, tokensB);
      if (synJaccard > rawJaccard && synJaccard >= 0.72) {
        return {
          score: Math.round(Math.min(0.92, synJaccard * 0.94) * 100) / 100,
          matchType: "synonym",
          reason: "مرادف شائع لنفس وحدة القياس",
        };
      }
    }
    if (tokenSynonymMatched) {
      return { score: 0.93, matchType: "synonym", reason: "مرادف شائع لنفس وحدة القياس" };
    }
  }

  const jaccard = tokenJaccardSimilarity(tokensA, tokensB);

  let score = Math.max(editScore, jaccard * 0.96, (editScore * 0.65) + (jaccard * 0.35));

  // Penalty when numeric sizes/weights differ (e.g., 250g vs 500g, 12 vs 24).
  if ((numsA.length > 0 || numsB.length > 0) && !numsMatch) {
    score *= 0.45;
  }

  const roundedScore = Math.round(score * 100) / 100;

  // Short labels (< 3 chars) need stricter match to avoid noisy warnings.
  if (Math.min(compactA.length, compactB.length) < 3 && roundedScore < 0.9) {
    return { score: roundedScore, matchType: "none", reason: "" };
  }

  if (roundedScore >= 0.72) {
    return { score: roundedScore, matchType: "similar", reason: "اسم متقارب جداً" };
  }
  return { score: roundedScore, matchType: "none", reason: "" };
}

// Official plan alias
export const computeSimilarity = computeNameSimilarity;

/**
 * البحث عن سجلات مشابهة لاسم قيد الإنشاء داخل قائمة موجودة.
 */
export function findSimilarRecords(
  rawName,
  existingRecords = [],
  {
    getLabel = (r) => r?.name ?? "",
    getId = (r) => r?.id ?? "",
    excludeId = null,
    threshold = 0.72,
    limit = 4,
    useUnitSynonyms = false,
  } = {}
) {
  const target = normalizeText(rawName);
  if (!target || target.length < 2 || !Array.isArray(existingRecords)) return [];

  const matches = [];
  for (const record of existingRecords) {
    if (!record) continue;
    const recId = getId(record);
    if (excludeId && recId === excludeId) continue;
    const label = normalizeText(getLabel(record));
    if (!label) continue;

    const sim = computeNameSimilarity(target, label, { useUnitSynonyms });
    if (sim.score >= threshold) {
      matches.push({
        record,
        id: recId,
        label,
        score: sim.score,
        matchType: sim.matchType !== "none" ? sim.matchType : "similar",
        reason: sim.reason || "اسم متقارب",
      });
    }
  }

  return matches
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.label.localeCompare(b.label, "ar");
    })
    .slice(0, Math.max(1, limit));
}
