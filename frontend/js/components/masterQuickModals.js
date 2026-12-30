import { clearChildren, el } from "../utils/dom.js";
import { formatNumber, normalizeText } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { unitsService, validateUnitPayload } from "../services/unitsService.js";
import { itemsSetsService, validateItemSetPayload } from "../services/itemsSetsService.js";
import { itemFamiliesService, validateItemFamilyPayload } from "../services/itemFamiliesService.js";
import { parseSubUnits, uomGroupsService, validateUomGroupPayload } from "../services/uomGroupsService.js";
import { accountsSetsService, isStockHoldingAccountSet, validateAccountSetPayload } from "../services/accountsSetsService.js";
import { accountsService, validateAccountPayload } from "../services/accountsService.js";
import { productionLinesService, validateProductionLinePayload } from "../services/productionLinesService.js";
import { itemUnitsRelationsService, validateItemUnitRelationPayload } from "../services/itemUnitsRelationsService.js";
import {
  DEFAULT_PRICE_LIST_CHOICES,
  OPERATION_TONES,
  filterAccountsByAllowedSetIds,
  operationTypesService,
  validateOperationTypePayload,
} from "../services/operationTypesService.js";
import { createDuplicateWarningBanner } from "./duplicateWarningBanner.js";
import { openModal } from "./modal.js";
import { createMultiSelect } from "./multiSelect.js";
import { createSearchableSelect } from "./searchableSelect.js";
import { showToast } from "./toast.js";

/**
 * نوافذ الإنشاء الفوري المصغّرة (Stacked Quick-Create Modals) للكيانات المرجعية.
 * - لا تتضمن حقل `is_active` (كل سجل جديد يُنشأ مفعلاً تلقائياً وفق docs/architecture.md).
 * - تتضمن حارس تشابه الأسماء العربية مع زر "استخدام الموجود".
 * - تستخدم `stackKey` لمنع فتح نفس الكيان مرتين فوق بعض.
 */

function createFormLock(formEl) {
  let prevStates = null;
  return (busy) => {
    const controls = formEl.querySelectorAll("input, select, textarea, button");
    if (busy) {
      if (!prevStates) {
        prevStates = new Map();
        controls.forEach((ctrl) => {
          prevStates.set(ctrl, Boolean(ctrl.disabled));
          ctrl.disabled = true;
        });
      }
    } else if (prevStates) {
      controls.forEach((ctrl) => {
        if (prevStates.has(ctrl)) ctrl.disabled = prevStates.get(ctrl);
        else ctrl.disabled = false;
      });
      prevStates = null;
    }
  };
}

export function openUnitQuickModal({
  initialName = "",
  existingUnits = [],
  onCreated = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  let submitting = false;
  const errorBanner = el("div", { className: "form-error", hidden: true });

  const nameInput = el("input", {
    className: "input",
    type: "text",
    required: true,
    maxLength: 80,
    placeholder: "مثال: كيلوجرام، كرتونة، قسط لبن",
    value: initialName,
  });

  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية",
  });

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingUnits,
    useUnitSynonyms: true,
    onUseExisting: (rec) => {
      if (rec.is_active === false) {
        showToast("هذه الوحدة معطلة.", "warning");
        return;
      }
      if (!close()) return;
      if (typeof onUseExisting === "function") onUseExisting(rec);
    },
  });

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: "إضافة الوحدة",
  });

  const form = el("form", {
    className: "form-grid",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const payload = {
        name: nameInput.value,
        notes: notesInput.value,
        is_active: true,
      };
      const errMsg = validateUnitPayload(payload, existingUnits, null);
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      errorBanner.hidden = true;
      submitting = true;
      saveBtn.disabled = true;
      saveBtn.textContent = "جاري الحفظ...";
      try {
        const created = await unitsService.create(payload);
        showToast(`تمت إضافة وحدة "${created.name}" بنجاح.`, "success");
        submitting = false;
        close();
        if (typeof onCreated === "function") onCreated(created);
      } catch (err) {
        errorBanner.textContent = err.message || "تعذر إضافة الوحدة.";
        errorBanner.hidden = false;
        submitting = false;
        saveBtn.disabled = false;
        saveBtn.textContent = "إضافة الوحدة";
      }
    },
  }, [
    el("div", { className: "form-field form-field--full" }, [errorBanner]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label" }, [
        "اسم الوحدة",
        el("span", { className: "form-required", text: "*" }),
      ]),
      nameInput,
      dupBanner.element,
    ]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
      notesInput,
    ]),
  ]);

  saveBtn.addEventListener("click", () => form.requestSubmit());

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: "إضافة وحدة قياس سريعة",
    small: true,
    variant: "form",
    stackKey: "quick-create:unit",
    eyebrow: "إنشاء فوري",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn],
    onClose: () => dupBanner.destroy(),
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return close;
}

export function openItemSetQuickModal({
  initialName = "",
  existingSets = [],
  onCreated = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  let submitting = false;
  const errorBanner = el("div", { className: "form-error", hidden: true });

  const nameInput = el("input", {
    className: "input",
    type: "text",
    required: true,
    maxLength: 80,
    placeholder: "مثال: مواد خام، منتج تام، تعبئة وتغليف",
    value: initialName,
  });

  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية",
  });

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingSets,
    onUseExisting: (rec) => {
      if (rec.is_active === false) {
        showToast("هذه الفئة معطلة.", "warning");
        return;
      }
      if (!close()) return;
      if (typeof onUseExisting === "function") onUseExisting(rec);
    },
  });

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: "إضافة الفئة",
  });

  const form = el("form", {
    className: "form-grid",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const payload = {
        name: nameInput.value,
        notes: notesInput.value,
        is_active: true,
      };
      const errMsg = validateItemSetPayload(payload, existingSets, null);
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      errorBanner.hidden = true;
      submitting = true;
      saveBtn.disabled = true;
      saveBtn.textContent = "جاري الحفظ...";
      try {
        const created = await itemsSetsService.create(payload);
        showToast(`تمت إضافة فئة "${created.name}" بنجاح.`, "success");
        submitting = false;
        close();
        if (typeof onCreated === "function") onCreated(created);
      } catch (err) {
        errorBanner.textContent = err.message || "تعذر إضافة الفئة.";
        errorBanner.hidden = false;
        submitting = false;
        saveBtn.disabled = false;
        saveBtn.textContent = "إضافة الفئة";
      }
    },
  }, [
    el("div", { className: "form-field form-field--full" }, [errorBanner]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label" }, [
        "اسم فئة الصنف",
        el("span", { className: "form-required", text: "*" }),
      ]),
      nameInput,
      dupBanner.element,
    ]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
      notesInput,
    ]),
  ]);

  saveBtn.addEventListener("click", () => form.requestSubmit());

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: "إضافة فئة صنف سريعة",
    small: true,
    variant: "form",
    stackKey: "quick-create:itemSet",
    eyebrow: "إنشاء فوري",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn],
    onClose: () => dupBanner.destroy(),
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return close;
}

