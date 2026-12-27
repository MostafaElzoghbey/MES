import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { isTextInputElement, matchesShortcutEvent } from "../utils/shortcuts.js";
import { itemsService } from "../services/itemsService.js";
import { unitsService } from "../services/unitsService.js";
import { itemUnitsRelationsService } from "../services/itemUnitsRelationsService.js";
import { accountsService } from "../services/accountsService.js";
import { accountsSetsService } from "../services/accountsSetsService.js";
import { OPERATION_TONE_LABELS, OPERATION_TONES, operationTypesService } from "../services/operationTypesService.js";
import { getItemLinkedUnitRelations } from "../services/dailyTransactionsService.js";
import {
  OUTPUT_PRODUCT_TYPES,
  buildProductionDetailBody,
  formatRecipeLinesForExcel,
  getAllowedAccountsForRecipeRole,
  getDefaultAccountsForRecipeRole,
  getOutputTargetKey,
  isPopulatedRecipeLine,
  parseRecipeLines,
  parseRecipeLinesFromExcel,
  prepareProductionDetailSaveBody,
  productionDetailsService,
  resolveProductionOperationRoles,
  validateProductionDetailPayload,
} from "../services/productionDetailsService.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";

const TONE_LABELS = OPERATION_TONE_LABELS;
const TONE_OPTIONS = OPERATION_TONES.map((t) => ({ value: t.value, label: t.label }));

