import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { isTextInputElement, matchesShortcutEvent } from "../utils/shortcuts.js";
import { itemsService } from "../services/itemsService.js";
import { itemsSetsService } from "../services/itemsSetsService.js";
import { itemFamiliesService } from "../services/itemFamiliesService.js";
import { unitsService } from "../services/unitsService.js";
import { uomGroupsService } from "../services/uomGroupsService.js";
import { itemUnitsRelationsService } from "../services/itemUnitsRelationsService.js";
import { accountsService } from "../services/accountsService.js";
import { accountsSetsService } from "../services/accountsSetsService.js";
import { OPERATION_TONE_LABELS, OPERATION_TONES, operationTypesService } from "../services/operationTypesService.js";
import {
  OUTPUT_PRODUCT_TYPES,
  buildProductionDetailBody,
  formatRecipeLinesForExcel,
  getDefaultAccountsForRecipeRole,
  getOutputTargetKey,
  parseRecipeLines,
  parseRecipeLinesFromExcel,
  prepareProductionDetailSaveBody,
  productionDetailsService,
  resolveProductionOperationRoles,
  validateProductionDetailPayload,
} from "../services/productionDetailsService.js";
import {
  createRecipeLinesSectionEditor,
  createRecipeSectionsEditor as createSharedRecipeSectionsEditor,
  openRecipeFormModal,
} from "../components/recipeFormModal.js";
import { confirmDialog } from "../components/modal.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { createInlineCreateConfig, onEntityCreated } from "../services/inlineCreateRegistry.js";
import { getAllowedAccountSetIdsForTransaction } from "../services/dailyTransactionsService.js";
import { resolveExistingRecord } from "../utils/missingEntitiesEngine.js";

const TONE_LABELS = OPERATION_TONE_LABELS;
const TONE_OPTIONS = OPERATION_TONES.map((t) => ({ value: t.value, label: t.label }));

