import { clearChildren, el } from "../utils/dom.js";
import { formatNumber, normalizeText } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { OPERATION_TONE_LABELS, OPERATION_TONES } from "../services/operationTypesService.js";
import { getItemLinkedUnitRelations } from "../services/dailyTransactionsService.js";
import {
  OUTPUT_PRODUCT_TYPES,
  getAllowedAccountsForRecipeRole,
  getDefaultAccountsForRecipeRole,
  getOutputTargetKey,
  isPopulatedRecipeLine,
  parseRecipeLines,
  prepareProductionDetailSaveBody,
  productionDetailsService,
  resolveProductionOperationRoles,
  validateProductionDetailPayload,
} from "../services/productionDetailsService.js";
import { createDuplicateWarningBanner } from "./duplicateWarningBanner.js";
import { openItemCardModal } from "./itemCardModal.js";
import {
  openAccountQuickModal,
  openItemUnitQuickModal,
  openOperationTypeQuickModal,
} from "./masterQuickModals.js";
import { openModal } from "./modal.js";
import { createSearchableSelect } from "./searchableSelect.js";
import { showToast } from "./toast.js";

const TONE_LABELS = OPERATION_TONE_LABELS;
const TONE_OPTIONS = OPERATION_TONES.map((t) => ({ value: t.value, label: t.label }));

/**
 * محرر ونوافذ وصفات التصنيع المشتركة (Recipe Editor & Form Modal).
 * تُعاد استخدامها من شاشة وصفات التصنيع (#boms) ومن شاشة الإنتاج (#production)
 * ومن سجل الإنشاء الفوري الموحّد (inlineCreateRegistry) مع دعم كامل للإنشاء الفوري (Alt+C).
 */