export function openItemFamilyQuickModal({
  initialName = "",
  existingFamilies = [],
  onCreated = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  let submitting = false;
  const errorBanner = el("div", { className: "form-error", hidden: true });

  const nameInput = el("input", {
    className: "input",
    type: "text",
    required: true,
    maxLength: 80,
    placeholder: "مثال: ألبان خام، جبن رومي، جبن شيدر",
    value: initialName,
  });

  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية",
  });

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingFamilies,
    onUseExisting: (rec) => {
      if (rec.is_active === false) {
        showToast("هذه العائلة معطلة.", "warning");
        return;
      }
      if (!close()) return;
      if (typeof onUseExisting === "function") onUseExisting(rec);
    },
  });

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: "إضافة العائلة",
  });

  const form = el("form", {
    className: "form-grid",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const payload = {
        name: nameInput.value,
        notes: notesInput.value,
        is_active: true,
      };
      const errMsg = validateItemFamilyPayload(payload, existingFamilies, null);
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      errorBanner.hidden = true;
      submitting = true;
      saveBtn.disabled = true;
      saveBtn.textContent = "جاري الحفظ...";
      try {
        const created = await itemFamiliesService.create(payload);
        showToast(`تمت إضافة عائلة "${created.name}" بنجاح.`, "success");
        submitting = false;
        close();
        if (typeof onCreated === "function") onCreated(created);
      } catch (err) {
        errorBanner.textContent = err.message || "تعذر إضافة العائلة.";
        errorBanner.hidden = false;
        submitting = false;
        saveBtn.disabled = false;
        saveBtn.textContent = "إضافة العائلة";
      }
    },
  }, [
    el("div", { className: "form-field form-field--full" }, [errorBanner]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label" }, [
        "اسم عائلة الصنف",
        el("span", { className: "form-required", text: "*" }),
      ]),
      nameInput,
      dupBanner.element,
    ]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
      notesInput,
    ]),
  ]);

  saveBtn.addEventListener("click", () => form.requestSubmit());

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: "إضافة عائلة صنف سريعة",
    small: true,
    variant: "form",
    stackKey: "quick-create:itemFamily",
    eyebrow: "إنشاء فوري",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn],
    onClose: () => dupBanner.destroy(),
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return close;
}

