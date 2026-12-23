/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Link `productionDetails` sections dynamically to `operationTypes` relations
 * (`input_operation_type`, `output_operation_type`, `packaging_operation_type`)
 * so renaming or customizing operation types never breaks recipes or production posting.
 */
migrate((app) => {
  const pdCol = app.findCollectionByNameOrId("productionDetails");
  const opCol = app.findCollectionByNameOrId("operationTypes");
  if (!pdCol || !opCol) return;

  const ensureRelation = (fieldName) => {
    if (!pdCol.fields.getByName(fieldName)) {
      pdCol.fields.add(
        new RelationField({
          name: fieldName,
          collectionId: opCol.id,
          required: false,
          maxSelect: 1,
          minSelect: 0,
          cascadeDelete: false,
        })
      );
    }
  };

  ensureRelation("input_operation_type");
  ensureRelation("output_operation_type");
  ensureRelation("packaging_operation_type");
  app.save(pdCol);

  const allOps = app.findAllRecords(opCol);
  const findDefaultOpId = (preferredName, fallbackTone) => {
    for (const op of allOps) {
      if (op.getBool("is_active") && String(op.getString("name") || "").trim() === preferredName) {
        return op.id;
      }
    }
    for (const op of allOps) {
      if (op.getBool("is_active") && String(op.getString("tone") || "").trim() === fallbackTone) {
        return op.id;
      }
    }
    for (const op of allOps) {
      if (String(op.getString("name") || "").trim() === preferredName) {
        return op.id;
      }
    }
    for (const op of allOps) {
      if (String(op.getString("tone") || "").trim() === fallbackTone) {
        return op.id;
      }
    }
    return "";
  };

  const defaultInputOpId = findDefaultOpId("صرف خامات للإنتاج", "issue");
  const defaultOutputOpId = findDefaultOpId("إنتاج", "production");

  for (const rec of app.findAllRecords(pdCol)) {
    const inOp = String(rec.getString("input_operation_type") || "").trim() || defaultInputOpId;
    const outOp = String(rec.getString("output_operation_type") || "").trim() || defaultOutputOpId;
    const pkgOp = String(rec.getString("packaging_operation_type") || "").trim() || defaultInputOpId;

    app.db()
      .newQuery(
        "UPDATE productionDetails SET input_operation_type = {:inOp}, output_operation_type = {:outOp}, packaging_operation_type = {:pkgOp} WHERE id = {:id}"
      )
      .bind({ inOp, outOp, pkgOp, id: rec.id })
      .execute();
  }
}, (app) => {
  const pdCol = app.findCollectionByNameOrId("productionDetails");
  if (!pdCol) return;
  pdCol.fields.removeByName("input_operation_type");
  pdCol.fields.removeByName("output_operation_type");
  pdCol.fields.removeByName("packaging_operation_type");
  app.save(pdCol);
});
