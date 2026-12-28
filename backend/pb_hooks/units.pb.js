/// <reference path="../pb_data/types.d.ts" />

/**
 * Server-side business validation rules for `units`.
 */

onRecordValidate((e) => {
  const record = e.record;
  if (!record) return e.next();

  const normalizeText = (val) => String(val || "").trim().replace(/\s+/g, " ");

  const name = normalizeText(record.getString("name"));
  const notes = normalizeText(record.getString("notes"));

  if (!name) {
    throw new BadRequestError("اسم الوحدة مطلوب ولا يمكن أن يكون فارغاً.");
  }

  const origForName = record.isNew() ? null : record.original();
  const nameChanged = record.isNew() || !origForName || normalizeText(origForName.getString("name")) !== name;
  if (nameChanged) {
    const { assertUniqueNormalizedName } = require(`${__hooks}/arabicNormalize.js`);
    assertUniqueNormalizedName($app, "units", name, record.id || "", "وحدة قياس");
  }

  record.set("name", name);
  record.set("notes", notes);

  return e.next();
}, "units");

onRecordDelete((e) => {
  const record = e.record;
  if (!record) return e.next();

  let relCol = null;
  try {
    relCol = $app.findCollectionByNameOrId("itemUnitsRelations");
  } catch (_) {
    return e.next();
  }
  if (!relCol) return e.next();

  const linkedRelations = $app.findRecordsByFilter(
    "itemUnitsRelations",
    "unit = {:unit}",
    "",
    1,
    0,
    { unit: record.id }
  );

  if (linkedRelations.length > 0) {
    throw new BadRequestError("لا يمكن حذف وحدة القياس لأنها مستخدمة في علاقات الأصناف بالوحدات.");
  }

  try {
    const reorderCol = $app.findCollectionByNameOrId("reorderLevels");
    if (reorderCol) {
      const linkedReorders = $app.findRecordsByFilter(
        "reorderLevels",
        "unit = {:unit}",
        "",
        1,
        0,
        { unit: record.id }
      );
      if (linkedReorders.length > 0) {
        throw new BadRequestError("لا يمكن حذف وحدة القياس لأنها مستخدمة في جدول حدود الطلب.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  try {
    const txCol = $app.findCollectionByNameOrId("dailyTransactions");
    if (txCol) {
      const linkedTx = $app.findRecordsByFilter(
        "dailyTransactions",
        "unit = {:unit}",
        "",
        1,
        0,
        { unit: record.id }
      );
      if (linkedTx.length > 0) {
        throw new BadRequestError("لا يمكن حذف وحدة القياس لأنها مستخدمة في جدول الحركات اليومية.");
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  const { assertNotReferencedInRecipes } = require(`${__hooks}/productionDetailRefs.js`);
  assertNotReferencedInRecipes(
    (l) => String(l.unit || "").trim() === record.id,
    (recipeName) => `لا يمكن حذف وحدة القياس لأنها مستخدمة في وصفة التصنيع "${recipeName}".`
  );

  try {
    const uomCol = $app.findCollectionByNameOrId("uomGroups");
    if (uomCol) {
      const allGroups = $app.findAllRecords(uomCol);
      for (const grp of allGroups) {
        if (String(grp.getString("base_unit") || "").trim() === record.id) {
          throw new BadRequestError(
            `لا يمكن حذف وحدة القياس لأنها الوحدة الأساسية في قالب الوحدات "${grp.getString("name")}".`
          );
        }
        const rawSub = String(grp.getString("sub_units") || "").trim();
        if (rawSub) {
          let subList = [];
          try {
            subList = JSON.parse(rawSub);
          } catch (_) {
            subList = [];
          }
          if (
            Array.isArray(subList)
            && subList.some((entry) => entry && String(entry.unit || "").trim() === record.id)
          ) {
            throw new BadRequestError(
              `لا يمكن حذف وحدة القياس لأنها مستخدمة في قالب الوحدات "${grp.getString("name")}".`
            );
          }
        }
      }
    }
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
  }

  return e.next();
}, "units");
