import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { itemsService } from "../services/itemsService.js";
import { itemsSetsService } from "../services/itemsSetsService.js";
import { itemFamiliesService } from "../services/itemFamiliesService.js";
import { unitsService } from "../services/unitsService.js";
import { uomGroupsService } from "../services/uomGroupsService.js";
import {
  itemUnitsRelationsService,
  parseNumericInput,
  parseOptionalPrice,
  validateItemUnitRelationPayload,
} from "../services/itemUnitsRelationsService.js";
import { openItemCardModal } from "../components/itemCardModal.js";
import { openUnitQuickModal } from "../components/masterQuickModals.js";
import { createInlineCreateConfig, onEntityCreated } from "../services/inlineCreateRegistry.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة علاقات الأصناف بالوحدات (Item-Unit Relations Screen).
 */
export function createItemUnitsRelationsPage(container) {
  const state = {
    relations: [],
    items: [],
    itemSets: [],
    itemFamilies: [],
    units: [],
    uomGroups: [],
    loading: true,
    error: null,
  };

  const itemFilterOptions = [];
  const itemSelectOptions = [];
  const unitFilterOptions = [];
  const unitSelectOptions = [];
  let isDestroyed = false;

  function handleMasterDataChanged(evt) {
    if (isDestroyed) return;
    const type = evt?.type || evt?.entity;
    const rec = evt?.record;
    const upsert = (arr, item) => {
      if (!item?.id) return;
      const idx = arr.findIndex((x) => x.id === item.id);
      if (idx >= 0) arr[idx] = item;
      else arr.push(item);
    };
    if (rec?.id) {
      if (type === "unit") upsert(state.units, rec);
      if (type === "item") upsert(state.items, rec);
      if (type === "itemSet") upsert(state.itemSets, rec);
      if (type === "itemFamily") upsert(state.itemFamilies, rec);
      if (type === "uomGroup") upsert(state.uomGroups, rec);
      if (type === "itemUnitRelation") upsert(state.relations, rec);
    }
    const rels = Array.isArray(evt?.relations)
      ? evt.relations
      : Array.isArray(evt?.meta?.relations)
        ? evt.meta.relations
        : null;
    if (type === "item" && rec?.id && rels) {
      state.relations = state.relations.filter((rel) => rel.item !== rec.id);
    }
    for (const rel of rels || []) upsert(state.relations, rel);
    syncSelectOptions();
    if (slotsMounted && !isDestroyed) render();
  }

  const unsubEntityCreated = onEntityCreated((evt) => {
    if (isDestroyed || !container.isConnected) {
      unsubEntityCreated();
      return;
    }
    handleMasterDataChanged(evt);
  });

  function getItemName(rel) {
    if (!rel) return "—";
    if (rel.expand?.item?.name) return rel.expand.item.name;
    const found = state.items.find((i) => i.id === rel.item);
    return found ? found.name : "—";
  }

  function getUnitName(rel) {
    if (!rel) return "—";
    if (rel.expand?.unit?.name) return rel.expand.unit.name;
    const found = state.units.find((u) => u.id === rel.unit);
    return found ? found.name : "—";
  }

  function formatOptionalPriceDisplay(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return "—";
    return formatNumber(num, 2);
  }

  function syncSelectOptions() {
    itemFilterOptions.length = 0;
    itemSelectOptions.length = 0;
    unitFilterOptions.length = 0;
    unitSelectOptions.length = 0;

    for (const item of state.items) {
      itemFilterOptions.push({ value: item.id, label: item.name });
      if (item.is_active !== false) {
        itemSelectOptions.push({ value: item.id, label: item.name });
      }
    }

    for (const unit of state.units) {
      unitFilterOptions.push({ value: unit.id, label: unit.name });
      if (unit.is_active !== false) {
        unitSelectOptions.push({ value: unit.id, label: unit.name });
      }
    }
  }

  async function loadRelations() {
    const savedY = window.scrollY;
    const isInitialLoad = state.relations.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      const [relations, items, units, itemSets, itemFamilies, uomGroups] = await Promise.all([
        itemUnitsRelationsService.list(),
        itemsService.list(),
        unitsService.list(),
        itemsSetsService.list(),
        itemFamiliesService.list(),
        uomGroupsService.list(),
      ]);
      state.relations = relations;
      state.items = items;
      state.units = units;
      state.itemSets = itemSets;
      state.itemFamilies = itemFamilies;
      state.uomGroups = uomGroups;
      syncSelectOptions();
    } catch (err) {
      state.error = err.message || "تعذر تحميل بيانات وحدات الأصناف.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const relationColumns = [
    {
      key: "item",
      label: "اسم الصنف",
      type: "enum",
      required: true,
      aliases: ["الصنف", "اسم الصنف", "item", "item_name"],
      accessor: (rel) => getItemName(rel),
      filterValue: (rel) => rel.item,
      sortValue: (rel) => getItemName(rel),
      exportValue: (rel) => getItemName(rel),
      filterOptions: itemFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (rel) => el("div", { className: "table-primary-cell" }, [
        el("strong", { text: getItemName(rel) }),
      ]),
    },
    {
      key: "unit",
      label: "الوحدة",
      type: "enum",
      required: true,
      aliases: ["الوحدة", "وحدة القياس", "unit", "unit_name"],
      accessor: (rel) => getUnitName(rel),
      filterValue: (rel) => rel.unit,
      sortValue: (rel) => getUnitName(rel),
      exportValue: (rel) => getUnitName(rel),
      filterOptions: unitFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rel) =>
        rel.unit
          ? el("span", { className: "item-type-pill", text: getUnitName(rel) })
          : el("span", { className: "badge badge-inactive-inline", text: "غير معينة" }),
    },
    {
      key: "is_base",
      label: "النوع",
      type: "boolean",
      aliases: ["أساسي", "أساسية", "وحدة أساسية", "is_base", "base", "نوع الوحدة"],
      defaultValue: false,
      quickFilter: true,
      quickFilterAllLabel: "الكل (أساسي/فرعي/غير معين)",
      sortable: true,
      filterable: true,
      searchable: false,
      exportLabels: ["أساسية", "فرعية"],
      filterValue: (rel) => {
        if (!normalizeText(rel.unit)) return "unassigned";
        return rel.is_base ? "base" : "sub";
      },
      filterOptions: [
        { value: "base", label: "وحدة أساسية" },
        { value: "sub", label: "وحدة فرعية" },
        { value: "unassigned", label: "غير معين" },
      ],
      renderCell: (rel) =>
        el("span", {
          className: `badge ${rel.is_base ? "badge-success" : "badge-neutral"}`,
          text: rel.is_base ? "أساسية" : "فرعية",
        }),
    },
    {
      key: "conversion_factor",
      label: "معامل التحويل",
      type: "number",
      required: true,
      aliases: ["معامل التحويل", "التحويل", "conversion_factor", "factor"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num item-weight-cell",
          text: formatNumber(rel.conversion_factor ?? 1, 6),
        }),
    },
    {
      key: "purchase_price",
      label: "سعر الشراء",
      type: "number",
      required: false,
      aliases: ["سعر الشراء", "الشراء", "purchase_price", "cost"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num",
          text: formatOptionalPriceDisplay(rel.purchase_price),
        }),
    },
    {
      key: "retail_price",
      label: "سعر قطاعي",
      type: "number",
      required: false,
      aliases: ["سعر البيع قطاعي", "سعر قطاعي", "قطاعي", "retail_price", "retail"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num",
          text: formatOptionalPriceDisplay(rel.retail_price),
        }),
    },
    {
      key: "wholesale_price",
      label: "سعر جملة",
      type: "number",
      required: false,
      aliases: ["سعر البيع جملة", "سعر جملة", "جملة", "wholesale_price", "wholesale"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num",
          text: formatOptionalPriceDisplay(rel.wholesale_price),
        }),
    },
    {
      key: "special_price",
      label: "سعر خاص",
      type: "number",
      required: false,
      aliases: ["سعر خاص", "خاص", "special_price", "special"],
      sortable: true,
      filterable: true,
      searchable: false,
      renderCell: (rel) =>
        el("span", {
          className: "ltr-num",
          text: formatOptionalPriceDisplay(rel.special_price),
        }),
    },
    {
      key: "barcode",
      label: "باركود الوحدة",
      type: "text",
      required: false,
      unique: true,
      hideByDefault: true,
      aliases: ["باركود", "الباركود", "باركود الوحدة", "barcode"],
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (rel) =>
        rel.barcode
          ? el("span", { className: "ltr-num", text: rel.barcode })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      aliases: ["ملاحظات", "الوصف", "ملاحظة", "notes", "note", "remarks"],
      sortable: true,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
      renderCell: (rel) =>
        rel.notes
          ? el("span", { className: "item-set-notes-text", title: rel.notes, text: rel.notes })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
  ];

  function openRelationFormModal(existingRel = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingRel);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const isBaseEditing = Boolean(isEdit && existingRel.is_base);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, relationColumns) : null;
    const initialData = isEdit ? existingRel : isDuplicate ? duplicateInfo.draft : null;

    let submitting = false;
    let keepOpenAfterSave = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const baseInfoBanner = isBaseEditing
      ? el("div", {
          className: "bulk-info-banner",
          text: "هذه هي الوحدة الأساسية للصنف (معامل التحويل ثابت = 1 ولا يمكن حذفها أو تحويلها إلى فرعية). يمكنك تعيين أو تعديل الوحدة والأسعار والملاحظات فقط.",
        })
      : null;
    const duplicateBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ علاقة "${getItemName(duplicateFrom)}": يمكنك تغيير الوحدة أو تعديل معامل التحويل والأسعار الاسترشادية.`,
        })
      : null;

    const availableItems = () => state.items.filter(
      (i) => i.is_active !== false || i.id === initialData?.item
    );
    const toItemOptions = () =>
      availableItems().map((i) => ({
        value: i.id,
        label: i.is_active === false ? `${i.name} (معطل)` : i.name,
        searchText: `${i.item_code || ""} ${i.barcode || ""}`,
      }));

    const itemCombo = createSearchableSelect({
      options: toItemOptions(),
      value: initialData?.item || "",
      placeholder: "اختر الصنف...",
      searchPlaceholder: "ابحث باسم الصنف...",
      required: true,
      disabled: isBaseEditing,
      ariaLabel: "اسم الصنف",
      inlineCreate: isBaseEditing ? null : {
        label: "إنشاء صنف جديد",
        shortcut: "Alt+C",
        allowEditSelected: true,
        onEditSelected: ({ value }) => {
          const target = state.items.find((i) => i.id === value);
          if (!target) return;
          openItemCardModal({
            existingItem: target,
            mode: "full",
            items: state.items,
            itemSets: state.itemSets,
            itemFamilies: state.itemFamilies,
            units: state.units,
            uomGroups: state.uomGroups,
            relations: state.relations,
            onMasterDataChanged: (evt) => {
              handleMasterDataChanged(evt);
              if (evt.type === "unit") unitCombo.setOptions(toUnitOptions());
            },
            onSaved: ({ item: updatedItem, relations: updatedRels }) => {
              handleMasterDataChanged({ type: "item", record: updatedItem, relations: updatedRels });
              itemCombo.setOptions(toItemOptions(), { value: updatedItem.id });
            },
          });
        },
        onCreate: ({ query, select, trigger }) => {
          openItemCardModal({
            mode: "compact",
            initialName: query,
            initialRestoreFocus: trigger || null,
            items: state.items,
            itemSets: state.itemSets,
            itemFamilies: state.itemFamilies,
            units: state.units,
            uomGroups: state.uomGroups,
            relations: state.relations,
            onMasterDataChanged: (evt) => {
              handleMasterDataChanged(evt);
              if (evt.type === "unit") unitCombo.setOptions(toUnitOptions());
            },
            onSaved: ({ item: createdItem, relations: createdRels }) => {
              if (!state.items.some((i) => i.id === createdItem.id)) state.items.push(createdItem);
              if (Array.isArray(createdRels)) {
                for (const rel of createdRels) {
                  if (!state.relations.some((r) => r.id === rel.id)) state.relations.push(rel);
                }
              }
              syncSelectOptions();
              select.setOptions(toItemOptions(), { value: createdItem.id });
            },
            onUseExisting: (existing) => {
              select.setValue(existing.id, { emit: true });
            },
          });
        },
      },
    });

    const availableUnits = () => state.units.filter(
      (u) => u.is_active !== false || u.id === initialData?.unit
    );
    const toUnitOptions = () =>
      availableUnits().map((u) => ({
        value: u.id,
        label: u.is_active === false ? `${u.name} (معطلة)` : u.name,
      }));

    const unitCombo = createSearchableSelect({
      options: toUnitOptions(),
      value: initialData?.unit || "",
      placeholder: "اختر الوحدة...",
      searchPlaceholder: "ابحث عن وحدة...",
      required: true,
      ariaLabel: "الوحدة",
      inlineCreate: {
        label: "إضافة وحدة جديدة",
        shortcut: "Alt+C",
        allowEditSelected: true,
        onEditSelected: ({ value }) => {
          const target = state.units.find((u) => u.id === value);
          if (!target) return;
          showToast(`الوحدة المختارة: "${target.name}" (التعديل من شاشة الوحدات).`, "info", 2400);
        },
        onCreate: ({ query, select, trigger }) => {
          openUnitQuickModal({
            initialName: query,
            initialRestoreFocus: trigger || null,
            existingUnits: state.units,
            onCreated: (created) => {
              if (!state.units.some((u) => u.id === created.id)) state.units.push(created);
              syncSelectOptions();
              select.setOptions(toUnitOptions(), { value: created.id });
            },
            onUseExisting: (existing) => {
              select.setValue(existing.id, { emit: true });
            },
          });
        },
      },
    });

    const isBaseValue = isBaseEditing;

    const conversionFactorInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0.000001",
      placeholder: "مثال: 0.001 أو 24",
      value: isBaseEditing
        ? "1"
        : initialData?.conversion_factor !== undefined && initialData?.conversion_factor !== null
          ? String(initialData.conversion_factor)
          : "",
      required: true,
      disabled: isBaseEditing,
    });

    const priceInputValue = (val) => {
      const num = Number(val);
      return Number.isFinite(num) && num > 0 ? String(num) : "";
    };

    const purchasePriceInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري (استرشادي)",
      value: priceInputValue(initialData?.purchase_price),
    });

    const retailPriceInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري (استرشادي)",
      value: priceInputValue(initialData?.retail_price),
    });

    const wholesalePriceInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري (استرشادي)",
      value: priceInputValue(initialData?.wholesale_price),
    });

    const specialPriceInput = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري (استرشادي)",
      value: priceInputValue(initialData?.special_price),
    });

    const barcodeInput = el("input", {
      className: "input ltr-num",
      type: "text",
      maxLength: 80,
      placeholder: "اختياري — باركود خاص بهذه الوحدة (مثل الكرتونة)",
      value: isEdit ? (initialData?.barcode || "") : "",
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول العلاقة أو التعبئة",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة علاقة وحدة";

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      text: submitLabel,
    });
    setTooltip(saveBtn, submitLabel, "Ctrl+Enter");

    const saveAndAnotherBtn = !isEdit
      ? el("button", {
          type: "button",
          className: "btn btn-secondary",
          text: "حفظ وإضافة أخرى",
        })
      : null;
    if (saveAndAnotherBtn) {
      setTooltip(saveAndAnotherBtn, "حفظ هذه العلاقة والبدء فوراً في إضافة علاقة أخرى", "Ctrl+Shift+Enter");
    }

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          item: itemCombo.getValue(),
          unit: unitCombo.getValue(),
          is_base: isBaseValue,
          conversion_factor: isBaseEditing ? 1 : conversionFactorInput.value,
          purchase_price: purchasePriceInput.value,
          retail_price: retailPriceInput.value,
          wholesale_price: wholesalePriceInput.value,
          special_price: specialPriceInput.value,
          barcode: barcodeInput.value,
          notes: notesInput.value,
        };

        const validationError = validateItemUnitRelationPayload(
          payload,
          state.relations,
          existingRel?.id || null
        );
        if (validationError) {
          errorBanner.textContent = validationError;
          errorBanner.hidden = false;
          return;
        }

        errorBanner.hidden = true;
        submitting = true;
        saveBtn.disabled = true;
        if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = true;
        saveBtn.textContent = "جاري الحفظ...";

        try {
          if (isEdit) {
            await itemUnitsRelationsService.update(existingRel.id, payload);
            showToast("تم تحديث علاقة الصنف بالوحدة بنجاح.", "success");
            close();
          } else {
            await itemUnitsRelationsService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من العلاقة بنجاح." : "تمت إضافة علاقة الوحدة بنجاح.",
              "success"
            );
            if (keepOpenAfterSave) {
              keepOpenAfterSave = false;
              submitting = false;
              saveBtn.disabled = false;
              if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
              saveBtn.textContent = submitLabel;
              unitCombo.setValue("");
              conversionFactorInput.value = "";
              purchasePriceInput.value = "";
              retailPriceInput.value = "";
              wholesalePriceInput.value = "";
              specialPriceInput.value = "";
              barcodeInput.value = "";
              unitCombo.focus({ preventScroll: true });
              await loadRelations();
              return;
            }
            close();
          }
          await loadRelations();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ العلاقة.";
          errorBanner.hidden = false;
          submitting = false;
          saveBtn.disabled = false;
          if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
          saveBtn.textContent = submitLabel;
        }
      },
    }, [
      baseInfoBanner ? el("div", { className: "form-field form-field--full" }, [baseInfoBanner]) : null,
      duplicateBanner ? el("div", { className: "form-field form-field--full" }, [duplicateBanner]) : null,
      el("div", { className: "form-field form-field--full" }, [errorBanner]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "اسم الصنف",
          el("span", { className: "form-required", text: "*" }),
        ]),
        itemCombo.element,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "الوحدة",
          el("span", { className: "form-required", text: "*" }),
        ]),
        unitCombo.element,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "form-label" }, [
          "معامل التحويل (يقبل الكسور)",
          el("span", { className: "form-required", text: "*" }),
        ]),
        conversionFactorInput,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("div", {
          className: "form-help",
          text: "الأسعار التالية استرشادية واختيارية — يمكن إدخال أحدها أو تركها فارغة (السعر الفعلي يُسجل في الفاتورة والعمليات).",
        }),
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر الشراء (اختياري)" }),
        purchasePriceInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر البيع قطاعي (اختياري)" }),
        retailPriceInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر البيع جملة (اختياري)" }),
        wholesalePriceInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر خاص (اختياري)" }),
        specialPriceInput,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "form-label", text: "باركود الوحدة (اختياري)" }),
        barcodeInput,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "form-label", text: "ملاحظات (تكميلي)" }),
        notesInput,
      ]),
    ]);

    saveBtn.addEventListener("click", () => {
      keepOpenAfterSave = false;
      form.requestSubmit();
    });
    if (saveAndAnotherBtn) {
      saveAndAnotherBtn.addEventListener("click", () => {
        keepOpenAfterSave = true;
        form.requestSubmit();
      });
    }

    form.addEventListener("keydown", (e) => {
      if (!isEdit && matchesShortcutEvent(e, "Ctrl+Shift+Enter")) {
        e.preventDefault();
        keepOpenAfterSave = true;
        form.requestSubmit();
      }
    });

    const close = openModal({
      title: isEdit
        ? `تعديل وحدة الصنف: ${getItemName(existingRel)}`
        : isDuplicate
          ? `نسخ علاقة وحدة: ${getItemName(duplicateFrom)}`
          : "إضافة علاقة صنف بوحدة",
      variant: "form",
      eyebrow: "وحدات الأصناف ومعاملات التحويل",
      body: [form],
      footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => {
        itemCombo.destroy();
        unitCombo.destroy();
      },
    });

    if (isBaseEditing) {
      unitCombo.focus({ preventScroll: true });
    } else {
      itemCombo.focus({ preventScroll: true });
    }
  }

  async function handleDeleteRelation(rel) {
    if (rel.is_base) {
      showToast("لا يمكن حذف الوحدة الأساسية للصنف.", "error");
      return;
    }

    const confirmed = await confirmDialog({
      title: "تأكيد حذف علاقة الوحدة",
      message: `هل أنت متأكد من حذف ربط الصنف "${getItemName(rel)}" بالوحدة "${getUnitName(rel)}" نهائياً؟`,
      confirmText: "نعم، احذف العلاقة",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await itemUnitsRelationsService.remove(rel.id);
      showToast("تم حذف العلاقة بنجاح.", "success");
      await loadRelations();
    } catch (err) {
      showToast(err.message || "تعذر حذف العلاقة.", "error");
    }
  }

  function hasAnyPrice(rel) {
    return ["purchase_price", "retail_price", "wholesale_price", "special_price"].some((key) => {
      const num = Number(rel?.[key]);
      return Number.isFinite(num) && num > 0;
    });
  }

  function renderKpis() {
    const itemIds = new Set(state.items.map((i) => i.id));
    const totalItems = itemIds.size;

    const itemsWithAssignedBase = new Set();
    const itemsWithUnassignedBase = new Set();
    for (const rel of state.relations) {
      if (!rel.item || !itemIds.has(rel.item)) continue;
      if (rel.is_base) {
        if (normalizeText(rel.unit)) {
          itemsWithAssignedBase.add(rel.item);
        } else {
          itemsWithUnassignedBase.add(rel.item);
        }
      }
    }

    const assignedBaseCount = itemsWithAssignedBase.size;
    const unassignedBaseCount = itemsWithUnassignedBase.size;
    const assignedBasePercent = totalItems > 0 ? (assignedBaseCount / totalItems) * 100 : 0;
    const unassignedBasePercent = totalItems > 0 ? (unassignedBaseCount / totalItems) * 100 : 0;

    const totalRelations = state.relations.length;
    const unpricedCount = state.relations.filter((r) => !hasAnyPrice(r)).length;
    const unpricedPercent = totalRelations > 0 ? (unpricedCount / totalRelations) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "الأصناف المعين وحدتها الأساسية",
          value: `${formatNumber(assignedBasePercent, 1)}%`,
          hint: `${formatNumber(assignedBaseCount, 0)} من أصل ${formatNumber(totalItems, 0)} صنف تم تعيين وحدته الأساسية`,
          icon: "checkCircle",
          tone: "green",
          percent: assignedBasePercent,
        },
        {
          label: "أصناف بانتظار تعيين الوحدة الأساسية",
          value: formatNumber(unassignedBaseCount, 0),
          hint:
            unassignedBaseCount > 0
              ? `من أصل ${formatNumber(totalItems, 0)} صنف بحاجة لاختيار الوحدة الأساسية`
              : "جميع الأصناف تم تعيين وحدتها الأساسية",
          icon: "scale",
          tone: unassignedBaseCount > 0 ? "amber" : "green",
          percent: unassignedBasePercent,
          title: "اضغط لتصفية الجدول وعرض الوحدات غير المعينة فقط",
          onClick: () => {
            dataTable.setColumnFilter("is_base", {
              operator: "in",
              values: ["unassigned"],
            });
          },
        },
        {
          label: "علاقات بدون تسعير",
          value: formatNumber(unpricedCount, 0),
          hint: `من أصل ${formatNumber(totalRelations, 0)} علاقة بدون أي سعر استرشادي`,
          icon: "layers",
          tone: unpricedCount > 0 ? "teal" : "green",
          percent: unpricedPercent,
        },
      ],
      { ariaLabel: "ملخص علاقات الأصناف بالوحدات" }
    );
  }

  const dataTable = createDataTable({
    id: "item-units-relations",
    title: "علاقات الأصناف بالوحدات",
    icon: "scale",
    itemLabel: "علاقة وحدة",
    searchPlaceholder: "ابحث باسم الصنف أو الوحدة... (اضغط /)",
    searchInputId: "item-units-relations-search-input",
    defaultSort: null,
    columns: relationColumns,
    detailTitle: (rel) => `${getItemName(rel)} — ${rel.unit ? getUnitName(rel) : "غير معينة"}`,
    detailMeta: (rel) => `ربط وحدات الأصناف • ${rel.is_base ? "وحدة أساسية" : "وحدة فرعية"}`,
    detailHero: (rel) => ({
      label: "معامل التحويل",
      value: `× ${formatNumber(rel.conversion_factor ?? 1, 6)}`,
      sub: rel.is_base ? "الوحدة المرجعية الأساسية للصنف" : `مقابل الوحدة الأساسية للصنف`,
      asideLabel: "سعر الشراء الاسترشادي",
      asideValue: formatOptionalPriceDisplay(rel.purchase_price),
    }),
    detailFields: (rel) => [
      { label: "اسم الصنف", value: el("strong", { text: getItemName(rel) }) },
      { label: "الوحدة", value: rel.unit ? getUnitName(rel) : "غير معينة" },
      { label: "نوع الوحدة", value: rel.is_base ? "وحدة أساسية" : "وحدة فرعية" },
      {
        label: "معامل التحويل",
        value: el("span", { className: "ltr-num", text: formatNumber(rel.conversion_factor ?? 1, 6) }),
      },
      {
        label: "باركود الوحدة",
        value: rel.barcode ? el("span", { className: "ltr-num", text: rel.barcode }) : "—",
      },
      {
        label: "سعر الشراء (استرشادي)",
        value: el("span", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.purchase_price) }),
      },
      {
        label: "سعر البيع قطاعي (استرشادي)",
        value: el("span", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.retail_price) }),
      },
      {
        label: "سعر البيع جملة (استرشادي)",
        value: el("span", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.wholesale_price) }),
      },
      {
        label: "سعر خاص (استرشادي)",
        value: el("span", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.special_price) }),
      },
      { label: "الملاحظات", value: rel.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(rel.created) },
      { label: "آخر تحديث", value: formatDateTime(rel.updated) },
    ],
    getRowActions: (rel) => {
      const actions = [
        {
          id: "edit",
          label: "تعديل البيانات",
          icon: "edit",
          onSelect: () => openRelationFormModal(rel),
        },
        {
          id: "duplicate",
          label: "نسخ إلى علاقة جديدة",
          icon: "copy",
          onSelect: () => openRelationFormModal(null, { duplicateFrom: rel }),
        },
      ];
      if (!rel.is_base) {
        actions.push({
          id: "delete",
          label: "حذف العلاقة",
          icon: "trash",
          danger: true,
          dividerBefore: true,
          onSelect: () => handleDeleteRelation(rel),
        });
      }
      return actions;
    },
    renderCard: (rel, { actionMenuButton, cardCheckbox, isSelected }) =>
      el("article", {
        className: `data-card ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: getItemName(rel) }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          el("div", { className: "item-card-meta" }, [
            rel.unit
              ? el("span", { className: "item-type-pill", text: getUnitName(rel) })
              : el("span", { className: "badge badge-inactive-inline", text: "غير معينة" }),
            el("span", {
              className: `badge ${rel.is_base ? "badge-success" : "badge-neutral"}`,
              text: rel.is_base ? "أساسية" : "فرعية",
            }),
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "المعامل: " }),
              el("strong", { className: "ltr-num", text: formatNumber(rel.conversion_factor ?? 1, 6) }),
            ]),
          ]),
          el("div", { className: "item-card-meta" }, [
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "شراء: " }),
              el("strong", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.purchase_price) }),
            ]),
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "قطاعي: " }),
              el("strong", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.retail_price) }),
            ]),
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "جملة: " }),
              el("strong", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.wholesale_price) }),
            ]),
            el("span", { className: "item-weight-pill" }, [
              el("span", { text: "خاص: " }),
              el("strong", { className: "ltr-num", text: formatOptionalPriceDisplay(rel.special_price) }),
            ]),
          ]),
          rel.notes
            ? el("p", { className: "item-set-notes", text: rel.notes })
            : el("p", { className: "item-set-notes item-set-notes--empty", text: "لا توجد ملاحظات مسجلة" }),
        ]),
        el("div", { className: "data-card-footer" }, [
          el("span", { className: "item-set-notes-empty", text: rel.is_base ? "وحدة أساسية" : "وحدة فرعية" }),
          el("span", { className: "data-card-details-hint" }, [
            el("span", { text: "التفاصيل" }),
            createIcon("chevronLeft", { size: 13 }),
          ]),
        ]),
      ]),
    selectable: true,
    pagination: {
      enabled: true,
      pageSize: 10,
      pageSizeOptions: [10, 25, 50, 100],
    },
    bulkEdit: {
      fields: [
        { key: "conversion_factor", label: "معامل التحويل", type: "number" },
        { key: "purchase_price", label: "سعر الشراء (اختياري)", type: "number" },
        { key: "retail_price", label: "سعر البيع قطاعي (اختياري)", type: "number" },
        { key: "wholesale_price", label: "سعر البيع جملة (اختياري)", type: "number" },
        { key: "special_price", label: "سعر خاص (اختياري)", type: "number" },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateItemUnitRelationPayload({ ...target, ...patch }, state.relations, target.id);
        }
        if ("conversion_factor" in patch) {
          const cf = parseNumericInput(patch.conversion_factor);
          if (Number.isNaN(cf) || cf <= 0) {
            return "معامل التحويل يجب أن يكون رقماً موجباً أكبر من الصفر.";
          }
          if (selectedRows.some((r) => r.is_base) && cf !== 1) {
            return "لا يمكن تعديل معامل التحويل للوحدات الأساسية (ثابت = 1).";
          }
        }
        for (const [key, label] of [
          ["purchase_price", "سعر الشراء"],
          ["retail_price", "سعر البيع قطاعي"],
          ["wholesale_price", "سعر البيع جملة"],
          ["special_price", "سعر خاص"],
        ]) {
          if (key in patch) {
            const p = parseOptionalPrice(patch[key]);
            if (p !== null && (Number.isNaN(p) || p < 0)) {
              return `${label} يجب أن يكون رقماً موجباً أو صفراً.`;
            }
          }
        }
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const rel of selectedRows) {
          try {
            await itemUnitsRelationsService.update(rel.id, {
              item: rel.item,
              unit: rel.unit,
              is_base: Boolean(rel.is_base),
              conversion_factor: "conversion_factor" in patch ? patch.conversion_factor : rel.conversion_factor,
              purchase_price: "purchase_price" in patch ? patch.purchase_price : rel.purchase_price,
              retail_price: "retail_price" in patch ? patch.retail_price : rel.retail_price,
              wholesale_price: "wholesale_price" in patch ? patch.wholesale_price : rel.wholesale_price,
              special_price: "special_price" in patch ? patch.special_price : rel.special_price,
              barcode: rel.barcode || "",
              notes: "notes" in patch ? patch.notes : (rel.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadRelations();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث العلاقات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} علاقة وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} علاقة بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      const deletable = selectedRows.filter((rel) => !rel.is_base);
      const skippedBase = selectedRows.length - deletable.length;

      if (deletable.length === 0) {
        showToast("لا يمكن حذف الوحدات الأساسية للصنف.", "warning");
        return;
      }

      let deleted = 0;
      let failed = 0;
      for (const rel of deletable) {
        try {
          await itemUnitsRelationsService.remove(rel.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadRelations();
      const baseNote = skippedBase > 0 ? ` (تم استثناء ${formatNumber(skippedBase, 0)} وحدة أساسية لا يمكن حذفها)` : "";
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} علاقة وتعذر حذف ${formatNumber(failed, 0)}${baseNote}.`
          : `تم حذف ${formatNumber(deleted, 0)} علاقة بنجاح${baseNote}.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "item_units_relations",
      sheetName: "علاقات الأصناف بالوحدات",
      importTitle: "استيراد علاقات الأصناف بالوحدات من Excel",
      templateRows: [
        {
          item: state.items[0]?.id || "",
          unit: state.units[0]?.id || "",
          is_base: false,
          conversion_factor: 24,
          purchase_price: 25,
          retail_price: 35,
          wholesale_price: 30,
          special_price: 32,
          notes: "مثال لوحدة فرعية",
        },
      ],
      findExisting: (record, list) => {
        const itemId = normalizeText(record.item);
        const unitId = normalizeText(record.unit);
        return list.find(
          (r) => itemId && unitId && normalizeText(r.item) === itemId && normalizeText(r.unit) === unitId
        );
      },
      validateRecord: (record, list, editingId) => validateItemUnitRelationPayload(record, list, editingId),
      onCreateRow: (record) => itemUnitsRelationsService.create(record),
      onUpdateRow: (id, record) => itemUnitsRelationsService.update(id, record),
      onImportComplete: () => loadRelations(),
      missingEntities: {
        getSources: () => ({
          items: state.items,
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          uomGroups: state.uomGroups,
          units: state.units,
          itemUnitsRelations: state.relations,
        }),
        fields: [
          { key: "item", label: "اسم الصنف", entity: "item", unitFieldKey: "unit" },
          { key: "unit", label: "الوحدة", entity: "unit" },
        ],
        onEntitiesResolved: () => syncSelectOptions(),
      },
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — وحدات الأصناف الفرعية",
      missingEntities: {
        getSources: () => ({
          items: state.items,
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          uomGroups: state.uomGroups,
          units: state.units,
          itemUnitsRelations: state.relations,
        }),
        fields: [
          { key: "item", label: "اسم الصنف", entity: "item", unitFieldKey: "unit" },
          { key: "unit", label: "الوحدة", entity: "unit" },
        ],
        onEntitiesResolved: () => syncSelectOptions(),
      },
      fields: [
        {
          key: "item",
          label: "اسم الصنف",
          type: "enum",
          required: true,
          options: itemSelectOptions,
          placeholder: "اختر الصنف...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "item",
            label: "إنشاء صنف",
            allowEditSelected: true,
            getContext: () => ({
              mode: "compact",
              items: state.items,
              itemSets: state.itemSets,
              itemFamilies: state.itemFamilies,
              units: state.units,
              uomGroups: state.uomGroups,
              relations: state.relations,
              onMasterDataChanged: handleMasterDataChanged,
            }),
            onEditSelected: ({ value, select }) => {
              const target = state.items.find((i) => i.id === value);
              if (!target) return;
              openItemCardModal({
                existingItem: target,
                mode: "full",
                items: state.items,
                itemSets: state.itemSets,
                itemFamilies: state.itemFamilies,
                units: state.units,
                uomGroups: state.uomGroups,
                relations: state.relations,
                onMasterDataChanged: handleMasterDataChanged,
                onSaved: ({ item: updatedItem, relations: updatedRels }) => {
                  handleMasterDataChanged({ type: "item", record: updatedItem, relations: updatedRels });
                  select?.setValue(updatedItem.id, { emit: true });
                },
              });
            },
            onCreated: ({ record, meta, select }) => {
              if (!record?.id) return;
              if (!state.items.some((i) => i.id === record.id)) state.items.push(record);
              if (Array.isArray(meta?.relations)) {
                for (const r of meta.relations) {
                  if (!state.relations.some((x) => x.id === r.id)) state.relations.push(r);
                }
              }
              syncSelectOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        {
          key: "unit",
          label: "الوحدة",
          type: "enum",
          required: true,
          options: unitSelectOptions,
          placeholder: "اختر الوحدة...",
          inlineCreate: createInlineCreateConfig({
            entity: "unit",
            label: "إضافة وحدة",
            allowEditSelected: true,
            getContext: () => ({ units: state.units }),
            onEditSelected: ({ value }) => {
              const target = state.units.find((u) => u.id === value);
              if (target) showToast(`الوحدة المختارة: "${target.name}" (التعديل من شاشة الوحدات).`, "info", 2400);
            },
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              if (!state.units.some((u) => u.id === record.id)) state.units.push(record);
              syncSelectOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        { key: "conversion_factor", label: "معامل التحويل", type: "number", required: true, placeholder: "24" },
        { key: "purchase_price", label: "سعر الشراء", type: "number", placeholder: "اختياري" },
        { key: "retail_price", label: "سعر قطاعي", type: "number", placeholder: "اختياري" },
        { key: "wholesale_price", label: "سعر جملة", type: "number", placeholder: "اختياري" },
        { key: "special_price", label: "سعر خاص", type: "number", placeholder: "اختياري" },
        { key: "barcode", label: "باركود الوحدة", type: "text", maxLength: 80, placeholder: "اختياري" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      validate: (record, allRows) => validateItemUnitRelationPayload(record, allRows, null),
      onCreateRow: (record) => itemUnitsRelationsService.create(record),
      onComplete: () => loadRelations(),
    },
    primaryAction: {
      label: "إضافة علاقة وحدة",
      icon: "plus",
      onClick: () => openRelationFormModal(null),
    },
    onRefresh: () => loadRelations(),
    emptyTitle: "لا توجد علاقات وحدات مسجلة حتى الآن. ابدأ بربط أول صنف بوحدته.",
    emptyFilteredTitle: "لا توجد علاقات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول علاقة",
    onCreateEmpty: () => openRelationFormModal(null),
    onRetry: () => loadRelations(),
  });

  const kpiSlot = el("div", { className: "page-kpi-slot" });
  const tableSlot = el("div");
  let slotsMounted = false;

  function ensureSlots() {
    if (slotsMounted) return;
    tableSlot.replaceChildren(dataTable.element);
    container.replaceChildren(kpiSlot, tableSlot);
    slotsMounted = true;
  }

  function preserveScroll(fn) {
    const prevY = window.scrollY;
    fn();
    if (window.scrollY !== prevY) {
      window.scrollTo({ top: prevY, behavior: "instant" });
    }
  }

  function render() {
    ensureSlots();
    preserveScroll(() => {
      kpiSlot.replaceChildren(renderKpis());
      dataTable.setData(state.relations, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadRelations();
    },
    destroy() {
      isDestroyed = true;
      unsubEntityCreated();
      dataTable.destroy();
    },
  };
}
