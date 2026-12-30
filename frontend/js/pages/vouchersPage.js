import { clearChildren, el, renderCurrency } from "../utils/dom.js";
import {
  formatCurrency,
  formatDateDmy,
  formatDateTime,
  formatNumber,
  normalizeText,
  parseDateToIso,
} from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { accountsService } from "../services/accountsService.js";
import { accountsSetsService } from "../services/accountsSetsService.js";
import {
  dailyTransactionsService,
  filterAccountsForTransaction,
  findOperationTypeRecord,
  getAllowedAccountSetIdsForTransaction,
  getTodayIsoDate,
  getTransactionTypeOptions,
  resolveSmartAccountDefaults,
  saveMruAccountsForType,
} from "../services/dailyTransactionsService.js";
import { itemsService } from "../services/itemsService.js";
import { itemsSetsService } from "../services/itemsSetsService.js";
import { itemFamiliesService } from "../services/itemFamiliesService.js";
import { itemUnitsRelationsService } from "../services/itemUnitsRelationsService.js";
import { operationTypesService } from "../services/operationTypesService.js";
import { reorderLevelsService } from "../services/reorderLevelsService.js";
import { unitsService } from "../services/unitsService.js";
import { uomGroupsService } from "../services/uomGroupsService.js";
import { createInlineCreateConfig, onEntityCreated } from "../services/inlineCreateRegistry.js";
import {
  PENDING_TX_FILTER_KEY,
  PENDING_VOUCHER_ACTION_KEY,
  VOUCHER_STATUS_META,
  buildExpectedUpdatedMap,
  buildVoucherPayloadLines,
  clearVoucherAutosave,
  computeVoucherLiveStock,
  computeVoucherSummary,
  createEmptyVoucherLine,
  generateVoucherIdempotencyKey,
  groupTransactionsIntoVouchers,
  isVoucherLineEmpty,
  readVoucherAutosave,
  syncVoucherLineFields,
  validateVoucherDraft,
  vouchersService,
  writeVoucherAutosave,
} from "../services/vouchersService.js";
import { openVoucherPrintPreviewModal } from "../utils/voucherPrintHelper.js";
import { createDataTable } from "../components/dataTable.js";
import { createDateInput } from "../components/dateInput.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { createVoucherGrid } from "../components/voucherGrid.js";
import { showToast } from "../components/toast.js";

/**
 * شاشة الفواتير والمستندات الموحّدة (#vouchers — Master-Detail).
 * - التبويب الافتراضي: مساحة إدخال/تحرير الفاتورة (Workbench) مع شبكة أداء عالٍ (Single-Editor).
 * - التبويب الثاني: سجل الفواتير المجمّعة فوق createDataTable.
 * - كل فاتورة = مجموعة سطور داخل `dailyTransactions` تحت نفس `transaction_number`.
 */

