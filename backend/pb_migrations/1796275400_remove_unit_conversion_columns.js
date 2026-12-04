/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration 003: Remove `category`, `conversion_factor`, `allow_decimal`,
 * `decimal_places`, and `base_unit` fields from the `units` collection.
 */
migrate((app) => {
  const collection = app.findCollectionByNameOrId("units");

  collection.removeIndex("idx_units_category_active");
  collection.addIndex("idx_units_is_active", false, "is_active", "");

  collection.fields.removeByName("base_unit");
  collection.fields.removeByName("category");
  collection.fields.removeByName("conversion_factor");
  collection.fields.removeByName("allow_decimal");
  collection.fields.removeByName("decimal_places");

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("units");

  collection.removeIndex("idx_units_is_active");

  collection.fields.add(
    new SelectField({
      name: "category",
      required: false,
      maxSelect: 1,
      values: ["weight", "volume", "length", "area", "count", "time"],
    }),
    new NumberField({
      name: "conversion_factor",
      required: false,
      min: 0.000001,
      max: 1000000000,
      onlyInt: false,
    }),
    new BoolField({
      name: "allow_decimal",
      required: false,
    }),
    new NumberField({
      name: "decimal_places",
      required: false,
      min: 0,
      max: 6,
      onlyInt: true,
    }),
    new RelationField({
      name: "base_unit",
      required: false,
      collectionId: collection.id,
      cascadeDelete: false,
      minSelect: 0,
      maxSelect: 1,
    })
  );

  collection.addIndex("idx_units_category_active", false, "category, is_active", "");

  return app.save(collection);
});