export function createRecipeLinesSectionEditor({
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
  dataCtx,
  onMasterDataChanged = null,
}) {
  const minRows = role === "packaging" ? 0 : 1;
  let selectedOperationTypeId =
    normalizeText(initialOperationTypeId)
    || resolveProductionOperationRoles(dataCtx.operationTypes)[role]?.id
    || "";

  const getItemMap = () => new Map((dataCtx.items || []).map((it) => [it.id, it]));
  const getUnitMap = () => new Map((dataCtx.units || []).map((u) => [u.id, u]));
  const getItemName = (id) => (id ? getItemMap().get(id)?.name || "صنف غير معروف" : "—");
  const getUnitName = (id) => (id ? getUnitMap().get(id)?.name || "وحدة غير معروفة" : "—");

  const getItemSelectOptions = (selectedId = "") =>
    (dataCtx.items || [])
      .filter((it) => it.is_active !== false || it.id === selectedId)
      .map((it) => ({
        value: it.id,
        label: it.is_active === false ? `${it.name} (معطل)` : it.name,
        subLabel: it.expand?.item_set?.name || "",
        searchText: `${it.item_code || ""} ${it.barcode || ""}`,
      }));

  const getLinkedUnitOptionsForItem = (itemId, includeUnitId = "") => {
    if (!itemId) return [];
    const unitMap = getUnitMap();
    const relations = getItemLinkedUnitRelations(dataCtx.itemUnitsRelations, itemId, {
      includeUnitId,
    });
    return relations.map((rel) => {
      const unitObj = unitMap.get(rel.unit);
      const uName = unitObj?.name || rel.expand?.unit?.name || "وحدة";
      return {
        value: rel.unit,
        label: rel.is_base ? `${uName} (أساسي)` : uName,
        subLabel: `×${formatNumber(rel.conversion_factor, 4)}`,
        isBase: Boolean(rel.is_base),
      };
    });
  };

  const getDefaultUnitIdForItem = (itemId) => {
    const opts = getLinkedUnitOptionsForItem(itemId);
    if (opts.length === 0) return "";
    return (opts.find((o) => o.isBase) || opts[0]).value;
  };

  const getOutputTargetOptions = (outputLines = [], currentLine = null) => {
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
  };

  const getOperationTypeOptionsForRole = (selectedId = "") => {
    const roles = resolveProductionOperationRoles(dataCtx.operationTypes);
    const preferredTone = roles[role]?.tone || (role === "output" ? "production" : "issue");
    const keepId = normalizeText(selectedId);
    return (dataCtx.operationTypes || [])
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
  };

  const getSectionDefaults = () =>
    getDefaultAccountsForRecipeRole(
      dataCtx.accounts,
      dataCtx.accountSets,
      dataCtx.operationTypes,
      role,
      { operationTypeId: selectedOperationTypeId }
    );

  const getAllowedSetIdsForSide = (side = "from") => {
    const opId = normalizeText(selectedOperationTypeId);
    const op = opId
      ? (dataCtx.operationTypes || []).find((o) => normalizeText(o.id) === opId) || null
      : (resolveProductionOperationRoles(dataCtx.operationTypes)[role]?.operationType || null);
    if (!op) return [];
    const raw = side === "from" ? op.allowed_from_sets : op.allowed_to_sets;
    return Array.isArray(raw) ? raw.filter(Boolean) : [];
  };

  const makeBlankLine = () => {
    const defaults = getSectionDefaults();
    const base = {
      item: "",
      unit: "",
      default_quantity: "",
      from_account: defaults.from_account || "",
      to_account: defaults.to_account || "",
    };
    if (role === "output") base.output_type = "منتج أساسي";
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
  const itemComboRefs = [];
  const unitComboRefs = [];
  const accountComboRefs = [];

  const rowsHost = el("div", { className: "pd-section-rows" });
  const countBadge = el("span", {
    className: "pd-section-count ltr-num",
    text: formatNumber(lines.length, 0),
  });

  function applyOperationSelection(nextOpId) {
    selectedOperationTypeId = nextOpId;
    const { fromAccounts, toAccounts } = getAllowedAccountsForRecipeRole(
      dataCtx.accounts,
      dataCtx.accountSets,
      dataCtx.operationTypes,
      role,
      { operationTypeId: selectedOperationTypeId }
    );
    const validFrom = new Set(fromAccounts.map((a) => a.id));
    const validTo = new Set(toAccounts.map((a) => a.id));
    const nextDefs = getSectionDefaults();
    lines.forEach((line) => {
      if (!line.from_account || !validFrom.has(line.from_account)) {
        line.from_account = nextDefs.from_account || "";
      }
      if (!line.to_account || !validTo.has(line.to_account)) {
        line.to_account = nextDefs.to_account || "";
      }
    });
    renderRows();
    onOperationTypeChange?.(selectedOperationTypeId);
    notifyChange();
  }

  const opTypeCombo = createSearchableSelect({
    options: [
      { value: "", label: "تلقائي حسب القواعد" },
      ...getOperationTypeOptionsForRole(selectedOperationTypeId),
    ],
    value: selectedOperationTypeId,
    placeholder: "تلقائي حسب القواعد",
    searchPlaceholder: "ابحث عن نوع حركة...",
    ariaLabel: `نوع الحركة لقسم ${title}`,
    className: "pd-section-op-select",
    minPopoverWidth: 230,
    inlineCreate: {
      label: "إضافة نوع عملية جديد",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        openOperationTypeQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingOperationTypes: dataCtx.operationTypes,
          accountSets: dataCtx.accountSets,
          accounts: dataCtx.accounts,
          defaultTone: role === "output" ? "production" : "issue",
          onAccountSetCreated: (s) => {
            if (!dataCtx.accountSets.some((x) => x.id === s.id)) dataCtx.accountSets.push(s);
            onMasterDataChanged?.({ type: "accountSet", record: s });
          },
          onAccountCreated: (a) => {
            if (!dataCtx.accounts.some((x) => x.id === a.id)) dataCtx.accounts.push(a);
            onMasterDataChanged?.({ type: "account", record: a });
          },
          onCreated: (created) => {
            if (!dataCtx.operationTypes.some((o) => o.id === created.id)) {
              dataCtx.operationTypes.push(created);
            }
            onMasterDataChanged?.({ type: "operationType", record: created });
            select.setOptions([
              { value: "", label: "تلقائي حسب القواعد" },
              ...getOperationTypeOptionsForRole(created.id),
            ], { value: created.id });
            applyOperationSelection(created.id);
          },
          onUseExisting: (existing) => {
            select.setValue(existing.id, { emit: true });
          },
        });
      },
    },
    onChange: (nextVal) => applyOperationSelection(nextVal),
  });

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
        el("div", { className: "pd-section-op-wrap" }, [
          el("span", { className: "pd-section-op-label", text: "نوع الحركة:" }),
          opTypeCombo.element,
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
    itemComboRefs.length = 0;
    unitComboRefs.length = 0;
    accountComboRefs.length = 0;
  }

  function refreshAllItemOptions() {
    itemComboRefs.forEach((entry) => {
      entry.combo.setOptions(getItemSelectOptions(entry.line.item));
    });
  }

  function refreshUnitOptions(itemId) {
    if (!itemId) return;
    let changed = false;
    for (const { line, refresh } of unitComboRefs) {
      if (line.item !== itemId) continue;
      const previousUnit = line.unit;
      refresh();
      if (line.unit !== previousUnit) changed = true;
    }
    if (changed) notifyChange();
  }

  function accountsForLine(line) {
    return getAllowedAccountsForRecipeRole(
      dataCtx.accounts,
      dataCtx.accountSets,
      dataCtx.operationTypes,
      role,
      {
        operationTypeId: selectedOperationTypeId,
        includeFromIds: line.from_account ? [line.from_account] : [],
        includeToIds: line.to_account ? [line.to_account] : [],
      }
    );
  }

  function refreshAllAccountOptions() {
    accountComboRefs.forEach((entry) => {
      const { fromAccounts, toAccounts } = accountsForLine(entry.line);
      const list = entry.side === "from" ? fromAccounts : toAccounts;
      entry.combo.setOptions(list.map((acc) => ({
        value: acc.id,
        label: acc.is_active === false ? `${acc.name} (معطل)` : acc.name,
        subLabel: acc.expand?.account_set?.name || "",
      })));
    });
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
      const { fromAccounts, toAccounts } = accountsForLine(line);

      const syncUnitComboForItem = (combo, itemId, preferredUnitId = "", { useDefault = true } = {}) => {
        const unitOpts = getLinkedUnitOptionsForItem(itemId, preferredUnitId);
        if (!itemId) {
          line.unit = "";
          combo.setOptions([], { value: "", placeholder: "اختر الصنف أولاً..." });
          combo.setDisabled(true);
          assignUnitBtn.hidden = true;
          return;
        }
        combo.setDisabled(false);
        const valid = preferredUnitId && unitOpts.some((u) => u.value === preferredUnitId)
          ? preferredUnitId
          : useDefault ? (unitOpts.find((u) => u.isBase) || unitOpts[0])?.value || "" : "";
        line.unit = valid;
        combo.setOptions(unitOpts, {
          value: valid,
          placeholder: unitOpts.length === 0 ? "بلا وحدات مرتبطة" : "اختر الوحدة...",
          searchPlaceholder: "ابحث عن وحدة...",
        });
        assignUnitBtn.hidden = unitOpts.length > 0;
      };

      const assignUnitBtn = el("button", {
        type: "button",
        className: "btn btn-secondary btn-sm modal-skip-enter pd-assign-unit-btn",
        text: "تعيين وحدة لهذا الصنف الآن",
        hidden: !line.item || getLinkedUnitOptionsForItem(line.item, line.unit).length > 0,
        onClick: () => {
          if (!line.item) return;
          const itemObj = getItemMap().get(line.item);
          openItemUnitQuickModal({
            item: itemObj,
            itemId: line.item,
            existingRelations: dataCtx.itemUnitsRelations,
            units: dataCtx.units,
            onUnitCreated: (u) => {
              if (!dataCtx.units.some((x) => x.id === u.id)) dataCtx.units.push(u);
              onMasterDataChanged?.({ type: "unit", record: u });
            },
            onSaved: (rel) => {
              if (!dataCtx.itemUnitsRelations.some((r) => r.id === rel.id)) {
                dataCtx.itemUnitsRelations.push(rel);
              } else {
                const idxRel = dataCtx.itemUnitsRelations.findIndex((r) => r.id === rel.id);
                if (idxRel >= 0) dataCtx.itemUnitsRelations[idxRel] = rel;
              }
              onMasterDataChanged?.({ type: "itemUnitRelation", record: rel });
              syncUnitComboForItem(unitCombo, line.item, rel.unit);
              line.unit = rel.unit;
              notifyChange();
              qtyInput.focus({ preventScroll: true });
            },
          });
        },
      });

      const unitCombo = createSearchableSelect({
        options: getLinkedUnitOptionsForItem(line.item, line.unit),
        value: line.unit || "",
        placeholder: line.item ? "اختر الوحدة..." : "اختر الصنف أولاً...",
        searchPlaceholder: "ابحث عن وحدة...",
        disabled: !line.item,
        ariaLabel: `الوحدة - صف ${idx + 1}`,
        minPopoverWidth: 220,
        inlineCreate: {
          label: "إضافة / تعيين وحدة للصنف",
          shortcut: "Alt+C",
          onCreate: ({ query, select, trigger }) => {
            if (!line.item) {
              showToast("اختر الصنف أولاً قبل إضافة وحدة له.", "warning", 2500);
              return;
            }
            const itemObj = getItemMap().get(line.item);
            openItemUnitQuickModal({
              item: itemObj,
              itemId: line.item,
              initialUnitName: query,
              initialRestoreFocus: trigger || null,
              existingRelations: dataCtx.itemUnitsRelations,
              units: dataCtx.units,
              onUnitCreated: (u) => {
                if (!dataCtx.units.some((x) => x.id === u.id)) dataCtx.units.push(u);
                onMasterDataChanged?.({ type: "unit", record: u });
              },
              onSaved: (rel) => {
                if (!dataCtx.itemUnitsRelations.some((r) => r.id === rel.id)) {
                  dataCtx.itemUnitsRelations.push(rel);
                } else {
                  const idxRel = dataCtx.itemUnitsRelations.findIndex((r) => r.id === rel.id);
                  if (idxRel >= 0) dataCtx.itemUnitsRelations[idxRel] = rel;
                }
                onMasterDataChanged?.({ type: "itemUnitRelation", record: rel });
                syncUnitComboForItem(select, line.item, rel.unit);
                line.unit = rel.unit;
                notifyChange();
              },
            });
          },
        },
        onChange: (val) => {
          line.unit = val;
          notifyChange();
        },
      });
      unitComboRefs.push({
        line,
        refresh: () => syncUnitComboForItem(unitCombo, line.item, line.unit, { useDefault: false }),
      });
      rowCleanups.push(() => unitCombo.destroy());

      const itemCombo = createSearchableSelect({
        options: getItemSelectOptions(line.item),
        value: line.item || "",
        placeholder: "اختر الصنف...",
        searchPlaceholder: "ابحث باسم الصنف أو الكود...",
        ariaLabel: `الصنف - صف ${idx + 1}`,
        className: "pd-combo-item",
        minPopoverWidth: 270,
        inlineCreate: {
          label: "إنشاء صنف جديد مع وحدته",
          shortcut: "Alt+C",
          allowEditSelected: true,
          onCreate: ({ query, select, trigger }) => {
            openItemCardModal({
              mode: "compact",
              initialName: query,
              initialRestoreFocus: trigger || null,
              items: dataCtx.items,
              itemSets: dataCtx.itemSets,
              itemFamilies: dataCtx.itemFamilies,
              units: dataCtx.units,
              uomGroups: dataCtx.uomGroups,
              relations: dataCtx.itemUnitsRelations,
              onMasterDataChanged: (evt) => {
                onMasterDataChanged?.(evt);
              },
              onSaved: ({ item: createdItem, relations: createdRels, baseRelation }) => {
                if (!dataCtx.items.some((i) => i.id === createdItem.id)) dataCtx.items.push(createdItem);
                if (Array.isArray(createdRels)) {
                  createdRels.forEach((rel) => {
                    if (!dataCtx.itemUnitsRelations.some((r) => r.id === rel.id)) {
                      dataCtx.itemUnitsRelations.push(rel);
                    }
                  });
                }
                onMasterDataChanged?.({ type: "item", record: createdItem, relations: createdRels });
                refreshAllItemOptions();
                line.item = createdItem.id;
                select.setValue(createdItem.id, { emit: false });
                const preferredUnit = baseRelation?.unit || getDefaultUnitIdForItem(createdItem.id);
                syncUnitComboForItem(unitCombo, createdItem.id, preferredUnit);
                notifyChange();
                qtyInput.focus({ preventScroll: true });
              },
              onUseExisting: (existing) => {
                line.item = existing.id;
                select.setValue(existing.id, { emit: false });
                syncUnitComboForItem(unitCombo, existing.id, getDefaultUnitIdForItem(existing.id));
                notifyChange();
                qtyInput.focus({ preventScroll: true });
              },
            });
          },
          onEditSelected: ({ value }) => {
            const target = getItemMap().get(value);
            if (!target) return;
            openItemCardModal({
              existingItem: target,
              mode: "full",
              items: dataCtx.items,
              itemSets: dataCtx.itemSets,
              itemFamilies: dataCtx.itemFamilies,
              units: dataCtx.units,
              uomGroups: dataCtx.uomGroups,
              relations: dataCtx.itemUnitsRelations,
              onMasterDataChanged: (evt) => onMasterDataChanged?.(evt),
              onSaved: ({ item: updatedItem, relations: updatedRels }) => {
                const iIdx = dataCtx.items.findIndex((i) => i.id === updatedItem.id);
                if (iIdx >= 0) dataCtx.items[iIdx] = updatedItem;
                if (Array.isArray(updatedRels)) {
                  dataCtx.itemUnitsRelations = [
                    ...dataCtx.itemUnitsRelations.filter((r) => r.item !== updatedItem.id),
                    ...updatedRels,
                  ];
                }
                onMasterDataChanged?.({ type: "item", record: updatedItem, relations: updatedRels });
                refreshAllItemOptions();
                if (Array.isArray(updatedRels)) refreshUnitOptions(updatedItem.id);
              },
            });
          },
        },
        onChange: (nextItemId) => {
          line.item = nextItemId;
          syncUnitComboForItem(unitCombo, nextItemId, line.unit);
          notifyChange();
        },
      });
      itemComboRefs.push({ combo: itemCombo, line });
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

      const makeAccountCombo = (side, list) => {
        const combo = createSearchableSelect({
          options: list.map((acc) => ({
            value: acc.id,
            label: acc.is_active === false ? `${acc.name} (معطل)` : acc.name,
            subLabel: acc.expand?.account_set?.name || "",
          })),
          value: (side === "from" ? line.from_account : line.to_account) || "",
          placeholder: side === "from" ? "من مخزن / حساب..." : "إلى مخزن / حساب...",
          searchPlaceholder: "ابحث في الحسابات...",
          ariaLabel: `${side === "from" ? "من مخزن / حساب" : "إلى مخزن / حساب"} - صف ${idx + 1}`,
          className: "pd-combo-account",
          minPopoverWidth: 240,
          inlineCreate: {
            label: side === "from" ? "إضافة حساب مصدر" : "إضافة حساب وجهة",
            shortcut: "Alt+C",
            onCreate: ({ query, select, trigger }) => {
              openAccountQuickModal({
                initialName: query,
                initialRestoreFocus: trigger || null,
                existingAccounts: dataCtx.accounts,
                accountSets: dataCtx.accountSets,
                allowedSetIds: getAllowedSetIdsForSide(side),
                sideLabel: side === "from" ? "من حساب" : "إلى حساب",
                onAccountSetCreated: (s) => {
                  if (!dataCtx.accountSets.some((x) => x.id === s.id)) dataCtx.accountSets.push(s);
                  onMasterDataChanged?.({ type: "accountSet", record: s });
                },
                onCreated: (created) => {
                  if (!dataCtx.accounts.some((a) => a.id === created.id)) dataCtx.accounts.push(created);
                  onMasterDataChanged?.({ type: "account", record: created });
                  refreshAllAccountOptions();
                  if (side === "from") line.from_account = created.id;
                  else line.to_account = created.id;
                  select.setValue(created.id, { emit: false });
                  notifyChange();
                },
                onUseExisting: (existing) => {
                  if (side === "from") line.from_account = existing.id;
                  else line.to_account = existing.id;
                  select.setValue(existing.id, { emit: false });
                  notifyChange();
                },
              });
            },
          },
          onChange: (val) => {
            if (side === "from") line.from_account = val;
            else line.to_account = val;
            notifyChange();
          },
        });
        accountComboRefs.push({ combo, side, line });
        rowCleanups.push(() => combo.destroy());
        return combo;
      };

      const fromCombo = makeAccountCombo("from", fromAccounts);
      const toCombo = makeAccountCombo("to", toAccounts);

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
        fieldCell(
          "الوحدة *",
          el("div", { className: "pd-unit-cell-stack" }, [unitCombo.element, assignUnitBtn]),
          "pd-line-cell--unit"
        ),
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
    refreshExternalOptions: (evt) => {
      if (evt?.type === "operationType") {
        opTypeCombo.setOptions([
          { value: "", label: "تلقائي حسب القواعد" },
          ...getOperationTypeOptionsForRole(selectedOperationTypeId),
        ], { value: selectedOperationTypeId });
      }
      refreshAllItemOptions();
      refreshAllAccountOptions();
      if (evt?.type === "item" && Array.isArray(evt.relations ?? evt.meta?.relations)) {
        refreshUnitOptions(evt.record?.id);
      } else if (evt?.type === "itemUnitRelation") {
        refreshUnitOptions(evt.record?.item);
      }
    },
    destroy: () => {
      opTypeCombo.destroy();
      cleanupRowControls();
    },
  };
}