export function openUomGroupFormModal({
  existingGroup = null,
  duplicateFrom = null,
  initialName = "",
  existingGroups = [],
  units = [],
  onUnitCreated = null,
  onCreated = null,
  onUpdated = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  const isEdit = Boolean(existingGroup);
  const isDuplicate = Boolean(!isEdit && duplicateFrom);
  const initialData = isEdit ? existingGroup : isDuplicate ? duplicateFrom : null;

  let localUnits = Array.isArray(units) ? [...units] : [];
  let submitting = false;
  let keepOpenAfterSave = false;

  const subUnitRows = parseSubUnits(initialData?.sub_units).map((entry) => ({
    unit: normalizeText(entry?.unit || ""),
    conversion_factor: entry?.conversion_factor !== undefined && entry?.conversion_factor !== null
      ? String(entry.conversion_factor)
      : "",
    notes: normalizeText(entry?.notes || ""),
  }));

  const rowCombos = [];
  const errorBanner = el("div", { className: "form-error", hidden: true });

  const nameInput = el("input", {
    className: `input ${isDuplicate ? "input-needs-unique" : ""}`.trim(),
    type: "text",
    required: true,
    maxLength: 100,
    placeholder: "مثال: أوزان قياسية (كجم / جرام / طن)",
    value: isEdit ? existingGroup.name : isDuplicate ? "" : initialName,
  });

  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية حول استخدام القالب",
  });
  notesInput.value = initialData?.notes || "";

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingGroups,
    excludeId: existingGroup?.id || null,
    onUseExisting: !isEdit && typeof onUseExisting === "function"
      ? (rec) => {
          if (rec.is_active === false) {
            showToast("هذا القالب معطل.", "warning");
            return;
          }
          if (!close()) return;
          onUseExisting(rec);
        }
      : null,
  });

  function getUnitName(unitId) {
    const found = localUnits.find((u) => u.id === unitId);
    return found ? found.name : "";
  }

  function toUnitOptions(includeId = "") {
    return localUnits
      .filter((u) => u.is_active !== false || (includeId && u.id === includeId))
      .map((u) => ({
        value: u.id,
        label: u.is_active === false ? `${u.name} (معطلة)` : u.name,
      }));
  }

  function syncAllUnitDropdowns() {
    baseUnitCombo.setOptions(toUnitOptions(baseUnitCombo.getValue()));
    rowCombos.forEach((entry) => {
      entry.combo.setOptions(toUnitOptions(entry.combo.getValue()));
      entry.updatePreview();
    });
  }

  function registerNewUnit(newUnit) {
    if (!newUnit || !newUnit.id) return;
    if (!localUnits.some((u) => u.id === newUnit.id)) {
      localUnits.push(newUnit);
    }
    syncAllUnitDropdowns();
    if (typeof onUnitCreated === "function") onUnitCreated(newUnit);
  }

  const baseUnitCombo = createSearchableSelect({
    options: toUnitOptions(initialData?.base_unit || ""),
    value: initialData?.base_unit || "",
    placeholder: "اختر الوحدة الأساسية للقالب...",
    searchPlaceholder: "ابحث عن وحدة...",
    required: true,
    ariaLabel: "الوحدة الأساسية",
    inlineCreate: {
      label: "إضافة وحدة جديدة",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        openUnitQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingUnits: localUnits,
          onCreated: (created) => {
            registerNewUnit(created);
            select.setValue(created.id, { emit: true });
          },
          onUseExisting: (existing) => {
            select.setValue(existing.id, { emit: true });
          },
        });
      },
    },
    onChange: () => {
      rowCombos.forEach((entry) => entry.updatePreview());
    },
  });

  const subRowsContainer = el("div", { className: "ic-subunits-list" });
  const emptySubHint = el("div", {
    className: "ic-subunits-empty",
    text: "لا توجد وحدات فرعية في هذا القالب بعد (يمكنك تركه بوحدة أساسية فقط أو إضافة وحدات فرعية الآن).",
  });

  function renderSubUnitRows() {
    while (rowCombos.length > 0) {
      rowCombos.pop().combo.destroy();
    }
    clearChildren(subRowsContainer);

    if (subUnitRows.length === 0) {
      subRowsContainer.appendChild(emptySubHint);
      return;
    }

    subUnitRows.forEach((row, idx) => {
      const previewEl = el("span", { className: "ic-factor-preview" });
      const updatePreview = () => {
        const subName = getUnitName(row.unit);
        const baseName = getUnitName(baseUnitCombo.getValue());
        const num = Number(String(row.conversion_factor || "").replace(/,/g, ""));
        if (subName && baseName && Number.isFinite(num) && num > 0) {
          previewEl.textContent = `1 ${subName} = ${formatNumber(num, 6)} ${baseName}`;
          previewEl.hidden = false;
        } else {
          previewEl.hidden = true;
        }
      };

      const combo = createSearchableSelect({
        options: toUnitOptions(row.unit),
        value: row.unit,
        placeholder: "اختر وحدة فرعية...",
        searchPlaceholder: "ابحث عن وحدة...",
        ariaLabel: `الوحدة الفرعية ${idx + 1}`,
        inlineCreate: {
          label: "إضافة وحدة جديدة",
          shortcut: "Alt+C",
          onCreate: ({ query, select, trigger }) => {
            openUnitQuickModal({
              initialName: query,
              initialRestoreFocus: trigger || null,
              existingUnits: localUnits,
              onCreated: (created) => {
                registerNewUnit(created);
                row.unit = created.id;
                select.setValue(created.id, { emit: true });
              },
              onUseExisting: (existing) => {
                row.unit = existing.id;
                select.setValue(existing.id, { emit: true });
              },
            });
          },
        },
        onChange: (val) => {
          row.unit = val;
          updatePreview();
        },
      });
      rowCombos.push({ combo, updatePreview });

      const factorInput = el("input", {
        className: "input ltr-num",
        type: "number",
        step: "any",
        min: "0.000001",
        placeholder: "مثال: 24 أو 0.001",
        value: row.conversion_factor,
        "aria-label": `معامل التحويل للوحدة الفرعية ${idx + 1}`,
        onInput: () => {
          row.conversion_factor = factorInput.value;
          updatePreview();
        },
      });

      const removeBtn = el("button", {
        type: "button",
        className: "btn btn-ghost btn-icon modal-skip-enter",
        "aria-label": `حذف السطر ${idx + 1}`,
        onClick: () => {
          subUnitRows.splice(idx, 1);
          renderSubUnitRows();
        },
      }, [createIcon("trash", { size: 15 })]);

      updatePreview();

      subRowsContainer.appendChild(
        el("div", { className: "ic-subunit-row ic-subunit-row--group" }, [
          el("div", { className: "ic-subunit-grid-group" }, [
            el("div", { className: "form-field" }, [
              idx === 0 ? el("label", { className: "form-label", text: "الوحدة الفرعية" }) : null,
              combo.element,
            ]),
            el("div", { className: "form-field" }, [
              idx === 0 ? el("label", { className: "form-label", text: "معامل التحويل" }) : null,
              factorInput,
            ]),
            el("div", { className: "ic-subunit-remove-wrap" }, [removeBtn]),
          ]),
          previewEl,
        ])
      );
    });
  }

  const addSubUnitBtn = el("button", {
    type: "button",
    className: "btn btn-secondary btn-sm modal-skip-enter",
    onClick: () => {
      subUnitRows.push({ unit: "", conversion_factor: "", notes: "" });
      renderSubUnitRows();
      const lastCombo = rowCombos[rowCombos.length - 1]?.combo;
      lastCombo?.focus?.({ preventScroll: true });
    },
  }, [createIcon("plus", { size: 14 }), el("span", { text: "إضافة وحدة فرعية" })]);

  renderSubUnitRows();

  const submitLabel = isEdit
    ? "حفظ التعديلات"
    : isDuplicate
      ? "حفظ القالب الجديد"
      : "إنشاء قالب الوحدات";

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: submitLabel,
  });

  const saveAndAnotherBtn = !isEdit && !onCreated
    ? el("button", {
        type: "button",
        className: "btn btn-secondary",
        text: "حفظ وإضافة آخر",
      })
    : null;

  const form = el("form", {
    className: "form-stack",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const payload = {
        name: nameInput.value,
        base_unit: baseUnitCombo.getValue(),
        sub_units: subUnitRows,
        notes: notesInput.value,
        is_active: isEdit ? Boolean(existingGroup.is_active) : isDuplicate ? duplicateFrom.is_active !== false : true,
      };
      const errMsg = validateUomGroupPayload(payload, existingGroups, existingGroup?.id || null);
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      const lockGroupForm = createFormLock(form);
      const setGroupBusy = (busy) => {
        submitting = busy;
        saveBtn.disabled = busy;
        if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = busy;
        saveBtn.textContent = busy ? "جاري الحفظ..." : submitLabel;
        lockGroupForm(busy);
        baseUnitCombo.setDisabled(busy);
        addSubUnitBtn.disabled = busy;
        rowCombos.forEach((entry) => entry.combo?.setDisabled?.(busy));
        subRowsContainer.querySelectorAll("button").forEach((btn) => { btn.disabled = busy; });
      };
      errorBanner.hidden = true;
      setGroupBusy(true);

      try {
        if (isEdit) {
          const updated = await uomGroupsService.update(existingGroup.id, payload);
          showToast(`تم تحديث قالب "${updated.name}" بنجاح.`, "success");
          submitting = false;
          close();
          if (typeof onUpdated === "function") onUpdated(updated);
        } else {
          const created = await uomGroupsService.create(payload);
          showToast(`تم إنشاء قالب "${created.name}" بنجاح.`, "success");
          if (keepOpenAfterSave) {
            keepOpenAfterSave = false;
            setGroupBusy(false);
            nameInput.value = "";
            notesInput.value = "";
            subUnitRows.length = 0;
            renderSubUnitRows();
            if (typeof onCreated === "function") onCreated(created, { keepOpen: true });
            nameInput.focus({ preventScroll: true });
            return;
          }
          submitting = false;
          close();
          if (typeof onCreated === "function") onCreated(created, { keepOpen: false });
        }
      } catch (err) {
        keepOpenAfterSave = false;
        errorBanner.textContent = err.message || "تعذر حفظ قالب الوحدات.";
        errorBanner.hidden = false;
        setGroupBusy(false);
      }
    },
  }, [
    errorBanner,
    el("section", { className: "form-section" }, [
      el("div", { className: "form-section-title" }, [
        el("span", { className: "form-section-num", text: "1" }),
        el("span", { text: "تعريف القالب والوحدة الأساسية" }),
      ]),
      el("div", { className: "form-row-2" }, [
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            "اسم قالب الوحدات",
            el("span", { className: "form-required", text: "*" }),
          ]),
          nameInput,
          dupBanner.element,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            "الوحدة الأساسية (معامل = 1)",
            el("span", { className: "form-required", text: "*" }),
          ]),
          baseUnitCombo.element,
        ]),
      ]),
    ]),
    el("section", { className: "form-section" }, [
      el("div", { className: "form-section-head" }, [
        el("div", { className: "form-section-title" }, [
          el("span", { className: "form-section-num", text: "2" }),
          el("span", { text: "الوحدات الفرعية ومعاملات التحويل" }),
        ]),
        addSubUnitBtn,
      ]),
      el("p", {
        className: "form-help",
        text: "تطبيق القالب على أي صنف ينسخ هذه الوحدات إليه؛ تعديل القالب لاحقاً لا يغيّر معاملات الأصناف السابقة.",
      }),
      subRowsContainer,
    ]),
    el("div", { className: "form-field" }, [
      el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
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
    if (!isEdit && saveAndAnotherBtn && matchesShortcutEvent(e, "Ctrl+Shift+Enter")) {
      e.preventDefault();
      keepOpenAfterSave = true;
      form.requestSubmit();
    }
  });

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: isEdit
      ? `تعديل قالب الوحدات: ${existingGroup.name}`
      : isDuplicate
        ? `نسخ قالب الوحدات: ${duplicateFrom.name}`
        : "إنشاء قالب وحدات قياس جديد",
    variant: "form",
    stackKey: "quick-create:uomGroup",
    eyebrow: "قوالب وحدات القياس (UoM Groups)",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
    onClose: () => {
      dupBanner.destroy();
      baseUnitCombo.destroy();
      while (rowCombos.length > 0) {
        rowCombos.pop().combo.destroy();
      }
    },
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return close;
}