export function createProductionDetailsPage(container, { onNavigateToProduction } = {}) {
  const state = {
    records: [],
    items: [],
    itemSets: [],
    itemFamilies: [],
    units: [],
    uomGroups: [],
    itemUnitsRelations: [],
    accounts: [],
    accountSets: [],
    operationTypes: [],
    loading: true,
    error: null,
  };

  function syncMasterRecord(evt) {
    const upsert = (arr, item) => {
      if (!item?.id) return;
      const idx = arr.findIndex((x) => x.id === item.id);
      if (idx >= 0) arr[idx] = item;
      else arr.push(item);
    };
    if (evt?.record?.id) {
      const type = evt.type || evt.entity;
      const rec = evt.record;
      if (type === "unit") upsert(state.units, rec);
      if (type === "itemSet") upsert(state.itemSets, rec);
      if (type === "itemFamily") upsert(state.itemFamilies, rec);
      if (type === "uomGroup") upsert(state.uomGroups, rec);
      if (type === "item") upsert(state.items, rec);
      if (type === "itemUnitRelation") upsert(state.itemUnitsRelations, rec);
      if (type === "accountSet") upsert(state.accountSets, rec);
      if (type === "account") upsert(state.accounts, rec);
      if (type === "operationType") upsert(state.operationTypes, rec);
    }
    const rels = Array.isArray(evt?.relations)
      ? evt.relations
      : Array.isArray(evt?.meta?.relations)
        ? evt.meta.relations
        : null;
    if (rels && (evt?.type || evt?.entity) === "item" && evt.record?.id) {
      state.itemUnitsRelations = state.itemUnitsRelations.filter((rel) => rel.item !== evt.record.id);
    }
    for (const rel of rels || []) {
      upsert(state.itemUnitsRelations, rel);
    }
  }

  const unsubEntityCreated = onEntityCreated((evt) => {
    if (!container.isConnected) {
      unsubEntityCreated();
      return;
    }
    syncMasterRecord(evt);
  });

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

  function createLinesSectionEditor(opts) {
    return createRecipeLinesSectionEditor({
      ...opts,
      dataCtx: state,
      onMasterDataChanged: syncMasterRecord,
    });
  }

  function createRecipeSectionsEditor(opts) {
    return createSharedRecipeSectionsEditor({
      ...opts,
      dataCtx: state,
      onMasterDataChanged: syncMasterRecord,
    });
  }

  function validateRecipePayload(payload, { existingRecords = state.records, currentId = "" } = {}) {
    return validateProductionDetailPayload(payload, {
      ...getValidationContext(),
      existingRecords,
      currentId,
    });
  }

  function openProductionDetailFormModal(record = null, { duplicateFrom = null } = {}) {
    openRecipeFormModal({
      record,
      duplicateFrom,
      existingRecords: state.records,
      items: state.items,
      units: state.units,
      itemUnitsRelations: state.itemUnitsRelations,
      accounts: state.accounts,
      accountSets: state.accountSets,
      operationTypes: state.operationTypes,
      itemSets: state.itemSets,
      itemFamilies: state.itemFamilies,
      uomGroups: state.uomGroups,
      onMasterDataChanged: syncMasterRecord,
      onSaved: async () => {
        await loadData();
      },
    });
  }

  function resolveOperationTypeName(opId, role) {
    const cleanId = normalizeText(opId);
    if (cleanId) {
      const matched = (state.operationTypes || []).find((op) => normalizeText(op?.id) === cleanId);
      if (matched) return matched.name;
    }
    return resolveProductionOperationRoles(state.operationTypes)[role]?.name || "—";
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
      missingEntities: {
        getSources: () => ({
          operationTypes: state.operationTypes,
          accounts: state.accounts,
          accountSets: state.accountSets,
          items: state.items,
          itemSets: state.itemSets,
          itemFamilies: state.itemFamilies,
          uomGroups: state.uomGroups,
          units: state.units,
          itemUnitsRelations: state.itemUnitsRelations,
        }),
        fields: [
          { key: "input_operation_type", label: "نوع حركة المدخلات", entity: "operationType" },
          { key: "output_operation_type", label: "نوع حركة المخرجات", entity: "operationType" },
          { key: "packaging_operation_type", label: "نوع حركة التعبئة", entity: "operationType" },
        ],
        onEntitiesResolved: () => {},
      },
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
          inlineCreate: createInlineCreateConfig({
            entity: "operationType",
            label: "إضافة نوع عملية",
            getContext: () => ({
              operationTypes: state.operationTypes,
              accountSets: state.accountSets,
              accounts: state.accounts,
              defaultTone: "issue",
              onMasterDataChanged: syncMasterRecord,
            }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              syncMasterRecord({ type: "operationType", record });
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        {
          key: "output_operation_type",
          label: "نوع حركة المخرجات",
          type: "enum",
          getOptions: () => getOperationTypeOptionsForRole("output"),
          defaultValue: () => resolveProductionOperationRoles(state.operationTypes).output.id || "",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "operationType",
            label: "إضافة نوع عملية",
            getContext: () => ({
              operationTypes: state.operationTypes,
              accountSets: state.accountSets,
              accounts: state.accounts,
              defaultTone: "production",
              onMasterDataChanged: syncMasterRecord,
            }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              syncMasterRecord({ type: "operationType", record });
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        {
          key: "packaging_operation_type",
          label: "نوع حركة التعبئة",
          type: "enum",
          getOptions: () => getOperationTypeOptionsForRole("packaging"),
          defaultValue: () => resolveProductionOperationRoles(state.operationTypes).packaging.id || "",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "operationType",
            label: "إضافة نوع عملية",
            getContext: () => ({
              operationTypes: state.operationTypes,
              accountSets: state.accountSets,
              accounts: state.accounts,
              defaultTone: "issue",
              onMasterDataChanged: syncMasterRecord,
            }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              syncMasterRecord({ type: "operationType", record });
              select?.setValue(record.id, { emit: true });
            },
          }),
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
      missingEntities: (() => {
        const buildLineExtractor = (role, sectionLabel, opFieldKey) => (rawVal, ctx) => {
          const sources = ctx?.lookupSources || {};
          const opId = resolveOperationTypeIdInput(ctx?.rowValues?.[opFieldKey], role);
          const roleInfo = resolveProductionOperationRoles(
            sources.operationTypes || state.operationTypes,
            opId ? { [`${role}_operation_type`]: opId } : null
          )[role];
          const opName = roleInfo?.name || "";
          const fromAllowed = opName
            ? getAllowedAccountSetIdsForTransaction(opName, "from", {
                operationTypes: sources.operationTypes || state.operationTypes,
              })
            : null;
          const toAllowed = opName
            ? getAllowedAccountSetIdsForTransaction(opName, "to", {
                operationTypes: sources.operationTypes || state.operationTypes,
              })
            : null;
          const parsedLines = parseRecipeLinesFromExcel(rawVal, role, {
            items: sources.items || state.items,
            units: sources.units || state.units,
            accounts: sources.accounts || state.accounts,
          });
          const out = [];
          parsedLines.forEach((line, idx) => {
            const pairId = `${role}_${idx}`;
            if (line.item) {
              out.push({
                entity: "item",
                rawValue: line.item,
                fieldLabel: `${sectionLabel} — صنف`,
                relationPairId: pairId,
                relationRole: "item",
              });
            }
            if (line.unit) {
              out.push({
                entity: "unit",
                rawValue: line.unit,
                fieldLabel: `${sectionLabel} — وحدة`,
                relationPairId: pairId,
                relationRole: "unit",
              });
            }
            if (line.from_account) {
              out.push({
                entity: "account",
                rawValue: line.from_account,
                fieldLabel: `${sectionLabel} — من حساب`,
                getAllowedSetIds: () => fromAllowed,
              });
            }
            if (line.to_account) {
              out.push({
                entity: "account",
                rawValue: line.to_account,
                fieldLabel: `${sectionLabel} — إلى حساب`,
                getAllowedSetIds: () => toAllowed,
              });
            }
          });
          return out;
        };

        const rewriteRecipeLinesWithAliases = (rawVal, role, aliasMap, sources) => {
          const parsedLines = parseRecipeLinesFromExcel(rawVal, role, {
            items: sources.items || state.items,
            units: sources.units || state.units,
            accounts: sources.accounts || state.accounts,
          });
          if (parsedLines.length === 0) return rawVal;
          const resolveToken = (entity, val) => {
            if (!val) return val;
            const found = resolveExistingRecord(entity, val, sources, aliasMap);
            return found?.id || val;
          };
          return parsedLines.map((line) => ({
            ...line,
            item: resolveToken("item", line.item),
            unit: resolveToken("unit", line.unit),
            from_account: resolveToken("account", line.from_account),
            to_account: resolveToken("account", line.to_account),
            ...(role === "packaging"
              ? {
                  target_output_item: resolveToken("item", line.target_output_item),
                  target_output_unit: resolveToken("unit", line.target_output_unit),
                }
              : {}),
          }));
        };

        return {
          getSources: () => ({
            operationTypes: state.operationTypes,
            accounts: state.accounts,
            accountSets: state.accountSets,
            items: state.items,
            itemSets: state.itemSets,
            itemFamilies: state.itemFamilies,
            uomGroups: state.uomGroups,
            units: state.units,
            itemUnitsRelations: state.itemUnitsRelations,
          }),
          fields: [
            { key: "input_operation_type", label: "نوع حركة المدخلات", entity: "operationType" },
            { key: "output_operation_type", label: "نوع حركة المخرجات", entity: "operationType" },
            { key: "packaging_operation_type", label: "نوع حركة التعبئة", entity: "operationType" },
            { key: "input_items", label: "الأصناف المدخلة", extractEntries: buildLineExtractor("input", "المدخلات", "input_operation_type") },
            { key: "output_items", label: "الأصناف المخرجة", extractEntries: buildLineExtractor("output", "المخرجات", "output_operation_type") },
            { key: "packaging_items", label: "التعبئة والتغليف", extractEntries: buildLineExtractor("packaging", "التعبئة", "packaging_operation_type") },
          ],
          transformRecordWithAliases: (record, aliasMap, sources) => ({
            ...record,
            input_items: rewriteRecipeLinesWithAliases(record.input_items, "input", aliasMap, sources),
            output_items: rewriteRecipeLinesWithAliases(record.output_items, "output", aliasMap, sources),
            packaging_items: rewriteRecipeLinesWithAliases(record.packaging_items, "packaging", aliasMap, sources),
          }),
          onEntitiesResolved: () => {},
        };
      })(),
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
      const [
        records,
        items,
        units,
        itemUnitsRelations,
        accounts,
        accountSets,
        operationTypes,
        itemSets,
        itemFamilies,
        uomGroups,
      ] = await Promise.all([
        productionDetailsService.list(),
        itemsService.list(),
        unitsService.list(),
        itemUnitsRelationsService.list(),
        accountsService.list(),
        accountsSetsService.list(),
        operationTypesService.list(),
        itemsSetsService.list(),
        itemFamiliesService.list(),
        uomGroupsService.list(),
      ]);

      state.records = records || [];
      state.items = items || [];
      state.units = units || [];
      state.itemUnitsRelations = itemUnitsRelations || [];
      state.accounts = accounts || [];
      state.accountSets = accountSets || [];
      state.operationTypes = operationTypes || [];
      state.itemSets = itemSets || [];
      state.itemFamilies = itemFamilies || [];
      state.uomGroups = uomGroups || [];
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
