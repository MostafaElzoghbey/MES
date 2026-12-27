import { clearChildren, el } from "../utils/dom.js";
import { formatNumber, normalizeText } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { unitsService, validateUnitPayload } from "../services/unitsService.js";
import { itemsSetsService, validateItemSetPayload } from "../services/itemsSetsService.js";
import { itemFamiliesService, validateItemFamilyPayload } from "../services/itemFamiliesService.js";
import { parseSubUnits, uomGroupsService, validateUomGroupPayload } from "../services/uomGroupsService.js";
import { createDuplicateWarningBanner } from "./duplicateWarningBanner.js";
import { openModal } from "./modal.js";
import { createSearchableSelect } from "./searchableSelect.js";
import { showToast } from "./toast.js";

/**
 * نوافذ الإنشاء الفوري المصغّرة (Stacked Quick-Create Modals) للكيانات المرجعية.
 * - لا تتضمن حقل `is_active` (كل سجل جديد يُنشأ مفعلاً تلقائياً وفق docs/architecture.md).
 * - تتضمن حارس تشابه الأسماء العربية مع زر "استخدام الموجود".
 * - تستخدم `stackKey` لمنع فتح نفس الكيان مرتين فوق بعض.
 */

export function openUnitQuickModal({
  initialName = "",
  existingUnits = [],
  onCreated = null,
  onUseExisting = null,
  restoreFocus = true,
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
      close();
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
    title: "إضافة وحدة قياس سريعة",
    small: true,
    variant: "form",
    stackKey: "quick-create:unit",
    eyebrow: "إنشاء فوري",
    restoreFocus,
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
      close();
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
    title: "إضافة فئة صنف سريعة",
    small: true,
    variant: "form",
    stackKey: "quick-create:itemSet",
    eyebrow: "إنشاء فوري",
    restoreFocus,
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
      close();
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
    title: "إضافة عائلة صنف سريعة",
    small: true,
    variant: "form",
    stackKey: "quick-create:itemFamily",
    eyebrow: "إنشاء فوري",
    restoreFocus,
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
          close();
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
    searchPlaceholder: "ابحث عن وحدة أو اضغط Alt+C...",
    required: true,
    ariaLabel: "الوحدة الأساسية",
    inlineCreate: {
      label: "إضافة وحدة جديدة",
      shortcut: "Alt+C",
      onCreate: ({ query, select }) => {
        openUnitQuickModal({
          initialName: query,
          existingUnits: localUnits,
          onCreated: (created) => {
            registerNewUnit(created);
            select.setValue(created.id, { emit: true });
            select.focus({ preventScroll: true });
          },
          onUseExisting: (existing) => {
            select.setValue(existing.id, { emit: true });
            select.focus({ preventScroll: true });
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
          onCreate: ({ query, select }) => {
            openUnitQuickModal({
              initialName: query,
              existingUnits: localUnits,
              onCreated: (created) => {
                registerNewUnit(created);
                row.unit = created.id;
                select.setValue(created.id, { emit: true });
                select.focus({ preventScroll: true });
              },
              onUseExisting: (existing) => {
                row.unit = existing.id;
                select.setValue(existing.id, { emit: true });
                select.focus({ preventScroll: true });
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
      errorBanner.hidden = true;
      submitting = true;
      saveBtn.disabled = true;
      if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = true;
      saveBtn.textContent = "جاري الحفظ...";

      try {
        if (isEdit) {
          const updated = await uomGroupsService.update(existingGroup.id, payload);
          showToast(`تم تحديث قالب "${updated.name}" بنجاح.`, "success");
          close();
          if (typeof onUpdated === "function") onUpdated(updated);
        } else {
          const created = await uomGroupsService.create(payload);
          showToast(`تم إنشاء قالب "${created.name}" بنجاح.`, "success");
          if (keepOpenAfterSave) {
            keepOpenAfterSave = false;
            submitting = false;
            saveBtn.disabled = false;
            if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
            saveBtn.textContent = submitLabel;
            nameInput.value = "";
            notesInput.value = "";
            subUnitRows.length = 0;
            renderSubUnitRows();
            if (typeof onCreated === "function") onCreated(created, { keepOpen: true });
            nameInput.focus({ preventScroll: true });
            return;
          }
          close();
          if (typeof onCreated === "function") onCreated(created, { keepOpen: false });
        }
      } catch (err) {
        keepOpenAfterSave = false;
        errorBanner.textContent = err.message || "تعذر حفظ قالب الوحدات.";
        errorBanner.hidden = false;
        submitting = false;
        saveBtn.disabled = false;
        if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
        saveBtn.textContent = submitLabel;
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
    title: isEdit
      ? `تعديل قالب الوحدات: ${existingGroup.name}`
      : isDuplicate
        ? `نسخ قالب الوحدات: ${duplicateFrom.name}`
        : "إنشاء قالب وحدات قياس جديد",
    variant: "form",
    stackKey: "quick-create:uomGroup",
    eyebrow: "قوالب وحدات القياس (UoM Groups)",
    restoreFocus,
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