export function createRecipeSectionsEditor({
  initialRecord = null,
  onSubmitShortcut = null,
  onSummaryChange = null,
  compact = false,
  dataCtx,
  onMasterDataChanged = null,
} = {}) {
  const draft = {
    name: normalizeText(initialRecord?.name),
    tone: normalizeText(initialRecord?.tone) || "production",
    is_active: initialRecord ? initialRecord.is_active !== false : true,
    notes: normalizeText(initialRecord?.notes),
  };

  let inputEditor = null;
  let outputEditor = null;
  let packagingEditor = null;
  const defaultRoles = resolveProductionOperationRoles(dataCtx.operationTypes, initialRecord);

  const handleMasterChange = (evt) => {
    onMasterDataChanged?.(evt);
    inputEditor?.refreshExternalOptions(evt);
    outputEditor?.refreshExternalOptions(evt);
    packagingEditor?.refreshExternalOptions(evt);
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

  inputEditor = createRecipeLinesSectionEditor({
    role: "input",
    title: "الأصناف المدخلة (المواد الخام)",
    subtitle: "صنف واحد أو أكثر مع الكمية الافتراضية لكل تشغيلة ومسار الصرف",
    initialOperationTypeId: initialRecord?.input_operation_type || defaultRoles.input.id,
    initialLines: initialRecord?.input_items || [],
    dataCtx,
    onMasterDataChanged: handleMasterChange,
    onChange: () => emitSummary(),
    onOperationTypeChange: () => emitSummary(),
    compact,
  });

  outputEditor = createRecipeLinesSectionEditor({
    role: "output",
    title: "الأصناف المخرجة (المنتجات)",
    subtitle: "منتج واحد أو أكثر مع تحديد تصنيف كل منتج (أساسي / فرعي)",
    initialOperationTypeId: initialRecord?.output_operation_type || defaultRoles.output.id,
    initialLines: initialRecord?.output_items || [],
    dataCtx,
    onMasterDataChanged: handleMasterChange,
    compact,
    onChange: () => emitSummary(),
    onOperationTypeChange: () => emitSummary(),
    onOutputsChanged: (latestOutputs) => {
      packagingEditor?.syncOutputTargets(latestOutputs);
      emitSummary();
    },
  });

  packagingEditor = createRecipeLinesSectionEditor({
    role: "packaging",
    title: "التعبئة والتغليف",
    subtitle: "صفر أو أكثر — مرتبطة بالمنتج المخرج وبكمية للوحدة الواحدة",
    initialOperationTypeId: initialRecord?.packaging_operation_type || defaultRoles.packaging.id,
    initialLines: initialRecord?.packaging_items || [],
    getOutputLines: () => outputEditor.getLines(),
    dataCtx,
    onMasterDataChanged: handleMasterChange,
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

export function openRecipeFormModal({
  record = null,
  duplicateFrom = null,
  initialName = "",
  existingRecords = [],
  items = [],
  units = [],
  itemUnitsRelations = [],
  accounts = [],
  accountSets = [],
  operationTypes = [],
  itemSets = [],
  itemFamilies = [],
  uomGroups = [],
  onMasterDataChanged = null,
  onSaved = null,
  onUseExisting = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  const dataCtx = {
    items: Array.isArray(items) ? [...items] : [],
    units: Array.isArray(units) ? [...units] : [],
    itemUnitsRelations: Array.isArray(itemUnitsRelations) ? [...itemUnitsRelations] : [],
    accounts: Array.isArray(accounts) ? [...accounts] : [],
    accountSets: Array.isArray(accountSets) ? [...accountSets] : [],
    operationTypes: Array.isArray(operationTypes) ? [...operationTypes] : [],
    itemSets: Array.isArray(itemSets) ? [...itemSets] : [],
    itemFamilies: Array.isArray(itemFamilies) ? [...itemFamilies] : [],
    uomGroups: Array.isArray(uomGroups) ? [...uomGroups] : [],
  };

  const handleMasterChange = (evt) => {
    const syncInto = (arr, rec) => {
      if (!rec?.id) return;
      const idx = arr.findIndex((x) => x.id === rec.id);
      if (idx >= 0) arr[idx] = rec;
      else arr.push(rec);
    };
    if (evt?.record?.id) {
      const { type, record: rec } = evt;
      if (type === "unit") syncInto(dataCtx.units, rec);
      if (type === "itemSet") syncInto(dataCtx.itemSets, rec);
      if (type === "itemFamily") syncInto(dataCtx.itemFamilies, rec);
      if (type === "uomGroup") syncInto(dataCtx.uomGroups, rec);
      if (type === "item") syncInto(dataCtx.items, rec);
      if (type === "accountSet") syncInto(dataCtx.accountSets, rec);
      if (type === "account") syncInto(dataCtx.accounts, rec);
      if (type === "operationType") syncInto(dataCtx.operationTypes, rec);
      if (type === "itemUnitRelation") syncInto(dataCtx.itemUnitsRelations, rec);
    }
    const rels = Array.isArray(evt?.relations)
      ? evt.relations
      : Array.isArray(evt?.meta?.relations)
        ? evt.meta.relations
        : null;
    if (rels && evt?.type === "item" && evt.record?.id) {
      dataCtx.itemUnitsRelations = dataCtx.itemUnitsRelations.filter((rel) => rel.item !== evt.record.id);
    }
    for (const rel of rels || []) {
      syncInto(dataCtx.itemUnitsRelations, rel);
    }
    inputEditor?.refreshExternalOptions?.(evt);
    outputEditor?.refreshExternalOptions?.(evt);
    packagingEditor?.refreshExternalOptions?.(evt);
    onMasterDataChanged?.(evt);
  };

  const isEdit = Boolean(record?.id);
  const seed = isEdit
    ? record
    : duplicateFrom
      ? {
          ...duplicateFrom,
          name: buildDuplicateDraft(duplicateFrom, "name", existingRecords, { labelKey: "name" }).name,
        }
      : { name: initialName };

  const draft = {
    name: normalizeText(seed?.name),
    tone: normalizeText(seed?.tone) || "production",
    is_active: seed ? seed.is_active !== false : true,
    notes: normalizeText(seed?.notes),
  };

  const resolveOperationTypeName = (opId, role) => {
    const cleanId = normalizeText(opId);
    if (cleanId) {
      const matched = (dataCtx.operationTypes || []).find((op) => normalizeText(op?.id) === cleanId);
      if (matched) return matched.name;
    }
    return resolveProductionOperationRoles(dataCtx.operationTypes)[role]?.name || "—";
  };

  const getValidationContext = () => ({
    operationTypes: dataCtx.operationTypes,
    items: dataCtx.items,
    accounts: dataCtx.accounts,
    accountSets: dataCtx.accountSets,
    itemUnitsRelations: dataCtx.itemUnitsRelations,
  });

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

  const nameInput = el("input", {
    type: "text",
    className: "input",
    maxLength: 120,
    placeholder: "مثال: جبن قريش طازج",
    value: draft.name,
    onInput: () => {
      draft.name = nameInput.value;
      updateRecipeSummaryUI();
    },
  });

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => existingRecords,
    excludeId: record?.id || null,
    onUseExisting: !isEdit && typeof onUseExisting === "function"
      ? (rec) => {
          if (closeModalFn?.({ shouldRestoreFocus: restoreFocus })) onUseExisting(rec);
        }
      : null,
  });

  const toneSelect = el("select", {
    className: "select",
    onChange: () => {
      draft.tone = toneSelect.value || "production";
      updateRecipeSummaryUI();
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
  const defaultRoles = resolveProductionOperationRoles(dataCtx.operationTypes, seed);

  const getPayload = () => ({
    name: normalizeText(nameInput.value),
    tone: toneSelect.value || "production",
    is_active: draft.is_active,
    notes: normalizeText(notesInput.value),
    input_operation_type: inputEditor?.getOperationTypeId() || "",
    output_operation_type: outputEditor?.getOperationTypeId() || "",
    packaging_operation_type: packagingEditor?.getOperationTypeId() || "",
    input_items: inputEditor?.getLines() || [],
    output_items: outputEditor?.getLines() || [],
    packaging_items: packagingEditor?.getLines() || [],
  });

  function updateRecipeSummaryUI() {
    const snap = getPayload();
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

  inputEditor = createRecipeLinesSectionEditor({
    role: "input",
    title: "الأصناف المدخلة (المواد الخام)",
    subtitle: "صنف واحد أو أكثر مع الكمية الافتراضية لكل تشغيلة ومسار الصرف",
    initialOperationTypeId: seed?.input_operation_type || defaultRoles.input.id,
    initialLines: seed?.input_items || [],
    dataCtx,
    onMasterDataChanged: handleMasterChange,
    onChange: updateRecipeSummaryUI,
    onOperationTypeChange: updateRecipeSummaryUI,
  });

  outputEditor = createRecipeLinesSectionEditor({
    role: "output",
    title: "الأصناف المخرجة (المنتجات)",
    subtitle: "منتج واحد أو أكثر مع تحديد تصنيف كل منتج (أساسي / فرعي)",
    initialOperationTypeId: seed?.output_operation_type || defaultRoles.output.id,
    initialLines: seed?.output_items || [],
    dataCtx,
    onMasterDataChanged: handleMasterChange,
    onChange: updateRecipeSummaryUI,
    onOperationTypeChange: updateRecipeSummaryUI,
    onOutputsChanged: (latestOutputs) => {
      packagingEditor?.syncOutputTargets(latestOutputs);
      updateRecipeSummaryUI();
    },
  });

  packagingEditor = createRecipeLinesSectionEditor({
    role: "packaging",
    title: "التعبئة والتغليف",
    subtitle: "صفر أو أكثر — مرتبطة بالمنتج المخرج وبكمية للوحدة الواحدة",
    initialOperationTypeId: seed?.packaging_operation_type || defaultRoles.packaging.id,
    initialLines: seed?.packaging_items || [],
    getOutputLines: () => outputEditor.getLines(),
    dataCtx,
    onMasterDataChanged: handleMasterChange,
    onChange: updateRecipeSummaryUI,
    onOperationTypeChange: updateRecipeSummaryUI,
  });

  updateRecipeSummaryUI();

  const editorRoot = el("div", { className: "pd-recipe-editor" }, [
    el("div", { className: "pd-recipe-header-grid" }, [
      el("div", { className: "form-field pd-header-field pd-header-field--name" }, [
        el("label", { className: "form-label" }, [
          el("span", { text: "اسم وصفة التصنيع" }),
          el("span", { className: "form-required", text: " *" }),
        ]),
        nameInput,
        dupBanner.element,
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

  const initialSnapshot = JSON.stringify(getPayload());
  let savedSuccessfully = false;
  let dirtyCloseArmedUntil = 0;
  const isFormDirty = () => !savedSuccessfully && JSON.stringify(getPayload()) !== initialSnapshot;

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
    const payload = getPayload();
    const validation = validateProductionDetailPayload(payload, {
      ...getValidationContext(),
      existingRecords,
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
          existingRecords,
          currentId: isEdit ? record.id : "",
        },
        { isEdit }
      );

      const saved = isEdit
        ? await productionDetailsService.update(record.id, body)
        : await productionDetailsService.create(body);

      showToast(
        isEdit
          ? `تم تحديث وصفة "${body.name}" بنجاح.`
          : `تم إنشاء وصفة "${body.name}" بنجاح.`,
        "success"
      );

      savedSuccessfully = true;
      saving = false;
      closeModalFn?.();
      if (typeof onSaved === "function") await onSaved(saved);
    } catch (err) {
      errorBanner.textContent = err?.message || "تعذر حفظ وصفة التصنيع.";
      errorBanner.hidden = false;
      saving = false;
      saveBtn.disabled = false;
    }
  }

  const handleShortcut = (e) => {
    if (matchesShortcutEvent(e, "Ctrl+Enter") || matchesShortcutEvent(e, "Ctrl+S")) {
      e.preventDefault();
      handleSubmit();
    }
  };
  editorRoot.addEventListener("keydown", handleShortcut);

  closeModalFn = openModal({
    title: isEdit
      ? `تعديل وصفة: ${record.name}`
      : duplicateFrom
        ? `نسخ وصفة: ${duplicateFrom.name}`
        : "إضافة وصفة تصنيع جديدة",
    wide: true,
    variant: "form",
    stackKey: "quick-create:productionRecipe",
    eyebrow: isEdit ? "وصفات التصنيع • تعديل" : "وصفات التصنيع",
    restoreFocus,
    initialRestoreFocus,
    onBeforeClose: () => {
      if (saving && !savedSuccessfully) return false;
      if (!isFormDirty()) return true;
      const now = Date.now();
      if (now <= dirtyCloseArmedUntil) return true;
      dirtyCloseArmedUntil = now + 5000;
      errorBanner.textContent = "لديك تعديلات غير محفوظة في هذه الوصفة. اضغط «إلغاء» أو أغلق مجددًا خلال 5 ثوانٍ للتأكيد والخروج دون حفظ.";
      errorBanner.hidden = false;
      errorBanner.scrollIntoView?.({ block: "nearest" });
      return false;
    },
    onClose: () => {
      editorRoot.removeEventListener("keydown", handleShortcut);
      dupBanner.destroy();
      inputEditor.destroy();
      outputEditor.destroy();
      packagingEditor.destroy();
    },
    onSubmitShortcut: () => handleSubmit(),
    body: [errorBanner, editorRoot],
    summary: recipeLiveSummaryEl,
    footerEnd: [saveBtn],
  });

  if (initialName) dupBanner.checkNow();
  nameInput.focus({ preventScroll: true });
  return closeModalFn;
}
