import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { accountsService } from "../services/accountsService.js";
import { accountsSetsService } from "../services/accountsSetsService.js";
import {
  DEFAULT_PRICE_LIST_CHOICES,
  filterAccountsByAllowedSetIds,
  OPERATION_TONE_LABELS,
  OPERATION_TONES,
  operationTypesService,
  validateOperationTypePayload,
} from "../services/operationTypesService.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { createDuplicateWarningBanner } from "../components/duplicateWarningBanner.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { createInlineCreateConfig } from "../services/inlineCreateRegistry.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة أنواع العمليات وقواعد التوجيه والحسابات الافتراضية (Operation Types Screen).
 */
export function createOperationTypesPage(container) {
  const state = {
    operationTypes: [],
    accountSets: [],
    accounts: [],
    loading: true,
    error: null,
  };

  function getAccountSetOptions(selectedIds = []) {
    const selected = new Set(Array.isArray(selectedIds) ? selectedIds : []);
    return (state.accountSets || [])
      .filter((s) => s.is_active !== false || selected.has(s.id))
      .map((s) => ({
        value: s.id,
        label: s.is_active === false ? `${s.name} (معطلة)` : s.name,
      }));
  }

  function getAccountOptionsForSets(setIds, includeId = "") {
    return filterAccountsByAllowedSetIds(
      state.accounts,
      Array.isArray(setIds) ? setIds : [],
      includeId
    ).map((a) => ({ value: a.id, label: a.name }));
  }

  function isAccountAllowedInSets(accountId, setIds) {
    const id = normalizeText(accountId);
    const allowedIds = Array.isArray(setIds) ? setIds : [];
    if (!id || allowedIds.length === 0) return true;
    const account = state.accounts.find((a) => a.id === id);
    if (!account) return true;
    return allowedIds.includes(account.account_set);
  }

  function getAccountMap() {
    return new Map((state.accounts || []).map((a) => [a.id, a]));
  }

  function analyzeSetSelection(setIds = []) {
    const ids = Array.isArray(setIds) ? [...new Set(setIds.filter(Boolean))] : [];
    const allSets = state.accountSets || [];
    const setMap = new Map(allSets.map((s) => [s.id, s]));
    const activeSets = allSets.filter((s) => s.is_active !== false);
    const allActiveSelected =
      activeSets.length > 0 && activeSets.every((s) => ids.includes(s.id));
    const inactiveSelected = ids
      .map((id) => setMap.get(id))
      .filter((s) => s && s.is_active === false);
    return { ids, allActiveSelected, inactiveSelected, setMap };
  }

  function renderSetChips(setIds = []) {
    const { ids, allActiveSelected, inactiveSelected, setMap } = analyzeSetSelection(setIds);
    // Empty list no longer means "unrestricted": it is an unconfigured
    // legacy type whose postings are blocked until sets are assigned.
    if (ids.length === 0) {
      return el("span", {
        className: "op-set-chip op-set-chip--all",
        text: "غير مُهيأ: لا فئات محددة",
      });
    }
    if (allActiveSelected) {
      const allChip = el("span", {
        className: "op-set-chip op-set-chip--all",
        text: "كل الفئات النشطة",
      });
      if (inactiveSelected.length === 0) return allChip;
      return el("div", { className: "op-sets-chips" }, [
        allChip,
        ...inactiveSelected.map((s) => el("span", { className: "op-set-chip", text: s.name })),
      ]);
    }
    return el(
      "div",
      { className: "op-sets-chips" },
      ids.map((id) =>
        el("span", {
          className: "op-set-chip",
          text: setMap.get(id)?.name || id,
        })
      )
    );
  }

  function formatSetNames(setIds = [], record = null, side = "from") {
    const { ids, allActiveSelected, inactiveSelected, setMap } = analyzeSetSelection(setIds);
    if (ids.length === 0) return "غير مُهيأ: لا فئات محددة";
    const expKey = side === "from" ? "allowed_from_sets" : "allowed_to_sets";
    const expanded = Array.isArray(record?.expand?.[expKey]) ? record.expand[expKey] : [];
    const expMap = new Map(expanded.map((item) => [item.id, item]));
    const labelFor = (id) => setMap.get(id)?.name || expMap.get(id)?.name || id;

    if (allActiveSelected) {
      return ["كل الفئات النشطة", ...inactiveSelected.map((s) => s.name)].join("، ");
    }

    return ids.map(labelFor).join("، ");
  }

  function getAccountName(id, expandedObj = null) {
    if (!id) return "";
    return getAccountMap().get(id)?.name || expandedObj?.name || "";
  }

  async function loadData() {
    const savedY = window.scrollY;
    const isInitialLoad = state.operationTypes.length === 0 && state.loading;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      const [operationTypes, accountSets, accounts] = await Promise.all([
        operationTypesService.list(),
        accountsSetsService.list(),
        accountsService.list(),
      ]);
      state.operationTypes = operationTypes;
      state.accountSets = accountSets;
      state.accounts = accounts;
    } catch (err) {
      state.error = err.message || "تعذر تحميل بيانات أنواع العمليات.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const columns = [
    {
      key: "name",
      label: "نوع العملية",
      type: "text",
      required: true,
      aliases: ["نوع العملية", "العملية", "name"],
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (r) => {
        const tone = r.tone || "adjustment";
        return el("span", {
          className: `tx-type-pill tx-type-pill--${tone}`,
          text: r.name || "—",
        });
      },
    },
    {
      key: "allowed_from_sets_text",
      label: "فئات (من حساب)",
      type: "text",
      aliases: ["فئات (من حساب)", "المصدر"],
      sortable: false,
      filterable: false,
      searchable: true,
      getValue: (r) => formatSetNames(r.allowed_from_sets, r, "from"),
      renderCell: (r) => renderSetChips(r.allowed_from_sets),
    },
    {
      key: "allowed_to_sets_text",
      label: "فئات (إلى حساب)",
      type: "text",
      aliases: ["فئات (إلى حساب)", "الوجهة"],
      sortable: false,
      filterable: false,
      searchable: true,
      getValue: (r) => formatSetNames(r.allowed_to_sets, r, "to"),
      renderCell: (r) => renderSetChips(r.allowed_to_sets),
    },
    {
      key: "default_from_name",
      label: "المصدر الافتراضي",
      type: "text",
      aliases: ["المصدر الافتراضي"],
      sortable: true,
      filterable: false,
      searchable: true,
      getValue: (r) => getAccountName(r.default_from_account, r.expand?.default_from_account),
      renderCell: (r) => {
        const name = getAccountName(r.default_from_account, r.expand?.default_from_account);
        return name
          ? el("span", { className: "op-default-acc", text: name })
          : el("span", { className: "cell-muted", text: "تلقائي / MRU" });
      },
    },
    {
      key: "default_to_name",
      label: "الوجهة الافتراضية",
      type: "text",
      aliases: ["الوجهة الافتراضية"],
      sortable: true,
      filterable: false,
      searchable: true,
      getValue: (r) => getAccountName(r.default_to_account, r.expand?.default_to_account),
      renderCell: (r) => {
        const name = getAccountName(r.default_to_account, r.expand?.default_to_account);
        return name
          ? el("span", { className: "op-default-acc", text: name })
          : el("span", { className: "cell-muted", text: "تلقائي / MRU" });
      },
    },
    {
      key: "default_price_list",
      label: "التسعير الافتراضي",
      type: "enum",
      aliases: ["التسعير الافتراضي"],
      filterOptions: DEFAULT_PRICE_LIST_CHOICES.filter(Boolean).map((p) => ({ value: p, label: p })),
      sortable: true,
      filterable: true,
      searchable: true,
      getValue: (r) => r.default_price_list || "",
      renderCell: (r) =>
        r.default_price_list
          ? el("span", { className: "badge-chip", text: r.default_price_list })
          : el("span", { className: "cell-muted", text: "—" }),
    },
    {
      key: "is_quick_preset",
      label: "اختصار سريع",
      type: "boolean",
      trueLabel: "نعم",
      falseLabel: "لا",
      sortable: true,
      filterable: true,
      searchable: false,
      getValue: (r) => Boolean(r.is_quick_preset),
      renderCell: (r) =>
        r.is_quick_preset
          ? el("span", { className: "op-preset-badge", text: r.preset_label || "مفعل" })
          : el("span", { className: "cell-muted", text: "—" }),
    },
    {
      key: "is_active",
      label: "الحالة",
      type: "boolean",
      trueLabel: "نشطة",
      falseLabel: "معطلة",
      quickFilter: true,
      quickFilterAllLabel: "كل الحالات",
      sortable: true,
      filterable: true,
      searchable: false,
      getValue: (r) => r.is_active !== false,
      renderCell: (r) =>
        el("span", {
          className: `status-pill ${r.is_active === false ? "status-pill--inactive" : "status-pill--active"}`,
          text: r.is_active === false ? "معطلة" : "نشطة",
        }),
    },
    {
      key: "notes",
      label: "ملاحظات",
      type: "text",
      defaultHidden: true,
      sortable: false,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
      getValue: (r) => r.notes || "",
    },
    {
      key: "updated",
      label: "آخر تحديث",
      type: "date",
      defaultHidden: true,
      sortable: true,
      filterable: false,
      searchable: false,
      renderCell: (r) => el("span", { className: "cell-muted", text: formatDateTime(r.updated) }),
    },
  ];

  function openOperationTypeFormModal(existingRecord = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingRecord?.id);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const seed = existingRecord || duplicateFrom || {};

    const selectedFromSets = new Set(Array.isArray(seed.allowed_from_sets) ? seed.allowed_from_sets : []);
    const selectedToSets = new Set(Array.isArray(seed.allowed_to_sets) ? seed.allowed_to_sets : []);

    const nameValue = isDuplicate
      ? buildDuplicateDraft(duplicateFrom, columns).draft.name || `${duplicateFrom.name} - نسخة`
      : seed.name || "";

    const nameInput = el("input", {
      type: "text",
      className: "input",
      placeholder: "مثال: شراء، بيع، تسوية إتلاف...",
      value: nameValue,
      required: true,
      maxLength: 80,
    });

    const dupBanner = createDuplicateWarningBanner({
      input: nameInput,
      getItems: () => state.operationTypes,
      excludeId: isEdit ? existingRecord.id : null,
      entityLabel: "نوع عملية",
      onUseExisting: (match) => {
        showToast(`نوع العملية "${match.name}" موجود مسبقاً.`, "info", 2600);
        close();
        openOperationTypeFormModal(match);
      },
    });

    let selectedTone = seed.tone || "adjustment";
    const tonePreviewPill = el("span", {
      className: `tx-type-pill tx-type-pill--${selectedTone}`,
      text: nameInput.value || "معاينة الشارة",
    });
    const toneSwatchButtons = OPERATION_TONES.map((t) => {
      const btn = el("button", {
        type: "button",
        className: `op-tone-swatch op-tone-swatch--${t.value}${selectedTone === t.value ? " is-selected" : ""}`,
        "aria-label": t.label,
        "aria-pressed": selectedTone === t.value ? "true" : "false",
        onClick: () => {
          selectedTone = t.value;
          toneSwatchButtons.forEach((other, idx) => {
            const active = OPERATION_TONES[idx].value === selectedTone;
            other.classList.toggle("is-selected", active);
            other.setAttribute("aria-pressed", active ? "true" : "false");
          });
          tonePreviewPill.className = `tx-type-pill tx-type-pill--${selectedTone}`;
        },
      });
      return btn;
    });
    nameInput.addEventListener("input", () => {
      tonePreviewPill.textContent = normalizeText(nameInput.value) || "معاينة الشارة";
    });
    const tonePickerControl = el("div", { className: "op-tone-picker" }, [
      el("div", { className: "op-tone-picker__swatches" }, toneSwatchButtons),
      tonePreviewPill,
    ]);

    const mergeAccountSet = (record) => {
      if (!record?.id) return;
      const idx = state.accountSets.findIndex((s) => s.id === record.id);
      if (idx >= 0) state.accountSets[idx] = record;
      else state.accountSets.push(record);
    };

    const mergeAccount = (record) => {
      if (!record?.id) return;
      const idx = state.accounts.findIndex((a) => a.id === record.id);
      if (idx >= 0) state.accounts[idx] = record;
      else state.accounts.push(record);
    };

    function populateAccountCombo(combo, allowedSetIds, currentValue, emptyLabel) {
      const prev = currentValue !== undefined ? currentValue : combo.getValue();
      const filtered = filterAccountsByAllowedSetIds(state.accounts, allowedSetIds, prev);
      const validVal = prev && filtered.some((a) => a.id === prev) ? prev : "";
      combo.setOptions(
        filtered.map((acc) => ({
          value: acc.id,
          label: acc.name,
          subLabel: acc.expand?.account_set?.name || (acc.is_active === false ? "معطل" : ""),
        })),
        { value: validVal, placeholder: emptyLabel }
      );
    }

    let fromChecklistRef = null;
    let toChecklistRef = null;

    const makeAccountInlineCreate = (side, getSetIds, getCombo, emptyLabel) =>
      createInlineCreateConfig({
        entity: "account",
        label: side === "from" ? "إضافة حساب مصدر" : "إضافة حساب وجهة",
        getContext: () => ({
          accounts: state.accounts,
          accountSets: state.accountSets,
          allowedSetIds: getSetIds(),
          sideLabel: side === "from" ? "من حساب" : "إلى حساب",
          onMasterDataChanged: ({ type, record }) => {
            if (type === "accountSet") {
              mergeAccountSet(record);
              fromChecklistRef?.refresh();
              toChecklistRef?.refresh();
            }
          },
        }),
        onCreated: ({ record, select }) => {
          mergeAccount(record);
          populateAccountCombo(defaultFromCombo, [...selectedFromSets], undefined, "تلقائي (MRU / مخزن المصدر)");
          populateAccountCombo(defaultToCombo, [...selectedToSets], undefined, "تلقائي (MRU / بدون افتراضي)");
          if (record?.id) {
            const targetIds = getSetIds();
            if (targetIds.length === 0 || targetIds.includes(record.account_set)) {
              const targetCombo = select || getCombo();
              targetCombo.setValue(record.id, { emit: true });
            } else {
              showToast(`تمت إضافة "${record.name}" لكنه ينتمي لفئة غير محددة لهذا الطرف.`, "warning", 3200);
            }
          }
          populateAccountCombo(getCombo(), getSetIds(), getCombo().getValue(), emptyLabel);
          updateOpSummaryUI();
        },
      });

    const defaultFromCombo = createSearchableSelect({
      placeholder: "تلقائي (MRU / مخزن المصدر)",
      searchPlaceholder: "ابحث عن حساب المصدر...",
      ariaLabel: "الحساب الافتراضي للمصدر",
      allowClear: true,
      inlineCreate: makeAccountInlineCreate(
        "from",
        () => [...selectedFromSets],
        () => defaultFromCombo,
        "تلقائي (MRU / مخزن المصدر)"
      ),
      onChange: () => updateOpSummaryUI(),
    });

    const defaultToCombo = createSearchableSelect({
      placeholder: "تلقائي (MRU / بدون افتراضي)",
      searchPlaceholder: "ابحث عن حساب الوجهة...",
      ariaLabel: "الحساب الافتراضي للوجهة",
      allowClear: true,
      inlineCreate: makeAccountInlineCreate(
        "to",
        () => [...selectedToSets],
        () => defaultToCombo,
        "تلقائي (MRU / بدون افتراضي)"
      ),
      onChange: () => updateOpSummaryUI(),
    });

    function createSetsChecklist(selectedSet, onChange) {
      const box = el("div", { className: "op-sets-checklist" });
      const summaryEl = el("span", { className: "op-sets-checklist__summary" });
      const grid = el("div", { className: "op-sets-checklist__grid" });

      function getActiveSets() {
        return (state.accountSets || []).filter(
          (s) => s.is_active !== false || selectedSet.has(s.id)
        );
      }

      function updateSummary() {
        const activeSets = getActiveSets();
        const allSelected =
          activeSets.length > 0 && activeSets.every((s) => selectedSet.has(s.id));
        summaryEl.textContent =
          selectedSet.size === 0
            ? "لم تُحدَّد فئات — اختر فئة واحدة على الأقل"
            : allSelected
              ? `جميع الفئات محددة (${formatNumber(activeSets.length, 0)})`
              : `محدد: ${formatNumber(selectedSet.size, 0)} فئة`;
      }

      function renderItems() {
        const activeSets = getActiveSets();
        grid.replaceChildren(
          ...activeSets.map((s) => {
            const cb = el("input", {
              type: "checkbox",
              checked: selectedSet.has(s.id),
            });
            cb.addEventListener("change", () => {
              if (cb.checked) selectedSet.add(s.id);
              else selectedSet.delete(s.id);
              updateSummary();
              onChange();
            });
            return el("label", { className: "op-sets-checklist__item" }, [
              cb,
              el("span", { text: s.name }),
            ]);
          })
        );
        updateSummary();
      }

      const addSetInline = createInlineCreateConfig({
        entity: "accountSet",
        label: "+ فئة حساب",
        getContext: () => ({ accountSets: state.accountSets }),
        onCreated: ({ record }) => {
          mergeAccountSet(record);
          if (record?.id) {
            selectedSet.add(record.id);
          }
          fromChecklistRef?.refresh();
          toChecklistRef?.refresh();
          onChange();
          updateOpSummaryUI();
        },
      });

      const headerBar = el("div", { className: "op-sets-checklist__bar" }, [
        summaryEl,
        el("div", { className: "op-sets-checklist__actions" }, [
          el("button", {
            type: "button",
            className: "op-sets-checklist__clear modal-skip-enter",
            text: "+ فئة حساب",
            title: "إضافة فئة حساب جديدة (Alt+C)",
            onClick: () => addSetInline.onCreate({ query: "" }),
          }),
          el("button", {
            type: "button",
            className: "op-sets-checklist__clear",
            text: "تحديد الكل",
            onClick: () => {
              for (const s of getActiveSets()) selectedSet.add(s.id);
              grid.querySelectorAll("input[type='checkbox']").forEach((cb) => {
                cb.checked = true;
              });
              updateSummary();
              onChange();
            },
          }),
        ]),
      ]);

      box.append(headerBar, grid);
      renderItems();
      return { element: box, refresh: renderItems };
    }

    fromChecklistRef = createSetsChecklist(selectedFromSets, () => {
      populateAccountCombo(
        defaultFromCombo,
        [...selectedFromSets],
        undefined,
        "تلقائي (MRU / مخزن المصدر)"
      );
    });

    toChecklistRef = createSetsChecklist(selectedToSets, () => {
      populateAccountCombo(
        defaultToCombo,
        [...selectedToSets],
        undefined,
        "تلقائي (MRU / بدون افتراضي)"
      );
    });

    const fromSetsChecklist = fromChecklistRef.element;
    const toSetsChecklist = toChecklistRef.element;

    populateAccountCombo(
      defaultFromCombo,
      [...selectedFromSets],
      seed.default_from_account || "",
      "تلقائي (MRU / مخزن المصدر)"
    );
    populateAccountCombo(
      defaultToCombo,
      [...selectedToSets],
      seed.default_to_account || "",
      "تلقائي (MRU / بدون افتراضي)"
    );

    const priceListSelect = el(
      "select",
      { className: "select" },
      DEFAULT_PRICE_LIST_CHOICES.map((p) =>
        el("option", {
          value: p,
          text: p || "غير محدد (تحديد آلي من الصنف)",
          selected: (seed.default_price_list || "") === p,
        })
      )
    );

    const presetCheckbox = el("input", {
      type: "checkbox",
      checked: Boolean(seed.is_quick_preset),
    });

    const presetLabelInput = el("input", {
      type: "text",
      className: "input",
      placeholder: "مثال: فاتورة شراء جديدة",
      value: seed.preset_label || "",
      maxLength: 60,
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 2,
      placeholder: "وصف قواعد الاستخدام لهذه العملية...",
      value: seed.notes || "",
      maxLength: 500,
    });

    const errorEl = el("div", { className: "form-error", hidden: true });
    let submitting = false;

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      text: isEdit ? "حفظ التعديلات" : "إضافة نوع العملية",
    });

    const form = el(
      "form",
      {
        className: "form-grid",
        onSubmit: async (e) => {
          e.preventDefault();
          if (submitting) return;
          errorEl.hidden = true;

          const payload = {
            name: nameInput.value,
            tone: selectedTone,
            allowed_from_sets: [...selectedFromSets],
            allowed_to_sets: [...selectedToSets],
            default_from_account: defaultFromCombo.getValue(),
            default_to_account: defaultToCombo.getValue(),
            default_price_list: priceListSelect.value,
            is_quick_preset: presetCheckbox.checked,
            preset_label: presetLabelInput.value,
            is_active: isEdit
              ? existingRecord.is_active !== false
              : isDuplicate
                ? duplicateFrom.is_active !== false
                : true,
            notes: notesInput.value,
          };

          const errMsg = validateOperationTypePayload(
            payload,
            state.operationTypes,
            state.accounts,
            existingRecord?.id || null
          );

          if (errMsg) {
            errorEl.textContent = errMsg;
            errorEl.hidden = false;
            return;
          }

          submitting = true;
          saveBtn.disabled = true;
          saveBtn.textContent = "جاري الحفظ...";

          try {
            if (isEdit) {
              await operationTypesService.update(existingRecord.id, payload);
              showToast(`تم تحديث نوع العملية "${normalizeText(payload.name)}" بنجاح.`, "success");
            } else {
              await operationTypesService.create(payload);
              showToast(`تم إضافة نوع العملية "${normalizeText(payload.name)}" بنجاح.`, "success");
            }
            close();
            await loadData();
          } catch (err) {
            submitting = false;
            saveBtn.disabled = false;
            saveBtn.textContent = isEdit ? "حفظ التعديلات" : "إضافة نوع العملية";
            errorEl.textContent = err.message || "حدث خطأ أثناء حفظ نوع العملية.";
            errorEl.hidden = false;
          }
        },
      },
      [
        el("div", { className: "form-field form-field--full" }, [errorEl]),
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
          tonePickerControl,
        ]),
        el("div", { className: "form-row-2 form-field--full" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الفئات المسموحة في (من حساب)" }),
            fromSetsChecklist,
            el("span", {
              className: "form-help",
              text: "اختر فئة واحدة على الأقل؛ «تحديد الكل» يختار جميع الفئات",
            }),
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الفئات المسموحة في (إلى حساب)" }),
            toSetsChecklist,
            el("span", {
              className: "form-help",
              text: "اختر فئة واحدة على الأقل؛ «تحديد الكل» يختار جميع الفئات",
            }),
          ]),
        ]),
        el("div", { className: "form-account-pair form-field--full" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الحساب الافتراضي للمصدر (من حساب)" }),
            defaultFromCombo.element,
          ]),
          el("div", { className: "form-flow-arrow-inline", "aria-hidden": "true", text: "←" }),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الحساب الافتراضي للوجهة (إلى حساب)" }),
            defaultToCombo.element,
          ]),
        ]),
        el("div", { className: "form-field form-field--full" }, [
          el("label", { className: "form-check" }, [
            presetCheckbox,
            el("span", { text: "إظهار كزر اختصار سريع أعلى شاشة الحركات اليومية" }),
          ]),
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "قائمة الأسعار الافتراضية" }),
          priceListSelect,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "عنوان زر الاختصار السريع" }),
          presetLabelInput,
        ]),
        el("div", { className: "form-field form-field--full" }, [
          el("label", { className: "form-label", text: "ملاحظات" }),
          notesInput,
        ]),
      ]
    );

    const summaryTonePill = el("span", {
      className: `tx-type-pill tx-type-pill--${selectedTone}`,
      text: OPERATION_TONE_LABELS[selectedTone] || selectedTone,
    });
    const summaryFromCountVal = el("strong", { className: "tx-live-metric__value ltr-num", text: "0" });
    const summaryToCountVal = el("strong", { className: "tx-live-metric__value ltr-num", text: "0" });
    const summaryTotalSetsVal = el("strong", { className: "tx-live-metric__value ltr-num", text: "0" });
    const receiptOpNameVal = el("strong", { text: "—" });
    const receiptDefaultFromVal = el("strong", { text: "تلقائي" });
    const receiptDefaultToVal = el("strong", { text: "تلقائي" });
    const receiptPriceListVal = el("strong", { text: "تحديد آلي" });
    const receiptPresetVal = el("strong", { text: "غير مفعل" });

    const opLiveSummaryEl = el("div", { className: "tx-live-summary" }, [
      el("div", { className: "tx-live-summary__head" }, [
        el("span", { text: isEdit ? "ملخص تعديل القاعدة" : "ملخص القاعدة المباشر" }),
        summaryTonePill,
      ]),
      el("div", { className: "tx-live-summary__metrics" }, [
        el("div", { className: "tx-live-metric" }, [
          el("span", { className: "tx-live-metric__label", text: "فئات المصدر" }),
          summaryFromCountVal,
        ]),
        el("div", { className: "tx-live-metric" }, [
          el("span", { className: "tx-live-metric__label", text: "فئات الوجهة" }),
          summaryToCountVal,
        ]),
        el("div", { className: "tx-live-metric tx-live-metric--total" }, [
          el("span", { className: "tx-live-metric__label", text: "إجمالي الفئات" }),
          summaryTotalSetsVal,
        ]),
      ]),
      el("div", { className: "tx-live-summary__receipt-rows" }, [
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "اسم العملية" }), receiptOpNameVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "المصدر الافتراضي" }), receiptDefaultFromVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "الوجهة الافتراضية" }), receiptDefaultToVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "التسعير الافتراضي" }), receiptPriceListVal]),
        el("div", { className: "tx-live-receipt-row" }, [el("span", { text: "الاختصار السريع" }), receiptPresetVal]),
      ]),
    ]);

    function updateOpSummaryUI() {
      const fromCount = selectedFromSets.size;
      const toCount = selectedToSets.size;
      summaryTonePill.className = `tx-type-pill tx-type-pill--${selectedTone}`;
      summaryTonePill.textContent = OPERATION_TONE_LABELS[selectedTone] || selectedTone;
      summaryFromCountVal.textContent = formatNumber(fromCount, 0);
      summaryToCountVal.textContent = formatNumber(toCount, 0);
      summaryTotalSetsVal.textContent = formatNumber(fromCount + toCount, 0);
      receiptOpNameVal.textContent = normalizeText(nameInput.value) || "لم يُكتب بعد";
      receiptDefaultFromVal.textContent = defaultFromCombo.getValue()
        ? (getAccountName(defaultFromCombo.getValue()) || "تلقائي")
        : "تلقائي / MRU";
      receiptDefaultToVal.textContent = defaultToCombo.getValue()
        ? (getAccountName(defaultToCombo.getValue()) || "تلقائي")
        : "تلقائي / MRU";
      receiptPriceListVal.textContent = priceListSelect.value || "تحديد آلي";
      receiptPresetVal.textContent = presetCheckbox.checked
        ? (normalizeText(presetLabelInput.value) || "مفعل")
        : "غير مفعل";
    }

    nameInput.addEventListener("input", updateOpSummaryUI);
    priceListSelect.addEventListener("change", updateOpSummaryUI);
    presetCheckbox.addEventListener("change", updateOpSummaryUI);
    presetLabelInput.addEventListener("input", updateOpSummaryUI);
    toneSwatchButtons.forEach((btn) => btn.addEventListener("click", updateOpSummaryUI));
    fromSetsChecklist.addEventListener("change", updateOpSummaryUI);
    fromSetsChecklist.addEventListener("click", updateOpSummaryUI);
    toSetsChecklist.addEventListener("change", updateOpSummaryUI);
    toSetsChecklist.addEventListener("click", updateOpSummaryUI);
    updateOpSummaryUI();

    const close = openModal({
      title: isEdit
        ? `تعديل نوع العملية: ${existingRecord.name}`
        : isDuplicate
          ? `نسخ نوع العملية: ${duplicateFrom.name}`
          : "إضافة نوع عملية وقواعد توجيه جديدة",
      wide: true,
      variant: "form",
      eyebrow: "أنواع العمليات وقواعد التوجيه",
      body: [form],
      summary: opLiveSummaryEl,
      footerEnd: [saveBtn],
      onClose: () => {
        dupBanner.destroy();
        defaultFromCombo.destroy();
        defaultToCombo.destroy();
      },
    });

    saveBtn.addEventListener("click", () => form.requestSubmit());

    if (nameInput.value) dupBanner.checkNow();
    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(record) {
    try {
      await operationTypesService.toggleActive(record);
      showToast(
        record.is_active === false
          ? `تم تفعيل نوع العملية "${record.name}".`
          : `تم تعطيل نوع العملية "${record.name}".`,
        "success"
      );
      await loadData();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة نوع العملية.", "error");
    }
  }

  async function handleDelete(record) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف نوع العملية",
      message: `هل أنت متأكد من حذف نوع العملية "${record.name}"؟ لن يسمح النظام بحذفه إذا كان مستخدماً في الحركات اليومية.`,
      confirmText: "نعم، احذف العملية",
      cancelText: "تراجع",
      danger: true,
    });
    if (!confirmed) return;

    try {
      await operationTypesService.remove(record.id);
      showToast(`تم حذف نوع العملية "${record.name}" بنجاح.`, "success");
      await loadData();
    } catch (err) {
      showToast(err.message || "تعذر حذف نوع العملية.", "error");
    }
  }

  function renderKpis() {
    const total = state.operationTypes.length;
    const activeCount = state.operationTypes.filter((r) => r.is_active !== false).length;
    const presetsCount = state.operationTypes.filter(
      (r) => r.is_quick_preset && r.is_active !== false
    ).length;
    const withDefaultsCount = state.operationTypes.filter(
      (r) => Boolean(r.default_from_account || r.default_to_account)
    ).length;

    return renderKpiGrid(
      [
        {
          label: "إجمالي أنواع العمليات",
          value: formatNumber(total, 0),
          hint: "قواعد ديناميكية قابلة للتخصيص",
          icon: "slidersHorizontal",
          tone: "teal",
        },
        {
          label: "العمليات النشطة",
          value: formatNumber(activeCount, 0),
          hint: `${formatNumber(total - activeCount, 0)} معطلة`,
          icon: "checkCircle",
          tone: "green",
        },
        {
          label: "الاختصارات السريعة",
          value: formatNumber(presetsCount, 0),
          hint: "أزرار فتح المستند بنقرة واحدة",
          icon: "spark",
          tone: "blue",
        },
        {
          label: "بحسابات افتراضية",
          value: formatNumber(withDefaultsCount, 0),
          hint: "تعبئة تلقائية عند اختيار العملية",
          icon: "cards",
          tone: "gold",
        },
      ],
      { ariaLabel: "ملخص أنواع العمليات وقواعد التوجيه" }
    );
  }

  const dataTable = createDataTable({
    id: "operationTypes",
    title: "أنواع العمليات وقواعد التوجيه",
    icon: "slidersHorizontal",
    itemLabel: "نوع عملية مسجل",
    searchPlaceholder: "ابحث باسم العملية أو الفئة أو الحساب الافتراضي... (اضغط /)",
    searchInputId: "operation-types-search-input",
    defaultSort: { key: "name", direction: "asc" },
    columns,
    isRowInactive: (r) => r.is_active === false,
    detailTitle: (r) => `قواعد العملية: ${r.name}`,
    detailMeta: () => "أنواع العمليات وقواعد التوجيه الديناميكية",
    detailBadges: (r) => [
      el("span", {
        className: `tx-type-pill tx-type-pill--${r.tone || "adjustment"}`,
        text: OPERATION_TONE_LABELS[r.tone] || r.tone || "لون",
      }),
    ],
    detailHero: (r) => {
      const fromCount = Array.isArray(r.allowed_from_sets) ? r.allowed_from_sets.length : 0;
      const toCount = Array.isArray(r.allowed_to_sets) ? r.allowed_to_sets.length : 0;
      return {
        label: "نطاق الفئات المسموحة",
        value: `${formatNumber(fromCount, 0)} مصدر • ${formatNumber(toCount, 0)} وجهة`,
        sub: `التسعير الافتراضي: ${r.default_price_list || "تحديد آلي"}`,
        asideLabel: "الاختصار السريع",
        asideValue: r.is_quick_preset ? (r.preset_label || "مفعل") : "غير مفعل",
        tone: r.is_active === false ? "danger" : "default",
      };
    },
    detailSections: (r) => [
      {
        type: "route",
        title: "فئات الحسابات المسموحة",
        fromLabel: "فئات (من حساب)",
        fromValue: formatSetNames(r.allowed_from_sets, r, "from"),
        toLabel: "فئات (إلى حساب)",
        toValue: formatSetNames(r.allowed_to_sets, r, "to"),
      },
      {
        type: "route",
        title: "الحسابات الافتراضية",
        fromLabel: "الحساب الافتراضي للمصدر (من حساب)",
        fromValue: getAccountName(r.default_from_account, r.expand?.default_from_account) || "تلقائي / MRU",
        toLabel: "الحساب الافتراضي للوجهة (إلى حساب)",
        toValue: getAccountName(r.default_to_account, r.expand?.default_to_account) || "تلقائي / MRU",
      },
      {
        type: "grid",
        title: "التسعير والاختصار السريع",
        fields: [
          { label: "التسعير الافتراضي", value: r.default_price_list || "تحديد آلي" },
          { label: "الاختصار السريع", value: r.is_quick_preset ? r.preset_label || "مفعل" : "غير مفعل" },
        ],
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
        label: "تعديل القواعد والافتراضيات",
        icon: "edit",
        onSelect: () => openOperationTypeFormModal(r),
      },
      {
        id: "duplicate",
        label: "نسخ إلى عملية جديدة",
        icon: "copy",
        onSelect: () => openOperationTypeFormModal(null, { duplicateFrom: r }),
      },
      {
        id: "toggle",
        label: r.is_active === false ? "تفعيل العملية" : "تعطيل العملية",
        icon: "power",
        onSelect: () => handleToggleActive(r),
      },
      {
        id: "delete",
        label: "حذف نوع العملية",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDelete(r),
      },
    ],
    renderCard: (r, { actionMenuButton, cardCheckbox, isInactive, isSelected }) => {
      const tone = r.tone || "adjustment";
      const fromAcc = getAccountName(r.default_from_account, r.expand?.default_from_account);
      const toAcc = getAccountName(r.default_to_account, r.expand?.default_to_account);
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
            el("div", { className: "tx-card-flow" }, [
              el("span", { text: formatSetNames(r.allowed_from_sets, r, "from") }),
              el("span", { className: "tx-card-arrow", text: "←" }),
              el("span", { text: formatSetNames(r.allowed_to_sets, r, "to") }),
            ]),
            fromAcc || toAcc
              ? el("p", {
                  className: "account-set-notes",
                  text: `الافتراضي: ${fromAcc || "تلقائي"} ← ${toAcc || "تلقائي"}`,
                })
              : null,
          ]),
          el("div", { className: "data-card-footer" }, [
            el("span", {
              className: `card-status-pill ${isInactive ? "card-status-pill--inactive" : "card-status-pill--active"}`,
              text: isInactive ? "معطلة" : r.is_quick_preset ? "نشطة • اختصار سريع" : "نشطة",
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
    bulkEdit: {
      fields: [
        {
          key: "name",
          label: "اسم نوع العملية",
          type: "text",
          unique: true,
          maxLength: 80,
          placeholder: "اسم العملية",
        },
        {
          key: "tone",
          label: "النمط اللوني",
          type: "enum",
          options: OPERATION_TONES,
        },
        {
          key: "allowed_from_sets",
          label: "الفئات المسموحة (من حساب)",
          type: "multi-enum",
          getOptions: (selectedRows, draftValues) =>
            getAccountSetOptions(
              Array.isArray(draftValues?.allowed_from_sets)
                ? draftValues.allowed_from_sets
                : selectedRows[0]?.allowed_from_sets
            ),
          placeholder: "اختر فئة واحدة على الأقل",
          allSelectedLabel: "كل الفئات النشطة",
        },
        {
          key: "allowed_to_sets",
          label: "الفئات المسموحة (إلى حساب)",
          type: "multi-enum",
          getOptions: (selectedRows, draftValues) =>
            getAccountSetOptions(
              Array.isArray(draftValues?.allowed_to_sets)
                ? draftValues.allowed_to_sets
                : selectedRows[0]?.allowed_to_sets
            ),
          placeholder: "اختر فئة واحدة على الأقل",
          allSelectedLabel: "كل الفئات النشطة",
        },
        {
          key: "default_from_account",
          label: "الحساب الافتراضي للمصدر",
          type: "enum",
          getOptions: (selectedRows, draftValues) =>
            getAccountOptionsForSets(
              Array.isArray(draftValues?.allowed_from_sets)
                ? draftValues.allowed_from_sets
                : selectedRows[0]?.allowed_from_sets,
              draftValues?.default_from_account
            ),
          placeholder: "تلقائي (MRU / مخزن المصدر)",
        },
        {
          key: "default_to_account",
          label: "الحساب الافتراضي للوجهة",
          type: "enum",
          getOptions: (selectedRows, draftValues) =>
            getAccountOptionsForSets(
              Array.isArray(draftValues?.allowed_to_sets)
                ? draftValues.allowed_to_sets
                : selectedRows[0]?.allowed_to_sets,
              draftValues?.default_to_account
            ),
          placeholder: "تلقائي (MRU / بدون افتراضي)",
        },
        {
          key: "default_price_list",
          label: "التسعير الافتراضي",
          type: "enum",
          options: DEFAULT_PRICE_LIST_CHOICES.map((p) => ({ value: p, label: p || "غير محدد" })),
        },
        {
          key: "is_quick_preset",
          label: "اختصار سريع",
          type: "boolean",
          checkboxLabel: "إظهار كاختصار سريع في دفتر الحركات",
        },
        {
          key: "preset_label",
          label: "عنوان زر الاختصار",
          type: "text",
          maxLength: 60,
          placeholder: "عنوان الاختصار السريع",
        },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "نوع عملية نشط ومتاح في دفتر الحركات",
        },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500 },
      ],
      validate: (patch) => {
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        if ("name" in patch && !normalizeText(patch.name)) {
          return "اسم نوع العملية مطلوب.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const r of selectedRows) {
          try {
            await operationTypesService.update(r.id, {
              ...r,
              name: "name" in patch ? patch.name : r.name,
              tone: "tone" in patch ? patch.tone : r.tone,
              allowed_from_sets:
                "allowed_from_sets" in patch ? patch.allowed_from_sets : r.allowed_from_sets,
              allowed_to_sets:
                "allowed_to_sets" in patch ? patch.allowed_to_sets : r.allowed_to_sets,
              default_from_account:
                "default_from_account" in patch
                  ? patch.default_from_account
                  : r.default_from_account,
              default_to_account:
                "default_to_account" in patch ? patch.default_to_account : r.default_to_account,
              default_price_list:
                "default_price_list" in patch ? patch.default_price_list : r.default_price_list,
              is_quick_preset:
                "is_quick_preset" in patch ? Boolean(patch.is_quick_preset) : Boolean(r.is_quick_preset),
              preset_label:
                "preset_label" in patch ? patch.preset_label : r.preset_label || "",
              is_active: "is_active" in patch ? Boolean(patch.is_active) : r.is_active !== false,
              notes: "notes" in patch ? patch.notes : r.notes || "",
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadData();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث العمليات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} عملية وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} عملية بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const r of selectedRows) {
        try {
          await operationTypesService.remove(r.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadData();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} عملية وتعذر حذف ${formatNumber(failed, 0)} (ربما مستخدمة في الحركات).`
          : `تم حذف ${formatNumber(deleted, 0)} عملية بنجاح.`,
        failed > 0 ? "warning" : "success"
      );
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — أنواع العمليات",
      fields: [
        { key: "name", label: "اسم العملية", type: "text", required: true, unique: true, maxLength: 80, placeholder: "مثال: إهلاك تشغيل" },
        { key: "tone", label: "اللون", type: "enum", options: OPERATION_TONES, defaultValue: "adjustment" },
        {
          key: "allowed_from_sets",
          label: "فئات (من حساب)",
          type: "multi-enum",
          getOptions: (row) => getAccountSetOptions(row?.allowed_from_sets),
          placeholder: "اختر فئة واحدة على الأقل",
          allSelectedLabel: "كل الفئات النشطة",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "accountSet",
            label: "إضافة فئة حساب",
            getContext: () => ({ accountSets: state.accountSets }),
            onCreated: ({ record, addValue }) => {
              if (!record?.id) return;
              if (!state.accountSets.some((s) => s.id === record.id)) state.accountSets.push(record);
              addValue?.(record.id);
            },
          }),
        },
        {
          key: "allowed_to_sets",
          label: "فئات (إلى حساب)",
          type: "multi-enum",
          getOptions: (row) => getAccountSetOptions(row?.allowed_to_sets),
          placeholder: "اختر فئة واحدة على الأقل",
          allSelectedLabel: "كل الفئات النشطة",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "accountSet",
            label: "إضافة فئة حساب",
            getContext: () => ({ accountSets: state.accountSets }),
            onCreated: ({ record, addValue }) => {
              if (!record?.id) return;
              if (!state.accountSets.some((s) => s.id === record.id)) state.accountSets.push(record);
              addValue?.(record.id);
            },
          }),
        },
        {
          key: "default_from_account",
          label: "حساب المصدر الافتراضي",
          type: "enum",
          getOptions: (row) =>
            getAccountOptionsForSets(row?.allowed_from_sets, row?.default_from_account),
          placeholder: "تلقائي (MRU / مخزن المصدر)",
          inlineCreate: createInlineCreateConfig({
            entity: "account",
            label: "إضافة حساب مصدر",
            getContext: ({ rowData }) => ({
              accounts: state.accounts,
              accountSets: state.accountSets,
              allowedSetIds: Array.isArray(rowData?.allowed_from_sets) ? rowData.allowed_from_sets : [],
              sideLabel: "من حساب",
            }),
            onCreated: ({ record, select, rowData }) => {
              if (!record?.id) return;
              if (!state.accounts.some((a) => a.id === record.id)) state.accounts.push(record);
              const allowed = Array.isArray(rowData?.allowed_from_sets) ? rowData.allowed_from_sets : [];
              if (allowed.length === 0 || allowed.includes(record.account_set)) {
                select?.setValue(record.id, { emit: true });
              }
            },
          }),
        },
        {
          key: "default_to_account",
          label: "حساب الوجهة الافتراضي",
          type: "enum",
          getOptions: (row) =>
            getAccountOptionsForSets(row?.allowed_to_sets, row?.default_to_account),
          placeholder: "تلقائي (MRU / بدون افتراضي)",
          inlineCreate: createInlineCreateConfig({
            entity: "account",
            label: "إضافة حساب وجهة",
            getContext: ({ rowData }) => ({
              accounts: state.accounts,
              accountSets: state.accountSets,
              allowedSetIds: Array.isArray(rowData?.allowed_to_sets) ? rowData.allowed_to_sets : [],
              sideLabel: "إلى حساب",
            }),
            onCreated: ({ record, select, rowData }) => {
              if (!record?.id) return;
              if (!state.accounts.some((a) => a.id === record.id)) state.accounts.push(record);
              const allowed = Array.isArray(rowData?.allowed_to_sets) ? rowData.allowed_to_sets : [];
              if (allowed.length === 0 || allowed.includes(record.account_set)) {
                select?.setValue(record.id, { emit: true });
              }
            },
          }),
        },
        {
          key: "default_price_list",
          label: "التسعير",
          type: "enum",
          options: DEFAULT_PRICE_LIST_CHOICES.map((p) => ({ value: p, label: p || "تلقائي" })),
          defaultValue: "",
        },
        {
          key: "is_quick_preset",
          label: "اختصار سريع",
          type: "boolean",
          defaultValue: false,
          trueLabel: "نعم",
          falseLabel: "لا",
        },
        { key: "preset_label", label: "عنوان الاختصار", type: "text", maxLength: 60, placeholder: "اختياري" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "اختياري" },
      ],
      onFieldChange: (draft, key) => {
        if (key === "allowed_from_sets") {
          if (!isAccountAllowedInSets(draft.default_from_account, draft.allowed_from_sets)) {
            draft.default_from_account = "";
          }
        }
        if (key === "allowed_to_sets") {
          if (!isAccountAllowedInSets(draft.default_to_account, draft.allowed_to_sets)) {
            draft.default_to_account = "";
          }
        }
      },
      validate: (record, allRows) =>
        validateOperationTypePayload(
          {
            ...record,
            is_quick_preset: Boolean(record.is_quick_preset),
          },
          [...state.operationTypes, ...(allRows || []).filter((r) => r !== record)],
          state.accounts,
          null
        ),
      onCreateRow: (record) =>
        operationTypesService.create({
          ...record,
          is_quick_preset: Boolean(record.is_quick_preset),
        }),
      onComplete: () => loadData(),
    },
    primaryAction: {
      label: "إضافة نوع عملية",
      icon: "plus",
      onClick: () => openOperationTypeFormModal(null),
    },
    onRefresh: () => loadData(),
    emptyTitle: "لا توجد أنواع عمليات معرّفة بعد.",
    emptyFilteredTitle: "لا توجد نتائج مطابقة للبحث.",
    emptyActionLabel: "إضافة نوع عملية",
    onCreateEmpty: () => openOperationTypeFormModal(null),
    onRetry: () => loadData(),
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
      dataTable.setData(state.operationTypes, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  function handleKeyDown(e) {
    if (matchesShortcutEvent(e, "Ctrl+Shift+N")) {
      e.preventDefault();
      openOperationTypeFormModal(null);
    }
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