export function openAccountSetQuickModal({
  initialName = "",
  existingSets = [],
  defaultStockHolding = false,
  lockStockHolding = false,
  onCreated = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  let submitting = false;
  const errorBanner = el("div", { className: "form-error", hidden: true });

  const nameInput = el("input", {
    className: "input",
    type: "text",
    required: true,
    maxLength: 120,
    placeholder: defaultStockHolding ? "مثال: مخزن فرعي، منفذ بيع" : "مثال: موردون، عملاء، مصروفات",
    value: initialName,
  });

  const stockHoldingInput = el("input", {
    type: "checkbox",
    checked: Boolean(defaultStockHolding),
    disabled: Boolean(lockStockHolding),
  });

  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية",
  });

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingSets,
    onUseExisting: (rec) => {
      if (rec.is_active === false) {
        showToast("هذه الفئة معطلة.", "warning");
        return;
      }
      if (!close()) return;
      if (typeof onUseExisting === "function") onUseExisting(rec);
    },
  });

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: "إضافة فئة الحساب",
  });

  const form = el("form", {
    className: "form-grid",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const payload = {
        name: nameInput.value,
        is_stock_holding: Boolean(stockHoldingInput.checked),
        is_active: true,
        notes: notesInput.value,
      };
      const errMsg = validateAccountSetPayload(payload, existingSets, null);
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      errorBanner.hidden = true;
      submitting = true;
      saveBtn.disabled = true;
      saveBtn.textContent = "جاري الحفظ...";
      try {
        const created = await accountsSetsService.create(payload);
        showToast(`تمت إضافة فئة الحساب "${created.name}" بنجاح.`, "success");
        submitting = false;
        close();
        if (typeof onCreated === "function") onCreated(created);
      } catch (err) {
        errorBanner.textContent = err.message || "تعذر إضافة فئة الحساب.";
        errorBanner.hidden = false;
        submitting = false;
        saveBtn.disabled = false;
        saveBtn.textContent = "إضافة فئة الحساب";
      }
    },
  }, [
    el("div", { className: "form-field form-field--full" }, [errorBanner]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label" }, [
        "اسم فئة الحساب",
        el("span", { className: "form-required", text: "*" }),
      ]),
      nameInput,
      dupBanner.element,
    ]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "op-sets-checklist__item" }, [
        stockHoldingInput,
        el("span", { text: "فئة تحمل مخزوناً (تخضع لفحص توافر الرصيد عند الصرف)" }),
      ]),
    ]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
      notesInput,
    ]),
  ]);

  saveBtn.addEventListener("click", () => form.requestSubmit());

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: "إضافة فئة حساب سريعة",
    small: true,
    variant: "form",
    stackKey: "quick-create:accountSet",
    eyebrow: "إنشاء فوري",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn],
    onClose: () => dupBanner.destroy(),
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return close;
}

