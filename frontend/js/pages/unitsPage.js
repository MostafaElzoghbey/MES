import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatCurrency, formatNumber, normalizeText, toWesternDigits } from "../utils/format.js";
import {
  UNIT_CATEGORIES,
  convertBetweenUnits,
  getCategoryLabel,
  unitsService,
  validateUnitPayload,
} from "../services/unitsService.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { showToast } from "../components/toast.js";

const CONVERTER_COLLAPSE_KEY = "mes_units_converter_collapsed";

/**
 * شاشة إدارة وحدات القياس والتحويلات (Units Management Screen).
 */
export function createUnitsPage(container) {
  let converterCollapsed = false;
  try {
    converterCollapsed = localStorage.getItem(CONVERTER_COLLAPSE_KEY) === "1";
  } catch (_) {
    converterCollapsed = false;
  }

  const state = {
    units: [],
    loading: true,
    error: null,
    search: "",
    categoryFilter: "all",
    statusFilter: "all",
    converterCollapsed,
    converter: {
      quantity: "1",
      fromId: "",
      toId: "",
      unitPrice: "",
    },
  };

  function getBaseUnitsForCategory(category) {
    return state.units.filter((u) => u.category === category && !u.base_unit);
  }

  function resolveBaseUnit(unit) {
    if (!unit.base_unit) return null;
    return unit.expand?.base_unit || state.units.find((u) => u.id === unit.base_unit) || null;
  }

  function getDependentCount(unitId) {
    return state.units.filter((u) => u.base_unit === unitId).length;
  }

  /**
   * ترتيب هرمي للوحدات: كل وحدة أساسية متبوعة مباشرة بالوحدات الفرعية التابعة لها.
   */
  function getOrderedUnits(list) {
    const categoryOrder = Object.keys(UNIT_CATEGORIES);
    const byId = new Map(list.map((u) => [u.id, u]));
    const childrenByBase = new Map();
    const standalone = [];

    for (const u of list) {
      if (u.base_unit && byId.has(u.base_unit)) {
        if (!childrenByBase.has(u.base_unit)) childrenByBase.set(u.base_unit, []);
        childrenByBase.get(u.base_unit).push(u);
      } else {
        standalone.push(u);
      }
    }

    standalone.sort((a, b) => {
      const catDiff = categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category);
      if (catDiff !== 0) return catDiff;
      if (Boolean(a.base_unit) !== Boolean(b.base_unit)) return a.base_unit ? 1 : -1;
      return a.name.localeCompare(b.name, "ar");
    });

    const ordered = [];
    for (const root of standalone) {
      ordered.push(root);
      const children = childrenByBase.get(root.id) || [];
      children.sort((a, b) => a.conversion_factor - b.conversion_factor);
      ordered.push(...children);
    }
    return ordered;
  }

  function syncConverterDefaults() {
    if (state.units.length === 0) return;

    const activeOrAll = state.units.filter((u) => u.is_active);
    const pool = activeOrAll.length > 0 ? activeOrAll : state.units;

    if (!pool.some((u) => u.id === state.converter.fromId)) {
      const preferred = pool.find((u) => u.base_unit) || pool[0];
      state.converter.fromId = preferred?.id || "";
    }

    const fromUnit = state.units.find((u) => u.id === state.converter.fromId);
    if (!fromUnit) return;

    const sameCategory = state.units.filter((u) => u.category === fromUnit.category);
    if (!sameCategory.some((u) => u.id === state.converter.toId)) {
      const target =
        sameCategory.find((u) => u.id === fromUnit.base_unit) ||
        sameCategory.find((u) => u.id !== fromUnit.id) ||
        fromUnit;
      state.converter.toId = target?.id || "";
    }
  }

  function getFilteredUnits() {
    const q = normalizeText(state.search).toLowerCase();
    const filtered = state.units.filter((unit) => {
      if (state.categoryFilter !== "all" && unit.category !== state.categoryFilter) {
        return false;
      }
      if (state.statusFilter === "active" && !unit.is_active) {
        return false;
      }
      if (state.statusFilter === "inactive" && unit.is_active) {
        return false;
      }
      if (q) {
        const haystack = `${unit.name} ${unit.symbol} ${unit.notes || ""}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    return getOrderedUnits(filtered);
  }

  async function loadUnits() {
    const savedY = window.scrollY;
    const isInitialLoad = state.units.length === 0;
    state.loading = true;
    state.error = null;
    if (isInitialLoad) {
      render();
    }

    try {
      state.units = await unitsService.list();
      syncConverterDefaults();
    } catch (err) {
      state.error = err.message || "تعذر تحميل وحدات القياس.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  function openUnitFormModal(existingUnit = null, preset = null) {
    const isEdit = Boolean(existingUnit);
    const dependentCount = isEdit ? getDependentCount(existingUnit.id) : 0;

    const initialCategory = existingUnit?.category || preset?.category || "weight";
    const initialBaseId = existingUnit?.base_unit || preset?.base_unit || "";
    const initialType = initialBaseId ? "sub" : "base";

    const formData = {
      name: existingUnit?.name || "",
      symbol: existingUnit?.symbol || "",
      category: initialCategory,
      unitType: initialType,
      base_unit: initialBaseId,
      conversion_factor: existingUnit ? String(existingUnit.conversion_factor) : (initialType === "sub" ? "" : "1"),
      allow_decimal: existingUnit ? Boolean(existingUnit.allow_decimal) : true,
      decimal_places: existingUnit ? String(existingUnit.decimal_places ?? 2) : "2",
      is_active: existingUnit ? Boolean(existingUnit.is_active) : true,
      notes: existingUnit?.notes || "",
    };

    let submitting = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const nameInput = el("input", {
      className: "input",
      type: "text",
      placeholder: "مثال: شيكارة 50 كجم",
      value: formData.name,
      maxLength: 80,
      required: true,
    });
    const symbolInput = el("input", {
      className: "input",
      type: "text",
      placeholder: "مثال: شيكارة",
      value: formData.symbol,
      maxLength: 20,
      required: true,
    });
    const categorySelect = el("select", {
      className: "select",
      disabled: dependentCount > 0,
    }, Object.values(UNIT_CATEGORIES).map((cat) =>
      el("option", { value: cat.key, text: cat.label, selected: cat.key === formData.category })
    ));

    // أزرار تبديل عصرية بين وحدة أساسية ووحدة فرعية
    const baseBtn = el("button", {
      type: "button",
      className: `segmented-option ${formData.unitType === "base" ? "is-active" : ""}`,
      disabled: dependentCount > 0,
      text: "وحدة أساسية مستقلة",
    });
    const subBtn = el("button", {
      type: "button",
      className: `segmented-option ${formData.unitType === "sub" ? "is-active" : ""}`,
      disabled: dependentCount > 0,
      text: "وحدة فرعية تابعة",
    });
    const typeSegmented = el("div", { className: "segmented-control" }, [baseBtn, subBtn]);

    const baseUnitSelect = el("select", { className: "select" });
    const factorInput = el("input", {
      className: "input ltr-num",
      type: "text",
      inputMode: "decimal",
      placeholder: "مثال: 50 أو 0.001",
      value: formData.conversion_factor,
    });
    const baseUnitField = el("div", { className: "form-field" }, [
      el("label", { className: "form-label" }, [
        "الوحدة الأساسية المرجعية",
        el("span", { className: "form-required", text: "*" }),
      ]),
      baseUnitSelect,
      el("span", { className: "form-help", text: "تظهر الوحدات الأساسية في نفس فئة القياس فقط." }),
    ]);
    const factorField = el("div", { className: "form-field" }, [
      el("label", { className: "form-label" }, [
        "معامل التحويل للوحدة الأساسية",
        el("span", { className: "form-required", text: "*" }),
      ]),
      factorInput,
      el("span", { className: "form-help", text: "كم تساوي الوحدة الواحدة من الوحدة الأساسية؟ (مثلاً: 1 طن = 1000 كجم)" }),
    ]);

    const allowDecimalCheckbox = el("input", {
      type: "checkbox",
      checked: formData.allow_decimal,
    });
    const decimalPlacesInput = el("input", {
      className: "input ltr-num",
      type: "number",
      min: 0,
      max: 6,
      step: 1,
      value: formData.decimal_places,
      disabled: !formData.allow_decimal,
    });
    const isActiveCheckbox = el("input", {
      type: "checkbox",
      checked: formData.is_active,
    });
    const notesInput = el("textarea", {
      className: "textarea",
      rows: 2,
      maxLength: 500,
      placeholder: "ملاحظات عملية (مثال: تستخدم في شراء الخامات السائبة أو جرد المنتج النهائي)",
    });
    notesInput.value = formData.notes;

    const previewText = el("span");
    const previewBox = el("div", { className: "formula-preview" }, [
      createIcon("scale", { size: 17 }),
      previewText,
    ]);

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      text: isEdit ? "حفظ التعديلات" : "إضافة الوحدة",
    });

    function populateBaseUnitOptions() {
      clearChildren(baseUnitSelect);
      const candidates = getBaseUnitsForCategory(categorySelect.value).filter(
        (u) => u.id !== existingUnit?.id
      );

      if (candidates.length === 0) {
        baseUnitSelect.appendChild(
          el("option", { value: "", text: "لا توجد وحدة أساسية في هذه الفئة بعد" })
        );
        formData.base_unit = "";
        return;
      }

      for (const candidate of candidates) {
        baseUnitSelect.appendChild(
          el("option", {
            value: candidate.id,
            text: `${candidate.name} (${candidate.symbol})`,
            selected: candidate.id === formData.base_unit,
          })
        );
      }

      if (!candidates.some((c) => c.id === formData.base_unit)) {
        formData.base_unit = candidates[0].id;
        baseUnitSelect.value = formData.base_unit;
      }
    }

    function updateDynamicSections() {
      const isSub = formData.unitType === "sub";
      baseBtn.classList.toggle("is-active", !isSub);
      subBtn.classList.toggle("is-active", isSub);

      baseUnitField.hidden = !isSub;
      factorField.hidden = !isSub;

      if (isSub) {
        populateBaseUnitOptions();
      } else {
        factorInput.value = "1";
      }

      decimalPlacesInput.disabled = !allowDecimalCheckbox.checked;
      if (!allowDecimalCheckbox.checked) {
        decimalPlacesInput.value = "0";
      }

      const uName = normalizeText(nameInput.value) || "هذه الوحدة";
      const uSymbol = normalizeText(symbolInput.value);
      const displayUnit = uSymbol ? `${uName} (${uSymbol})` : uName;

      if (!isSub) {
        previewText.textContent = `"${displayUnit}" ستعمل كوحدة قياس أساسية مرجعية (معامل التحويل = 1).`;
      } else {
        const selectedBase = state.units.find((u) => u.id === baseUnitSelect.value);
        const factorVal = Number(toWesternDigits(factorInput.value));
        if (!selectedBase) {
          previewText.textContent = "أنشئ وحدة أساسية في هذه الفئة أولاً لتتمكن من ربط وحدة فرعية بها.";
        } else if (!Number.isFinite(factorVal) || factorVal <= 0) {
          previewText.textContent = `أدخل معامل تحويل صحيح لربط "${displayUnit}" بـ "${selectedBase.name}".`;
        } else {
          previewText.textContent = `المعادلة: 1 ${displayUnit} = ${formatNumber(factorVal, 6)} ${selectedBase.name} (${selectedBase.symbol})`;
        }
      }
    }

    baseBtn.addEventListener("click", () => {
      if (dependentCount > 0) return;
      formData.unitType = "base";
      updateDynamicSections();
    });
    subBtn.addEventListener("click", () => {
      if (dependentCount > 0) return;
      formData.unitType = "sub";
      if (factorInput.value === "1" && !isEdit) {
        factorInput.value = "";
      }
      updateDynamicSections();
    });
    categorySelect.addEventListener("change", () => {
      formData.category = categorySelect.value;
      formData.base_unit = "";
      updateDynamicSections();
    });
    baseUnitSelect.addEventListener("change", () => {
      formData.base_unit = baseUnitSelect.value;
      updateDynamicSections();
    });
    [nameInput, symbolInput, factorInput].forEach((input) =>
      input.addEventListener("input", updateDynamicSections)
    );
    allowDecimalCheckbox.addEventListener("change", () => {
      if (allowDecimalCheckbox.checked && decimalPlacesInput.value === "0") {
        decimalPlacesInput.value = "2";
      }
      updateDynamicSections();
    });

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const isSub = formData.unitType === "sub";
        const payload = {
          name: nameInput.value,
          symbol: symbolInput.value,
          category: categorySelect.value,
          base_unit: isSub ? baseUnitSelect.value : "",
          conversion_factor: isSub ? factorInput.value : "1",
          allow_decimal: allowDecimalCheckbox.checked,
          decimal_places: allowDecimalCheckbox.checked ? decimalPlacesInput.value : 0,
          is_active: isActiveCheckbox.checked,
          notes: notesInput.value,
        };

        if (isSub && !payload.base_unit) {
          errorBanner.textContent = "لا توجد وحدة أساسية في هذه الفئة. أنشئ وحدة أساسية أولاً أو اختر نوع الوحدة (وحدة أساسية).";
          errorBanner.hidden = false;
          return;
        }

        const validationError = validateUnitPayload(payload, state.units, existingUnit?.id || null);
        if (validationError) {
          errorBanner.textContent = validationError;
          errorBanner.hidden = false;
          return;
        }

        errorBanner.hidden = true;
        submitting = true;
        saveBtn.disabled = true;
        saveBtn.textContent = "جاري الحفظ...";

        try {
          if (isEdit) {
            await unitsService.update(existingUnit.id, payload);
            showToast("تم تحديث بيانات الوحدة بنجاح.", "success");
          } else {
            await unitsService.create(payload);
            showToast("تمت إضافة الوحدة الجديدة بنجاح.", "success");
          }
          close();
          await loadUnits();
        } catch (err) {
          errorBanner.textContent = err.message || "تعذر حفظ الوحدة.";
          errorBanner.hidden = false;
          submitting = false;
          saveBtn.disabled = false;
          saveBtn.textContent = isEdit ? "حفظ التعديلات" : "إضافة الوحدة";
        }
      },
    }, [
      el("div", { className: "form-field form-field--full" }, [errorBanner]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "اسم الوحدة",
          el("span", { className: "form-required", text: "*" }),
        ]),
        nameInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "الرمز المختصر",
          el("span", { className: "form-required", text: "*" }),
        ]),
        symbolInput,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "فئة القياس",
          el("span", { className: "form-required", text: "*" }),
        ]),
        categorySelect,
        dependentCount > 0
          ? el("span", { className: "form-help", text: "الفئة مقفلة لوجود وحدات فرعية تعتمد على هذه الوحدة." })
          : null,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "نوع الوحدة" }),
        typeSegmented,
        dependentCount > 0
          ? el("span", { className: "form-help", text: `توجد ${dependentCount} وحدة فرعية مرتبطة بهذه الوحدة.` })
          : null,
      ]),
      baseUnitField,
      factorField,
      el("div", { className: "form-field form-field--full" }, [previewBox]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "قواعد الكسور العشرية" }),
        el("label", { className: "checkbox-row" }, [
          allowDecimalCheckbox,
          el("span", { text: "السماح بإدخال كسور عشرية (مثل 1.25)" }),
        ]),
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label", text: "عدد الخانات العشرية" }),
        decimalPlacesInput,
        el("span", { className: "form-help", text: "من 0 إلى 6 خانات عند عرض الأرصدة والتكاليف." }),
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "checkbox-row" }, [
          isActiveCheckbox,
          el("span", { text: "الوحدة نشطة ومتاحة للاستخدام في الفواتير والمخازن" }),
        ]),
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "form-label", text: "ملاحظات الاستخدام في المصنع" }),
        notesInput,
      ]),
    ]);

    saveBtn.addEventListener("click", () => form.requestSubmit());

    const close = openModal({
      title: isEdit ? `تعديل وحدة: ${existingUnit.name}` : "إضافة وحدة قياس جديدة",
      body: [form],
      footer: [
        el("button", {
          type: "button",
          className: "btn btn-secondary",
          text: "إلغاء",
          onClick: () => close(),
        }),
        saveBtn,
      ],
    });

    updateDynamicSections();
    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(unit) {
    try {
      await unitsService.toggleActive(unit);
      showToast(
        unit.is_active ? `تم تعطيل وحدة "${unit.name}".` : `تم تفعيل وحدة "${unit.name}".`,
        "success"
      );
      await loadUnits();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة الوحدة.", "error");
    }
  }

  async function handleDeleteUnit(unit) {
    const depCount = getDependentCount(unit.id);
    if (depCount > 0) {
      showToast(
        `لا يمكن حذف "${unit.name}" لوجود ${depCount} وحدة فرعية مرتبطة بها. يمكنك تعطيلها بدلاً من ذلك.`,
        "warning",
        5500
      );
      return;
    }

    const confirmed = await confirmDialog({
      title: "تأكيد حذف الوحدة",
      message: `هل أنت متأكد من حذف وحدة "${unit.name} (${unit.symbol})" نهائياً؟`,
      confirmText: "نعم، احذف الوحدة",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await unitsService.remove(unit.id);
      showToast(`تم حذف وحدة "${unit.name}" بنجاح.`, "success");
      await loadUnits();
    } catch (err) {
      showToast(err.message || "تعذر حذف الوحدة.", "error");
    }
  }

  function renderKpis() {
    const total = state.units.length;
    const activeCount = state.units.filter((u) => u.is_active).length;
    const baseCount = state.units.filter((u) => !u.base_unit).length;
    const integerOnlyCount = state.units.filter((u) => !u.allow_decimal).length;
    const coveredCategories = new Set(state.units.map((u) => u.category)).size;

    const kpis = [
      {
        label: "إجمالي وحدات القياس",
        value: formatNumber(total, 0),
        hint: `${formatNumber(activeCount, 0)} نشطة · ${formatNumber(total - activeCount, 0)} معطلة`,
        icon: "scale",
        tone: "teal",
      },
      {
        label: "الوحدات الأساسية المرجعية",
        value: formatNumber(baseCount, 0),
        hint: "مرجع توحيد الجرد وحساب التكاليف",
        icon: "checkCircle",
        tone: "blue",
      },
      {
        label: "فئات القياس المغطاة",
        value: `${formatNumber(coveredCategories, 0)} / ${Object.keys(UNIT_CATEGORIES).length}`,
        hint: "وزن، حجم، عدد، طول، مساحة، وقت",
        icon: "grid",
        tone: "indigo",
      },
      {
        label: "وحدات أعداد صحيحة فقط",
        value: formatNumber(integerOnlyCount, 0),
        hint: "تمنع إدخال كسور وهمية في القطع والكراتين",
        icon: "hash",
        tone: "amber",
      },
    ];

    return el("section", { className: "kpi-grid", "aria-label": "ملخص الوحدات" }, kpis.map((item) =>
      el("article", { className: "kpi-card" }, [
        el("div", { className: "kpi-header" }, [
          el("span", { className: "kpi-label", text: item.label }),
          el("span", { className: `kpi-icon-badge kpi-icon-badge--${item.tone}` }, [
            createIcon(item.icon, { size: 18 }),
          ]),
        ]),
        el("div", { className: "kpi-value ltr-num", text: item.value }),
        el("div", { className: "kpi-hint", text: item.hint }),
      ])
    ));
  }

  function renderConverterPanel() {
    const qtyInput = el("input", {
      className: "input ltr-num",
      type: "text",
      inputMode: "decimal",
      value: state.converter.quantity,
      placeholder: "مثال: 1",
    });

    const fromSelect = el("select", { className: "select" }, state.units.map((u) =>
      el("option", {
        value: u.id,
        text: `${u.name} (${u.symbol}) — ${getCategoryLabel(u.category)}`,
        selected: u.id === state.converter.fromId,
      })
    ));

    const fromUnit = state.units.find((u) => u.id === state.converter.fromId);
    const sameCategoryUnits = fromUnit
      ? state.units.filter((u) => u.category === fromUnit.category)
      : state.units;

    const toSelect = el("select", { className: "select" }, sameCategoryUnits.map((u) =>
      el("option", {
        value: u.id,
        text: `${u.name} (${u.symbol})`,
        selected: u.id === state.converter.toId,
      })
    ));

    const swapBtn = el("button", {
      type: "button",
      className: "btn btn-secondary converter-swap-btn",
      title: "تبديل الوحدتين",
      "aria-label": "تبديل وحدة المصدر بالوحدة المستهدفة",
      onClick: () => {
        const prevFrom = state.converter.fromId;
        state.converter.fromId = state.converter.toId;
        state.converter.toId = prevFrom;
        renderConverterSection();
      },
    }, [
      createIcon("swap", { size: 16 }),
      el("span", { className: "converter-swap-label", text: "تبديل الوحدتين" }),
    ]);

    const priceInput = el("input", {
      className: "input ltr-num",
      type: "text",
      inputMode: "decimal",
      value: state.converter.unitPrice,
      placeholder: "اختياري: أدخل سعر وحدة الشراء لحساب تكلفة الوحدة المستهدفة تلقائياً",
    });

    const showcaseBox = el("div", { className: "converter-showcase" });

    function updateConverterResult() {
      clearChildren(showcaseBox);
      const currentFrom = state.units.find((u) => u.id === state.converter.fromId);
      const currentTo = state.units.find((u) => u.id === state.converter.toId);

      const calc = convertBetweenUnits({
        quantity: state.converter.quantity,
        fromUnit: currentFrom,
        toUnit: currentTo,
        unitPrice: state.converter.unitPrice,
      });

      if (!calc.ok) {
        showcaseBox.appendChild(el("div", {}, [
          el("div", { className: "converter-showcase-label", text: "نتيجة التحويل" }),
          el("div", { className: "converter-showcase-error", text: calc.error }),
        ]));
        return;
      }

      const qtyDisplay = formatNumber(Number(toWesternDigits(state.converter.quantity || 0)), 6);
      const convertedDisplay = formatNumber(calc.convertedQty, 6);
      const hasFractionalForIntUnit =
        !currentTo.allow_decimal &&
        Math.abs(calc.convertedQty - Math.round(calc.convertedQty)) > 1e-6;

      showcaseBox.appendChild(el("div", {}, [
        el("div", { className: "converter-showcase-label", text: "نتيجة تحويل الكمية" }),
        el("div", {
          className: "converter-showcase-value",
          text: `${qtyDisplay} ${currentFrom.symbol} = ${convertedDisplay} ${currentTo.symbol}`,
        }),
      ]));

      const subSection = el("div", { className: "converter-showcase-sub" });
      if (calc.convertedUnitPrice !== null) {
        subSection.appendChild(el("span", { text: `تكلفة الـ 1 ${currentTo.symbol} تلقائياً:` }));
        subSection.appendChild(el("span", {
          className: "converter-showcase-cost",
          text: formatCurrency(calc.convertedUnitPrice, "للوحدة"),
        }));
      } else {
        subSection.appendChild(el("span", {
          text: `معامل التحويل المباشر: 1 ${currentFrom.symbol} = ${formatNumber(calc.ratio, 6)} ${currentTo.symbol}`,
        }));
      }
      if (hasFractionalForIntUnit) {
        subSection.appendChild(el("span", {
          className: "converter-showcase-note",
          text: `ملاحظة: وحدة (${currentTo.name}) مضبوطة كأعداد صحيحة فقط عند الجرد.`,
        }));
      }
      showcaseBox.appendChild(subSection);
    }

    qtyInput.addEventListener("input", () => {
      state.converter.quantity = qtyInput.value;
      updateConverterResult();
    });
    priceInput.addEventListener("input", () => {
      state.converter.unitPrice = priceInput.value;
      updateConverterResult();
    });
    fromSelect.addEventListener("change", () => {
      state.converter.fromId = fromSelect.value;
      syncConverterDefaults();
      renderConverterSection();
    });
    toSelect.addEventListener("change", () => {
      state.converter.toId = toSelect.value;
      updateConverterResult();
    });

    updateConverterResult();

    const toggleCollapseBtn = el("button", {
      type: "button",
      className: "btn btn-ghost btn-sm",
      onClick: () => {
        state.converterCollapsed = !state.converterCollapsed;
        try {
          localStorage.setItem(CONVERTER_COLLAPSE_KEY, state.converterCollapsed ? "1" : "0");
        } catch (_) {
          // ignore storage errors
        }
        renderConverterSection();
      },
    }, [
      createIcon("chevronDown", { size: 15 }),
      el("span", { text: state.converterCollapsed ? "إظهار الحاسبة" : "طي الحاسبة" }),
    ]);

    return el("section", { className: "panel" }, [
      el("div", { className: "panel-header" }, [
        el("div", { className: "panel-title-group" }, [
          el("span", { className: "panel-title-icon" }, [createIcon("calculator", { size: 19 })]),
          el("div", {}, [
            el("h2", { className: "panel-title", text: "حاسبة التحويل وتكلفة الوحدة السريعة" }),
            el("p", {
              className: "panel-subtitle",
              text: "احسب تحويلات الكمية وسعر وحدة التصنيع فوراً (مثل: الشراء بالطن والتصنيع بالجرام).",
            }),
          ]),
        ]),
        toggleCollapseBtn,
      ]),
      !state.converterCollapsed
        ? el("div", { className: "panel-body" }, [
            el("div", { className: "converter-layout" }, [
              el("div", { className: "converter-inputs" }, [
                el("div", { className: "form-field" }, [
                  el("label", { className: "form-label", text: "الكمية" }),
                  qtyInput,
                ]),
                el("div", { className: "form-field" }, [
                  el("label", { className: "form-label", text: "من وحدة" }),
                  fromSelect,
                ]),
                swapBtn,
                el("div", { className: "form-field" }, [
                  el("label", { className: "form-label", text: "إلى وحدة" }),
                  toSelect,
                ]),
                el("div", { className: "form-field converter-price-row" }, [
                  el("label", { className: "form-label", text: "سعر وحدة الشراء (اختياري لحساب التكلفة)" }),
                  priceInput,
                ]),
              ]),
              showcaseBox,
            ]),
          ])
        : null,
    ]);
  }

  function renderCategoryPills() {
    const countsByCat = new Map();
    for (const u of state.units) {
      countsByCat.set(u.category, (countsByCat.get(u.category) || 0) + 1);
    }

    const pills = [
      { key: "all", label: "الكل", count: state.units.length },
      ...Object.values(UNIT_CATEGORIES).map((cat) => ({
        key: cat.key,
        label: cat.label,
        count: countsByCat.get(cat.key) || 0,
      })),
    ];

    return el("div", { className: "filter-pills", role: "tablist", "aria-label": "تصفية حسب الفئة" }, pills.map((p) =>
      el("button", {
        type: "button",
        role: "tab",
        "aria-selected": String(state.categoryFilter === p.key),
        className: `filter-pill ${state.categoryFilter === p.key ? "is-active" : ""}`,
        onClick: () => {
          state.categoryFilter = p.key;
          renderTableSection();
        },
      }, [
        el("span", { text: p.label }),
        el("span", { className: "filter-pill-count ltr-num", text: formatNumber(p.count, 0) }),
      ])
    ));
  }

  function renderTablePanel() {
    const filtered = getFilteredUnits();

    const searchInput = el("input", {
      id: "units-search-input",
      className: "input input-search",
      type: "search",
      placeholder: "ابحث باسم الوحدة أو الرمز أو الملاحظة... (اضغط /)",
      value: state.search,
    });
    searchInput.addEventListener("input", () => {
      state.search = searchInput.value;
      renderTableBodyOnly();
    });

    const statusSelect = el("select", { className: "select select-compact" }, [
      el("option", { value: "all", text: "كل الحالات", selected: state.statusFilter === "all" }),
      el("option", { value: "active", text: "النشطة فقط", selected: state.statusFilter === "active" }),
      el("option", { value: "inactive", text: "المعطلة فقط", selected: state.statusFilter === "inactive" }),
    ]);
    statusSelect.addEventListener("change", () => {
      state.statusFilter = statusSelect.value;
      renderTableSection();
    });

    const toolbar = el("div", { className: "toolbar" }, [
      el("div", { className: "toolbar-filters" }, [
        el("div", { className: "search-field-wrap" }, [
          el("span", { className: "search-field-icon" }, [createIcon("search", { size: 16 })]),
          searchInput,
        ]),
        statusSelect,
      ]),
      el("div", { className: "toolbar-actions" }, [
        el("button", {
          type: "button",
          className: "btn btn-secondary",
          onClick: () => loadUnits(),
        }, [
          createIcon("refresh", { size: 15 }),
          el("span", { text: "تحديث" }),
        ]),
        el("button", {
          type: "button",
          className: "btn btn-primary",
          onClick: () => openUnitFormModal(null),
        }, [
          createIcon("plus", { size: 16 }),
          el("span", { text: "إضافة وحدة جديدة" }),
        ]),
      ]),
    ]);

    const tableContainer = el("div", { id: "units-table-slot" });
    const countSubtitleEl = el("p", {
      className: "panel-subtitle",
      text: `يعرض ${formatNumber(filtered.length, 0)} من أصل ${formatNumber(state.units.length, 0)} وحدة مسجلة`,
    });

    function createUnitActionButtons(unit, base) {
      return [
        !base
          ? el("button", {
              type: "button",
              className: "btn btn-ghost btn-sm",
              title: `إضافة وحدة فرعية تابعة لـ ${unit.name}`,
              onClick: () => openUnitFormModal(null, { category: unit.category, base_unit: unit.id }),
            }, [
              createIcon("plus", { size: 14 }),
              el("span", { text: "فرعية" }),
            ])
          : null,
        el("button", {
          type: "button",
          className: "btn btn-secondary btn-sm",
          onClick: () => openUnitFormModal(unit),
        }, [
          createIcon("edit", { size: 14 }),
          el("span", { text: "تعديل" }),
        ]),
        el("button", {
          type: "button",
          className: "btn btn-ghost btn-sm",
          title: unit.is_active ? "تعطيل الوحدة" : "تفعيل الوحدة",
          onClick: () => handleToggleActive(unit),
        }, [
          createIcon("power", { size: 14 }),
          el("span", { text: unit.is_active ? "تعطيل" : "تفعيل" }),
        ]),
        el("button", {
          type: "button",
          className: "btn btn-ghost btn-sm btn-action-danger",
          title: "حذف الوحدة",
          "aria-label": `حذف وحدة ${unit.name}`,
          onClick: () => handleDeleteUnit(unit),
        }, [
          createIcon("trash", { size: 14 }),
        ]),
      ];
    }

    function populateTableSlot(list) {
      clearChildren(tableContainer);

      if (state.loading && state.units.length === 0) {
        tableContainer.appendChild(el("div", { className: "skeleton-list", "aria-label": "جاري التحميل" }, [
          el("div", { className: "skeleton-row" }),
          el("div", { className: "skeleton-row" }),
          el("div", { className: "skeleton-row" }),
          el("div", { className: "skeleton-row" }),
        ]));
        return;
      }

      if (state.error) {
        tableContainer.appendChild(el("div", { className: "empty-state" }, [
          el("div", { className: "empty-icon-box" }, [createIcon("alert", { size: 24 })]),
          el("p", { text: state.error, style: "color: var(--color-danger); font-weight: 700;" }),
          el("button", {
            type: "button",
            className: "btn btn-primary",
            onClick: () => loadUnits(),
          }, [
            createIcon("refresh", { size: 16 }),
            el("span", { text: "إعادة المحاولة" }),
          ]),
        ]));
        return;
      }

      if (list.length === 0) {
        tableContainer.appendChild(el("div", { className: "empty-state" }, [
          el("div", { className: "empty-icon-box" }, [createIcon("scale", { size: 24 })]),
          el("p", {
            text: state.units.length === 0
              ? "لا توجد وحدات مسجلة حتى الآن. ابدأ بإضافة أول وحدة قياس."
              : "لا توجد وحدات مطابقة لخيارات البحث أو التصفية الحالية.",
          }),
          state.units.length > 0
            ? el("button", {
                type: "button",
                className: "btn btn-secondary",
                text: "إعادة ضبط الفلاتر",
                onClick: () => {
                  state.search = "";
                  state.categoryFilter = "all";
                  state.statusFilter = "all";
                  renderTableSection();
                },
              })
            : el("button", {
                type: "button",
                className: "btn btn-primary",
                onClick: () => openUnitFormModal(null),
              }, [
                createIcon("plus", { size: 16 }),
                el("span", { text: "إضافة أول وحدة" }),
              ]),
        ]));
        return;
      }

      const tbody = el("tbody");
      const mobileCards = el("div", { className: "units-mobile-cards" });

      for (const unit of list) {
        const base = resolveBaseUnit(unit);
        const depCount = getDependentCount(unit.id);

        const relationFormula = base
          ? `1 ${unit.symbol} = ${formatNumber(unit.conversion_factor, 6)} ${base.symbol}`
          : "وحدة مرجعية أساسية (× 1)";

        const precisionText = unit.allow_decimal
          ? `تقبل الكسور (${unit.decimal_places ?? 2} خانات)`
          : "أعداد صحيحة فقط";

        const row = el("tr", { className: unit.is_active ? "" : "row-inactive" }, [
          el("td", {}, [
            el("div", { className: "unit-name-cell" }, [
              el("div", { className: "unit-title-row" }, [
                base ? el("span", { className: "unit-sub-indent", text: "↳" }) : null,
                el("strong", { text: unit.name }),
                el("span", { className: "unit-symbol-chip", text: unit.symbol }),
                !base
                  ? el("span", { className: "badge badge-base", text: "أساسية" })
                  : el("span", { className: "badge badge-sub", text: `فرعية من ${base.name}` }),
              ]),
              unit.notes ? el("div", { className: "unit-notes", text: unit.notes }) : null,
            ]),
          ]),
          el("td", {}, [
            el("span", {
              className: `badge cat-badge--${unit.category}`,
              text: getCategoryLabel(unit.category),
            }),
          ]),
          el("td", {}, [
            el("span", { className: "formula-chip", text: relationFormula }),
            depCount > 0
              ? el("div", { className: "unit-notes", text: `تعتمد عليها ${depCount} وحدة فرعية` })
              : null,
          ]),
          el("td", {}, [
            el("span", {
              className: `badge ${unit.allow_decimal ? "badge-neutral" : "badge-warning"}`,
              text: precisionText,
            }),
          ]),
          el("td", {}, [
            el("span", {
              className: `badge ${unit.is_active ? "badge-active" : "badge-inactive"}`,
              text: unit.is_active ? "نشطة" : "معطلة",
            }),
          ]),
          el("td", {}, [
            el("div", { className: "row-actions" }, createUnitActionButtons(unit, base)),
          ]),
        ]);

        tbody.appendChild(row);

        const mobileCard = el("article", {
          className: `unit-card ${base ? "unit-card--sub" : ""} ${unit.is_active ? "" : "unit-card--inactive"}`,
        }, [
          el("div", { className: "unit-card-head" }, [
            el("div", { className: "unit-card-title-wrap" }, [
              el("div", { className: "unit-title-row" }, [
                base ? el("span", { className: "unit-sub-indent", text: "↳" }) : null,
                el("strong", { text: unit.name }),
                el("span", { className: "unit-symbol-chip", text: unit.symbol }),
              ]),
              el("div", { className: "unit-card-meta" }, [
                el("span", {
                  className: `badge cat-badge--${unit.category}`,
                  text: getCategoryLabel(unit.category),
                }),
                !base
                  ? el("span", { className: "badge badge-base", text: "أساسية" })
                  : el("span", { className: "badge badge-sub", text: `فرعية من ${base.name}` }),
                el("span", {
                  className: `badge ${unit.allow_decimal ? "badge-neutral" : "badge-warning"}`,
                  text: precisionText,
                }),
              ]),
            ]),
            el("span", {
              className: `badge ${unit.is_active ? "badge-active" : "badge-inactive"}`,
              text: unit.is_active ? "نشطة" : "معطلة",
            }),
          ]),
          el("div", { className: "unit-card-formula-row" }, [
            el("span", { className: "formula-chip", text: relationFormula }),
            depCount > 0
              ? el("span", { className: "unit-notes", text: `تعتمد عليها ${depCount} وحدة فرعية` })
              : null,
          ]),
          unit.notes ? el("div", { className: "unit-notes", text: unit.notes }) : null,
          el("div", { className: "unit-card-actions" }, createUnitActionButtons(unit, base)),
        ]);

        mobileCards.appendChild(mobileCard);
      }

      const table = el("table", { className: "data-table" }, [
        el("thead", {}, [
          el("tr", {}, [
            el("th", { text: "الوحدة والرمز" }),
            el("th", { text: "الفئة" }),
            el("th", { text: "معادلة التحويل" }),
            el("th", { text: "الدقة والكسور" }),
            el("th", { text: "الحالة" }),
            el("th", { text: "إجراءات" }),
          ]),
        ]),
        tbody,
      ]);

      tableContainer.appendChild(el("div", { className: "table-wrap units-desktop-table" }, [table]));
      tableContainer.appendChild(mobileCards);
    }

    function renderTableBodyOnly() {
      const nextFiltered = getFilteredUnits();
      countSubtitleEl.textContent = `يعرض ${formatNumber(nextFiltered.length, 0)} من أصل ${formatNumber(state.units.length, 0)} وحدة مسجلة`;
      populateTableSlot(nextFiltered);
    }

    populateTableSlot(filtered);

    return el("section", { className: "panel" }, [
      el("div", { className: "panel-header" }, [
        el("div", { className: "panel-title-group" }, [
          el("span", { className: "panel-title-icon" }, [createIcon("scale", { size: 19 })]),
          el("div", {}, [
            el("h2", { className: "panel-title", text: "دليل وحدات القياس المعتمدة" }),
            countSubtitleEl,
          ]),
        ]),
      ]),
      renderCategoryPills(),
      toolbar,
      tableContainer,
    ]);
  }

  const kpiSlot = el("div");
  const converterSlot = el("div");
  const tableSlot = el("div");
  let slotsMounted = false;

  function ensureSlots() {
    if (slotsMounted) return;
    container.replaceChildren(kpiSlot, converterSlot, tableSlot);
    slotsMounted = true;
  }

  function preserveScroll(fn) {
    const prevY = window.scrollY;
    fn();
    if (window.scrollY !== prevY) {
      window.scrollTo({ top: prevY, behavior: "instant" });
    }
  }

  function renderConverterSection() {
    ensureSlots();
    preserveScroll(() => {
      if (!state.error && state.units.length > 0) {
        converterSlot.replaceChildren(renderConverterPanel());
      } else {
        converterSlot.replaceChildren();
      }
    });
  }

  function renderTableSection() {
    ensureSlots();
    preserveScroll(() => {
      tableSlot.replaceChildren(renderTablePanel());
    });
  }

  function render() {
    ensureSlots();
    preserveScroll(() => {
      kpiSlot.replaceChildren(renderKpis());
      if (!state.error && state.units.length > 0) {
        converterSlot.replaceChildren(renderConverterPanel());
      } else {
        converterSlot.replaceChildren();
      }
      tableSlot.replaceChildren(renderTablePanel());
    });
  }

  function bindGlobalShortcut() {
    if (window.__MES_UNITS_SHORTCUT_BOUND__) return;
    window.__MES_UNITS_SHORTCUT_BOUND__ = true;
    document.addEventListener("keydown", (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const searchEl = document.getElementById("units-search-input");
      if (searchEl) {
        e.preventDefault();
        searchEl.focus();
      }
    });
  }

  return {
    mount() {
      bindGlobalShortcut();
      loadUnits();
    },
  };
}