export function createVouchersPage(container, { navigate = null } = {}) {
  const state = {
    activeTab: "workbench", // "workbench" | "list"
    records: [],
    vouchers: [],
    accounts: [],
    accountSets: [],
    items: [],
    itemSets: [],
    itemFamilies: [],
    units: [],
    uomGroups: [],
    itemUnitsRelations: [],
    reorderLevels: [],
    operationTypes: [],
    loading: true,
    error: null,
    submitting: false,
  };

  const draft = {
    mode: "create", // "create" | "edit" | "append"
    editingTxNumber: "",
    originalVoucherLines: [],
    header: {
      transaction_date: getTodayIsoDate(),
      transaction_type: "",
      transaction_number: "",
      status: "معتمد",
      from_account: "",
      to_account: "",
      notes: "",
    },
    lines: [createEmptyVoucherLine()],
    dirty: false,
    idempotencyKey: generateVoucherIdempotencyKey(),
  };

  let showNotesCol = false;
  let autosaveTimer = null;
  let autosaveCandidate = null;
  let gridCtrl = null;
  let headerCleanups = [];
  let footerRefs = null;
  let headerErrorEl = null;
  let headerRefs = {};

  function rotateIdempotencyKey() {
    draft.idempotencyKey = generateVoucherIdempotencyKey();
  }

  function scheduleAutosave() {
    draft.dirty = true;
    rotateIdempotencyKey();
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      if (!container.isConnected) return;
      const hasContent = draft.lines.some((l) => !isVoucherLineEmpty(l));
      if (hasContent && draft.dirty) {
        writeVoucherAutosave({
          mode: draft.mode,
          editingTxNumber: draft.editingTxNumber,
          header: draft.header,
          lines: draft.lines,
        });
      }
    }, 1500);
  }

  function cancelPendingAutosave() {
    if (autosaveTimer) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
  }

  function upsertById(list, rec) {
    if (!rec?.id || !Array.isArray(list)) return;
    const idx = list.findIndex((x) => x.id === rec.id);
    if (idx >= 0) list[idx] = rec;
    else list.push(rec);
  }

  function handleMasterDataChanged(evt) {
    const type = evt?.type || evt?.entity;
    const rec = evt?.record;
    if (rec?.id) {
      if (type === "unit") upsertById(state.units, rec);
      if (type === "itemSet") upsertById(state.itemSets, rec);
      if (type === "itemFamily") upsertById(state.itemFamilies, rec);
      if (type === "uomGroup") upsertById(state.uomGroups, rec);
      if (type === "item") upsertById(state.items, rec);
      if (type === "itemUnitRelation") upsertById(state.itemUnitsRelations, rec);
      if (type === "accountSet") upsertById(state.accountSets, rec);
      if (type === "account") upsertById(state.accounts, rec);
      if (type === "operationType") upsertById(state.operationTypes, rec);
    }
    const rels = Array.isArray(evt?.relations)
      ? evt.relations
      : Array.isArray(evt?.meta?.relations)
        ? evt.meta.relations
        : null;
    if (type === "item" && rec?.id && rels) {
      state.itemUnitsRelations = state.itemUnitsRelations.filter((rel) => rel.item !== rec.id);
    }
    if (Array.isArray(evt?.meta?.deletedRelationIds) && evt.meta.deletedRelationIds.length > 0) {
      const delSet = new Set(evt.meta.deletedRelationIds);
      state.itemUnitsRelations = state.itemUnitsRelations.filter((r) => !delSet.has(r.id));
    }
    for (const rel of rels || []) upsertById(state.itemUnitsRelations, rel);
    rebuildHeaderSelectOptions();
  }

  const unsubEntityCreated = onEntityCreated((evt) => {
    if (!container.isConnected) {
      unsubEntityCreated();
      return;
    }
    const type = evt?.entity || evt?.type;
    handleMasterDataChanged(evt);
    if (["item", "unit", "itemUnitRelation"].includes(type)) {
      gridCtrl?.invalidateItemCache?.();
      gridCtrl?.refreshStock?.();
    }
  });

  function getAccountLabel(acc) {
    const setObj = state.accountSets.find((s) => s.id === acc.account_set) || acc.expand?.account_set;
    const setName = setObj?.name || "";
    const base = setName ? `${acc.name} (${setName})` : acc.name;
    return acc.is_active === false ? `${base} - معطل` : base;
  }

  function getAllowedAccountOptions(side, includeId = "") {
    if (!draft.header.transaction_type) return [];
    const list = filterAccountsForTransaction(
      state.accounts,
      state.accountSets,
      draft.header.transaction_type,
      side,
      { includeAccountId: includeId, operationTypes: state.operationTypes }
    );
    return list.map((acc) => ({ value: acc.id, label: getAccountLabel(acc) }));
  }

  function getOperationTypeTone(typeName) {
    const op = findOperationTypeRecord(state.operationTypes, typeName);
    return op?.tone || "adjustment";
  }

  function renderTypeBadge(typeName) {
    return el("span", {
      className: `tx-type-pill tx-type-pill--${getOperationTypeTone(typeName)}`,
      text: typeName || "—",
    });
  }

  function renderStatusBadge(statusVal) {
    const meta = VOUCHER_STATUS_META[statusVal] || VOUCHER_STATUS_META["معتمد"];
    return el("span", {
      className: `tx-status-pill tx-status-pill--${meta.tone}`,
      text: meta.label,
    });
  }

  function rebuildVouchersList() {
    state.vouchers = groupTransactionsIntoVouchers(state.records, {
      accounts: state.accounts,
      items: state.items,
      units: state.units,
      relations: state.itemUnitsRelations,
    });
  }

  function showHeaderError(message = "", jumpBtnConfig = null) {
    if (!headerErrorEl) return;
    clearChildren(headerErrorEl);
    if (!message) {
      headerErrorEl.hidden = true;
      return;
    }
    headerErrorEl.hidden = false;
    headerErrorEl.appendChild(
      el("div", { className: "voucher-inline-error__main" }, [
        createIcon("alert", { size: 16 }),
        el("span", { text: message }),
      ])
    );
    if (jumpBtnConfig) {
      headerErrorEl.appendChild(
        el("button", {
          type: "button",
          className: "btn btn-secondary btn-sm",
          text: jumpBtnConfig.label || "الانتقال للسطر",
          onClick: () => jumpBtnConfig.onClick?.(),
        })
      );
    }
  }

  function refreshFooterSummary() {
    if (!footerRefs) return;
    const summary = computeVoucherSummary(draft.lines, {
      relations: state.itemUnitsRelations,
      units: state.units,
    });
    const stockRes = gridCtrl?.getStockResult?.() || { shortageCount: 0 };

    footerRefs.lineCountEl.textContent = formatNumber(summary.validLineCount, 0);
    footerRefs.qtySummaryEl.textContent = summary.quantitySummaryText;
    footerRefs.totalAmountEl.textContent = formatCurrency(summary.totalAmount);

    if (stockRes.shortageCount > 0) {
      footerRefs.warnBtn.hidden = false;
      footerRefs.warnText.textContent = `تنبيه رصيد سالب (${formatNumber(stockRes.shortageCount, 0)})`;
    } else {
      footerRefs.warnBtn.hidden = true;
    }
  }

  function applyOperationTypeDefaults(nextType, { preserveAccounts = false } = {}) {
    draft.header.transaction_type = normalizeText(nextType);
    if (!preserveAccounts) {
      const smart = resolveSmartAccountDefaults({
        transactionType: draft.header.transaction_type,
        accounts: state.accounts,
        accountSets: state.accountSets,
        operationTypes: state.operationTypes,
        reorderLevels: state.reorderLevels,
      });
      draft.header.from_account = smart.from_account || "";
      draft.header.to_account = smart.to_account || "";
    }
    for (const line of draft.lines) {
      if (line.item) {
        syncVoucherLineFields(line, "transaction_type", {
          relations: state.itemUnitsRelations,
          transactionType: draft.header.transaction_type,
          operationTypes: state.operationTypes,
        });
      }
    }
    rebuildHeaderSelectOptions();
    gridCtrl?.render?.();
    refreshFooterSummary();
    scheduleAutosave();
  }

  function rebuildHeaderSelectOptions() {
    if (headerRefs.typeSelect) {
      headerRefs.typeSelect.setOptions(getTransactionTypeOptions(state.operationTypes, draft.header.transaction_type), {
        value: draft.header.transaction_type,
      });
    }
    if (headerRefs.fromSelect) {
      headerRefs.fromSelect.setOptions(getAllowedAccountOptions("from", draft.header.from_account), {
        value: draft.header.from_account,
      });
      headerRefs.fromSelect.setDisabled(draft.mode === "append" || !draft.header.transaction_type);
    }
    if (headerRefs.toSelect) {
      headerRefs.toSelect.setOptions(getAllowedAccountOptions("to", draft.header.to_account), {
        value: draft.header.to_account,
      });
      headerRefs.toSelect.setDisabled(draft.mode === "append" || !draft.header.transaction_type);
    }
  }

  function resetDraft({ keepTypeAndAccounts = false } = {}) {
    cancelPendingAutosave();
    const prevType = draft.header.transaction_type;
    const prevFrom = draft.header.from_account;
    const prevTo = draft.header.to_account;
    const prevDate = draft.header.transaction_date;

    draft.mode = "create";
    draft.editingTxNumber = "";
    draft.originalVoucherLines = [];
    draft.header = {
      transaction_date: keepTypeAndAccounts ? prevDate : getTodayIsoDate(),
      transaction_type: keepTypeAndAccounts ? prevType : "",
      transaction_number: "",
      status: "معتمد",
      from_account: keepTypeAndAccounts ? prevFrom : "",
      to_account: keepTypeAndAccounts ? prevTo : "",
      notes: "",
    };
    draft.lines = [createEmptyVoucherLine()];
    draft.dirty = false;
    rotateIdempotencyKey();
    showHeaderError("");
  }

  function loadVoucherForEdit(voucher) {
    if (!voucher?.can_edit_draft) {
      showToast("التعديل الكامل متاح للمسودات النقية فقط؛ يمكنك إلحاق بنود جديدة للفواتير القائمة.", "warning");
      return;
    }
    cancelPendingAutosave();
    draft.mode = "edit";
    draft.editingTxNumber = voucher.transaction_number;
    draft.originalVoucherLines = voucher.lines.map((r) => ({ ...r }));

    draft.header = {
      transaction_date: voucher.transaction_date || getTodayIsoDate(),
      transaction_type: voucher.transaction_type,
      transaction_number: voucher.transaction_number,
      status: "مسودة",
      from_account: voucher.from_account,
      to_account: voucher.to_account,
      notes: "",
    };

    const hasAnyLineNote = voucher.lines.some((r) => Boolean(normalizeText(r.notes)));
    if (hasAnyLineNote) showNotesCol = true;

    draft.lines = voucher.lines.map((r) =>
      createEmptyVoucherLine({
        id: r.id,
        item: r.item,
        unit: r.unit,
        quantity: r.quantity,
        price_list: r.price_list,
        unit_price: r.unit_price,
        conversion_factor: r.conversion_factor,
        total_quantity: r.total_quantity,
        total_price: r.total_price,
        notes: r.notes || "",
        updated: r.updated,
        created: r.created,
        original_item: r.item,
        original_unit: r.unit,
        original_price_list: r.price_list,
        original_unit_price: r.unit_price,
        original_conversion_factor: r.conversion_factor,
      })
    );
    draft.dirty = false;
    rotateIdempotencyKey();
    state.activeTab = "workbench";
    render();
    showToast(`تم فتح مسودة الفاتورة ${voucher.transaction_number} للتعديل.`, "info", 2600);
  }

  function loadVoucherForAppend(voucher) {
    if (!voucher?.can_append) {
      showToast("لا يمكن إلحاق بنود بفاتورة ملغاة بالكامل.", "warning");
      return;
    }
    cancelPendingAutosave();
    draft.mode = "append";
    draft.editingTxNumber = voucher.transaction_number;
    draft.originalVoucherLines = [];
    draft.header = {
      transaction_date: voucher.transaction_date || getTodayIsoDate(),
      transaction_type: voucher.transaction_type,
      transaction_number: voucher.transaction_number,
      status: "معتمد",
      from_account: voucher.from_account,
      to_account: voucher.to_account,
      notes: "",
    };
    draft.lines = [createEmptyVoucherLine()];
    draft.dirty = false;
    rotateIdempotencyKey();
    state.activeTab = "workbench";
    render();
    requestAnimationFrame(() => gridCtrl?.focusQuickItem?.());
  }

  function duplicateVoucherAsNewDraft(voucher) {
    if (!voucher || !Array.isArray(voucher.lines) || voucher.lines.length === 0) return;
    cancelPendingAutosave();
    draft.mode = "create";
    draft.editingTxNumber = "";
    draft.originalVoucherLines = [];
    draft.header = {
      transaction_date: getTodayIsoDate(),
      transaction_type: voucher.transaction_type,
      transaction_number: "",
      status: "مسودة",
      from_account: voucher.from_account,
      to_account: voucher.to_account,
      notes: "",
    };
    const copiedLines = voucher.lines.filter((r) => normalizeText(r.status) !== "ملغى");
    if (copiedLines.some((r) => Boolean(normalizeText(r.notes)))) showNotesCol = true;
    draft.lines = copiedLines
      .map((r) => {
        const l = createEmptyVoucherLine({
          item: r.item,
          unit: r.unit,
          quantity: r.quantity,
          price_list: r.price_list,
          unit_price: r.unit_price,
          notes: r.notes || "",
        });
        syncVoucherLineFields(l, "unit", {
          relations: state.itemUnitsRelations,
          transactionType: draft.header.transaction_type,
          operationTypes: state.operationTypes,
        });
        return l;
      });
    if (draft.lines.length === 0) draft.lines = [createEmptyVoucherLine()];
    draft.dirty = true;
    rotateIdempotencyKey();
    state.activeTab = "workbench";
    render();
    showToast(`تم نسخ بنود الفاتورة ${voucher.transaction_number} كمسودة جديدة بتاريخ اليوم.`, "info", 3200);
  }

  function consumePendingVoucherAction() {
    try {
      const raw = sessionStorage.getItem(PENDING_VOUCHER_ACTION_KEY);
      if (!raw) return;
      sessionStorage.removeItem(PENDING_VOUCHER_ACTION_KEY);
      const action = JSON.parse(raw);
      if (!action?.transactionNumber) return;
      const target = state.vouchers.find((v) => v.transaction_number === action.transactionNumber);
      if (!target) return;
      if (action.mode === "edit" && target.can_edit_draft) {
        loadVoucherForEdit(target);
      } else if (action.mode === "append" && target.can_append) {
        loadVoucherForAppend(target);
      } else if (action.mode === "view") {
        state.activeTab = "list";
        render();
        openVoucherDetailModal(target);
      } else if (target.can_edit_draft) {
        loadVoucherForEdit(target);
      } else {
        state.activeTab = "list";
        render();
        openVoucherDetailModal(target);
      }
    } catch (_) {
      // ignore storage errors
    }
  }

  function navigateToLedgerForVoucher(txNumber) {
    try {
      sessionStorage.setItem(PENDING_TX_FILTER_KEY, String(txNumber || ""));
    } catch (_) {
      // ignore
    }
    navigate?.("daily-transactions");
  }

  async function submitVoucher({ targetStatus = "معتمد", startNewAfter = false, printAfter = false } = {}) {
    if (state.submitting) return;
    gridCtrl?.commitActiveEditor?.();
    showHeaderError("");
    gridCtrl?.setLineErrors?.([]);

    const check = validateVoucherDraft({
      header: draft.header,
      lines: draft.lines,
      mode: draft.mode,
      editingTxNumber: draft.editingTxNumber,
      relations: state.itemUnitsRelations,
      accounts: state.accounts,
      accountSets: state.accountSets,
      operationTypes: state.operationTypes,
      items: state.items,
      itemSets: state.itemSets,
      targetStatus,
    });

    if (!check.ok) {
      if (check.headerError) {
        showHeaderError(check.headerError);
        if (check.headerField === "transaction_type") headerRefs.typeSelect?.focus?.();
        else if (check.headerField === "from_account") headerRefs.fromSelect?.focus?.();
        else if (check.headerField === "to_account") headerRefs.toSelect?.focus?.();
        else if (check.headerField === "transaction_date") headerRefs.dateInput?.focus?.();
      } else if (check.lineErrors.length > 0) {
        gridCtrl?.setLineErrors?.(check.lineErrors);
        const first = check.lineErrors[0];
        showHeaderError(`يوجد خطأ في ${formatNumber(check.lineErrors.length, 0)} بند — ${first.message}`, {
          label: `انتقل للسطر ${first.lineNumber}`,
          onClick: () => gridCtrl?.focusLineCell?.(first.lineIndex, first.field),
        });
        gridCtrl?.focusLineCell?.(first.lineIndex, first.field);
      }
      return;
    }

    const payloadLines = buildVoucherPayloadLines(check.validEntries, { ...draft.header, notes: "" }, targetStatus);
    state.submitting = true;
    setFooterSubmitting(true);

    try {
      let savedTxNo = "";
      let savedRecords = [];
      let serverWarnings = [];

      if (draft.mode === "edit") {
        const expectedUpdatedMap = buildExpectedUpdatedMap(draft.originalVoucherLines);
        const res = await vouchersService.updateDraftBatch({
          transactionNumber: draft.editingTxNumber,
          header: { ...draft.header, notes: "", status: targetStatus },
          lines: payloadLines,
          expectedUpdatedMap,
          targetStatus,
        });
        savedTxNo = res.transactionNumber;
        savedRecords = res.records || [];
        serverWarnings = Array.isArray(res.warnings) ? res.warnings : [];
      } else if (draft.mode === "append") {
        const res = await vouchersService.appendBatch({
          transactionNumber: draft.editingTxNumber,
          header: { ...draft.header, notes: "", status: targetStatus },
          lines: payloadLines,
          idempotencyKey: draft.idempotencyKey,
        });
        savedTxNo = res.transactionNumber;
        savedRecords = res.createdRecords || [];
        serverWarnings = Array.isArray(res.warnings) ? res.warnings : [];
      } else {
        const res = await vouchersService.createBatch({
          header: { ...draft.header, notes: "", status: targetStatus },
          lines: payloadLines,
          idempotencyKey: draft.idempotencyKey,
        });
        savedTxNo = res.transactionNumber;
        savedRecords = res.createdRecords || [];
        serverWarnings = Array.isArray(res.warnings) ? res.warnings : [];
      }

      if (draft.header.transaction_type && draft.header.from_account && draft.header.to_account) {
        saveMruAccountsForType(draft.header.transaction_type, {
          from_account: draft.header.from_account,
          to_account: draft.header.to_account,
        });
      }

      clearVoucherAutosave();
      autosaveCandidate = null;

      const actionWord =
        draft.mode === "edit"
          ? targetStatus === "معتمد" ? "تم تعديل واعتماد الفاتورة" : "تم تحديث مسودة الفاتورة"
          : draft.mode === "append"
            ? targetStatus === "معتمد" ? "تم إلحاق واعتماد البنود في" : "تم إلحاق البنود كمسودة في"
            : targetStatus === "معتمد" ? "تم اعتماد الفاتورة" : "تم حفظ مسودة الفاتورة";
      showToast(`${actionWord} ${savedTxNo} (${formatNumber(savedRecords.length, 0)} بنود).`, "success", 3800);

      if (serverWarnings.length > 0) {
        const firstMsg = serverWarnings[0]?.message || "أصبحت بعض الأرصدة سالبة.";
        showToast(
          serverWarnings.length === 1
            ? firstMsg
            : `${firstMsg} (+${formatNumber(serverWarnings.length - 1, 0)} تنبيهات أخرى)`,
          "warning",
          6500
        );
      }

      await loadData({ silent: true });

      const freshVoucher = state.vouchers.find((v) => v.transaction_number === savedTxNo) || null;
      resetDraft({ keepTypeAndAccounts: startNewAfter });
      render();

      if (startNewAfter) {
        requestAnimationFrame(() => gridCtrl?.focusQuickItem?.());
      } else if (printAfter && freshVoucher) {
        openVoucherPrintPreviewModal(freshVoucher, {
          accounts: state.accounts,
          items: state.items,
          units: state.units,
        });
      }
    } catch (err) {
      const errData = err?.data || {};
      const errMsg = err?.message || "تعذر حفظ الفاتورة.";
      if (typeof errData.lineIndex === "number") {
        // Map payload lineIndex back to UI draft line index (skipping empty rows)
        const mappedEntry = check.validEntries[errData.lineIndex];
        const uiLineIdx = mappedEntry ? mappedEntry.index : errData.lineIndex;
        const uiField = errData.field || "quantity";
        gridCtrl?.setLineErrors?.([
          { lineIndex: uiLineIdx, lineNumber: uiLineIdx + 1, field: uiField, message: errMsg },
        ]);
        showHeaderError(`السطر ${uiLineIdx + 1}: ${errMsg}`, {
          label: `انتقل للسطر ${uiLineIdx + 1}`,
          onClick: () => gridCtrl?.focusLineCell?.(uiLineIdx, uiField),
        });
        gridCtrl?.focusLineCell?.(uiLineIdx, uiField);
      } else {
        showHeaderError(errMsg);
      }
      showToast(errMsg, "error", 5200);
    } finally {
      state.submitting = false;
      setFooterSubmitting(false);
    }
  }

  function setFooterSubmitting(busy) {
    if (!footerRefs) return;
    for (const btn of [footerRefs.draftBtn, footerRefs.approveBtn, footerRefs.approveNewBtn, footerRefs.printBtn]) {
      if (btn) btn.disabled = Boolean(busy);
    }
  }

  async function handleApproveVoucher(voucher) {
    if (!voucher?.can_approve) return;
    const draftLines = (voucher.lines || []).filter((l) => normalizeText(l.status) === "مسودة");
    const stockCheck = computeVoucherLiveStock(draftLines, {
      fromAccountId: voucher.from_account,
      toAccountId: voucher.to_account,
      status: "معتمد",
      accounts: state.accounts,
      accountSets: state.accountSets,
      dailyTransactions: state.records,
      relations: state.itemUnitsRelations,
      editingTxNumber: voucher.transaction_number,
    });
    const negNote = stockCheck.shortageCount > 0
      ? `\nتنبيه: سيصبح الرصيد سالباً لعدد (${formatNumber(stockCheck.shortageCount, 0)}) بند بعد الاعتماد.`
      : "";
    const ok = await confirmDialog({
      title: `اعتماد الفاتورة ${voucher.transaction_number}`,
      message: `سيتم اعتماد ${formatNumber(voucher.draft_count, 0)} بند مسودة دفعة واحدة وتحديث الأرصدة المخزنية ذرّياً.${negNote} هل تريد المتابعة؟`,
      confirmText: "اعتماد الفاتورة",
    });
    if (!ok) return;
    try {
      const expectedUpdatedMap = buildExpectedUpdatedMap(voucher.lines, { onlyStatus: "مسودة" });
      const res = await vouchersService.approveBatch({
        transactionNumber: voucher.transaction_number,
        expectedUpdatedMap,
      });
      showToast(`تم اعتماد الفاتورة ${voucher.transaction_number} بنجاح.`, "success");
      const serverWarnings = Array.isArray(res?.warnings) ? res.warnings : [];
      if (serverWarnings.length > 0) {
        const firstMsg = serverWarnings[0]?.message || "أصبحت بعض الأرصدة سالبة.";
        showToast(
          serverWarnings.length === 1
            ? firstMsg
            : `${firstMsg} (+${formatNumber(serverWarnings.length - 1, 0)} تنبيهات أخرى)`,
          "warning",
          6500
        );
      }
      await loadData();
    } catch (err) {
      showToast(err?.message || "تعذر اعتماد الفاتورة.", "error", 5000);
    }
  }

  function openCancelVoucherModal(voucher) {
    if (!voucher?.can_cancel_draft) return;
    const reasonInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      required: true,
      placeholder: "اكتب سبب إلغاء مسودة الفاتورة (إلزامي للتدقيق)...",
    });
    const errEl = el("div", { className: "form-error", hidden: true });

    const close = openModal({
      title: `إلغاء موثّق للمسودة: ${voucher.transaction_number}`,
      variant: "form",
      accentTone: "danger",
      body: [
        el("p", {
          className: "muted-cell",
          text: `سيتم إلغاء ${formatNumber(voucher.draft_count, 0)} بند مسودة وتوثيق السبب في سجل المراجعة (Audit Trail).`,
        }),
        errEl,
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "سبب الإلغاء الموثّق" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          reasonInput,
        ]),
      ],
      footer: [
        el("button", { type: "button", className: "btn btn-secondary", text: "تراجع", onClick: () => close() }),
        el("button", {
          type: "button",
          className: "btn btn-danger",
          text: "تأكيد الإلغاء الموثّق",
          onClick: async () => {
            const reason = normalizeText(reasonInput.value);
            if (!reason) {
              errEl.textContent = "يرجى كتابة سبب الإلغاء.";
              errEl.hidden = false;
              reasonInput.focus();
              return;
            }
            try {
              const expectedUpdatedMap = buildExpectedUpdatedMap(voucher.lines, { onlyStatus: "مسودة" });
              await vouchersService.cancelDraftBatch({
                transactionNumber: voucher.transaction_number,
                cancelReason: reason,
                expectedUpdatedMap,
              });
              close();
              showToast(`تم إلغاء مسودة الفاتورة ${voucher.transaction_number}.`, "success");
              await loadData();
            } catch (err) {
              errEl.textContent = err?.message || "تعذر إلغاء المسودة.";
              errEl.hidden = false;
            }
          },
        }),
      ],
    });
    requestAnimationFrame(() => reasonInput.focus());
  }

  function openVoucherDetailModal(voucher) {
    if (!voucher) return;
    const itemById = new Map(state.items.map((i) => [i.id, i]));
    const unitById = new Map(state.units.map((u) => [u.id, u]));

    const linesTable = el("div", { className: "voucher-detail-lines-wrap" }, [
      el("table", { className: "voucher-detail-lines-table" }, [
        el("thead", {}, [
          el("tr", {}, [
            el("th", { text: "#" }),
            el("th", { text: "الصنف" }),
            el("th", { text: "الكمية" }),
            el("th", { text: "سعر الوحدة" }),
            el("th", { text: "الإجمالي" }),
            el("th", { text: "الحالة" }),
            el("th", { text: "ملاحظة" }),
          ]),
        ]),
        el("tbody", {}, voucher.lines.map((line, idx) => {
          const itemObj = itemById.get(line.item) || line.expand?.item;
          const unitObj = unitById.get(line.unit) || line.expand?.unit;
          const isCancelled = normalizeText(line.status) === "ملغى";
          return el("tr", { className: isCancelled ? "is-cancelled" : "" }, [
            el("td", { className: "ltr-num", text: String(idx + 1) }),
            el("td", {}, [el("strong", { text: itemObj?.name || "—" })]),
            el("td", {}, [
              el("span", { className: "qty-with-unit" }, [
                el("span", { className: "ltr-num", text: formatNumber(line.quantity ?? 0, 4) }),
                el("span", { className: "qty-unit-name", text: unitObj?.name || "" }),
              ]),
            ]),
            el("td", { className: "ltr-num", text: formatCurrency(line.unit_price ?? 0) }),
            el("td", { className: "ltr-num" }, [el("strong", { text: formatCurrency(line.total_price ?? 0) })]),
            el("td", {}, [renderStatusBadge(line.status)]),
            el("td", { className: "muted-cell", text: line.notes || "—" }),
          ]);
        })),
      ]),
    ]);

    const close = openModal({
      title: `فاتورة ${voucher.transaction_number}`,
      wide: true,
      variant: "details",
      eyebrow: `التاريخ: ${formatDateDmy(voucher.transaction_date)} • ${formatNumber(voucher.line_count, 0)} بنود`,
      badges: [renderTypeBadge(voucher.transaction_type), renderStatusBadge(voucher.status)],
      accentTone: voucher.status === "ملغى" ? "danger" : voucher.status === "مسودة" ? "warning" : "success",
      body: [
        el("div", { className: "form-flow-box" }, [
          el("div", {}, [
            el("div", { className: "muted-cell", text: "من حساب (المصدر)" }),
            el("strong", { text: voucher.from_account_name }),
          ]),
          createIcon("chevronLeft", { size: 18 }),
          el("div", {}, [
            el("div", { className: "muted-cell", text: "إلى حساب (الوجهة)" }),
            el("strong", { text: voucher.to_account_name }),
          ]),
        ]),
        voucher.notes
          ? el("div", { className: "bulk-info-banner" }, [el("span", { text: `ملاحظات: ${voucher.notes}` })])
          : null,
        voucher.cancel_reason
          ? el("div", { className: "form-error" }, [el("span", { text: `سبب الإلغاء الموثّق: ${voucher.cancel_reason}` })])
          : null,
        linesTable,
      ].filter(Boolean),
      summary: [
        el("div", { className: "voucher-stat-chip voucher-stat-chip--total" }, [
          el("span", { className: "voucher-stat-chip__label", text: "الإجمالي الكلي للمستند" }),
          el("strong", { className: "voucher-stat-chip__val ltr-num", text: formatCurrency(voucher.total_amount) }),
        ]),
      ],
      footerStart: [
        el("button", {
          type: "button",
          className: "btn btn-ghost btn-sm",
          onClick: () => {
            close();
            navigateToLedgerForVoucher(voucher.transaction_number);
          },
        }, [createIcon("swap", { size: 14 }), el("span", { text: "عرض في الحركات اليومية" })]),
      ],
      footerEnd: [
        el("button", {
          type: "button",
          className: "btn btn-secondary btn-sm",
          onClick: () => {
            openVoucherPrintPreviewModal(voucher, {
              accounts: state.accounts,
              items: state.items,
              units: state.units,
            });
          },
        }, [createIcon("printer", { size: 15 }), el("span", { text: "طباعة A4" })]),
        voucher.can_edit_draft
          ? el("button", {
              type: "button",
              className: "btn btn-primary btn-sm",
              onClick: () => {
                close();
                loadVoucherForEdit(voucher);
              },
            }, [createIcon("edit", { size: 15 }), el("span", { text: "تعديل المسودة" })])
          : null,
        voucher.can_approve
          ? el("button", {
              type: "button",
              className: "btn btn-primary btn-sm",
              onClick: () => {
                close();
                handleApproveVoucher(voucher);
              },
            }, [createIcon("checkCircle", { size: 15 }), el("span", { text: "اعتماد الفاتورة" })])
          : null,
      ].filter(Boolean),
    });
  }

  function cleanupWorkbench() {
    while (headerCleanups.length > 0) {
      try {
        headerCleanups.pop()?.();
      } catch (_) {}
    }
    gridCtrl?.destroy?.();
    gridCtrl = null;
    footerRefs = null;
    headerErrorEl = null;
    headerRefs = {};
  }

  function renderWorkbench(host) {
    cleanupWorkbench();
    clearChildren(host);

    const wrap = el("div", { className: "voucher-workbench" });

    // Autosave recovery banner
    if (autosaveCandidate && draft.mode === "create" && !draft.dirty) {
      wrap.appendChild(
        el("div", { className: "voucher-banner voucher-banner--autosave", role: "alert" }, [
          el("div", { className: "voucher-banner__main" }, [
            createIcon("clock", { size: 16 }),
            el("span", {
              text: `توجد فاتورة غير محفوظة (${formatNumber(autosaveCandidate.nonEmptyCount, 0)} بنود) — هل تريد استعادتها؟`,
            }),
          ]),
          el("div", { className: "voucher-banner__actions" }, [
            el("button", {
              type: "button",
              className: "btn btn-primary btn-sm",
              text: "استعادة المسودة",
              onClick: () => {
                const snap = autosaveCandidate;
                autosaveCandidate = null;
                draft.mode = snap.mode === "append" ? "append" : "create";
                draft.editingTxNumber = snap.editingTxNumber || "";
                draft.header = { ...draft.header, ...(snap.header || {}) };
                draft.lines = (snap.lines || []).map((l) => createEmptyVoucherLine(l));
                if (draft.lines.length === 0) draft.lines = [createEmptyVoucherLine()];
                draft.dirty = true;
                rotateIdempotencyKey();
                render();
              },
            }),
            el("button", {
              type: "button",
              className: "btn btn-secondary btn-sm",
              text: "تجاهل",
              onClick: () => {
                autosaveCandidate = null;
                clearVoucherAutosave();
                render();
              },
            }),
          ]),
        ])
      );
    }

    // Active Edit / Append banner
    if (draft.mode === "edit" || draft.mode === "append") {
      wrap.appendChild(
        el("div", { className: `voucher-banner ${draft.mode === "edit" ? "voucher-banner--edit" : "voucher-banner--append"}` }, [
          el("div", { className: "voucher-banner__main" }, [
            createIcon(draft.mode === "edit" ? "edit" : "plus", { size: 16 }),
            el("span", {
              text: draft.mode === "edit"
                ? `وضع تعديل مسودة الفاتورة ${draft.editingTxNumber} — أي تعديل في الترويسة أو البنود يُحفظ ذرّياً دفعة واحدة.`
                : `وضع إلحاق بنود جديدة بالفاتورة القائمة ${draft.editingTxNumber} (الترويسة ثابتة لمطابقة المستند).`,
            }),
          ]),
          el("div", { className: "voucher-banner__actions" }, [
            el("button", {
              type: "button",
              className: "btn btn-secondary btn-sm",
              text: "إلغاء وبدء فاتورة جديدة",
              onClick: () => {
                resetDraft();
                render();
              },
            }),
          ]),
        ])
      );
    }

    // Quick operation presets bar
    const presets = (state.operationTypes || [])
      .filter((op) => op.is_active !== false && Boolean(op.is_quick_preset))
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ar"));
    if (presets.length > 0 && draft.mode !== "append") {
      wrap.appendChild(
        el("section", { className: "tx-presets-bar", "aria-label": "اختصارات نوع المستند" }, [
          el("span", { className: "tx-presets-bar__label" }, [
            createIcon("spark", { size: 15 }),
            el("span", { text: "نوع المستند السريع:" }),
          ]),
          el("div", { className: "tx-presets-bar__buttons" }, presets.map((op) => {
            const isSelected = normalizeText(draft.header.transaction_type) === normalizeText(op.name);
            return el("button", {
              type: "button",
              className: `tx-preset-btn tx-preset-btn--${op.tone || "adjustment"}${isSelected ? " is-active" : ""}`,
              onClick: () => applyOperationTypeDefaults(op.name),
            }, [
              el("span", { className: "tx-preset-dot", "aria-hidden": "true" }),
              el("span", { text: op.preset_label || op.name }),
            ]);
          })),
        ])
      );
    }

    // Header controls
    const dateInput = createDateInput({
      value: draft.header.transaction_date,
      required: true,
      disabled: draft.mode === "append",
      ariaLabel: "تاريخ الفاتورة",
      onChange: (iso) => {
        draft.header.transaction_date = iso || "";
        scheduleAutosave();
      },
      onInput: (val) => {
        const iso = parseDateToIso(val);
        if (iso) draft.header.transaction_date = iso;
      },
    });
    headerRefs.dateInput = dateInput;

    const typeSelect = createSearchableSelect({
      options: getTransactionTypeOptions(state.operationTypes, draft.header.transaction_type),
      value: draft.header.transaction_type,
      placeholder: "اختر نوع العملية...",
      searchPlaceholder: "ابحث عن نوع العملية...",
      required: true,
      disabled: draft.mode === "append",
      ariaLabel: "نوع العملية",
      inlineCreate: createInlineCreateConfig({
        entity: "operationType",
        label: "إضافة نوع عملية",
        shortcut: "Alt+C",
        getContext: () => ({
          operationTypes: state.operationTypes,
          accountSets: state.accountSets,
          accounts: state.accounts,
          onMasterDataChanged: handleMasterDataChanged,
        }),
        onCreated: ({ record }) => {
          if (!record?.id) return;
          upsertById(state.operationTypes, record);
          applyOperationTypeDefaults(record.name);
        },
      }),
      onChange: (nextType) => applyOperationTypeDefaults(nextType),
    });
    headerCleanups.push(() => typeSelect.destroy());
    headerRefs.typeSelect = typeSelect;

    const liveVoucherOptions = state.vouchers
      .filter((v) => v.can_append)
      .slice(0, 60)
      .map((v) => ({
        value: v.transaction_number,
        label: v.transaction_number,
        subLabel: `${formatDateDmy(v.transaction_date)} • ${v.transaction_type} • ${formatNumber(v.line_count, 0)} بنود`,
      }));

    const txNoSelect = createSearchableSelect({
      options: [{ value: "", label: "تلقائي (OP-YYYYMMDD-NNN)" }, ...liveVoucherOptions],
      value: draft.mode === "append" ? draft.editingTxNumber : "",
      placeholder: "تلقائي (OP-YYYYMMDD-NNN)",
      searchPlaceholder: "ابحث برقم فاتورة قائمة للإلحاق...",
      disabled: draft.mode === "edit",
      ariaLabel: "رقم الفاتورة",
      onChange: (txNo) => {
        if (!txNo) {
          if (draft.mode === "append") {
            resetDraft();
            render();
          }
          return;
        }
        const found = state.vouchers.find((v) => v.transaction_number === txNo);
        if (found) loadVoucherForAppend(found);
      },
    });
    headerCleanups.push(() => txNoSelect.destroy());

    const statusSelect = el("select", {
      className: "select",
      "aria-label": "الحالة الافتراضية",
      disabled: draft.mode === "edit",
      onChange: () => {
        draft.header.status = statusSelect.value || "معتمد";
        gridCtrl?.refreshStock?.();
        refreshFooterSummary();
        scheduleAutosave();
      },
    }, [
      el("option", { value: "معتمد", text: "معتمد (يؤثر على الرصيد)", selected: draft.header.status !== "مسودة" }),
      el("option", { value: "مسودة", text: "مسودة (للمراجعة)", selected: draft.header.status === "مسودة" }),
    ]);

    const fromSelect = createSearchableSelect({
      options: getAllowedAccountOptions("from", draft.header.from_account),
      value: draft.header.from_account,
      placeholder: draft.header.transaction_type ? "اختر حساب المصدر..." : "اختر نوع العملية أولاً",
      searchPlaceholder: "ابحث في حسابات المصدر...",
      required: true,
      disabled: draft.mode === "append" || !draft.header.transaction_type,
      ariaLabel: "من حساب (المصدر)",
      inlineCreate: createInlineCreateConfig({
        entity: "account",
        label: "إضافة حساب مصدر",
        shortcut: "Alt+C",
        getContext: () => ({
          accounts: state.accounts,
          accountSets: state.accountSets,
          sideLabel: "المصدر",
          allowedSetIds: getAllowedAccountSetIdsForTransaction(
            draft.header.transaction_type,
            "from",
            { operationTypes: state.operationTypes }
          ) || [],
          onMasterDataChanged: handleMasterDataChanged,
        }),
        onCreated: ({ record }) => {
          if (!record?.id) return;
          upsertById(state.accounts, record);
          draft.header.from_account = record.id;
          rebuildHeaderSelectOptions();
          gridCtrl?.refreshStock?.();
          refreshFooterSummary();
          scheduleAutosave();
        },
      }),
      onChange: (nextId) => {
        draft.header.from_account = nextId;
        gridCtrl?.refreshStock?.();
        refreshFooterSummary();
        scheduleAutosave();
      },
    });
    headerCleanups.push(() => fromSelect.destroy());
    headerRefs.fromSelect = fromSelect;

    const toSelect = createSearchableSelect({
      options: getAllowedAccountOptions("to", draft.header.to_account),
      value: draft.header.to_account,
      placeholder: draft.header.transaction_type ? "اختر حساب الوجهة..." : "اختر نوع العملية أولاً",
      searchPlaceholder: "ابحث في حسابات الوجهة...",
      required: true,
      disabled: draft.mode === "append" || !draft.header.transaction_type,
      ariaLabel: "إلى حساب (الوجهة)",
      inlineCreate: createInlineCreateConfig({
        entity: "account",
        label: "إضافة حساب وجهة",
        shortcut: "Alt+C",
        getContext: () => ({
          accounts: state.accounts,
          accountSets: state.accountSets,
          sideLabel: "الوجهة",
          allowedSetIds: getAllowedAccountSetIdsForTransaction(
            draft.header.transaction_type,
            "to",
            { operationTypes: state.operationTypes }
          ) || [],
          onMasterDataChanged: handleMasterDataChanged,
        }),
        onCreated: ({ record }) => {
          if (!record?.id) return;
          upsertById(state.accounts, record);
          draft.header.to_account = record.id;
          rebuildHeaderSelectOptions();
          gridCtrl?.refreshStock?.();
          refreshFooterSummary();
          scheduleAutosave();
        },
      }),
      onChange: (nextId) => {
        draft.header.to_account = nextId;
        gridCtrl?.refreshStock?.();
        refreshFooterSummary();
        scheduleAutosave();
      },
    });
    headerCleanups.push(() => toSelect.destroy());
    headerRefs.toSelect = toSelect;

    const swapBtn = el("button", {
      type: "button",
      className: "voucher-swap-btn",
      title: "عكس الحسابين (من ↔ إلى)",
      "aria-label": "عكس حساب المصدر والوجهة",
      disabled: draft.mode === "append",
      onClick: () => {
        const tmp = draft.header.from_account;
        draft.header.from_account = draft.header.to_account;
        draft.header.to_account = tmp;
        rebuildHeaderSelectOptions();
        gridCtrl?.refreshStock?.();
        refreshFooterSummary();
        scheduleAutosave();
      },
    }, [createIcon("swap", { size: 16 })]);

    const toggleNotesBtn = el("button", {
      type: "button",
      className: `btn btn-secondary btn-sm voucher-notes-toggle-btn${showNotesCol ? " is-active" : ""}`,
      "aria-pressed": String(showNotesCol),
      title: "إظهار أو إخفاء عمود الملاحظات للسطور",
      onClick: () => {
        showNotesCol = !showNotesCol;
        toggleNotesBtn.classList.toggle("is-active", showNotesCol);
        toggleNotesBtn.setAttribute("aria-pressed", String(showNotesCol));
        gridCtrl?.setNotesVisible?.(showNotesCol);
      },
    }, [createIcon("fileText", { size: 14 }), el("span", { text: "إضافة ملاحظات" })]);

    const headerCard = el("section", { className: "voucher-header-card" }, [
      el("div", { className: "voucher-header-row" }, [
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "التاريخ" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          dateInput.element,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "نوع العملية" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          typeSelect.element,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "رقم الفاتورة / إلحاق بقائمة" }),
          txNoSelect.element,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "الحالة الافتراضية" }),
          statusSelect,
        ]),
      ]),
      el("div", { className: "voucher-route-box" }, [
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "من حساب (المصدر)" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          fromSelect.element,
        ]),
        swapBtn,
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "إلى حساب (الوجهة)" }),
            el("span", { className: "form-required", text: " *" }),
          ]),
          toSelect.element,
        ]),
      ]),
    ]);

    headerErrorEl = el("div", { className: "voucher-inline-error", role: "alert", hidden: true });

    gridCtrl = createVoucherGrid({
      getLines: () => draft.lines,
      setLines: (next) => { draft.lines = next; },
      getHeader: () => draft.header,
      getMasterData: () => ({
        items: state.items,
        itemSets: state.itemSets,
        itemFamilies: state.itemFamilies,
        units: state.units,
        uomGroups: state.uomGroups,
        itemUnitsRelations: state.itemUnitsRelations,
        accounts: state.accounts,
        accountSets: state.accountSets,
        operationTypes: state.operationTypes,
        dailyTransactions: state.records,
      }),
      getEditingTxNumber: () => draft.editingTxNumber,
      showNotesColumn: showNotesCol,
      onMutated: () => {
        refreshFooterSummary();
        scheduleAutosave();
      },
      onMasterDataChanged: handleMasterDataChanged,
      onShowToast: showToast,
    });

    const addBar = el("div", { className: "voucher-grid-add-bar" }, [
      el("div", { className: "voucher-grid-add-bar__actions" }, [
        el("button", {
          type: "button",
          className: "btn btn-secondary btn-sm",
          onClick: () => gridCtrl?.appendRow({ focusItem: true }),
        }, [
          createIcon("plus", { size: 14 }),
          el("span", { text: "إضافة بند" }),
          el("kbd", { className: "modal-kbd", dir: "ltr", text: "Alt+Insert" }),
        ]),
        toggleNotesBtn,
      ]),
      el("div", { className: "voucher-grid-add-bar__hints shortcut-hint" }, [
        el("span", {}, [el("kbd", { className: "modal-kbd", dir: "ltr", text: "F2" }), document.createTextNode(" صنف جديد")]),
        el("span", {}, [el("kbd", { className: "modal-kbd", dir: "ltr", text: "Enter" }), document.createTextNode(" تنقل سريع")]),
        el("span", {}, [el("kbd", { className: "modal-kbd", dir: "ltr", text: "Alt+C" }), document.createTextNode(" إنشاء فوري")]),
        el("span", {}, [el("kbd", { className: "modal-kbd", dir: "ltr", text: "Alt+E" }), document.createTextNode(" وحدات الصنف")]),
        el("span", {}, [el("kbd", { className: "modal-kbd", dir: "ltr", text: "Ctrl+D" }), document.createTextNode(" تكرار السطر")]),
      ]),
    ]);
    gridCtrl.element.appendChild(addBar);

    // Sticky Footer
    const lineCountEl = el("strong", { className: "voucher-stat-chip__val ltr-num", text: "0" });
    const qtySummaryEl = el("strong", { className: "voucher-stat-chip__val", text: "0" });
    const totalAmountEl = el("strong", { className: "voucher-stat-chip__val ltr-num", text: "0.00" });
    const warnText = el("span");
    const warnBtn = el("button", {
      type: "button",
      className: "voucher-footer-warn-btn",
      title: "الانتقال إلى أول بند سيؤدي لرصيد سالب (مسموح مع تنبيه)",
      hidden: true,
      onClick: () => {
        const res = gridCtrl?.getStockResult?.();
        const shortIdx = res?.lineStock?.findIndex((s) => s?.isShort) ?? -1;
        if (shortIdx >= 0) gridCtrl?.focusLineCell?.(shortIdx, "quantity");
      },
    }, [createIcon("alert", { size: 14 }), warnText]);

    const draftBtn = el("button", {
      type: "button",
      className: "btn btn-secondary",
      onClick: () => submitVoucher({ targetStatus: "مسودة" }),
    }, [
      createIcon("save", { size: 15 }),
      el("span", { text: draft.mode === "append" ? "إلحاق كمسودة" : "حفظ كمسودة" }),
      el("kbd", { className: "modal-kbd", dir: "ltr", text: "Ctrl+S" }),
    ]);

    const approveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      onClick: () => submitVoucher({ targetStatus: "معتمد" }),
    }, [
      createIcon("checkCircle", { size: 16 }),
      el("span", { text: draft.mode === "append" ? "إلحاق واعتماد" : "اعتماد الفاتورة" }),
      el("kbd", { className: "modal-kbd", dir: "ltr", text: "Ctrl+↵" }),
    ]);

    const approveNewBtn = el("button", {
      type: "button",
      className: "btn btn-secondary",
      onClick: () => submitVoucher({ targetStatus: "معتمد", startNewAfter: true }),
    }, [
      createIcon("plus", { size: 15 }),
      el("span", { text: "اعتماد وجديدة" }),
      el("kbd", { className: "modal-kbd", dir: "ltr", text: "Ctrl+⇧+↵" }),
    ]);

    const printBtn = el("button", {
      type: "button",
      className: "btn btn-secondary",
      title: "اعتماد الفاتورة وفتح معاينة طباعة A4",
      onClick: () => submitVoucher({ targetStatus: "معتمد", printAfter: true }),
    }, [
      createIcon("printer", { size: 15 }),
      el("span", { text: "اعتماد وطباعة" }),
    ]);

    footerRefs = { lineCountEl, qtySummaryEl, totalAmountEl, warnBtn, warnText, draftBtn, approveBtn, approveNewBtn, printBtn };

    const footerBar = el("div", { className: "voucher-sticky-footer" }, [
      el("div", { className: "voucher-footer-stats" }, [
        el("div", { className: "voucher-stat-chip" }, [
          el("span", { className: "voucher-stat-chip__label", text: "عدد البنود" }),
          lineCountEl,
        ]),
        el("div", { className: "voucher-stat-chip" }, [
          el("span", { className: "voucher-stat-chip__label", text: "الكميات الأساسية" }),
          qtySummaryEl,
        ]),
        el("div", { className: "voucher-stat-chip voucher-stat-chip--total" }, [
          el("span", { className: "voucher-stat-chip__label", text: "الإجمالي الكلي" }),
          totalAmountEl,
        ]),
        warnBtn,
      ]),
      el("div", { className: "voucher-footer-actions" }, [
        draftBtn,
        printBtn,
        draft.mode === "create" ? approveNewBtn : null,
        approveBtn,
      ].filter(Boolean)),
    ]);

    wrap.append(headerCard, headerErrorEl, gridCtrl.element, footerBar);
    host.appendChild(wrap);
    refreshFooterSummary();
  }

  /* ========================= Tab 2: Vouchers List ========================= */

  const listTable = createDataTable({
    id: "vouchers-list",
    title: "سجل الفواتير المجمّعة",
    icon: "receipt",
    itemLabel: "فاتورة",
    searchPlaceholder: "ابحث برقم الفاتورة أو الصنف أو الحساب أو الملاحظات...",
    defaultSort: { key: "transaction_date", direction: "desc" },
    columns: [
      {
        key: "transaction_number",
        label: "رقم الفاتورة",
        sortable: true,
        filterable: true,
        type: "text",
        render: (v) =>
          el("span", { className: "invoice-no-with-count" }, [
            el("strong", { className: "ltr-num", text: v.transaction_number }),
            el("span", { className: "tx-invoice-badge", text: `${formatNumber(v.line_count, 0)} بنود` }),
          ]),
      },
      {
        key: "transaction_date",
        label: "التاريخ",
        sortable: true,
        filterable: true,
        type: "date",
        render: (v) => el("span", { className: "ltr-num", text: formatDateDmy(v.transaction_date) || "—" }),
      },
      {
        key: "transaction_type",
        label: "نوع العملية",
        sortable: true,
        filterable: true,
        quickFilter: true,
        type: "enum",
        get filterOptions() {
          return getTransactionTypeOptions(state.operationTypes).map((o) => ({ value: o.value, label: o.label }));
        },
        render: (v) => renderTypeBadge(v.transaction_type),
      },
      {
        key: "from_account_name",
        label: "من حساب",
        sortable: true,
        filterable: true,
        type: "text",
      },
      {
        key: "to_account_name",
        label: "إلى حساب",
        sortable: true,
        filterable: true,
        type: "text",
      },
      {
        key: "line_count",
        label: "البنود",
        sortable: true,
        type: "number",
        render: (v) => el("span", { className: "ltr-num", text: formatNumber(v.line_count, 0) }),
      },
      {
        key: "total_amount",
        label: "الإجمالي الكلي",
        sortable: true,
        type: "number",
        printTotal: true,
        printDecimals: 2,
        render: (v) => renderCurrency(v.total_amount ?? 0, { strong: true }),
      },
      {
        key: "status",
        label: "الحالة",
        sortable: true,
        filterable: true,
        quickFilter: true,
        type: "enum",
        filterOptions: [
          { value: "معتمد", label: "معتمد" },
          { value: "مسودة", label: "مسودة" },
          { value: "مختلط", label: "مختلط" },
          { value: "ملغى", label: "ملغى" },
        ],
        render: (v) => renderStatusBadge(v.status),
      },
      {
        key: "notes",
        label: "ملاحظات",
        type: "text",
        searchValue: (v) => v.search_text,
        render: (v) => el("span", { className: "muted-cell", text: v.notes || "—" }),
      },
    ],
    onRowClick: (v) => openVoucherDetailModal(v),
    onAddClick: () => {
      resetDraft();
      state.activeTab = "workbench";
      render();
      requestAnimationFrame(() => gridCtrl?.focusQuickItem?.());
    },
    onRefresh: () => loadData(),
    getRowActions: (v) => {
      const actions = [
        {
          id: "view",
          label: "عرض السند الكامل",
          icon: "eye",
          onSelect: () => openVoucherDetailModal(v),
        },
        {
          id: "print",
          label: "طباعة الفاتورة A4",
          icon: "printer",
          onSelect: () => openVoucherPrintPreviewModal(v, {
            accounts: state.accounts,
            items: state.items,
            units: state.units,
          }),
        },
      ];
      if (v.can_edit_draft) {
        actions.push({
          id: "edit",
          label: "تعديل الفاتورة",
          icon: "edit",
          onSelect: () => loadVoucherForEdit(v),
        });
      }
      if (v.can_approve) {
        actions.push({
          id: "approve",
          label: "اعتماد الفاتورة كاملة",
          icon: "checkCircle",
          onSelect: () => handleApproveVoucher(v),
        });
      }
      if (v.can_append) {
        actions.push({
          id: "append",
          label: "إلحاق بنود جديدة",
          icon: "plus",
          onSelect: () => loadVoucherForAppend(v),
        });
      }
      actions.push(
        {
          id: "duplicate",
          label: "نسخ كمسودة جديدة",
          icon: "copy",
          onSelect: () => duplicateVoucherAsNewDraft(v),
        },
        {
          id: "ledger",
          label: "عرض بنودها في الحركات اليومية",
          icon: "swap",
          onSelect: () => navigateToLedgerForVoucher(v.transaction_number),
        }
      );
      if (v.can_cancel_draft) {
        actions.push({
          id: "cancelDraft",
          label: "إلغاء موثّق للمسودة",
          icon: "close",
          danger: true,
          onSelect: () => openCancelVoucherModal(v),
        });
      }
      return actions;
    },
    print: {
      title: "سجل الفواتير والمستندات المجمّعة",
      subtitle: "ملخص الفواتير المجمّعة حسب رقم العملية من دفتر الحركات اليومية",
    },
  });

  function renderKpis() {
    const today = getTodayIsoDate();
    let approved = 0;
    let draftCount = 0;
    let todayCount = 0;
    let todayVal = 0;
    for (const v of state.vouchers) {
      if (v.status === "معتمد") approved += 1;
      if (v.status === "مسودة" || v.status === "مختلط") draftCount += 1;
      if (v.transaction_date === today && v.status !== "ملغى") {
        todayCount += 1;
        todayVal += Number(v.total_amount) || 0;
      }
    }
    return renderKpiGrid([
      {
        label: "الفواتير المعتمدة",
        value: formatNumber(approved, 0),
        hint: "مستندات مُرحّلة ومؤثرة على الأرصدة",
        icon: "checkCircle",
        tone: "green",
        onClick: () => {
          state.activeTab = "list";
          listTable.setColumnFilter("status", { operator: "in", values: ["معتمد"] });
          render();
        },
      },
      {
        label: "فواتير اليوم",
        value: formatNumber(todayCount, 0),
        hint: todayCount > 0 ? `بقيمة إجمالية ${formatCurrency(todayVal)}` : "لا توجد فواتير مسجلة اليوم بعد",
        icon: "calendar",
        tone: "teal",
        onClick: () => {
          state.activeTab = "list";
          listTable.setColumnFilter("transaction_date", { operator: "eq", value: today });
          render();
        },
      },
      {
        label: "مسودات بحاجة لاعتماد",
        value: formatNumber(draftCount, 0),
        hint: draftCount > 0 ? "اضغط لعرض المسودات أو المختلطة" : "لا توجد مسودات معلّقة حالياً",
        icon: "clock",
        tone: draftCount > 0 ? "amber" : "blue",
        onClick: () => {
          state.activeTab = "list";
          listTable.setColumnFilter("status", { operator: "in", values: ["مسودة", "مختلط"] });
          render();
        },
      },
      {
        label: "إجمالي الفواتير",
        value: formatNumber(state.vouchers.length, 0),
        hint: "مجمّعة حسب رقم العملية الموحّد",
        icon: "receipt",
        tone: "blue",
      },
    ]);
  }

  function renderTabsBar() {
    const draftCount = state.vouchers.filter((v) => v.can_approve).length;
    return el("div", { className: "tx-workspace-bar" }, [
      el("div", { className: "tx-segmented-tabs", role: "tablist", "aria-label": "مساحة الفواتير أو السجل" }, [
        el("button", {
          type: "button",
          role: "tab",
          "aria-selected": String(state.activeTab === "workbench"),
          className: `tx-tab-btn ${state.activeTab === "workbench" ? "is-active" : ""}`,
          onClick: () => {
            state.activeTab = "workbench";
            render();
          },
        }, [
          createIcon("receipt", { size: 15 }),
          el("span", { text: "إدخال / تحرير فاتورة" }),
        ]),
        el("button", {
          type: "button",
          role: "tab",
          "aria-selected": String(state.activeTab === "list"),
          className: `tx-tab-btn ${state.activeTab === "list" ? "is-active" : ""}`,
          onClick: () => {
            state.activeTab = "list";
            render();
          },
        }, [
          createIcon("clipboardList", { size: 15 }),
          el("span", { text: "سجل الفواتير المجمّعة" }),
          el("span", { className: "tx-tab-count ltr-num", text: formatNumber(state.vouchers.length, 0) }),
          draftCount > 0
            ? el("span", { className: "tx-tab-badge ltr-num", text: formatNumber(draftCount, 0) })
            : null,
        ]),
      ]),
      el("div", { className: "tx-workspace-meta" }, [
        el("span", {
          className: "tx-workspace-hint",
          text: "كل فاتورة تُرحَّل ذرّياً داخل دفتر الحركات اليومية تحت رقم عملية واحد",
        }),
      ]),
    ]);
  }

  // Page-scoped shortcuts (F2, Ctrl+S, Ctrl+Enter, Ctrl+Shift+Enter)
  const onPageKeyDown = (e) => {
    if (!container.isConnected || state.activeTab !== "workbench") return;
    if (document.body.classList.contains("has-overlay-open")) return;

    if (matchesShortcutEvent(e, "F2")) {
      e.preventDefault();
      gridCtrl?.focusQuickItem?.();
      return;
    }
    if (matchesShortcutEvent(e, "Ctrl+Shift+Enter")) {
      e.preventDefault();
      submitVoucher({ targetStatus: "معتمد", startNewAfter: draft.mode === "create" });
      return;
    }
    if (matchesShortcutEvent(e, "Ctrl+Enter")) {
      e.preventDefault();
      submitVoucher({ targetStatus: "معتمد" });
      return;
    }
    if (matchesShortcutEvent(e, "Ctrl+S")) {
      e.preventDefault();
      submitVoucher({ targetStatus: "مسودة" });
    }
  };

  const kpiSlot = el("div");
  const tabsSlot = el("div");
  const contentSlot = el("div");
  const pageRoot = el("div", { className: "voucher-page" }, [kpiSlot, tabsSlot, contentSlot]);

  function render() {
    if (!pageRoot.isConnected) container.replaceChildren(pageRoot);
    kpiSlot.replaceChildren(renderKpis());
    tabsSlot.replaceChildren(renderTabsBar());

    if (state.activeTab === "list") {
      cleanupWorkbench();
      if (contentSlot.firstChild !== listTable.element) {
        contentSlot.replaceChildren(listTable.element);
      }
      listTable.setData(state.vouchers, { loading: state.loading, error: state.error });
    } else {
      renderWorkbench(contentSlot);
    }
  }

  async function loadData({ silent = false } = {}) {
    state.loading = true;
    state.error = null;
    if (!silent && state.activeTab === "list") {
      listTable.setLoading(true);
    }
    try {
      const [
        records,
        accounts,
        accountSets,
        items,
        units,
        relations,
        reorderLevels,
        operationTypes,
        itemSets,
        itemFamilies,
        uomGroups,
      ] = await Promise.all([
        dailyTransactionsService.list(),
        accountsService.list(),
        accountsSetsService.list(),
        itemsService.list(),
        unitsService.list(),
        itemUnitsRelationsService.list(),
        reorderLevelsService.list(),
        operationTypesService.list(),
        itemsSetsService.list(),
        itemFamiliesService.list(),
        uomGroupsService.list(),
      ]);
      state.records = records;
      state.accounts = accounts;
      state.accountSets = accountSets;
      state.items = items;
      state.units = units;
      state.itemUnitsRelations = relations;
      state.reorderLevels = reorderLevels;
      state.operationTypes = operationTypes;
      state.itemSets = itemSets;
      state.itemFamilies = itemFamilies;
      state.uomGroups = uomGroups;
      rebuildVouchersList();
    } catch (err) {
      state.error = err?.message || "تعذر تحميل بيانات الفواتير.";
      showToast(state.error, "error");
    } finally {
      state.loading = false;
      render();
    }
  }

  return {
    mount() {
      container.replaceChildren(pageRoot);
      document.addEventListener("keydown", onPageKeyDown);
      autosaveCandidate = readVoucherAutosave();
      loadData().then(() => {
        consumePendingVoucherAction();
      });
    },
    destroy() {
      document.removeEventListener("keydown", onPageKeyDown);
      unsubEntityCreated();
      cancelPendingAutosave();
      cleanupWorkbench();
      listTable.destroy();
    },
  };
}