export function openAccountQuickModal({
  initialName = "",
  existingAccounts = [],
  accountSets = [],
  allowedSetIds = undefined,
  onlyStockHolding = false,
  sideLabel = "",
  onAccountSetCreated = null,
  onCreated = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  const localSets = Array.isArray(accountSets) ? [...accountSets] : [];
  // Distinguish "no restriction intended" (undefined/null => open)
  // from "explicitly empty restriction" ([] => fail-closed, nothing permitted).
  const isSetRestricted = Array.isArray(allowedSetIds);
  const restrictedIds = isSetRestricted
    ? new Set(allowedSetIds.filter(Boolean))
    : null;

  function getEligibleSets() {
    return localSets.filter((s) => {
      if (s.is_active === false) return false;
      if (onlyStockHolding && !isStockHoldingAccountSet(s)) return false;
      if (restrictedIds && !restrictedIds.has(s.id)) return false;
      return true;
    });
  }

  let eligibleSets = getEligibleSets();
  const hasNoEligibleSets = eligibleSets.length === 0;
  let submitting = false;
  const errorBanner = el("div", { className: "form-error", hidden: true });
  const constraintNote = hasNoEligibleSets && (isSetRestricted || onlyStockHolding)
    ? el("div", {
        className: "form-error",
        text: isSetRestricted && restrictedIds.size === 0
          ? `لا يمكن إنشاء حساب${sideLabel ? ` لحقل "${sideLabel}"` : ""} لأن قائمة فئات الحسابات المسموحة فارغة. حدّد فئة مسموحة أولاً.`
          : onlyStockHolding
            ? "لا توجد فئات حسابات نشطة تحمل مخزوناً متاحة حالياً."
            : `لا توجد فئات حسابات نشطة مؤهلة${sideLabel ? ` لحقل "${sideLabel}"` : ""} ضمن القيد المحدد.`,
      })
    : onlyStockHolding
      ? el("div", {
          className: "bulk-info-banner",
          text: "تقييد تلقائي: تُعرض الفئات التي تحمل مخزوناً فقط (مخزن / منفذ بيع / سيارة) لتوافق حدود الطلب.",
        })
      : restrictedIds
        ? el("div", {
            className: "bulk-info-banner",
            text: `تقييد تلقائي${sideLabel ? ` لحقل "${sideLabel}"` : ""}: تُعرض الفئات المسموحة فقط لضمان ظهور الحساب الجديد فوراً داخل القائمة.`,
          })
        : null;

  const nameInput = el("input", {
    className: "input",
    type: "text",
    required: true,
    maxLength: 120,
    placeholder: onlyStockHolding ? "مثال: مخزن التعبئة الفرعي" : "مثال: شركة الأمل للتوريدات",
    value: initialName,
  });

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingAccounts,
    getMeta: (acc) => {
      const setObj = localSets.find((s) => s.id === acc.account_set);
      return setObj ? setObj.name : "";
    },
    onUseExisting: (rec) => {
      if (rec.is_active === false) {
        showToast("هذا الحساب معطل.", "warning");
        return;
      }
      // Allow reusing only if compliant with current field constraints
      if (onlyStockHolding) {
        const setObj = localSets.find((s) => s.id === rec.account_set);
        if (!isStockHoldingAccountSet(setObj)) {
          showToast("هذا الحساب موجود لكنه لا ينتمي لفئة تحمل مخزوناً.", "warning", 3500);
          return;
        }
      }
      if (restrictedIds && !restrictedIds.has(rec.account_set)) {
        showToast("هذا الحساب موجود لكنه لا ينتمي إلى الفئات المسموحة لهذا الحقل.", "warning", 3500);
        return;
      }
      if (!close()) return;
      if (typeof onUseExisting === "function") onUseExisting(rec);
    },
  });

  const toSetOptions = () =>
    getEligibleSets().map((s) => ({
      value: s.id,
      label: s.name,
      subLabel: isStockHoldingAccountSet(s) ? "يحمل مخزوناً" : "",
    }));

  const defaultSetId = eligibleSets.length === 1 ? eligibleSets[0].id : "";
  const accountSetCombo = createSearchableSelect({
    options: toSetOptions(),
    value: defaultSetId,
    placeholder: eligibleSets.length > 0 ? "اختر فئة الحساب..." : "لا توجد فئات متاحة",
    searchPlaceholder: "ابحث عن فئة حساب...",
    required: true,
    disabled: isSetRestricted && eligibleSets.length === 0,
    ariaLabel: "فئة الحساب",
    inlineCreate: isSetRestricted
      ? null
      : {
          label: "إضافة فئة حساب جديدة",
          shortcut: "Alt+C",
          onCreate: ({ query, select, trigger }) => {
            openAccountSetQuickModal({
              initialName: query,
              initialRestoreFocus: trigger || null,
              existingSets: localSets,
              defaultStockHolding: onlyStockHolding,
              lockStockHolding: onlyStockHolding,
              onCreated: (created) => {
                if (!localSets.some((s) => s.id === created.id)) localSets.push(created);
                eligibleSets = getEligibleSets();
                select.setOptions(toSetOptions(), { value: created.id });
                if (typeof onAccountSetCreated === "function") onAccountSetCreated(created);
              },
              onUseExisting: (existing) => {
                if (!onlyStockHolding || isStockHoldingAccountSet(existing)) {
                  select.setValue(existing.id, { emit: true });
                }
              },
            });
          },
        },
  });

  const contactNameInput = el("input", {
    className: "input",
    type: "text",
    maxLength: 120,
    placeholder: "اسم المسؤول (اختياري)",
  });
  const phoneInput = el("input", {
    className: "input ltr-num",
    type: "text",
    maxLength: 40,
    placeholder: "رقم الهاتف (اختياري)",
  });
  const addressInput = el("input", {
    className: "input",
    type: "text",
    maxLength: 250,
    placeholder: "العنوان (اختياري)",
  });
  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية",
  });

  let detailsExpanded = false;
  const extraDetailsWrap = el("div", { className: "form-grid ic-quick-extra", hidden: true }, [
    el("div", { className: "form-field" }, [
      el("label", { className: "form-label", text: "اسم المسؤول" }),
      contactNameInput,
    ]),
    el("div", { className: "form-field" }, [
      el("label", { className: "form-label", text: "رقم الهاتف" }),
      phoneInput,
    ]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label", text: "العنوان" }),
      addressInput,
    ]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label", text: "ملاحظات" }),
      notesInput,
    ]),
  ]);

  const toggleExtraBtn = el("button", {
    type: "button",
    className: "btn btn-ghost btn-sm ic-expand-btn modal-skip-enter",
    text: "+ بيانات إضافية (مسؤول / هاتف / عنوان / ملاحظات)",
    onClick: () => {
      detailsExpanded = !detailsExpanded;
      extraDetailsWrap.hidden = !detailsExpanded;
      toggleExtraBtn.textContent = detailsExpanded
        ? "إخفاء البيانات الإضافية"
        : "+ بيانات إضافية (مسؤول / هاتف / عنوان / ملاحظات)";
    },
  });

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: "إضافة الحساب",
    disabled: isSetRestricted && hasNoEligibleSets,
  });

  const form = el("form", {
    className: "form-stack",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      if (isSetRestricted && hasNoEligibleSets) {
        errorBanner.textContent = "لا توجد فئات حسابات مسموحة لإنشاء هذا الحساب.";
        errorBanner.hidden = false;
        return;
      }
      const payload = {
        name: nameInput.value,
        account_set: accountSetCombo.getValue(),
        contact_name: contactNameInput.value,
        phone: phoneInput.value,
        address: addressInput.value,
        notes: notesInput.value,
        is_active: true,
      };
      const errMsg = validateAccountPayload(payload, existingAccounts, null);
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      if (onlyStockHolding) {
        const chosenSet = localSets.find((s) => s.id === payload.account_set);
        if (!isStockHoldingAccountSet(chosenSet)) {
          errorBanner.textContent = "يجب اختيار فئة حساب تحمل مخزوناً.";
          errorBanner.hidden = false;
          return;
        }
      }
      if (restrictedIds && !restrictedIds.has(payload.account_set)) {
        errorBanner.textContent = "فئة الحساب المختارة غير مسموحة لهذا الحقل.";
        errorBanner.hidden = false;
        return;
      }
      const lockAccountForm = createFormLock(form);
      const setAccountBusy = (busy) => {
        submitting = busy;
        saveBtn.disabled = busy || (isSetRestricted && hasNoEligibleSets);
        saveBtn.textContent = busy ? "جاري الحفظ..." : "إضافة الحساب";
        lockAccountForm(busy);
        accountSetCombo.setDisabled(busy || (isSetRestricted && eligibleSets.length === 0));
      };
      errorBanner.hidden = true;
      setAccountBusy(true);
      try {
        const created = await accountsService.create(payload);
        const setObj = localSets.find((s) => s.id === created.account_set);
        const enriched = setObj
          ? { ...created, expand: { ...(created.expand || {}), account_set: setObj } }
          : created;
        showToast(`تمت إضافة حساب "${created.name}" بنجاح.`, "success");
        submitting = false;
        close();
        if (typeof onCreated === "function") onCreated(enriched);
      } catch (err) {
        errorBanner.textContent = err.message || "تعذر إضافة الحساب.";
        errorBanner.hidden = false;
        setAccountBusy(false);
      }
    },
  }, [
    constraintNote,
    errorBanner,
    el("div", { className: "form-row-2" }, [
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "اسم الحساب",
          el("span", { className: "form-required", text: "*" }),
        ]),
        nameInput,
        dupBanner.element,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "فئة الحساب",
          el("span", { className: "form-required", text: "*" }),
        ]),
        accountSetCombo.element,
      ]),
    ]),
    el("div", { className: "ic-compact-footer-link" }, [toggleExtraBtn]),
    extraDetailsWrap,
  ]);

  saveBtn.addEventListener("click", () => form.requestSubmit());

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: onlyStockHolding ? "إضافة مخزن / موقع مخزني جديد" : "إضافة حساب سريع",
    variant: "form",
    stackKey: "quick-create:account",
    eyebrow: "إنشاء فوري • دليل الحسابات",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn],
    onClose: () => {
      dupBanner.destroy();
      accountSetCombo.destroy();
    },
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return close;
}