export function createProductionDetailsPage(container, { onNavigateToProduction } = {}) {
  const state = {
    records: [],
    items: [],
    units: [],
    itemUnitsRelations: [],
    accounts: [],
    accountSets: [],
    operationTypes: [],
    loading: true,
    error: null,
  };

  function getItemMap() {
    return new Map((state.items || []).map((it) => [it.id, it]));
  }

  function getUnitMap() {
    return new Map((state.units || []).map((u) => [u.id, u]));
  }

  function getAccountMap() {
    return new Map((state.accounts || []).map((acc) => [acc.id, acc]));
  }

  function getItemName(id) {
    if (!id) return "—";
    return getItemMap().get(id)?.name || "صنف غير معروف";
  }

  function getUnitName(id) {
    if (!id) return "—";
    return getUnitMap().get(id)?.name || "وحدة غير معروفة";
  }

  function getAccountName(id) {
    if (!id) return "—";
    return getAccountMap().get(id)?.name || "حساب غير معروف";
  }

  function getItemSelectOptions(selectedId = "") {
    return (state.items || [])
      .filter((it) => it.is_active !== false || it.id === selectedId)
      .map((it) => ({
        value: it.id,
        label: it.is_active === false ? `${it.name} (معطل)` : it.name,
        meta: it.category || "",
      }));
  }

  function getLinkedUnitOptionsForItem(itemId, includeUnitId = "") {
    if (!itemId) return [];
    const unitMap = getUnitMap();
    const relations = getItemLinkedUnitRelations(state.itemUnitsRelations, itemId, {
      includeUnitId,
    });
    return relations.map((rel) => {
      const unitObj = unitMap.get(rel.unit);
      const uName = unitObj?.name || rel.expand?.unit?.name || "وحدة";
      return {
        value: rel.unit,
        label: rel.is_base ? `${uName} (أساسي)` : uName,
        isBase: Boolean(rel.is_base),
      };
    });
  }

  function getDefaultUnitIdForItem(itemId) {
    const opts = getLinkedUnitOptionsForItem(itemId);
    if (opts.length === 0) return "";
    return (opts.find((o) => o.isBase) || opts[0]).value;
  }

  function getOutputTargetOptions(outputLines = [], currentLine = null) {
    const seen = new Set();
    const options = [];

    for (const out of Array.isArray(outputLines) ? outputLines : []) {
      const itemId = normalizeText(out?.item);
      const unitId = normalizeText(out?.unit);
      if (!itemId || !unitId) continue;
      const key = getOutputTargetKey(itemId, unitId);
      if (seen.has(key)) continue;
      seen.add(key);
      const outType = OUTPUT_PRODUCT_TYPES.includes(out?.output_type) ? out.output_type : "منتج أساسي";
      options.push({
        value: key,
        itemId,
        unitId,
        label: `${getItemName(itemId)} (${getUnitName(unitId)}) — ${outType}`,
      });
    }

    if (currentLine?.target_output_item && currentLine?.target_output_unit) {
      const curKey = getOutputTargetKey(currentLine.target_output_item, currentLine.target_output_unit);
      if (curKey && !seen.has(curKey)) {
        options.push({
          value: curKey,
          itemId: currentLine.target_output_item,
          unitId: currentLine.target_output_unit,
          label: `${getItemName(currentLine.target_output_item)} (${getUnitName(currentLine.target_output_unit)}) (مخرج محذوف من القائمة)`,
          stale: true,
        });
      }
    }

    return options;
  }

  function getOperationTypeOptionsForRole(role, selectedId = "") {
    const roles = resolveProductionOperationRoles(state.operationTypes);
    const preferredTone = roles[role]?.tone || (role === "output" ? "production" : "issue");
    const keepId = normalizeText(selectedId);
    return (state.operationTypes || [])
      .filter((op) => op && (op.is_active !== false || normalizeText(op.id) === keepId))
      .sort((a, b) => {
        const aMatch = normalizeText(a.tone) === preferredTone ? 0 : 1;
        const bMatch = normalizeText(b.tone) === preferredTone ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return String(a.name || "").localeCompare(String(b.name || ""), "ar");
      })
      .map((op) => ({
        value: op.id,
        label: op.is_active === false ? `${op.name} (معطلة)` : op.name,
      }));
  }

  function resolveOperationTypeName(opId, role) {
    const cleanId = normalizeText(opId);
    if (cleanId) {
      const matched = (state.operationTypes || []).find((op) => normalizeText(op?.id) === cleanId);
      if (matched) return matched.name;
    }
    return resolveProductionOperationRoles(state.operationTypes)[role]?.name || "—";
  }

  function resolveOperationTypeIdInput(rawVal, role) {
    const norm = normalizeText(rawVal);
    if (norm) {
      const matched = (state.operationTypes || []).find(
        (op) => normalizeText(op?.id) === norm || normalizeText(op?.name) === norm
      );
      if (matched) return matched.id;
    }
    return resolveProductionOperationRoles(state.operationTypes)[role]?.id || "";
  }

  function createLinesSectionEditor({
    role,
    title,
    subtitle = "",
    initialOperationTypeId = "",
    initialLines = [],
    getOutputLines = null,
    onChange = null,
    onOperationTypeChange = null,
    onOutputsChanged = null,
    compact = false,
  }) {
    const minRows = role === "packaging" ? 0 : 1;
    let selectedOperationTypeId =
      normalizeText(initialOperationTypeId)
      || resolveProductionOperationRoles(state.operationTypes)[role]?.id
      || "";

    const getSectionDefaults = () =>
      getDefaultAccountsForRecipeRole(
        state.accounts,
        state.accountSets,
        state.operationTypes,
        role,
        { operationTypeId: selectedOperationTypeId }
      );

    const makeBlankLine = () => {
      const defaults = getSectionDefaults();
      const base = {
        item: "",
        unit: "",
        default_quantity: "",
        from_account: defaults.from_account || "",
        to_account: defaults.to_account || "",
      };
      if (role === "output") {
        base.output_type = "منتج أساسي";
      }
      if (role === "packaging") {
        const currentOutputs = typeof getOutputLines === "function" ? getOutputLines() : [];
        const validTargets = getOutputTargetOptions(currentOutputs);
        if (validTargets.length === 1) {
          base.target_output_item = validTargets[0].itemId;
          base.target_output_unit = validTargets[0].unitId;
        } else {
          base.target_output_item = "";
          base.target_output_unit = "";
        }
      }
      return base;
    };

    const parsedInitial = parseRecipeLines(initialLines, { role });
    const lines = parsedInitial.length > 0
      ? parsedInitial.map((l) => ({ ...l }))
      : (minRows > 0 ? [makeBlankLine()] : []);

    let rowCleanups = [];
    const targetSelectRefs = new Map();

    const rowsHost = el("div", { className: "pd-section-rows" });
    const countBadge = el("span", {
      className: "pd-section-count ltr-num",
      text: formatNumber(lines.length, 0),
    });

    const opOptions = getOperationTypeOptionsForRole(role, selectedOperationTypeId);
    const opTypeSelect = el("select", {
      className: "select select-compact pd-section-op-select",
      "aria-label": `نوع الحركة لقسم ${title}`,
      onChange: () => {
        selectedOperationTypeId = opTypeSelect.value;
        const { fromAccounts, toAccounts } = getAllowedAccountsForRecipeRole(
          state.accounts,
          state.accountSets,
          state.operationTypes,
          role,
          { operationTypeId: selectedOperationTypeId }
        );
        const validFrom = new Set(fromAccounts.map((a) => a.id));
        const validTo = new Set(toAccounts.map((a) => a.id));
        const nextDefs = getSectionDefaults();
        lines.forEach((line) => {
          if (line.from_account && !validFrom.has(line.from_account)) {
            line.from_account = nextDefs.from_account || "";
          } else if (!line.from_account) {
            line.from_account = nextDefs.from_account || "";
          }
          if (line.to_account && !validTo.has(line.to_account)) {
            line.to_account = nextDefs.to_account || "";
          } else if (!line.to_account) {
            line.to_account = nextDefs.to_account || "";
          }
        });
        renderRows();
        onOperationTypeChange?.(selectedOperationTypeId);
        notifyChange();
      },
    }, [
      el("option", { value: "", text: "تلقائي حسب القواعد" }),
      ...opOptions.map((opt) =>
        el("option", { value: opt.value, text: opt.label, selected: opt.value === selectedOperationTypeId })
      ),
    ]);

    const addBtnLabel = role === "input"
      ? "إضافة مادة خام"
      : role === "output"
        ? "إضافة منتج مخرج"
        : "إضافة صنف تعبئة";

    const addBtn = el("button", {
      type: "button",
      className: "btn btn-secondary btn-sm pd-add-line-btn",
      onClick: () => {
        lines.push(makeBlankLine());
        renderRows();
        onOperationTypeChange?.(selectedOperationTypeId);
        notifyChange();
      },
    }, [createIcon("plus", { size: 13 }), el("span", { text: addBtnLabel })]);

    const noteBanner = role === "packaging"
      ? el("div", { className: "pd-packaging-note" }, [
          createIcon("spark", { size: 15 }),
          el("span", {
            text: "التعبئة والتغليف تُعرّف للوحدة الواحدة (1) من المنتج المخرج المرتبط: داخل شاشة الإنتاج يتم حساب الكمية آلياً بضرب كمية المخرج × كمية التعبئة للوحدة ولا يمكن تعديلها هناك.",
          }),
        ])
      : null;

    const sectionEl = el("section", {
      className: `pd-editor-section pd-editor-section--${role} ${compact ? "pd-editor-section--compact" : ""}`.trim(),
    }, [
      el("div", { className: "pd-editor-section__head" }, [
        el("div", { className: "pd-editor-section__title-wrap" }, [
          el("h4", { className: "pd-editor-section__title" }, [
            el("span", { text: title }),
            countBadge,
          ]),
          subtitle ? el("p", { className: "pd-editor-section__subtitle", text: subtitle }) : null,
        ]),
        el("div", { className: "pd-editor-section__tools" }, [
          el("label", { className: "pd-section-op-wrap" }, [
            el("span", { className: "pd-section-op-label", text: "نوع الحركة:" }),
            opTypeSelect,
          ]),
          addBtn,
        ]),
      ]),
      noteBanner,
      rowsHost,
    ]);

    function getLinesSnapshot() {
      return lines.map((line) => ({ ...line }));
    }

    function notifyChange() {
      countBadge.textContent = formatNumber(lines.length, 0);
      const snapshot = getLinesSnapshot();
      onChange?.(snapshot);
      if (role === "output") {
        onOutputsChanged?.(snapshot);
      }
    }

    function cleanupRowControls() {
      while (rowCleanups.length > 0) {
        try {
          rowCleanups.pop()?.();
        } catch {
          // ignore cleanup failure
        }
      }
      targetSelectRefs.clear();
    }

    function populateUnitSelect(unitSelect, itemId, selectedUnitId) {
      const unitOpts = getLinkedUnitOptionsForItem(itemId, selectedUnitId);
      clearChildren(unitSelect);
      if (!itemId) {
        unitSelect.appendChild(el("option", { value: "", text: "اختر الصنف أولاً..." }));
        unitSelect.disabled = true;
        return;
      }
      if (unitOpts.length === 0) {
        unitSelect.appendChild(el("option", { value: "", text: "لا توجد وحدات مرتبطة بالصنف" }));
        unitSelect.disabled = true;
        return;
      }
      unitSelect.disabled = false;
      unitSelect.appendChild(el("option", { value: "", text: "اختر الوحدة..." }));
      for (const opt of unitOpts) {
        unitSelect.appendChild(
          el("option", {
            value: opt.value,
            text: opt.label,
            selected: opt.value === selectedUnitId,
          })
        );
      }
      unitSelect.value = selectedUnitId || "";
    }

    function populateTargetOutputSelect(targetSelect, line, outputLines) {
      const opts = getOutputTargetOptions(outputLines, line);
      const currentKey = getOutputTargetKey(line.target_output_item, line.target_output_unit);
      clearChildren(targetSelect);
      targetSelect.appendChild(
        el("option", {
          value: "",
          text: opts.length === 0 ? "أضف منتجاً مخرجاً أولاً..." : "اختر المنتج المخرج المرتبط...",
          selected: !currentKey,
        })
      );
      for (const opt of opts) {
        targetSelect.appendChild(
          el("option", {
            value: opt.value,
            text: opt.label,
            selected: opt.value === currentKey,
          })
        );
      }
      targetSelect.value = currentKey || "";
      targetSelect.disabled = opts.length === 0;
    }

    function renderRows() {
      cleanupRowControls();
      clearChildren(rowsHost);
      countBadge.textContent = formatNumber(lines.length, 0);

      if (lines.length === 0) {
        rowsHost.appendChild(
          el("div", { className: "pd-empty-section-hint" }, [
            el("span", { text: "لا توجد بنود تعبئة وتغليف حالياً (اختياري). اضغط «إضافة صنف تعبئة» عند الحاجة." }),
          ])
        );
        return;
      }

      const currentOutputLines = role === "packaging" && typeof getOutputLines === "function"
        ? getOutputLines()
        : [];

      lines.forEach((line, idx) => {
        const { fromAccounts, toAccounts } = getAllowedAccountsForRecipeRole(
          state.accounts,
          state.accountSets,
          state.operationTypes,
          role,
          {
            operationTypeId: selectedOperationTypeId,
            includeFromIds: line.from_account ? [line.from_account] : [],
            includeToIds: line.to_account ? [line.to_account] : [],
          }
        );

        const unitSelect = el("select", {
          className: "select pd-unit-select",
          "aria-label": `الوحدة - صف ${idx + 1}`,
          onChange: () => {
            line.unit = unitSelect.value;
            notifyChange();
          },
        });
        populateUnitSelect(unitSelect, line.item, line.unit);

        const itemCombo = createSearchableSelect({
          options: getItemSelectOptions(line.item),
          value: line.item || "",
          placeholder: "اختر الصنف...",
          searchPlaceholder: "ابحث باسم الصنف...",
          ariaLabel: `الصنف - صف ${idx + 1}`,
          className: "pd-combo-item",
          minPopoverWidth: 260,
          onChange: (nextItemId) => {
            line.item = nextItemId;
            const validUnits = getLinkedUnitOptionsForItem(nextItemId);
            if (!validUnits.some((u) => u.value === line.unit)) {
              line.unit = getDefaultUnitIdForItem(nextItemId);
            }
            populateUnitSelect(unitSelect, line.item, line.unit);
            notifyChange();
          },
        });
        rowCleanups.push(() => itemCombo.destroy());

        const qtyInput = el("input", {
          type: "number",
          step: "any",
          min: "0",
          dir: "ltr",
          className: "input ltr-num pd-qty-input",
          value: line.default_quantity === undefined || line.default_quantity === null ? "" : String(line.default_quantity),
          placeholder: role === "packaging" ? "للوحدة (1)" : "الكمية",
          "aria-label": role === "packaging" ? `الكمية لكل وحدة مخرج - صف ${idx + 1}` : `الكمية الافتراضية - صف ${idx + 1}`,
          onInput: () => {
            line.default_quantity = qtyInput.value;
            notifyChange();
          },
        });

        let outputTypeSelect = null;
        if (role === "output") {
          const curType = OUTPUT_PRODUCT_TYPES.includes(line.output_type) ? line.output_type : "منتج أساسي";
          line.output_type = curType;
          outputTypeSelect = el("select", {
            className: "select pd-output-type-select",
            "aria-label": `تصنيف المنتج - صف ${idx + 1}`,
            onChange: () => {
              line.output_type = outputTypeSelect.value || "منتج أساسي";
              notifyChange();
            },
          }, OUTPUT_PRODUCT_TYPES.map((t) =>
            el("option", { value: t, text: t, selected: t === curType })
          ));
        }

        let targetOutputSelect = null;
        if (role === "packaging") {
          targetOutputSelect = el("select", {
            className: "select pd-target-output-select",
            "aria-label": `المنتج المخرج المرتبط - صف ${idx + 1}`,
            onChange: () => {
              const rawKey = targetOutputSelect.value;
              if (!rawKey) {
                line.target_output_item = "";
                line.target_output_unit = "";
              } else {
                const [tItem = "", tUnit = ""] = rawKey.split("::");
                line.target_output_item = tItem;
                line.target_output_unit = tUnit;
              }
              notifyChange();
            },
          });
          populateTargetOutputSelect(targetOutputSelect, line, currentOutputLines);
          targetSelectRefs.set(idx, targetOutputSelect);
        }

        const fromCombo = createSearchableSelect({
          options: fromAccounts.map((acc) => ({
            value: acc.id,
            label: acc.is_active === false ? `${acc.name} (معطل)` : acc.name,
            meta: acc.account_type || "",
          })),
          value: line.from_account || "",
          placeholder: "من مخزن / حساب...",
          searchPlaceholder: "ابحث في الحسابات...",
          ariaLabel: `من مخزن / حساب - صف ${idx + 1}`,
          className: "pd-combo-account",
          minPopoverWidth: 230,
          onChange: (val) => {
            line.from_account = val;
            notifyChange();
          },
        });
        rowCleanups.push(() => fromCombo.destroy());

        const toCombo = createSearchableSelect({
          options: toAccounts.map((acc) => ({
            value: acc.id,
            label: acc.is_active === false ? `${acc.name} (معطل)` : acc.name,
            meta: acc.account_type || "",
          })),
          value: line.to_account || "",
          placeholder: "إلى مخزن / حساب...",
          searchPlaceholder: "ابحث في الحسابات...",
          ariaLabel: `إلى مخزن / حساب - صف ${idx + 1}`,
          className: "pd-combo-account",
          minPopoverWidth: 230,
          onChange: (val) => {
            line.to_account = val;
            notifyChange();
          },
        });
        rowCleanups.push(() => toCombo.destroy());

        const canRemove = lines.length > minRows;
        const removeBtn = el("button", {
          type: "button",
          className: "btn btn-ghost btn-icon btn-sm pd-remove-line-btn",
          disabled: !canRemove,
          "aria-label": `حذف صف ${idx + 1}`,
          onClick: () => {
            if (lines.length <= minRows) return;
            lines.splice(idx, 1);
            renderRows();
            notifyChange();
          },
        }, [createIcon("trash", { size: 14 })]);

        const fieldCell = (labelText, childNode, extraClass = "") =>
          el("div", { className: `pd-line-cell ${extraClass}`.trim() }, [
            el("span", { className: "pd-line-cell__label", text: labelText }),
            childNode,
          ]);

        const topCells = [
          el("div", { className: "pd-line-index ltr-num", text: `#${idx + 1}` }),
          fieldCell("الصنف *", itemCombo.element, "pd-line-cell--item"),
          fieldCell("الوحدة *", unitSelect, "pd-line-cell--unit"),
        ];

        if (outputTypeSelect) {
          topCells.push(fieldCell("نوع المنتج *", outputTypeSelect, "pd-line-cell--output-type"));
        }

        topCells.push(
          fieldCell(
            role === "packaging" ? "الكمية / 1 وحدة *" : "الكمية الافتراضية *",
            qtyInput,
            "pd-line-cell--qty"
          )
        );

        if (targetOutputSelect) {
          topCells.push(fieldCell("مرتبط بالمخرج *", targetOutputSelect, "pd-line-cell--target-output"));
        }

        topCells.push(el("div", { className: "pd-line-cell pd-line-cell--actions" }, [removeBtn]));

        rowsHost.appendChild(
          el("div", {
            className: `pd-line-row pd-line-row--${role}`.trim(),
          }, [
            el("div", { className: `pd-line-row__top pd-line-row__top--${role}`.trim() }, topCells),
            el("div", { className: "pd-line-row__accounts" }, [
              fieldCell("من حساب *", fromCombo.element, "pd-line-cell--account"),
              el("div", { className: "pd-line-accounts-arrow", "aria-hidden": "true", text: "←" }),
              fieldCell("إلى حساب *", toCombo.element, "pd-line-cell--account"),
            ]),
          ])
        );
      });
    }

    function syncOutputTargets(latestOutputs = []) {
      if (role !== "packaging") return;
      const validKeys = new Set(
        (Array.isArray(latestOutputs) ? latestOutputs : [])
          .filter((o) => normalizeText(o?.item) && normalizeText(o?.unit))
          .map((o) => getOutputTargetKey(o.item, o.unit))
      );

      let mutated = false;
      lines.forEach((line, idx) => {
        const curKey = getOutputTargetKey(line.target_output_item, line.target_output_unit);
        if (curKey && !validKeys.has(curKey)) {
          line.target_output_item = "";
          line.target_output_unit = "";
          mutated = true;
        }
        const selectEl = targetSelectRefs.get(idx);
        if (selectEl) {
          populateTargetOutputSelect(selectEl, line, latestOutputs);
        }
      });

      if (mutated) {
        onChange?.(getLinesSnapshot());
      }
    }

    renderRows();

    return {
      element: sectionEl,
      getLines: getLinesSnapshot,
      getOperationTypeId: () => selectedOperationTypeId,
      syncOutputTargets,
      destroy: cleanupRowControls,
    };
  }

  function createRecipeSectionsEditor({
    initialRecord = null,
    onSubmitShortcut = null,
    onSummaryChange = null,
    compact = false,
  } = {}) {
    const draft = {
      name: normalizeText(initialRecord?.name),
      tone: normalizeText(initialRecord?.tone) || "production",
      is_active: initialRecord ? initialRecord.is_active !== false : true,
      notes: normalizeText(initialRecord?.notes),
    };

    const emitSummary = () => {
      if (typeof onSummaryChange === "function") {
        onSummaryChange({
          name: normalizeText(nameInput.value),
          tone: toneSelect.value || "production",
          is_active: draft.is_active,
          input_operation_type: inputEditor?.getOperationTypeId() || "",
          output_operation_type: outputEditor?.getOperationTypeId() || "",
          packaging_operation_type: packagingEditor?.getOperationTypeId() || "",
          input_items: inputEditor?.getLines() || [],
          output_items: outputEditor?.getLines() || [],
          packaging_items: packagingEditor?.getLines() || [],
        });
      }
    };

    const nameInput = el("input", {
      type: "text",
      className: "input",
      maxLength: 120,
      placeholder: "مثال: جبن قريش طازج",
      value: draft.name,
      onInput: () => {
        draft.name = nameInput.value;
        emitSummary();
      },
    });

    const toneSelect = el("select", {
      className: "select",
      onChange: () => {
        draft.tone = toneSelect.value || "production";
        emitSummary();
      },
    }, TONE_OPTIONS.map((opt) =>
      el("option", { value: opt.value, text: opt.label, selected: opt.value === draft.tone })
    ));

    const notesInput = el("input", {
      type: "text",
      className: "input",
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول التشغيل أو الوصفة...",
      value: draft.notes,
      onInput: () => {
        draft.notes = notesInput.value;
      },
    });

    let inputEditor = null;
    let outputEditor = null;
    let packagingEditor = null;
    const defaultRoles = resolveProductionOperationRoles(state.operationTypes, initialRecord);

    inputEditor = createLinesSectionEditor({
      role: "input",
      title: "الأصناف المدخلة (المواد الخام)",
      subtitle: "صنف واحد أو أكثر مع الكمية الافتراضية لكل تشغيلة ومسار الصرف",
      initialOperationTypeId: initialRecord?.input_operation_type || defaultRoles.input.id,
      initialLines: initialRecord?.input_items || [],
      onChange: () => emitSummary(),
      onOperationTypeChange: () => emitSummary(),
      compact,
    });

    outputEditor = createLinesSectionEditor({
      role: "output",
      title: "الأصناف المخرجة (المنتجات)",
      subtitle: "منتج واحد أو أكثر مع تحديد تصنيف كل منتج (أساسي / فرعي)",
      initialOperationTypeId: initialRecord?.output_operation_type || defaultRoles.output.id,
      initialLines: initialRecord?.output_items || [],
      compact,
      onChange: () => emitSummary(),
      onOperationTypeChange: () => emitSummary(),
      onOutputsChanged: (latestOutputs) => {
        packagingEditor?.syncOutputTargets(latestOutputs);
        emitSummary();
      },
    });

    packagingEditor = createLinesSectionEditor({
      role: "packaging",
      title: "التعبئة والتغليف",
      subtitle: "صفر أو أكثر — مرتبطة بالمنتج المخرج وبكمية للوحدة الواحدة",
      initialOperationTypeId: initialRecord?.packaging_operation_type || defaultRoles.packaging.id,
      initialLines: initialRecord?.packaging_items || [],
      getOutputLines: () => outputEditor.getLines(),
      onChange: () => emitSummary(),
      onOperationTypeChange: () => emitSummary(),
      compact,
    });

    const rootEl = el("div", { className: `pd-recipe-editor ${compact ? "pd-recipe-editor--compact" : ""}`.trim() }, [
      el("div", { className: "pd-recipe-header-grid" }, [
        el("div", { className: "form-field pd-header-field pd-header-field--name" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "اسم وصفة التصنيع" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          nameInput,
        ]),
        el("div", { className: "form-field pd-header-field" }, [
          el("label", { className: "form-label", text: "لون التمييز" }),
          toneSelect,
        ]),
        el("div", { className: "form-field pd-header-field pd-header-field--notes" }, [
          el("label", { className: "form-label", text: "ملاحظات" }),
          notesInput,
        ]),
      ]),
      el("div", { className: "pd-sections-stack" }, [
        inputEditor.element,
        outputEditor.element,
        packagingEditor.element,
      ]),
    ]);

    const handleKeyDown = (e) => {
      if (typeof onSubmitShortcut === "function" && (matchesShortcutEvent(e, "Ctrl+Enter") || matchesShortcutEvent(e, "Ctrl+S"))) {
        e.preventDefault();
        onSubmitShortcut();
      }
    };
    rootEl.addEventListener("keydown", handleKeyDown);

    return {
      element: rootEl,
      focusName: () => nameInput.focus({ preventScroll: true }),
      getPayload: () => ({
        name: normalizeText(nameInput.value),
        tone: toneSelect.value || "production",
        is_active: draft.is_active,
        notes: normalizeText(notesInput.value),
        input_operation_type: inputEditor.getOperationTypeId(),
        output_operation_type: outputEditor.getOperationTypeId(),
        packaging_operation_type: packagingEditor.getOperationTypeId(),
        input_items: inputEditor.getLines(),
        output_items: outputEditor.getLines(),
        packaging_items: packagingEditor.getLines(),
      }),
      destroy: () => {
        rootEl.removeEventListener("keydown", handleKeyDown);
        inputEditor.destroy();
        outputEditor.destroy();
        packagingEditor.destroy();
      },
    };
  }

  function validateRecipePayload(payload, { existingRecords = state.records, currentId = "" } = {}) {
    return validateProductionDetailPayload(payload, {
      ...getValidationContext(),
      existingRecords,
      currentId,
    });
  }

  function openProductionDetailFormModal(record = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(record?.id);
    const seed = isEdit
      ? record
      : duplicateFrom
        ? {
            ...duplicateFrom,
            name: buildDuplicateDraft(duplicateFrom, "name", state.records, { labelKey: "name" }).name,
          }
        : null;

    const errorBanner = el("div", { className: "form-error pd-form-error", hidden: true });
    let closeModalFn = null;
    let saving = false;

    const summaryToneBadge = el("span", { className: "tx-type-pill tx-type-pill--production", text: "بنفسجي" });
    const summaryInputsVal = el("strong", { className: "tx-live-metric__value ltr-num", text: "0" });
    const summaryOutputsVal = el("strong", { className: "tx-live-metric__value ltr-num", text: "0" });
    const summaryTotalVal = el("strong", { className: "tx-live-metric__value ltr-num", text: "0" });
    const receiptNameVal = el("strong", { text: "—" });
    const receiptOutSplitVal = el("strong", { text: "—" });
    const receiptPkgVal = el("strong", { className: "ltr-num", text: "0" });
    const receiptInOpVal = el("strong", { text: "—" });
    const receiptOutOpVal = el("strong", { text: "—" });
    const receiptPkgOpVal = el("strong", { text: "—" });

    const recipeLiveSummaryEl = el("div", { className: "tx-live-summary" }, [
      el("div", { className: "tx-live-summary__head" }, [
        el("span", { text: isEdit ? "ملخص تعديل الوصفة" : "ملخص الوصفة المباشر" }),
        summaryToneBadge,
      ]),
      el("div", { className: "tx-live-summary__metrics" }, [
        el("div", { className: "tx-live-metric" }, [
          el("span", { className: "tx-live-metric__label", text: "المدخلات" }),
          summaryInputsVal,
        ]),
        el("div", { className: "tx-live-metric" }, [
          el("span", { className: "tx-live-metric__label", text: "المخرجات" }),
          summaryOutputsVal,
        ]),
        el("div", { className: "tx-live-metric tx-live-metric--total" }, [
          el("span", { className: "tx-live-metric__label", text: "إجمالي البنود" }),
          summaryTotalVal,
        ]),
      ]),
      el("div", { className: "tx-live-summary__receipt-rows" }, [
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "اسم الوصفة" }), receiptNameVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "تصنيف المخرجات" }), receiptOutSplitVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "بنود التعبئة" }), receiptPkgVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "حركة المدخلات" }), receiptInOpVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "حركة المخرجات" }), receiptOutOpVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "حركة التعبئة" }), receiptPkgOpVal]),
      ]),
    ]);

    function updateRecipeSummaryUI(snap) {
      if (!snap) return;
      const tone = snap.tone || "production";
      summaryToneBadge.className = `tx-type-pill tx-type-pill--${tone}`;
      summaryToneBadge.textContent = TONE_LABELS[tone] || tone;
      const inLines = (Array.isArray(snap.input_items) ? snap.input_items : []).filter(isPopulatedRecipeLine);
      const outLines = (Array.isArray(snap.output_items) ? snap.output_items : []).filter(isPopulatedRecipeLine);
      const pkgLines = (Array.isArray(snap.packaging_items) ? snap.packaging_items : []).filter(isPopulatedRecipeLine);
      const mainCount = outLines.filter((l) => (l?.output_type || "منتج أساسي") !== "منتج فرعي").length;
      const subCount = outLines.length - mainCount;
      summaryInputsVal.textContent = formatNumber(inLines.length, 0);
      summaryOutputsVal.textContent = formatNumber(outLines.length, 0);
      summaryTotalVal.textContent = formatNumber(inLines.length + outLines.length + pkgLines.length, 0);
      receiptNameVal.textContent = snap.name || "لم يُكتب بعد";
      receiptOutSplitVal.textContent = `أساسي: ${formatNumber(mainCount, 0)} • فرعي: ${formatNumber(subCount, 0)}`;
      receiptPkgVal.textContent = formatNumber(pkgLines.length, 0);
      receiptInOpVal.textContent = resolveOperationTypeName(snap.input_operation_type, "input");
      receiptOutOpVal.textContent = resolveOperationTypeName(snap.output_operation_type, "output");
      receiptPkgOpVal.textContent = resolveOperationTypeName(snap.packaging_operation_type, "packaging");
    }

    const editor = createRecipeSectionsEditor({
      initialRecord: seed,
      onSummaryChange: updateRecipeSummaryUI,
    });
    updateRecipeSummaryUI(editor.getPayload());

    // Dirty guard: compare the live payload against its initial snapshot so
    // programmatic editor mutations (searchable item/account selects, line
    // add/remove, switch toggles, operation changes) are always detected.
    const initialSnapshot = JSON.stringify(editor.getPayload());
    let savedSuccessfully = false;
    let dirtyCloseArmedUntil = 0;
    const isFormDirty = () => !savedSuccessfully && JSON.stringify(editor.getPayload()) !== initialSnapshot;

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      onClick: () => handleSubmit(),
    }, [
      createIcon("check", { size: 15 }),
      el("span", { text: isEdit ? "حفظ التعديلات" : "حفظ الوصفة" }),
    ]);

    async function handleSubmit() {
      if (saving) return;
      const payload = editor.getPayload();
      const validation = validateRecipePayload(payload, {
        currentId: isEdit ? record.id : "",
      });

      if (!validation.valid) {
        errorBanner.replaceChildren(
          el("strong", { text: "يرجى استكمال البيانات المطلوبة:" }),
          el("ul", { className: "pd-error-list" }, validation.errors.map((err) => el("li", { text: err })))
        );
        errorBanner.hidden = false;
        errorBanner.scrollIntoView?.({ block: "nearest" });
        return;
      }

      errorBanner.hidden = true;
      saving = true;
      saveBtn.disabled = true;

      try {
        const body = prepareProductionDetailSaveBody(
          payload,
          {
            ...getValidationContext(),
            existingRecords: state.records,
            currentId: isEdit ? record.id : "",
          },
          { isEdit }
        );

        if (isEdit) {
          await productionDetailsService.update(record.id, body);
          showToast(`تم تحديث وصفة "${body.name}" بنجاح.`, "success");
        } else {
          await productionDetailsService.create(body);
          showToast(`تم إنشاء وصفة "${body.name}" بنجاح.`, "success");
        }

        savedSuccessfully = true;
        closeModalFn?.();
        await loadData();
      } catch (err) {
        errorBanner.textContent = err?.message || "تعذر حفظ وصفة التصنيع.";
        errorBanner.hidden = false;
        saving = false;
        saveBtn.disabled = false;
      }
    }

    closeModalFn = openModal({
      title: isEdit
        ? `تعديل وصفة: ${record.name}`
        : duplicateFrom
          ? `نسخ وصفة: ${duplicateFrom.name}`
          : "إضافة وصفة تصنيع جديدة",
      wide: true,
      variant: "form",
      eyebrow: isEdit ? "وصفات التصنيع • تعديل" : "وصفات التصنيع",
      onBeforeClose: () => {
        if (!isFormDirty()) return true;
        const now = Date.now();
        if (now <= dirtyCloseArmedUntil) return true;
        dirtyCloseArmedUntil = now + 5000;
        errorBanner.textContent = "لديك تعديلات غير محفوظة في هذه الوصفة. اضغط «إلغاء» أو أغلق مجددًا خلال 5 ثوانٍ للتأكيد والخروج دون حفظ.";
        errorBanner.hidden = false;
        errorBanner.scrollIntoView?.({ block: "nearest" });
        return false;
      },
      onClose: () => editor.destroy(),
      onSubmitShortcut: () => handleSubmit(),
      body: [errorBanner, editor.element],
      summary: recipeLiveSummaryEl,
      footerEnd: [saveBtn],
    });

    editor.focusName();
  }

  // Single validation context shared by every save path on this page.
  function getValidationContext() {
    return {
      operationTypes: state.operationTypes,
      items: state.items,
      accounts: state.accounts,
      accountSets: state.accountSets,
      itemUnitsRelations: state.itemUnitsRelations,
    };
  }

  async function handleToggleActive(record) {
    const nextActive = record.is_active === false;
    try {
      // Partial update only: toggling must not resend (and potentially
      // corrupt or overwrite) the whole recipe body.
      await productionDetailsService.update(record.id, { is_active: nextActive });
      showToast(
        nextActive ? `تم تفعيل وصفة "${record.name}".` : `تم تعطيل وصفة "${record.name}".`,
        "success"
      );
      await loadData();
    } catch (err) {
      showToast(err?.message || "تعذر تغيير حالة الوصفة.", "error");
    }
  }

  async function handleDelete(record) {
    const confirmed = await confirmDialog({
      title: "حذف وصفة التصنيع",
      message: `هل تريد بالتأكيد حذف وصفة "${record.name}"؟ لا يمكن التراجع عن هذا الإجراء.`,
      confirmText: "حذف الوصفة",
      danger: true,
    });
    if (!confirmed) return;

    try {
      await productionDetailsService.remove(record.id);
      showToast(`تم حذف وصفة "${record.name}" بنجاح.`, "success");
      await loadData();
    } catch (err) {
      showToast(err?.message || "تعذر حذف الوصفة.", "error");
    }
  }

  function renderLinesChips(lines, role, maxVisible = 3) {
    const parsed = parseRecipeLines(lines, { role });
    if (parsed.length === 0) {
      return el("span", { className: "muted-cell", text: role === "packaging" ? "بدون تعبئة" : "—" });
    }

    const visible = parsed.slice(0, maxVisible);
    const remaining = parsed.length - visible.length;

    return el("div", { className: "pd-chips-list" }, [
      ...visible.map((line) => {
        const itemLabel = getItemName(line.item);
        const unitLabel = getUnitName(line.unit);
        const qtyLabel = formatNumber(line.default_quantity, 6);

        if (role === "output") {
          const outType = line.output_type || "منتج أساسي";
          const isMain = outType === "منتج أساسي";
          return el("span", { className: "pd-line-chip pd-line-chip--output" }, [
            el("span", { text: `${itemLabel} (${qtyLabel} ${unitLabel})` }),
            el("span", {
              className: `pd-output-type-badge ${isMain ? "pd-output-type-badge--main" : "pd-output-type-badge--sub"}`,
              text: isMain ? "أساسي" : "فرعي",
            }),
          ]);
        }

        if (role === "packaging") {
          const targetLabel = line.target_output_item ? getItemName(line.target_output_item) : "مخرج غير محدد";
          return el("span", { className: "pd-line-chip pd-line-chip--packaging" }, [
            el("span", { text: `${itemLabel} (${qtyLabel} ${unitLabel} / وحدة ← ${targetLabel})` }),
          ]);
        }

        return el("span", { className: "pd-line-chip pd-line-chip--input" }, [
          el("span", { text: `${itemLabel} (${qtyLabel} ${unitLabel})` }),
        ]);
      }),
      remaining > 0
        ? el("span", { className: "pd-line-chip pd-line-chip--more ltr-num", text: `+${formatNumber(remaining, 0)}` })
        : null,
    ]);
  }

  function renderDetailSectionTable(lines, role) {
    const parsed = parseRecipeLines(lines, { role });
    if (parsed.length === 0) {
      return el("span", { className: "muted-cell", text: role === "packaging" ? "لا توجد بنود تعبئة وتغليف" : "لا توجد بنود" });
    }

    const headCols = ["الصنف", "الوحدة"];
    if (role === "output") headCols.push("نوع المنتج");
    headCols.push(role === "packaging" ? "الكمية لكل 1 وحدة" : "الكمية الافتراضية");
    if (role === "packaging") headCols.push("المنتج المخرج المرتبط");
    headCols.push("من حساب", "إلى حساب");

    return el("div", { className: `pd-detail-table-wrap pd-detail-table-wrap--${role}` }, [
      el("table", { className: `pd-detail-table pd-detail-table--${role}` }, [
        el("thead", {}, [el("tr", {}, headCols.map((h) => el("th", { text: h })))]),
        el(
          "tbody",
          {},
          parsed.map((line) => {
            const tds = [
              el("td", { text: getItemName(line.item) }),
              el("td", { text: getUnitName(line.unit) }),
            ];
            if (role === "output") {
              const outType = line.output_type || "منتج أساسي";
              const isMain = outType === "منتج أساسي";
              tds.push(
                el("td", {}, [
                  el("span", {
                    className: `pd-output-type-badge ${isMain ? "pd-output-type-badge--main" : "pd-output-type-badge--sub"}`,
                    text: outType,
                  }),
                ])
              );
            }
            tds.push(
              el("td", {}, [
                el("span", { className: "ltr-num", text: formatNumber(line.default_quantity, 6) }),
              ])
            );
            if (role === "packaging") {
              const targetTxt = line.target_output_item
                ? `${getItemName(line.target_output_item)} (${getUnitName(line.target_output_unit)})`
                : "غير محدد";
              tds.push(el("td", { text: targetTxt }));
            }
            tds.push(
              el("td", { text: getAccountName(line.from_account) }),
              el("td", { text: getAccountName(line.to_account) })
            );
            return el("tr", {}, tds);
          })
        ),
      ]),
    ]);
  }

  function summarizeLinesText(lines, role) {
    const parsed = parseRecipeLines(lines, { role });
    if (parsed.length === 0) {
      return role === "packaging" ? "0 تعبئة (اختياري)" : "لم يُضف بعد (اضغط للتعديل)";
    }
    const preview = parsed
      .slice(0, 2)
      .map((line) => {
        const name = line.item ? getItemName(line.item) : "صنف؟";
        const qty = line.default_quantity || "؟";
        if (role === "output") {
          const t = line.output_type === "منتج فرعي" ? "فرعي" : "أساسي";
          return `${name} (${qty}) [${t}]`;
        }
        return `${name} (${qty})`;
      })
      .join("، ");
    const suffix = parsed.length > 2 ? ` +${formatNumber(parsed.length - 2, 0)}` : "";
    return `${formatNumber(parsed.length, 0)} بنود: ${preview}${suffix}`;
  }

  const columns = [
    {
      key: "name",
      label: "اسم الوصفة",
      sortable: true,
      renderCell: (r) => {
        const tone = r.tone || "production";
        return el("div", { className: "pd-name-cell" }, [
          el("span", { className: `tx-type-pill tx-type-pill--${tone}`, text: r.name }),
        ]);
      },
    },
    {
      key: "input_items",
      label: "المدخلات (الخامات)",
      sortable: false,
      filterable: false,
      searchValue: (r) =>
        parseRecipeLines(r.input_items, { role: "input" })
          .map((l) => `${getItemName(l.item)} ${getUnitName(l.unit)}`)
          .join(" "),
      renderCell: (r) => renderLinesChips(r.input_items, "input", 3),
    },
    {
      key: "output_items",
      label: "المخرجات (المنتجات)",
      sortable: false,
      filterable: false,
      searchValue: (r) =>
        parseRecipeLines(r.output_items, { role: "output" })
          .map((l) => `${getItemName(l.item)} ${getUnitName(l.unit)} ${l.output_type}`)
          .join(" "),
      renderCell: (r) => renderLinesChips(r.output_items, "output", 3),
    },
    {
      key: "packaging_items",
      label: "التعبئة (للوحدة الواحدة)",
      sortable: false,
      filterable: false,
      searchValue: (r) =>
        parseRecipeLines(r.packaging_items, { role: "packaging" })
          .map((l) => `${getItemName(l.item)} ${getItemName(l.target_output_item)}`)
          .join(" "),
      renderCell: (r) => renderLinesChips(r.packaging_items, "packaging", 2),
    },
    {
      key: "is_active",
      label: "الحالة",
      type: "boolean",
      sortable: true,
      renderCell: (r) => {
        const active = r.is_active !== false;
        return el("span", {
          className: `badge ${active ? "badge-active" : "badge-inactive"}`,
          text: active ? "نشطة" : "معطلة",
        });
      },
    },
    {
      key: "notes",
      label: "ملاحظات",
      sortable: false,
      defaultHidden: true,
      renderCell: (r) => el("span", { className: "muted-cell", text: r.notes || "—" }),
    },
  ];

  function createGridLinesField({ key, label, role, required = false, getRowOutputs = null }) {
    const opFieldKey = `${role}_operation_type`;
    return {
      key,
      label,
      type: "lines",
      required,
      defaultValue: () => [],
      // A template row with only blank/default values is still empty.
      isEmpty: (raw) =>
        !Array.isArray(raw)
        || !raw.some(
          (line) =>
            line
            && (
              normalizeText(line.item)
              || normalizeText(line.unit)
              || (Number(line.default_quantity) || 0) > 0
            )
        ),
      parsePastedText: (rawText) =>
        parseRecipeLinesFromExcel(rawText, role, {
          items: state.items,
          units: state.units,
          accounts: state.accounts,
        }),
      renderSummary: (val) => summarizeLinesText(val, role),
      formatSummary: (val) => summarizeLinesText(val, role),
      renderPopoverContent: ({ container: popBody, value, rowData, onUpdate }) => {
        const editor = createLinesSectionEditor({
          role,
          title: label,
          initialOperationTypeId: rowData?.[opFieldKey] || "",
          initialLines: value,
          getOutputLines: typeof getRowOutputs === "function" ? () => getRowOutputs(rowData) : null,
          compact: true,
          onOperationTypeChange: (nextOpId) => {
            rowData[opFieldKey] = nextOpId;
          },
          onChange: (nextLines) => {
            onUpdate(nextLines);
          },
        });
        popBody.appendChild(editor.element);
        return () => editor.destroy();
      },
    };
  }

  const excelColumns = [
    { key: "name", label: "اسم الوصفة", type: "text" },
    {
      key: "input_items",
      label: "الأصناف المدخلة (الصنف | الوحدة | الكمية | من حساب -> إلى حساب)",
      type: "text",
      preserveNewlines: true,
      exportValue: (r) =>
        formatRecipeLinesForExcel(r.input_items, "input", {
          items: state.items,
          units: state.units,
          accounts: state.accounts,
        }),
    },
    {
      key: "output_items",
      label: "الأصناف المخرجة (الصنف | الوحدة | الكمية | نوع المنتج | من حساب -> إلى حساب)",
      type: "text",
      preserveNewlines: true,
      exportValue: (r) =>
        formatRecipeLinesForExcel(r.output_items, "output", {
          items: state.items,
          units: state.units,
          accounts: state.accounts,
        }),
    },
    {
      key: "packaging_items",
      label: "التعبئة للوحدة الواحدة (الصنف | الوحدة | الكمية | المخرج المرتبط | من حساب -> إلى حساب)",
      type: "text",
      preserveNewlines: true,
      exportValue: (r) =>
        formatRecipeLinesForExcel(r.packaging_items, "packaging", {
          items: state.items,
          units: state.units,
          accounts: state.accounts,
        }),
    },
    {
      key: "input_operation_type",
      label: "نوع حركة المدخلات",
      type: "text",
      exportValue: (r) => resolveOperationTypeName(r.input_operation_type, "input"),
    },
    {
      key: "output_operation_type",
      label: "نوع حركة المخرجات",
      type: "text",
      exportValue: (r) => resolveOperationTypeName(r.output_operation_type, "output"),
    },
    {
      key: "packaging_operation_type",
      label: "نوع حركة التعبئة",
      type: "text",
      exportValue: (r) => resolveOperationTypeName(r.packaging_operation_type, "packaging"),
    },
    {
      key: "tone",
      label: "لون التمييز",
      type: "enum",
      filterOptions: TONE_OPTIONS,
      exportValue: (r) => TONE_LABELS[r.tone] || r.tone || "",
    },
    {
      key: "is_active",
      label: "الحالة",
      type: "boolean",
      exportLabels: ["نشطة", "معطلة"],
    },
    { key: "notes", label: "الملاحظات", type: "text" },
  ];

  function hydrateImportedRecipeRecord(rawRecord) {
    const lineCtx = {
      items: state.items,
      units: state.units,
      accounts: state.accounts,
    };
    const inOpId = resolveOperationTypeIdInput(rawRecord.input_operation_type, "input");
    const outOpId = resolveOperationTypeIdInput(rawRecord.output_operation_type, "output");
    const pkgOpId = resolveOperationTypeIdInput(rawRecord.packaging_operation_type, "packaging");

    const applyAccountFallbacks = (lines, role, opId) => {
      const defs = getDefaultAccountsForRecipeRole(
        state.accounts,
        state.accountSets,
        state.operationTypes,
        role,
        { operationTypeId: opId }
      );
      return lines.map((line) => ({
        ...line,
        from_account: line.from_account || defs.from_account || "",
        to_account: line.to_account || defs.to_account || "",
      }));
    };

    const inputs = applyAccountFallbacks(
      parseRecipeLinesFromExcel(rawRecord.input_items, "input", lineCtx),
      "input",
      inOpId
    );
    const outputs = applyAccountFallbacks(
      parseRecipeLinesFromExcel(rawRecord.output_items, "output", lineCtx),
      "output",
      outOpId
    );
    const packaging = applyAccountFallbacks(
      parseRecipeLinesFromExcel(rawRecord.packaging_items, "packaging", lineCtx),
      "packaging",
      pkgOpId
    );

    return {
      name: normalizeText(rawRecord.name),
      tone: normalizeText(rawRecord.tone) || "production",
      is_active: rawRecord.is_active !== false,
      notes: normalizeText(rawRecord.notes),
      input_operation_type: inOpId,
      output_operation_type: outOpId,
      packaging_operation_type: pkgOpId,
      input_items: inputs,
      output_items: outputs,
      packaging_items: packaging,
    };
  }

  const dataTable = createDataTable({
    id: "productionDetails",
    title: "وصفات التصنيع",
    icon: "layers",
    itemLabel: "وصفة تصنيع",
    searchPlaceholder: "ابحث باسم الوصفة أو الصنف المدخل أو المنتج أو التعبئة... (اضغط /)",
    searchInputId: "production-details-search-input",
    defaultSort: { key: "name", direction: "asc" },
    columns,
    isRowInactive: (r) => r.is_active === false,
    detailTitle: (r) => `تفاصيل وصفة التصنيع: ${r.name}`,
    detailMeta: (r) => `وصفات التصنيع • لون التمييز: ${TONE_LABELS[r.tone] || r.tone || "بنفسجي"}`,
    detailBadges: (r) => [
      el("span", {
        className: `tx-type-pill tx-type-pill--${r.tone || "production"}`,
        text: TONE_LABELS[r.tone] || r.tone || "بنفسجي",
      }),
    ],
    detailHero: (r) => {
      const inputs = parseRecipeLines(r.input_items, { role: "input" });
      const outputs = parseRecipeLines(r.output_items, { role: "output" });
      const packaging = parseRecipeLines(r.packaging_items, { role: "packaging" });
      const mainCount = outputs.filter((o) => (o.output_type || "منتج أساسي") !== "منتج فرعي").length;
      const subCount = outputs.length - mainCount;
      const totalLines = inputs.length + outputs.length + packaging.length;
      return {
        label: "إجمالي بنود الوصفة",
        value: el("span", { className: "qty-with-unit" }, [
          el("span", { className: "ltr-num", text: formatNumber(totalLines, 0) }),
          el("span", { className: "qty-unit-name", text: totalLines === 1 ? "بند" : "بنود" }),
        ]),
        sub: `مدخلات: ${formatNumber(inputs.length, 0)} • مخرجات: ${formatNumber(outputs.length, 0)} • تعبئة: ${formatNumber(packaging.length, 0)}`,
        asideLabel: "تصنيف المخرجات",
        asideValue: `أساسي: ${formatNumber(mainCount, 0)} • فرعي: ${formatNumber(subCount, 0)}`,
        asideSub: `لون التمييز: ${TONE_LABELS[r.tone] || r.tone || "بنفسجي"}`,
        tone: r.is_active === false ? "danger" : "default",
      };
    },
    detailSections: (r) => [
      {
        type: "custom",
        title: `الأصناف المدخلة (${resolveOperationTypeName(r.input_operation_type, "input")})`,
        node: renderDetailSectionTable(r.input_items, "input"),
      },
      {
        type: "custom",
        title: `الأصناف المخرجة (${resolveOperationTypeName(r.output_operation_type, "output")})`,
        node: renderDetailSectionTable(r.output_items, "output"),
      },
      {
        type: "custom",
        title: `التعبئة والتغليف (${resolveOperationTypeName(r.packaging_operation_type, "packaging")} • للوحدة الواحدة)`,
        node: renderDetailSectionTable(r.packaging_items, "packaging"),
      },
      { type: "notes", title: "الملاحظات", value: r.notes || "لا توجد ملاحظات مسجلة." },
      {
        type: "audit",
        items: [{ icon: "clock", label: "آخر تحديث", value: formatDateTime(r.updated) }],
      },
    ],
    getRowActions: (r) => [
      {
        id: "edit",
        label: "تعديل الوصفة",
        icon: "edit",
        onSelect: () => openProductionDetailFormModal(r),
      },
      ...(r.is_active === false
        ? []
        : [
            {
              id: "start-production",
              label: "ابدأ إنتاجًا من هذه الوصفة",
              icon: "factory",
              onSelect: () => onNavigateToProduction?.(r.id),
            },
          ]),
      {
        id: "duplicate",
        label: "نسخ إلى وصفة جديدة",
        icon: "copy",
        onSelect: () => openProductionDetailFormModal(null, { duplicateFrom: r }),
      },
      {
        id: "toggle",
        label: r.is_active === false ? "تفعيل الوصفة" : "تعطيل الوصفة",
        icon: "power",
        onSelect: () => handleToggleActive(r),
      },
      {
        id: "delete",
        label: "حذف الوصفة",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDelete(r),
      },
    ],
    renderCard: (r, { actionMenuButton, cardCheckbox, isInactive, isSelected }) => {
      const tone = r.tone || "production";
      const inputs = parseRecipeLines(r.input_items, { role: "input" });
      const outputs = parseRecipeLines(r.output_items, { role: "output" });
      const packaging = parseRecipeLines(r.packaging_items, { role: "packaging" });

      return el(
        "article",
        {
          className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        },
        [
          el("div", { className: "data-card-head" }, [
            el("div", { className: "data-card-head-main" }, [
              cardCheckbox,
              el("span", { className: `tx-type-pill tx-type-pill--${tone}`, text: r.name }),
            ]),
            el("div", { className: "data-card-menu" }, [actionMenuButton]),
          ]),
          el("div", { className: "data-card-body" }, [
            el("div", { className: "pd-card-section" }, [
              el("span", { className: "pd-card-label", text: `المدخلات (${formatNumber(inputs.length, 0)}):` }),
              renderLinesChips(inputs, "input", 2),
            ]),
            el("div", { className: "pd-card-section" }, [
              el("span", { className: "pd-card-label", text: `المخرجات (${formatNumber(outputs.length, 0)}):` }),
              renderLinesChips(outputs, "output", 2),
            ]),
            el("div", { className: "pd-card-section" }, [
              el("span", { className: "pd-card-label", text: `التعبئة (${formatNumber(packaging.length, 0)}):` }),
              renderLinesChips(packaging, "packaging", 2),
            ]),
          ]),
          el("div", { className: "data-card-footer" }, [
            el("span", {
              className: `card-status-pill ${isInactive ? "card-status-pill--inactive" : "card-status-pill--active"}`,
              text: isInactive ? "معطلة" : "نشطة",
            }),
            el("span", { className: "data-card-details-hint" }, [
              el("span", { text: "التفاصيل" }),
              createIcon("chevronLeft", { size: 13 }),
            ]),
          ]),
        ]
      );
    },
    selectable: true,
    pagination: {
      enabled: true,
      pageSize: 10,
      pageSizeOptions: [10, 25, 50, 100],
    },
    // Bulk edit intentionally not offered on this page: it resent whole
    // recipe bodies built from possibly-stale rows. Per-recipe edit and
    // the partial is_active toggle cover the supported flows.
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const r of selectedRows) {
        try {
          await productionDetailsService.remove(r.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadData();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} وصفة وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} وصفة بنجاح.`,
        failed > 0 ? "warning" : "success"
      );
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — وصفات التصنيع",
      fields: [
        {
          key: "name",
          label: "اسم الوصفة",
          type: "text",
          required: true,
          unique: true,
          maxLength: 120,
          placeholder: "مثال: جبن قريش طازج",
        },
        createGridLinesField({
          key: "input_items",
          label: "الأصناف المدخلة (خامات)",
          role: "input",
          required: true,
        }),
        createGridLinesField({
          key: "output_items",
          label: "الأصناف المخرجة (منتجات)",
          role: "output",
          required: true,
        }),
        createGridLinesField({
          key: "packaging_items",
          label: "التعبئة (للوحدة)",
          role: "packaging",
          required: false,
          getRowOutputs: (rowData) => parseRecipeLines(rowData?.output_items, { role: "output" }),
        }),
        {
          key: "input_operation_type",
          label: "نوع حركة المدخلات",
          type: "enum",
          getOptions: () => getOperationTypeOptionsForRole("input"),
          defaultValue: () => resolveProductionOperationRoles(state.operationTypes).input.id || "",
          carryOver: true,
        },
        {
          key: "output_operation_type",
          label: "نوع حركة المخرجات",
          type: "enum",
          getOptions: () => getOperationTypeOptionsForRole("output"),
          defaultValue: () => resolveProductionOperationRoles(state.operationTypes).output.id || "",
          carryOver: true,
        },
        {
          key: "packaging_operation_type",
          label: "نوع حركة التعبئة",
          type: "enum",
          getOptions: () => getOperationTypeOptionsForRole("packaging"),
          defaultValue: () => resolveProductionOperationRoles(state.operationTypes).packaging.id || "",
          carryOver: true,
        },
        {
          key: "tone",
          label: "اللون",
          type: "enum",
          options: TONE_OPTIONS,
          defaultValue: "production",
          carryOver: true,
        },
        {
          key: "notes",
          label: "ملاحظات",
          type: "text",
          maxLength: 500,
          placeholder: "اختياري",
          carryOver: true,
        },
      ],
      renderInlineBar: ({
        container: bodySlot,
        lastRecord,
        carryOver,
        focusFirst,
        submitBtn,
        onClose,
        onToggleCarryOver,
        onSubmit,
      }) => {
        const seed = carryOver && lastRecord
          ? {
              tone: lastRecord.tone || "production",
              is_active: true,
              notes: lastRecord.notes || "",
              input_operation_type: lastRecord.input_operation_type || "",
              output_operation_type: lastRecord.output_operation_type || "",
              packaging_operation_type: lastRecord.packaging_operation_type || "",
              input_items: lastRecord.input_items || [],
              output_items: lastRecord.output_items || [],
              packaging_items: lastRecord.packaging_items || [],
            }
          : null;

        const editor = createRecipeSectionsEditor({
          initialRecord: seed,
          compact: true,
          onSubmitShortcut: () => triggerInlineSubmit(),
        });

        async function triggerInlineSubmit() {
          const payload = editor.getPayload();
          await onSubmit(payload);
        }

        const getInlineFocusables = () =>
          Array.from(
            editor.element.querySelectorAll(
              "input:not([disabled]):not([readonly]):not([type='hidden']):not(.switch-input), select:not([disabled]), button.searchable-select__trigger:not([disabled])"
            )
          ).filter((node) => node.offsetParent !== null);

        const moveHorizontal = (currentEl, delta) => {
          const controls = getInlineFocusables();
          const idx = controls.indexOf(currentEl);
          if (idx < 0) return false;
          const nextIdx = idx + delta;
          if (nextIdx >= 0 && nextIdx < controls.length) {
            const target = controls[nextIdx];
            target.focus({ preventScroll: true });
            if (target.tagName === "INPUT" && typeof target.select === "function") {
              target.select();
            }
            return true;
          }
          return false;
        };

        const handleInlineKeyDown = (e) => {
          const openPopover = document.querySelector(".searchable-select__popover, .multi-select__popover");
          if (openPopover) return;

          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose?.();
            return;
          }

          if ((e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.code === "KeyS")) {
            e.preventDefault();
            e.stopPropagation();
            triggerInlineSubmit();
            return;
          }

          if (e.altKey && (e.code === "KeyD" || e.key.toLowerCase() === "d")) {
            e.preventDefault();
            e.stopPropagation();
            onToggleCarryOver?.();
            return;
          }

          const target = e.target;
          if (!target) return;

          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            const isRtl = getComputedStyle(editor.element).direction === "rtl";
            const delta = e.key === "ArrowLeft" ? (isRtl ? 1 : -1) : (isRtl ? -1 : 1);

            if (target.tagName === "INPUT" && target.type === "text") {
              const len = target.value.length;
              const start = target.selectionStart ?? 0;
              const end = target.selectionEnd ?? 0;
              const allSelected = len > 0 && start === 0 && end === len;
              const atStart = start === 0 && end === 0;
              const atEnd = start === len && end === len;
              const movingForward = delta > 0;
              if (!allSelected && !(movingForward ? atEnd : atStart)) {
                return;
              }
            }

            if (moveHorizontal(target, delta)) {
              e.preventDefault();
              e.stopPropagation();
            }
            return;
          }

          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && target.tagName === "INPUT" && target.type === "text") {
            const delta = e.key === "ArrowDown" ? 1 : -1;
            const curRow = target.closest(".pd-line-row");
            if (curRow) {
              const rowControls = Array.from(
                curRow.querySelectorAll(
                  "input:not([disabled]):not([readonly]), select:not([disabled]), button.searchable-select__trigger:not([disabled])"
                )
              );
              const colIdx = rowControls.indexOf(target);
              const targetRow = delta > 0 ? curRow.nextElementSibling : curRow.previousElementSibling;
              if (targetRow && targetRow.classList.contains("pd-line-row")) {
                const siblingControls = Array.from(
                  targetRow.querySelectorAll(
                    "input:not([disabled]):not([readonly]), select:not([disabled]), button.searchable-select__trigger:not([disabled])"
                  )
                );
                const nextEl = siblingControls[Math.min(colIdx, siblingControls.length - 1)];
                if (nextEl) {
                  e.preventDefault();
                  e.stopPropagation();
                  nextEl.focus({ preventScroll: true });
                  return;
                }
              }
            }
            if (moveHorizontal(target, delta)) {
              e.preventDefault();
              e.stopPropagation();
            }
            return;
          }

          if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (target.closest(".pd-add-line-btn, .pd-remove-line-btn")) {
              return;
            }
            if (target.classList?.contains("searchable-select__trigger")) {
              const comboRoot = target.closest(".searchable-select");
              if (!comboRoot?.classList.contains("searchable-select--has-value")) {
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              if (!moveHorizontal(target, 1)) {
                triggerInlineSubmit();
              }
              return;
            }
            if (target.tagName === "INPUT" || target.tagName === "SELECT") {
              e.preventDefault();
              e.stopPropagation();
              if (!moveHorizontal(target, 1)) {
                triggerInlineSubmit();
              }
            }
          }
        };

        editor.element.addEventListener("keydown", handleInlineKeyDown, true);

        const onBtnClick = () => triggerInlineSubmit();
        submitBtn.addEventListener("click", onBtnClick);
        bodySlot.appendChild(editor.element);
        if (focusFirst) {
          editor.focusName();
        }

        return () => {
          editor.element.removeEventListener("keydown", handleInlineKeyDown, true);
          submitBtn.removeEventListener("click", onBtnClick);
          editor.destroy();
        };
      },
      onFieldChange: (draft, changedKey) => {
        if (changedKey === "output_items") {
          const validKeys = new Set(
            parseRecipeLines(draft.output_items, { role: "output" })
              .filter((o) => o.item && o.unit)
              .map((o) => getOutputTargetKey(o.item, o.unit))
          );
          if (Array.isArray(draft.packaging_items)) {
            draft.packaging_items = draft.packaging_items.map((pkg) => {
              const key = getOutputTargetKey(pkg.target_output_item, pkg.target_output_unit);
              if (key && !validKeys.has(key)) {
                return { ...pkg, target_output_item: "", target_output_unit: "" };
              }
              return pkg;
            });
          }
        }
      },
      validate: (record, allRows) => {
        const otherDrafts = (Array.isArray(allRows) ? allRows : []).filter(
          (r) => r && r !== record && !r.id
        );
        const validation = validateRecipePayload(record, {
          existingRecords: [...state.records, ...otherDrafts],
        });
        return validation.valid ? null : validation.errors.slice(0, 3).join("؛ ");
      },
      onCreateRow: (record) => {
        const body = prepareProductionDetailSaveBody(record, getValidationContext(), { isEdit: false });
        return productionDetailsService.create(body);
      },
      onComplete: () => loadData(),
    },
    excel: {
      filePrefix: "production-recipes",
      sheetName: "وصفات التصنيع",
      importTitle: "استيراد وصفات التصنيع من Excel",
      columns: excelColumns,
      get templateRows() {
        // Build the example from real item/unit relations so the template
        // is importable as-is: each line uses a unit actually linked to
        // its item, and distinct accounts for from/to.
        const rels = (state.itemUnitsRelations || []).filter((r) => r?.item && r?.unit);
        const inRel = rels[0] || null;
        const outRel = rels.find((r) => r.item !== inRel?.item) || rels[1] || inRel;
        const accIds = (state.accounts || []).map((a) => a.id).filter(Boolean);
        return [
          {
            name: "جبن قريش طازج",
            input_items: formatRecipeLinesForExcel(
              [
                {
                  item: inRel?.item || state.items[0]?.id || "",
                  unit: inRel?.unit || "",
                  default_quantity: 10,
                  from_account: accIds[0] || "",
                  to_account: accIds[1] || accIds[0] || "",
                },
              ],
              "input",
              { items: state.items, units: state.units, accounts: state.accounts }
            ),
            output_items: formatRecipeLinesForExcel(
              [
                {
                  item: outRel?.item || state.items[1]?.id || state.items[0]?.id || "",
                  unit: outRel?.unit || "",
                  default_quantity: 2,
                  output_type: "منتج أساسي",
                  from_account: accIds[1] || accIds[0] || "",
                  to_account: accIds[2] || accIds[0] || "",
                },
              ],
              "output",
              { items: state.items, units: state.units, accounts: state.accounts }
            ),
            packaging_items: "",
            input_operation_type: resolveOperationTypeName("", "input"),
            output_operation_type: resolveOperationTypeName("", "output"),
            packaging_operation_type: resolveOperationTypeName("", "packaging"),
            tone: "production",
            is_active: true,
            notes: "يمكن كتابة أكثر من بند بفصلها بسطر جديد داخل الخلية",
          },
        ];
      },
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name).toLowerCase();
        return list.find((rec) => nameNorm && normalizeText(rec.name).toLowerCase() === nameNorm);
      },
      validateRecord: (record, list, editingId) => {
        const hydrated = hydrateImportedRecipeRecord(record);
        const validation = validateRecipePayload(hydrated, {
          existingRecords: list,
          currentId: editingId || "",
        });
        return validation.valid ? null : validation.errors.slice(0, 3).join("؛ ");
      },
      onCreateRow: (record) => {
        const hydrated = hydrateImportedRecipeRecord(record);
        const body = buildProductionDetailBody(hydrated, getValidationContext());
        return productionDetailsService.create(body);
      },
      onUpdateRow: (id, record) => {
        const hydrated = hydrateImportedRecipeRecord(record);
        const body = buildProductionDetailBody(hydrated, {
          ...getValidationContext(),
          existingRecords: state.records,
          currentId: id,
        });
        return productionDetailsService.update(id, body);
      },
      onImportComplete: () => loadData(),
    },
    primaryAction: {
      label: "إضافة وصفة تصنيع",
      icon: "plus",
      onClick: () => openProductionDetailFormModal(null),
    },
    onRefresh: () => loadData(),
    emptyTitle: "لا توجد وصفات تصنيع مسجلة بعد.",
    emptyFilteredTitle: "لا توجد وصفات مطابقة لمعايير البحث.",
    emptyActionLabel: "إضافة وصفة تصنيع",
    onCreateEmpty: () => openProductionDetailFormModal(null),
  });

  function renderKpis() {
    const records = state.records || [];
    const activeCount = records.filter((r) => r.is_active !== false).length;
    const inactiveCount = records.length - activeCount;

    let totalInputs = 0;
    let totalOutputs = 0;
    let mainOutputs = 0;
    let subOutputs = 0;
    let totalPackaging = 0;

    for (const r of records) {
      const inputs = parseRecipeLines(r.input_items, { role: "input" });
      const outputs = parseRecipeLines(r.output_items, { role: "output" });
      const packaging = parseRecipeLines(r.packaging_items, { role: "packaging" });
      totalInputs += inputs.length;
      totalOutputs += outputs.length;
      totalPackaging += packaging.length;
      for (const out of outputs) {
        if (out.output_type === "منتج فرعي") subOutputs += 1;
        else mainOutputs += 1;
      }
    }

    return renderKpiGrid([
      {
        label: "إجمالي وصفات التصنيع",
        value: formatNumber(records.length, 0),
        hint: "وصفة معرفة في النظام",
        icon: "layers",
        tone: "teal",
      },
      {
        label: "الوصفات النشطة",
        value: formatNumber(activeCount, 0),
        hint: `معطلة: ${formatNumber(inactiveCount, 0)}`,
        icon: "checkCircle",
        tone: "green",
      },
      {
        label: "المنتجات المخرجة",
        value: formatNumber(totalOutputs, 0),
        hint: `أساسي: ${formatNumber(mainOutputs, 0)} | فرعي: ${formatNumber(subOutputs, 0)}`,
        icon: "box",
        tone: "blue",
      },
      {
        label: "الخامات والتعبئة",
        value: formatNumber(totalInputs + totalPackaging, 0),
        hint: `خامات: ${formatNumber(totalInputs, 0)} | تعبئة: ${formatNumber(totalPackaging, 0)}`,
        icon: "slidersHorizontal",
        tone: "amber",
      },
    ]);
  }

  async function loadData() {
    state.loading = true;
    state.error = null;
    render();

    try {
      const [records, items, units, itemUnitsRelations, accounts, accountSets, operationTypes] =
        await Promise.all([
          productionDetailsService.list(),
          itemsService.list(),
          unitsService.list(),
          itemUnitsRelationsService.list(),
          accountsService.list(),
          accountsSetsService.list(),
          operationTypesService.list(),
        ]);

      state.records = records || [];
      state.items = items || [];
      state.units = units || [];
      state.itemUnitsRelations = itemUnitsRelations || [];
      state.accounts = accounts || [];
      state.accountSets = accountSets || [];
      state.operationTypes = operationTypes || [];
    } catch (err) {
      state.error = err?.message || "تعذر تحميل بيانات وصفات التصنيع.";
    } finally {
      state.loading = false;
      render();
    }
  }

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
      dataTable.setData(state.records, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  function handleKeyDown(e) {
    if (!matchesShortcutEvent(e, "Ctrl+Shift+N")) return;
    // Never stack a fresh form over an open modal/popover or while typing.
    if (document.querySelector(".modal-backdrop, .searchable-select__popover, .multi-select__popover")) return;
    if (isTextInputElement(e.target)) return;
    e.preventDefault();
    openProductionDetailFormModal(null);
  }

  return {
    mount() {
      ensureSlots();
      document.addEventListener("keydown", handleKeyDown);
      loadData();
    },
    destroy() {
      document.removeEventListener("keydown", handleKeyDown);
      dataTable.destroy();
    },
  };
}
