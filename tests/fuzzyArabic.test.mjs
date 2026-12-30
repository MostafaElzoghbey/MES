import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMatchKey,
  compactMatchKey,
  computeNameSimilarity,
  computeSimilarity,
  extractNumericTokens,
  findSimilarRecords,
  normalizeBarcodeValue,
} from "../frontend/js/utils/fuzzyArabic.js";

test("normalizeBarcodeValue converts Arabic digits and trims control chars", () => {
  assert.equal(normalizeBarcodeValue(" ٦٢٢١٢٣٤٥٦٧٨٩٠\n"), "6221234567890");
  assert.equal(normalizeBarcodeValue("  SKU-۰۱۲  "), "SKU-012");
  assert.equal(normalizeBarcodeValue(""), "");
});

test("computeNameSimilarity handles Arabic variants, spacing, and unit synonyms", () => {
  assert.equal(computeNameSimilarity("شيكارة", "شيكارة").matchType, "exact");
  assert.equal(computeNameSimilarity("شيكارة", "شيكاره").matchType, "normalized");
  assert.equal(computeNameSimilarity("كيلو جرام", "كيلوجرام").matchType, "normalized");
  assert.equal(computeNameSimilarity("ألبان طازجة", "البان طازجه").matchType, "normalized");
  assert.equal(computeNameSimilarity("كجم", "كيلوجرام", { useUnitSynonyms: true }).matchType, "synonym");
  assert.equal(computeNameSimilarity("كرتونة", "كرتون", { useUnitSynonyms: true }).matchType, "synonym");
  assert.equal(computeNameSimilarity("كجم", "لتر", { useUnitSynonyms: true }).matchType, "none");
});

test("numeric token mismatch prevents false duplicate warnings for different package sizes", () => {
  assert.deepEqual(extractNumericTokens("جبن أبيض ٢٥٠ جم"), ["250"]);
  const diffSize = computeNameSimilarity("جبن أبيض 250 جم", "جبن أبيض 500 جم");
  assert.equal(diffSize.matchType, "none", "250g and 500g items must not be flagged as duplicates");

  const sameSize = computeNameSimilarity("جبن أبيض 500 جم", "جبن ابيض ٥٠٠ جم");
  assert.equal(sameSize.matchType, "normalized", "Same numeric weight with Arabic variant should warn");
});

test("findSimilarRecords ranks closest matches and respects excludeId and threshold", () => {
  const units = [
    { id: "u1", name: "كيلوجرام" },
    { id: "u2", name: "جرام" },
    { id: "u3", name: "كرتونة 24" },
    { id: "u4", name: "كرتونة 12" },
    { id: "u5", name: "شيكارة 50 كجم" },
  ];

  const synMatches = findSimilarRecords("كيلو", units, { useUnitSynonyms: true });
  assert.ok(synMatches.length >= 1);
  assert.equal(synMatches[0].id, "u1");

  const excluded = findSimilarRecords("كيلوجرام", units, { excludeId: "u1", useUnitSynonyms: true });
  assert.ok(!excluded.some((m) => m.id === "u1"));

  const diffCount = findSimilarRecords("كرتونة 36", units, { useUnitSynonyms: true });
  assert.equal(diffCount.length, 0, "Different numeric carton size should not warn");
});

test("buildMatchKey/computeSimilarity aliases, low threshold filtering, and token-level unit synonyms work", () => {
  assert.equal(buildMatchKey, compactMatchKey);
  assert.equal(computeSimilarity, computeNameSimilarity);
  assert.equal(buildMatchKey("شيكارة ٥٠"), buildMatchKey("شيكاره 50"));

  // Token-level unit synonym inside multi-word names
  const tokenSyn = computeSimilarity("جبن كجم", "جبن كيلوجرام", { useUnitSynonyms: true });
  assert.equal(tokenSyn.matchType, "synonym");
  assert.ok(tokenSyn.score >= 0.85, `Expected high synonym score, got ${tokenSyn.score}`);

  // Threshold below 0.72 actually returns matches when score >= threshold
  const records = [{ id: "1", name: "مخزن التغليف" }, { id: "2", name: "خامات أخرى" }];
  const looseMatches = findSimilarRecords("مخزن التبريد", records, { threshold: 0.4 });
  assert.ok(looseMatches.some((m) => m.id === "1"), "Lower threshold should include partial Arabic matches");
  const strictMatches = findSimilarRecords("مخزن التبريد", records, { threshold: 0.85 });
  assert.equal(strictMatches.length, 0, "High threshold should exclude distant matches");
});