export function openProductionLineQuickModal({
  initialName = "",
  existingLines = [],
  onCreated = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  let submitting = false;
  const errorBanner = el("div", { className: "form-error", hidden: true });

  const nameInput = el("input", {
    className: "input",
    type: "text",
    required: true,
    maxLength: 120,
    placeholder: "مثال: خط التعبئة الآلي",
    value: initialName,
  });

  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية",
  });

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingLines,
    onUseExisting: (rec) => {
      if (rec.is_active === false) {
        showToast("خط الإنتاج هذا معطل.", "warning");
        return;
      }
      if (!close()) return;
      if (typeof onUseExisting === "function") onUseExisting(rec);
    },
  });

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: "إضافة خط الإنتاج",
  });

  const form = el("form", {
    className: "form-grid",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const payload = {
        name: nameInput.value,
        notes: notesInput.value,
        is_active: true,
      };
      const errMsg = validateProductionLinePayload(payload, existingLines, null);
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      errorBanner.hidden = true;
      submitting = true;
      saveBtn.disabled = true;
      saveBtn.textContent = "جاري الحفظ...";
      try {
        const created = await productionLinesService.create(payload);
        showToast(`تمت إضافة خط الإنتاج "${created.name}" بنجاح.`, "success");
        submitting = false;
        close();
        if (typeof onCreated === "function") onCreated(created);
      } catch (err) {
        errorBanner.textContent = err.message || "تعذر إضافة خط الإنتاج.";
        errorBanner.hidden = false;
        submitting = false;
        saveBtn.disabled = false;
        saveBtn.textContent = "إضافة خط الإنتاج";
      }
    },
  }, [
    el("div", { className: "form-field form-field--full" }, [errorBanner]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label" }, [
        "اسم خط الإنتاج",
        el("span", { className: "form-required", text: "*" }),
      ]),
      nameInput,
      dupBanner.element,
    ]),
    el("div", { className: "form-field form-field--full" }, [
      el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
      notesInput,
    ]),
  ]);

  saveBtn.addEventListener("click", () => form.requestSubmit());

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: "إضافة خط إنتاج سريع",
    small: true,
    variant: "form",
    stackKey: "quick-create:productionLine",
    eyebrow: "إنشاء فوري",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn],
    onClose: () => dupBanner.destroy(),
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return close;
}

/**
 * نافذة ذكية لإضافة وحدة لصنف محدد:
 * - إن كان للصنف وحدة أساسية فارغة (`is_base: true && !unit`): تُحدّث كوحدة أساسية (معامل = 1).
 * - وإلا: تُنشئ علاقة وحدة فرعية جديدة لنفس الصنف (مع معامل التحويل والأسعار والباركود).
 */
export function openItemUnitQuickModal({
  item = null,
  itemId = "",
  itemName = "",
  initialUnitName = "",
  existingRelations = [],
  units = [],
  onUnitCreated = null,
  onSaved = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  const targetItemId = normalizeText(item?.id || itemId);
  const targetItemName = normalizeText(item?.name || itemName || "الصنف");
  if (!targetItemId) {
    showToast("يرجى اختيار الصنف أولاً قبل إضافة وحدة له.", "warning", 2800);
    return () => {};
  }

  const localUnits = Array.isArray(units) ? [...units] : [];
  const itemRels = (Array.isArray(existingRelations) ? existingRelations : []).filter(
    (r) => normalizeText(r.item) === targetItemId
  );
  const emptyBaseRel = itemRels.find((r) => Boolean(r.is_base) && !normalizeText(r.unit)) || null;
  const assignedBaseRel = itemRels.find((r) => Boolean(r.is_base) && normalizeText(r.unit)) || null;
  const isAssigningBase = Boolean(emptyBaseRel);

  const getUnitName = (uId) => localUnits.find((u) => u.id === uId)?.name || "";
  const assignedUnitIds = new Set(itemRels.map((r) => normalizeText(r.unit)).filter(Boolean));

  const toUnitOptions = () =>
    localUnits
      .filter((u) => u.is_active !== false && !assignedUnitIds.has(u.id))
      .map((u) => ({
        value: u.id,
        label: u.name,
      }));

  let submitting = false;
  const errorBanner = el("div", { className: "form-error", hidden: true });
  const modeNote = el("div", {
    className: "bulk-info-banner",
    text: isAssigningBase
      ? `تعيين الوحدة الأساسية للصنف "${targetItemName}" (معامل التحويل ثابت = 1).`
      : `ربط وحدة فرعية جديدة بالصنف "${targetItemName}"${assignedBaseRel ? ` (الوحدة الأساسية: ${getUnitName(assignedBaseRel.unit) || "—"})` : ""}.`,
  });

  const factorPreview = el("span", { className: "ic-factor-preview", hidden: true });

  const unitCombo = createSearchableSelect({
    options: toUnitOptions(),
    value: "",
    placeholder: "اختر الوحدة...",
    searchPlaceholder: "ابحث عن وحدة...",
    required: true,
    ariaLabel: "الوحدة",
    inlineCreate: {
      label: "إضافة وحدة جديدة",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        openUnitQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingUnits: localUnits,
          onCreated: (created) => {
            if (!localUnits.some((u) => u.id === created.id)) localUnits.push(created);
            if (typeof onUnitCreated === "function") onUnitCreated(created);
            select.setOptions(toUnitOptions(), { value: created.id });
            updatePreview();
          },
          onUseExisting: (existing) => {
            if (!assignedUnitIds.has(existing.id)) {
              select.setValue(existing.id, { emit: true });
            } else {
              showToast("هذه الوحدة مرتبطة بالفعل بهذا الصنف.", "warning", 2500);
            }
          },
        });
      },
    },
    onChange: () => updatePreview(),
  });

  const factorInput = el("input", {
    className: `input ltr-num ${isAssigningBase ? "input-readonly-auto" : ""}`.trim(),
    type: "number",
    step: "any",
    min: "0.000001",
    value: isAssigningBase ? "1" : "",
    readOnly: isAssigningBase,
    required: true,
    placeholder: "مثال: 24 أو 0.001",
    onInput: () => updatePreview(),
  });

  function updatePreview() {
    if (isAssigningBase) {
      factorPreview.hidden = true;
      return;
    }
    const subName = getUnitName(unitCombo.getValue());
    const baseName = assignedBaseRel ? getUnitName(assignedBaseRel.unit) : "";
    const num = Number(String(factorInput.value || "").replace(/,/g, ""));
    if (subName && baseName && Number.isFinite(num) && num > 0) {
      factorPreview.textContent = `1 ${subName} = ${formatNumber(num, 6)} ${baseName}`;
      factorPreview.hidden = false;
    } else {
      factorPreview.hidden = true;
    }
  }

  const purchasePriceInput = el("input", { className: "input ltr-num", type: "number", step: "any", min: "0", placeholder: "اختياري" });
  const wholesalePriceInput = el("input", { className: "input ltr-num", type: "number", step: "any", min: "0", placeholder: "اختياري" });
  const retailPriceInput = el("input", { className: "input ltr-num", type: "number", step: "any", min: "0", placeholder: "اختياري" });
  const specialPriceInput = el("input", { className: "input ltr-num", type: "number", step: "any", min: "0", placeholder: "اختياري" });
  const barcodeInput = el("input", { className: "input ltr-num", type: "text", maxLength: 80, placeholder: "باركود خاص بهذه الوحدة (اختياري)" });

  if (isAssigningBase) {
    const toOptionalPriceInput = (val) => {
      const num = Number(val);
      return Number.isFinite(num) && num > 0 ? String(num) : "";
    };
    purchasePriceInput.value = toOptionalPriceInput(emptyBaseRel.purchase_price);
    wholesalePriceInput.value = toOptionalPriceInput(emptyBaseRel.wholesale_price);
    retailPriceInput.value = toOptionalPriceInput(emptyBaseRel.retail_price);
    specialPriceInput.value = toOptionalPriceInput(emptyBaseRel.special_price);
    barcodeInput.value = emptyBaseRel.barcode || "";
  }

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: isAssigningBase ? "تعيين الوحدة الأساسية" : "ربط الوحدة بالصنف",
  });

  const form = el("form", {
    className: "form-stack",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const payload = {
        item: targetItemId,
        unit: unitCombo.getValue(),
        is_base: isAssigningBase,
        conversion_factor: isAssigningBase ? 1 : factorInput.value,
        purchase_price: purchasePriceInput.value,
        wholesale_price: wholesalePriceInput.value,
        retail_price: retailPriceInput.value,
        special_price: specialPriceInput.value,
        barcode: barcodeInput.value,
        notes: isAssigningBase ? (emptyBaseRel?.notes || "") : "",
      };
      const errMsg = validateItemUnitRelationPayload(
        payload,
        existingRelations,
        isAssigningBase ? emptyBaseRel.id : null
      );
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      const lockItemUnitForm = createFormLock(form);
      const setItemUnitBusy = (busy) => {
        submitting = busy;
        saveBtn.disabled = busy;
        saveBtn.textContent = busy ? "جاري الحفظ..." : (isAssigningBase ? "تعيين الوحدة الأساسية" : "ربط الوحدة بالصنف");
        lockItemUnitForm(busy);
        unitCombo.setDisabled(busy);
      };
      errorBanner.hidden = true;
      setItemUnitBusy(true);
      try {
        const saved = isAssigningBase
          ? await itemUnitsRelationsService.update(emptyBaseRel.id, payload)
          : await itemUnitsRelationsService.create(payload);
        const unitObj = localUnits.find((u) => u.id === saved.unit);
        const enriched = unitObj
          ? { ...saved, expand: { ...(saved.expand || {}), unit: unitObj } }
          : saved;
        showToast(
          isAssigningBase
            ? `تم تعيين "${unitObj?.name || "الوحدة"}" كوحدة أساسية للصنف.`
            : `تم ربط الوحدة "${unitObj?.name || ""}" بالصنف بنجاح.`,
          "success"
        );
        submitting = false;
        close();
        if (typeof onSaved === "function") onSaved(enriched, { isBase: isAssigningBase });
      } catch (err) {
        errorBanner.textContent = err.message || "تعذر حفظ علاقة الوحدة.";
        errorBanner.hidden = false;
        setItemUnitBusy(false);
      }
    },
  }, [
    modeNote,
    errorBanner,
    el("div", { className: "form-row-2" }, [
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          isAssigningBase ? "الوحدة الأساسية" : "الوحدة الفرعية",
          el("span", { className: "form-required", text: "*" }),
        ]),
        unitCombo.element,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "معامل التحويل",
          el("span", { className: "form-required", text: "*" }),
        ]),
        factorInput,
        factorPreview,
      ]),
    ]),
    el("div", { className: "form-row-4" }, [
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر شراء" }),
        purchasePriceInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر جملة" }),
        wholesalePriceInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر قطاعي" }),
        retailPriceInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "سعر خاص" }),
        specialPriceInput,
      ]),
    ]),
    el("div", { className: "form-field" }, [
      el("label", { className: "form-label", text: "باركود الوحدة (اختياري)" }),
      barcodeInput,
    ]),
  ]);

  saveBtn.addEventListener("click", () => form.requestSubmit());

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: isAssigningBase ? `تعيين وحدة أساسية: ${targetItemName}` : `إضافة وحدة فرعية: ${targetItemName}`,
    variant: "form",
    stackKey: "quick-create:itemUnitRelation",
    eyebrow: "وحدات الأصناف",
    skipAutoFocus: Boolean(initialUnitName),
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn],
    onClose: () => unitCombo.destroy(),
  });

  if (initialUnitName) {
    unitCombo.openDropdown(initialUnitName);
  } else {
    unitCombo.focus({ preventScroll: true });
  }
  return close;
}

