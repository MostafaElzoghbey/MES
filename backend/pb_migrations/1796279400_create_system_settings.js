/// <reference path="../pb_data/types.d.ts" />

/**
 * Migration: Create `systemSettings` collection to persist global UI/UX preferences
 * (modal presentation style, theme, KPI default visibility, shortcut hints, and
 * details row navigation) and seed the singleton `"default"` record.
 */
migrate((app) => {
  let collection = (() => {
    try {
      return app.findCollectionByNameOrId("systemSettings");
    } catch (_) {
      return null;
    }
  })();

  if (!collection) {
    collection = new Collection({
      id: "pbc_mes_sysset1",
      name: "systemSettings",
      type: "base",
      listRule: "",
      viewRule: "",
      createRule: "",
      updateRule: "",
      deleteRule: null,
      indexes: [
        "CREATE UNIQUE INDEX idx_system_settings_key ON systemSettings (key)",
      ],
      fields: [
        {
          name: "key",
          type: "text",
          required: true,
          presentable: true,
          min: 1,
          max: 60,
        },
        {
          name: "modal_style",
          type: "select",
          required: true,
          maxSelect: 1,
          values: [
            "side-drawer",
            "executive-dialog",
            "split-receipt",
            "compact-workbench",
          ],
        },
        {
          name: "theme_id",
          type: "select",
          required: true,
          maxSelect: 1,
          values: [
            "industrial-teal",
            "executive-royal",
            "emerald-slate",
            "warm-sand",
            "crystal-indigo",
            "midnight-dark",
            "obsidian-amber",
          ],
        },
        {
          name: "kpis_visible_default",
          type: "bool",
          required: false,
        },
        {
          name: "show_shortcut_hints",
          type: "bool",
          required: false,
        },
        {
          name: "enable_row_navigation",
          type: "bool",
          required: false,
        },
        {
          name: "updated",
          type: "autodate",
          onCreate: true,
          onUpdate: true,
        },
      ],
    });
    app.save(collection);
  }

  let existingDefault = null;
  try {
    existingDefault = app.findFirstRecordByData("systemSettings", "key", "default");
  } catch (_) {
    existingDefault = null;
  }

  if (!existingDefault) {
    const record = new Record(collection);
    record.set("key", "default");
    record.set("modal_style", "executive-dialog");
    record.set("theme_id", "industrial-teal");
    record.set("kpis_visible_default", false);
    record.set("show_shortcut_hints", true);
    record.set("enable_row_navigation", true);
    app.save(record);
  }
}, (app) => {
  try {
    const collection = app.findCollectionByNameOrId("systemSettings");
    if (collection) return app.delete(collection);
  } catch (_) {
    // already absent
  }
});
