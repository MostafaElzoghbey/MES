/// <reference path="../pb_data/types.d.ts" />

/**
 * Shared fail-closed helpers for scanning `productionDetails` recipe line
 * references from delete/update guards.
 *
 * Loaded via `require(`${__hooks}/productionDetailRefs.js`)` inside hook
 * callbacks because PocketBase Goja executes callbacks in isolated VM pools.
 */

function isNotFoundError(err) {
  const msg = String((err && err.message) || err || "").toLowerCase();
  return (
    msg.includes("no rows")
    || msg.includes("not found")
    || msg.includes("wasn't found")
    || msg.includes("doesn't exist")
  );
}

function findProductionDetailsCollection() {
  try {
    return $app.findCollectionByNameOrId("productionDetails") || null;
  } catch (err) {
    if (isNotFoundError(err)) return null;
    throw err;
  }
}

function parseRecipeFieldLines(rec, fieldName) {
  const rawStr = String(rec.getString(fieldName) || "").trim();
  let parsed = [];
  if (rawStr) {
    try {
      parsed = JSON.parse(rawStr);
    } catch (err) {
      const recipeName = String(rec.getString("name") || rec.id || "").trim();
      throw new BadRequestError(
        `تعذر التحقق من مراجع وصفة التصنيع "${recipeName}" لأن حقل "${fieldName}" تالف وغير قابل للقراءة.`
      );
    }
  } else {
    const rawVal = rec.get(fieldName);
    if (rawVal === null || rawVal === undefined || rawVal === "") {
      return [];
    }
    parsed = rawVal;
  }
  if (!Array.isArray(parsed)) {
    const recipeName = String(rec.getString("name") || rec.id || "").trim();
    throw new BadRequestError(
      `تعذر التحقق من مراجع وصفة التصنيع "${recipeName}" لأن صيغة حقل "${fieldName}" غير صالحة.`
    );
  }
  return parsed;
}

function getAllRecipeLines(rec) {
  return [
    ...parseRecipeFieldLines(rec, "input_items"),
    ...parseRecipeFieldLines(rec, "output_items"),
    ...parseRecipeFieldLines(rec, "packaging_items"),
  ];
}

function assertNotReferencedInRecipes(predicate, messageBuilder) {
  const pdCol = findProductionDetailsCollection();
  if (!pdCol) return;

  const recipes = $app.findAllRecords(pdCol);
  for (const pd of recipes) {
    const lines = getAllRecipeLines(pd);
    if (lines.some((line) => line && predicate(line))) {
      const recipeName = String(pd.getString("name") || "").trim().replace(/\s+/g, " ");
      throw new BadRequestError(messageBuilder(recipeName));
    }
  }
}

module.exports = {
  isNotFoundError,
  findProductionDetailsCollection,
  parseRecipeFieldLines,
  getAllRecipeLines,
  assertNotReferencedInRecipes,
};