export function openOperationTypeQuickModal({
  initialName = "",
  existingOperationTypes = [],
  accountSets = [],
  accounts = [],
  defaultTone = "adjustment",
  onAccountSetCreated = null,
  onAccountCreated = null,
  onCreated = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  const localSets = Array.isArray(accountSets) ? [...accountSets] : [];
  const localAccounts = Array.isArray(accounts) ? [...accounts] : [];
  let selectedTone = defaultTone || "adjustment";
  let submitting = false;

  const errorBanner = el("div", { className: "form-error", hidden: true });
  const nameInput = el("input", {
    className: "input",
    type: "text",
    required: true,
    maxLength: 80,
    placeholder: "مثال: مرتجع تالف، توريد عينات",
    value: initialName,
  });

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingOperationTypes,
    onUseExisting: (rec) => {
      if (rec.is_active === false) {
        showToast("نوع العملية هذا معطل.", "warning");
        return;
      }
      if (!close()) return;
      if (typeof onUseExisting === "function") onUseExisting(rec);
    },
  });

  const toneSelect = el(
    "select",
    {
      className: "select",
      onChange: () => {
        selectedTone = toneSelect.value || "adjustment";
      },
    },
    OPERATION_TONES.map((t) =>
      el("option", { value: t.value, text: t.label, selected: t.value === selectedTone })
    )
  );

  const toSetOptions = () =>
    localSets
      .filter((s) => s.is_active !== false)
      .map((s) => ({ value: s.id, label: s.name }));

  function toAllowedAccountOptions(setIds) {
    return filterAccountsByAllowedSetIds(localAccounts, setIds, "").map((a) => ({
      value: a.id,
      label: a.name,
    }));
  }

  function syncAccountDropdowns() {
    defaultFromCombo.setOptions(toAllowedAccountOptions(fromSetsMulti.getValue()));
    defaultToCombo.setOptions(toAllowedAccountOptions(toSetsMulti.getValue()));
  }

  function registerNewSet(created) {
    if (!localSets.some((s) => s.id === created.id)) localSets.push(created);
    fromSetsMulti.setOptions(toSetOptions());
    toSetsMulti.setOptions(toSetOptions());
    if (typeof onAccountSetCreated === "function") onAccountSetCreated(created);
  }

  const fromSetsMulti = createMultiSelect({
    options: toSetOptions(),
    values: [],
    placeholder: "اختر فئات المصدر المسموحة...",
    searchPlaceholder: "ابحث عن فئة...",
    ariaLabel: "فئات المصدر المسموحة",
    inlineCreate: {
      label: "إضافة فئة حساب جديدة",
      shortcut: "Alt+C",
      onCreate: ({ query, addValue, trigger }) => {
        openAccountSetQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingSets: localSets,
          onCreated: (created) => {
            registerNewSet(created);
            addValue(created.id);
            syncAccountDropdowns();
          },
          onUseExisting: (existing) => {
            addValue(existing.id);
            syncAccountDropdowns();
          },
        });
      },
    },
    onChange: () => syncAccountDropdowns(),
  });

  const toSetsMulti = createMultiSelect({
    options: toSetOptions(),
    values: [],
    placeholder: "اختر فئات الوجهة المسموحة...",
    searchPlaceholder: "ابحث عن فئة...",
    ariaLabel: "فئات الوجهة المسموحة",
    inlineCreate: {
      label: "إضافة فئة حساب جديدة",
      shortcut: "Alt+C",
      onCreate: ({ query, addValue, trigger }) => {
        openAccountSetQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingSets: localSets,
          onCreated: (created) => {
            registerNewSet(created);
            addValue(created.id);
            syncAccountDropdowns();
          },
          onUseExisting: (existing) => {
            addValue(existing.id);
            syncAccountDropdowns();
          },
        });
      },
    },
    onChange: () => syncAccountDropdowns(),
  });

  const defaultFromCombo = createSearchableSelect({
    options: [],
    value: "",
    placeholder: "تلقائي (اختياري)...",
    searchPlaceholder: "ابحث عن حساب...",
    ariaLabel: "الحساب الافتراضي للمصدر",
    inlineCreate: {
      label: "إضافة حساب مصدر",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        const allowed = fromSetsMulti.getValue();
        if (allowed.length === 0) {
          showToast("اختر فئة مصدر واحدة على الأقل أولاً قبل إنشاء حساب افتراضي.", "warning", 3000);
          return;
        }
        openAccountQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingAccounts: localAccounts,
          accountSets: localSets,
          allowedSetIds: allowed,
          sideLabel: "المصدر",
          onCreated: (created) => {
            if (!localAccounts.some((a) => a.id === created.id)) localAccounts.push(created);
            if (typeof onAccountCreated === "function") onAccountCreated(created);
            syncAccountDropdowns();
            select.setValue(created.id, { emit: true });
          },
          onUseExisting: (existing) => select.setValue(existing.id, { emit: true }),
        });
      },
    },
  });

  const defaultToCombo = createSearchableSelect({
    options: [],
    value: "",
    placeholder: "تلقائي (اختياري)...",
    searchPlaceholder: "ابحث عن حساب...",
    ariaLabel: "الحساب الافتراضي للوجهة",
    inlineCreate: {
      label: "إضافة حساب وجهة",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        const allowed = toSetsMulti.getValue();
        if (allowed.length === 0) {
          showToast("اختر فئة وجهة واحدة على الأقل أولاً قبل إنشاء حساب افتراضي.", "warning", 3000);
          return;
        }
        openAccountQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingAccounts: localAccounts,
          accountSets: localSets,
          allowedSetIds: allowed,
          sideLabel: "الوجهة",
          onCreated: (created) => {
            if (!localAccounts.some((a) => a.id === created.id)) localAccounts.push(created);
            if (typeof onAccountCreated === "function") onAccountCreated(created);
            syncAccountDropdowns();
            select.setValue(created.id, { emit: true });
          },
          onUseExisting: (existing) => select.setValue(existing.id, { emit: true }),
        });
      },
    },
  });

  const priceListSelect = el(
    "select",
    { className: "select" },
    DEFAULT_PRICE_LIST_CHOICES.map((p) =>
      el("option", { value: p, text: p || "غير محدد (تحديد آلي)" })
    )
  );

  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية",
  });

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
    text: "إضافة نوع العملية",
  });

  const form = el("form", {
    className: "form-stack",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const payload = {
        name: nameInput.value,
        tone: selectedTone,
        allowed_from_sets: fromSetsMulti.getValue(),
        allowed_to_sets: toSetsMulti.getValue(),
        default_from_account: defaultFromCombo.getValue(),
        default_to_account: defaultToCombo.getValue(),
        default_price_list: priceListSelect.value,
        is_quick_preset: false,
        preset_label: "",
        is_active: true,
        notes: notesInput.value,
      };
      const errMsg = validateOperationTypePayload(
        payload,
        existingOperationTypes,
        localAccounts,
        null
      );
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      const lockOpTypeForm = createFormLock(form);
      const setOpTypeBusy = (busy) => {
        submitting = busy;
        saveBtn.disabled = busy;
        saveBtn.textContent = busy ? "جاري الحفظ..." : "إضافة نوع العملية";
        lockOpTypeForm(busy);
        fromSetsMulti.setDisabled(busy);
        toSetsMulti.setDisabled(busy);
        defaultFromCombo.setDisabled(busy);
        defaultToCombo.setDisabled(busy);
      };
      errorBanner.hidden = true;
      setOpTypeBusy(true);
      try {
        const created = await operationTypesService.create(payload);
        showToast(`تمت إضافة نوع العملية "${created.name}" بنجاح.`, "success");
        submitting = false;
        close();
        if (typeof onCreated === "function") onCreated(created);
      } catch (err) {
        errorBanner.textContent = err.message || "تعذر إضافة نوع العملية.";
        errorBanner.hidden = false;
        setOpTypeBusy(false);
      }
    },
  }, [
    errorBanner,
    el("div", { className: "form-row-2" }, [
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "اسم نوع العملية",
          el("span", { className: "form-required", text: "*" }),
        ]),
        nameInput,
        dupBanner.element,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "لون الشارة" }),
        toneSelect,
      ]),
    ]),
    el("div", { className: "form-row-2" }, [
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "الفئات المسموحة للمصدر (من حساب)",
          el("span", { className: "form-required", text: "*" }),
        ]),
        fromSetsMulti.element,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "الفئات المسموحة للوجهة (إلى حساب)",
          el("span", { className: "form-required", text: "*" }),
        ]),
        toSetsMulti.element,
      ]),
    ]),
    el("div", { className: "form-account-pair" }, [
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "المصدر الافتراضي" }),
        defaultFromCombo.element,
      ]),
      el("div", { className: "form-flow-arrow-inline", "aria-hidden": "true", text: "←" }),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "الوجهة الافتراضية" }),
        defaultToCombo.element,
      ]),
    ]),
    el("div", { className: "form-row-2" }, [
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "قائمة الأسعار الافتراضية" }),
        priceListSelect,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "ملاحظات" }),
        notesInput,
      ]),
    ]),
  ]);

  saveBtn.addEventListener("click", () => form.requestSubmit());

  const close = openModal({
    onBeforeClose: () => !submitting,
    title: "إضافة نوع عملية وقواعد توجيه",
    wide: true,
    variant: "form",
    stackKey: "quick-create:operationType",
    eyebrow: "إنشاء فوري • قواعد العمليات",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn],
    onClose: () => {
      dupBanner.destroy();
      fromSetsMulti.destroy();
      toSetsMulti.destroy();
      defaultFromCombo.destroy();
      defaultToCombo.destroy();
    },
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return close;
}
