import { clearChildren, el } from "../utils/dom.js";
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

/**
 * شاشة إدارة وحدات القياس والتحويلات (Units Management Screen).
 */
export function createUnitsPage(container) {
  const state = {
    units: [],
    loading: true,
    error: null,
    search: "",
    categoryFilter: "all",
    statusFilter: "all",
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

  function syncConverterDefaults() {
    if (state.units.length === 0) return;

    const activeOrAll = state.units.filter((u) => u.is_active);
    const pool = activeOrAll.length > 0 ? activeOrAll : state.units;

    const fromExists = pool.some((u) => u.id === state.converter.fromId);
    if (!fromExists) {
      // تفضيل وحدة فرعية عند البداية لإبراز فائدة التحويل مباشرة (مثل الطن -> كجم)
      const preferred = pool.find((u) => u.base_unit) || pool[0];
      state.converter.fromId = preferred?.id || "";
    }

    const fromUnit = state.units.find((u) => u.id === state.converter.fromId);
    if (!fromUnit) return;

    const sameCategory = state.units.filter((u) => u.category === fromUnit.category);
    const toExists = sameCategory.some((u) => u.id === state.converter.toId);
    if (!toExists) {
      const target =
        sameCategory.find((u) => u.id === fromUnit.base_unit) ||
        sameCategory.find((u) => u.id !== fromUnit.id) ||
        fromUnit;
      state.converter.toId = target?.id || "";
    }
  }

  function getFilteredUnits() {
    const q = normalizeText(state.search).toLowerCase();
    return state.units.filter((unit) => {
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
  }

  async function loadUnits() {
    state.loading = true;
    state.error = null;
    render();

    try {
      state.units = await unitsService.list();
      syncConverterDefaults();
    } catch (err) {
      state.error = err.message || "تعذر تحميل وحدات القياس.";
    } finally {
      state.loading = false;
      render();
    }
  }

  function openUnitFormModal(existingUnit = null) {
    const isEdit = Boolean(existingUnit);
    const dependentCount = isEdit ? getDependentCount(existingUnit.id) : 0;

    const formData = {
      name: existingUnit?.name || "",
      symbol: existingUnit?.symbol || "",
      category: existingUnit?.category || "weight",
      unitType: existingUnit?.base_unit ? "sub" : "base",
      base_unit: existingUnit?.base_unit || "",
      conversion_factor: existingUnit ? String(existingUnit.conversion_factor) : "1",
      allow_decimal: existingUnit ? Boolean(existingUnit.allow_decimal) : true,
      decimal_places: existingUnit ? String(existingUnit.decimal_places ?? 2) : "2",
      is_active: existingUnit ? Boolean(existingUnit.is_active) : true,
      notes: existingUnit?.notes || "",
    };

    let formErrorText = "";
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

    const unitTypeSelect = el("select", {
      className: "select",
      disabled: dependentCount > 0,
    }, [
      el("option", { value: "base", text: "وحدة أساسية مستقلة", selected: formData.unitType === "base" }),
      el("option", { value: "sub", text: "وحدة فرعية تابعة لوحدة أساسية", selected: formData.unitType === "sub" }),
    ]);

    const baseUnitSelect = el("select", { className: "select" });
    const factorInput = el("input", {
      className: "input ltr-num",
      type: "text",
      inputMode: "decimal",
      placeholder: "مثال: 1000 أو 0.001",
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

    const previewBox = el("div", { className: "formula-preview" });
    const submitBtn = el("button", {
      type: "submit",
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
      const isSub = unitTypeSelect.value === "sub";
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

      // تحديث معاينة المعادلة الحية
      const uName = normalizeText(nameInput.value) || "هذه الوحدة";
      const uSymbol = normalizeText(symbolInput.value);
      const displayUnit = uSymbol ? `${uName} (${uSymbol})` : uName;

      if (!isSub) {
        previewBox.textContent = `معاينة: "${displayUnit}" ستعمل كوحدة قياس أساسية مرجعية (معامل التحويل = 1).`;
      } else {
        const selectedBase = state.units.find((u) => u.id === baseUnitSelect.value);
        const factorVal = Number(toWesternDigits(factorInput.value));
        if (!selectedBase) {
          previewBox.textContent = "تنبيه: أنشئ وحدة أساسية في هذه الفئة أولاً لتتمكن من ربط وحدة فرعية بها.";
        } else if (!Number.isFinite(factorVal) || factorVal <= 0) {
          previewBox.textContent = `معاينة: أدخل معامل تحويل صحيح لربط "${displayUnit}" بـ "${selectedBase.name}".`;
        } else {
          previewBox.textContent = `معاينة المعادلة: 1 ${displayUnit} = ${formatNumber(factorVal, 6)} ${selectedBase.name} (${selectedBase.symbol})`;
        }
      }
    }

    categorySelect.addEventListener("change", () => {
      formData.category = categorySelect.value;
      formData.base_unit = "";
      updateDynamicSections();
    });
    unitTypeSelect.addEventListener("change", updateDynamicSections);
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

        const isSub = unitTypeSelect.value === "sub";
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
          formErrorText = "لا توجد وحدة أساسية في هذه الفئة. أنشئ وحدة أساسية أولاً أو اختر نوع الوحدة (وحدة أساسية).";
          errorBanner.textContent = formErrorText;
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
        submitBtn.disabled = true;
        submitBtn.textContent = "جاري الحفظ...";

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
          submitBtn.disabled = false;
          submitBtn.textContent = isEdit ? "حفظ التعديلات" : "إضافة الوحدة";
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
        unitTypeSelect,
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
        el("button", {
          type: "button",
          className: "btn btn-primary",
          text: isEdit ? "حفظ التعديلات" : "إضافة الوحدة",
          onClick: () => form.requestSubmit(),
        }),
      ],
    });

    // ربط الزر داخل النموذج عند الضغط على Enter أو عبر requestSubmit
    submitBtn.hidden = true;
    form.appendChild(submitBtn);

    updateDynamicSections();
    nameInput.focus();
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
      },
      {
        label: "الوحدات الأساسية المرجعية",
        value: formatNumber(baseCount, 0),
        hint: "مرجع توحيد الجرد وحساب التكاليف",
      },
      {
        label: "فئات القياس المغطاة",
        value: `${formatNumber(coveredCategories, 0)} / ${Object.keys(UNIT_CATEGORIES).length}`,
        hint: "وزن، حجم، عدد، طول، مساحة، وقت",
      },
      {
        label: "وحدات أعداد صحيحة فقط",
        value: formatNumber(integerOnlyCount, 0),
        hint: "تمنع إدخال كسور وهمية في القطع والكراتين",
      },
    ];

    return el("section", { className: "kpi-grid", "aria-label": "ملخص الوحدات" }, kpis.map((item) =>
      el("article", { className: "kpi-card" }, [
        el("div", { className: "kpi-label", text: item.label }),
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

    const priceInput = el("input", {
      className: "input ltr-num",
      type: "text",
      inputMode: "decimal",
      value: state.converter.unitPrice,
      placeholder: "اختياري: سعر وحدة الشراء",
    });

    const resultBox = el("div", { className: "converter-result" });

    function updateConverterResult() {
      clearChildren(resultBox);
      const currentFrom = state.units.find((u) => u.id === state.converter.fromId);
      const currentTo = state.units.find((u) => u.id === state.converter.toId);

      const calc = convertBetweenUnits({
        quantity: state.converter.quantity,
        fromUnit: currentFrom,
        toUnit: currentTo,
        unitPrice: state.converter.unitPrice,
      });

      if (!calc.ok) {
        resultBox.appendChild(el("span", { style: "color: var(--color-text-muted);", text: calc.error }));
        return;
      }

      const qtyDisplay = formatNumber(Number(toWesternDigits(state.converter.quantity || 0)), 4);
      const convertedDisplay = formatNumber(calc.convertedQty, currentTo.decimal_places ?? 4);

      resultBox.appendChild(el("div", {}, [
        el("div", { style: "font-size: 0.82rem; color: var(--color-text-muted);", text: "نتيجة تحويل الكمية" }),
        el("div", {
          className: "converter-highlight",
          text: `${qtyDisplay} ${currentFrom.symbol} = ${convertedDisplay} ${currentTo.symbol}`,
        }),
      ]));

      if (calc.convertedUnitPrice !== null) {
        resultBox.appendChild(el("div", {}, [
          el("div", { style: "font-size: 0.82rem; color: var(--color-text-muted);", text: `تكلفة الـ 1 ${currentTo.symbol} تلقائياً` }),
          el("div", {
            className: "converter-highlight",
            text: formatCurrency(calc.convertedUnitPrice, "للوحدة"),
          }),
        ]));
      } else {
        resultBox.appendChild(el("div", {
          style: "font-size: 0.84rem; color: var(--color-text-secondary);",
          text: `معامل التحويل المباشر: 1 ${currentFrom.symbol} = ${formatNumber(calc.ratio, 6)} ${currentTo.symbol}`,
        }));
      }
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
      render();
    });
    toSelect.addEventListener("change", () => {
      state.converter.toId = toSelect.value;
      updateConverterResult();
    });

    updateConverterResult();

    return el("section", { className: "panel" }, [
      el("div", { className: "panel-header" }, [
        el("div", {}, [
          el("h2", { className: "panel-title", text: "حاسبة التحويل وتكلفة الوحدة السريعة" }),
          el("p", {
            className: "panel-subtitle",
            text: "تحقق فوراً من معادلات التحويل وتكلفة وحدة التصنيع عند الشراء بوحدة أكبر (مثل: الشراء بالطن والتصنيع بالجرام).",
          }),
        ]),
      ]),
      el("div", { className: "panel-body" }, [
        el("div", { className: "converter-grid" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الكمية" }),
            qtyInput,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "من وحدة" }),
            fromSelect,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "إلى وحدة" }),
            toSelect,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "سعر وحدة الشراء (اختياري)" }),
            priceInput,
          ]),
        ]),
        resultBox,
      ]),
    ]);
  }

  function renderTablePanel() {
    const filtered = getFilteredUnits();

    const searchInput = el("input", {
      className: "input input-search",
      type: "search",
      placeholder: "ابحث باسم الوحدة أو الرمز أو الملاحظة...",
      value: state.search,
    });
    searchInput.addEventListener("input", () => {
      state.search = searchInput.value;
      // إعادة رسم الجدول فقط للحفاظ على تركيز مربع البحث
      renderTableBodyOnly();
    });

    const categorySelect = el("select", { className: "select select-compact" }, [
      el("option", { value: "all", text: "كل الفئات", selected: state.categoryFilter === "all" }),
      ...Object.values(UNIT_CATEGORIES).map((cat) =>
        el("option", { value: cat.key, text: cat.label, selected: state.categoryFilter === cat.key })
      ),
    ]);
    categorySelect.addEventListener("change", () => {
      state.categoryFilter = categorySelect.value;
      render();
    });

    const statusSelect = el("select", { className: "select select-compact" }, [
      el("option", { value: "all", text: "كل الحالات", selected: state.statusFilter === "all" }),
      el("option", { value: "active", text: "النشطة فقط", selected: state.statusFilter === "active" }),
      el("option", { value: "inactive", text: "المعطلة فقط", selected: state.statusFilter === "inactive" }),
    ]);
    statusSelect.addEventListener("change", () => {
      state.statusFilter = statusSelect.value;
      render();
    });

    const toolbar = el("div", { className: "toolbar" }, [
      el("div", { className: "toolbar-filters" }, [searchInput, categorySelect, statusSelect]),
      el("div", { className: "row-actions" }, [
        el("button", {
          type: "button",
          className: "btn btn-secondary",
          text: "تحديث",
          onClick: () => loadUnits(),
        }),
        el("button", {
          type: "button",
          className: "btn btn-primary",
          text: "+ إضافة وحدة جديدة",
          onClick: () => openUnitFormModal(null),
        }),
      ]),
    ]);

    const tableContainer = el("div", { id: "units-table-slot" });
    const countSubtitleEl = el("p", {
      className: "panel-subtitle",
      text: `يعرض ${formatNumber(filtered.length, 0)} من أصل ${formatNumber(state.units.length, 0)} وحدة مسجلة`,
    });

    function populateTableSlot(list) {
      clearChildren(tableContainer);

      if (state.loading) {
        tableContainer.appendChild(el("div", { className: "empty-state" }, [
          el("div", { className: "empty-icon", text: "⏳" }),
          el("p", { text: "جاري تحميل وحدات القياس..." }),
        ]));
        return;
      }

      if (state.error) {
        tableContainer.appendChild(el("div", { className: "empty-state" }, [
          el("div", { className: "empty-icon", text: "⚠️" }),
          el("p", { text: state.error, style: "color: var(--color-danger); font-weight: 700;" }),
          el("button", {
            type: "button",
            className: "btn btn-primary",
            text: "إعادة المحاولة",
            onClick: () => loadUnits(),
          }),
        ]));
        return;
      }

      if (list.length === 0) {
        tableContainer.appendChild(el("div", { className: "empty-state" }, [
          el("div", { className: "empty-icon", text: "⚖️" }),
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
                  render();
                },
              })
            : null,
        ]));
        return;
      }

      const tbody = el("tbody");
      for (const unit of list) {
        const base = resolveBaseUnit(unit);
        const depCount = getDependentCount(unit.id);

        const relationFormula = base
          ? `1 ${unit.symbol} = ${formatNumber(unit.conversion_factor, 6)} ${base.symbol}`
          : "وحدة مرجعية أساسية (× 1)";

        const precisionText = unit.allow_decimal
          ? `تقبل الكسور (${unit.decimal_places ?? 2} خانات)`
          : "أعداد صحيحة فقط (بدون كسور)";

        const row = el("tr", {}, [
          el("td", {}, [
            el("div", { className: "unit-name-cell" }, [
              el("div", { className: "unit-title-row" }, [
                el("strong", { text: unit.name }),
                el("span", { className: "unit-symbol-chip", text: unit.symbol }),
                !base
                  ? el("span", { className: "badge badge-base", text: "وحدة أساس" })
                  : el("span", { className: "badge badge-sub", text: `تابعة لـ ${base.name}` }),
              ]),
              unit.notes ? el("div", { className: "unit-notes", text: unit.notes }) : null,
            ]),
          ]),
          el("td", {}, [
            el("span", { className: "badge badge-category", text: getCategoryLabel(unit.category) }),
          ]),
          el("td", {}, [
            el("span", { style: "font-weight: 600;", text: relationFormula }),
            depCount > 0
              ? el("div", { className: "unit-notes", text: `تعتمد عليها ${depCount} وحدة فرعية` })
              : null,
          ]),
          el("td", {}, [
            el("span", {
              className: `badge ${unit.allow_decimal ? "badge-category" : "badge-warning"}`,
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
            el("div", { className: "row-actions" }, [
              el("button", {
                type: "button",
                className: "btn btn-secondary btn-sm",
                text: "تعديل",
                onClick: () => openUnitFormModal(unit),
              }),
              el("button", {
                type: "button",
                className: "btn btn-ghost btn-sm",
                text: unit.is_active ? "تعطيل" : "تفعيل",
                onClick: () => handleToggleActive(unit),
              }),
              el("button", {
                type: "button",
                className: "btn btn-ghost btn-sm",
                style: "color: var(--color-danger);",
                text: "حذف",
                onClick: () => handleDeleteUnit(unit),
              }),
            ]),
          ]),
        ]);

        tbody.appendChild(row);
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

      tableContainer.appendChild(el("div", { className: "table-wrap" }, [table]));
    }

    function renderTableBodyOnly() {
      const nextFiltered = getFilteredUnits();
      countSubtitleEl.textContent = `يعرض ${formatNumber(nextFiltered.length, 0)} من أصل ${formatNumber(state.units.length, 0)} وحدة مسجلة`;
      populateTableSlot(nextFiltered);
    }

    populateTableSlot(filtered);

    return el("section", { className: "panel" }, [
      el("div", { className: "panel-header" }, [
        el("div", {}, [
          el("h2", { className: "panel-title", text: "دليل وحدات القياس المعتمدة" }),
          countSubtitleEl,
        ]),
      ]),
      toolbar,
      tableContainer,
    ]);
  }

  function render() {
    clearChildren(container);
    container.appendChild(renderKpis());
    if (!state.loading && !state.error && state.units.length > 0) {
      container.appendChild(renderConverterPanel());
    }
    container.appendChild(renderTablePanel());
  }

  return {
    mount() {
      loadUnits();
    },
  };
}
