import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { accountsSetsService } from "../services/accountsSetsService.js";
import { accountsService, validateAccountPayload } from "../services/accountsService.js";
import { createInlineCreateConfig, onEntityCreated } from "../services/inlineCreateRegistry.js";
import { createDuplicateWarningBanner } from "../components/duplicateWarningBanner.js";
import { createSearchableSelect } from "../components/searchableSelect.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة الحسابات (Accounts Management Screen).
 */
export function createAccountsPage(container) {
  const state = {
    accounts: [],
    accountSets: [],
    loading: true,
    error: null,
  };

  const accountSetFilterOptions = [];
  const accountSetSelectOptions = [];

  const unsubEntityCreated = onEntityCreated((evt) => {
    if (!container.isConnected) {
      unsubEntityCreated();
      return;
    }
    const type = evt?.type || evt?.entity;
    const rec = evt?.record;
    if (type === "accountSet" && rec?.id) {
      if (!state.accountSets.some((s) => s.id === rec.id)) {
        state.accountSets.push(rec);
        syncAccountSetOptions();
      }
    }
  });

  function getAccountSetName(account) {
    if (!account) return "—";
    if (account.expand?.account_set?.name) return account.expand.account_set.name;
    const found = state.accountSets.find((s) => s.id === account.account_set);
    return found ? found.name : "—";
  }

  function syncAccountSetOptions() {
    accountSetFilterOptions.length = 0;
    accountSetSelectOptions.length = 0;

    for (const accountSet of state.accountSets) {
      accountSetFilterOptions.push({ value: accountSet.id, label: accountSet.name });
      if (accountSet.is_active !== false) {
        accountSetSelectOptions.push({ value: accountSet.id, label: accountSet.name });
      }
    }
  }

  async function loadAccounts() {
    const savedY = window.scrollY;
    const isInitialLoad = state.accounts.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      const [accounts, accountSets] = await Promise.all([
        accountsService.list(),
        accountsSetsService.list(),
      ]);
      state.accounts = accounts;
      state.accountSets = accountSets;
      syncAccountSetOptions();
    } catch (err) {
      state.error = err.message || "تعذر تحميل بيانات الحسابات.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const accountColumns = [
    {
      key: "name",
      label: "اسم الحساب",
      type: "text",
      required: true,
      unique: true,
      aliases: ["الاسم", "الحساب", "اسم الحساب", "name", "account", "title"],
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (account) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: account.name }),
          !account.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطل" }) : null,
        ]),
    },
    {
      key: "account_set",
      label: "فئة الحساب",
      type: "enum",
      required: true,
      aliases: ["الفئة", "فئة الحساب", "التصنيف", "account_set", "category", "set"],
      accessor: (account) => getAccountSetName(account),
      filterValue: (account) => account.account_set,
      sortValue: (account) => getAccountSetName(account),
      exportValue: (account) => getAccountSetName(account),
      filterOptions: accountSetFilterOptions,
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (account) =>
        el("span", { className: "item-badge-chip", text: getAccountSetName(account) }),
    },
    {
      key: "contact_name",
      label: "اسم المسؤول",
      type: "text",
      required: false,
      aliases: ["المسؤول", "اسم المسؤول", "جهة الاتصال", "contact_name", "contact", "manager"],
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (account) =>
        account.contact_name
          ? el("span", { text: account.contact_name })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "phone",
      label: "رقم الهاتف",
      type: "text",
      required: false,
      aliases: ["الهاتف", "رقم الهاتف", "الموبايل", "التليفون", "phone", "mobile", "tel"],
      sortable: true,
      filterable: true,
      searchable: true,
      renderCell: (account) =>
        account.phone
          ? el("span", { className: "ltr-num", text: account.phone })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "address",
      label: "العنوان",
      type: "text",
      required: false,
      aliases: ["العنوان", "المقر", "address", "location"],
      sortable: true,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
      renderCell: (account) =>
        account.address
          ? el("span", { className: "item-set-notes-text", text: account.address })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "notes",
      label: "الملاحظات",
      type: "text",
      aliases: ["ملاحظات", "الوصف", "ملاحظة", "notes", "note", "description", "remarks"],
      sortable: true,
      filterable: true,
      searchable: true,
      detailFullWidth: true,
      renderCell: (account) =>
        account.notes
          ? el("span", { className: "item-set-notes-text", text: account.notes })
          : el("span", { className: "item-set-notes-empty", text: "—" }),
    },
    {
      key: "is_active",
      label: "الحالة",
      type: "boolean",
      aliases: ["نشط", "نشطة", "مفعل", "active", "is_active", "status", "enabled"],
      defaultValue: true,
      hideInTable: true,
      hideInCard: true,
      detailVisible: false,
      quickFilter: true,
      quickFilterAllLabel: "كل الحالات",
      sortable: true,
      filterable: true,
      searchable: false,
      exportLabels: ["نشط", "معطل"],
      filterOptions: [
        { value: true, label: "النشطة فقط" },
        { value: false, label: "المعطلة فقط" },
      ],
    },
  ];

  function openAccountFormModal(existingAccount = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingAccount);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, accountColumns) : null;
    const initialData = isEdit ? existingAccount : isDuplicate ? duplicateInfo.draft : null;
    const uniqueOriginals = new Map(
      (duplicateInfo?.skippedUnique || []).map((entry) => [entry.key, entry.originalValue])
    );

    let submitting = false;
    let keepOpenAfterSave = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const duplicateBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ من "${duplicateFrom.name}": تم نسخ فئة الحساب والبيانات المشتركة، وتفريغ الاسم لتفادي التكرار.`,
        })
      : null;

    const nameInput = el("input", {
      className: `input ${isDuplicate ? "input-needs-unique" : ""}`.trim(),
      type: "text",
      placeholder: isDuplicate
        ? `أدخل اسماً جديداً (الأصل: ${uniqueOriginals.get("name") || ""})`
        : "مثال: مزارع النيل لتوريد الألبان",
      value: initialData?.name || "",
      maxLength: 120,
      required: true,
    });
    if (isDuplicate) {
      nameInput.addEventListener("input", () => {
        nameInput.classList.toggle("input-needs-unique", !normalizeText(nameInput.value));
      });
    }

    const dupBanner = createDuplicateWarningBanner({
      input: nameInput,
      getExistingRecords: () => state.accounts,
      excludeId: existingAccount?.id || null,
      getMeta: (acc) => getAccountSetName(acc),
    });

    const availableSets = state.accountSets.filter(
      (s) => s.is_active !== false || s.id === initialData?.account_set
    );
    const toSetOptions = () =>
      availableSets.map((s) => ({
        value: s.id,
        label: s.is_active === false ? `${s.name} (معطلة)` : s.name,
      }));
    const accountSetCombo = createSearchableSelect({
      options: toSetOptions(),
      value: initialData?.account_set || "",
      placeholder: "اختر فئة الحساب...",
      searchPlaceholder: "ابحث عن فئة...",
      required: true,
      ariaLabel: "فئة الحساب",
      inlineCreate: createInlineCreateConfig({
        entity: "accountSet",
        getContext: () => ({ accountSets: state.accountSets }),
        onCreated: ({ record, select }) => {
          if (!state.accountSets.some((s) => s.id === record.id)) state.accountSets.push(record);
          if (!availableSets.some((s) => s.id === record.id)) availableSets.push(record);
          syncAccountSetOptions();
          select.setOptions(toSetOptions(), { value: record.id });
        },
      }),
    });

    const contactNameInput = el("input", {
      className: "input",
      type: "text",
      placeholder: "مثال: أحمد عبد الرحمن",
      value: initialData?.contact_name || "",
      maxLength: 120,
    });

    const phoneInput = el("input", {
      className: "input ltr-num",
      type: "text",
      placeholder: "مثال: 01012345678",
      value: initialData?.phone || "",
      maxLength: 40,
    });

    const addressInput = el("input", {
      className: "input",
      type: "text",
      placeholder: "مثال: المنطقة الصناعية - العاشر من رمضان",
      value: initialData?.address || "",
      maxLength: 250,
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات تكميلية اختيارية حول الحساب وشروط التعامل",
    });
    notesInput.value = initialData?.notes || "";

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة حساب جديد";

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
          text: "حفظ وإضافة آخر",
        })
      : null;
    if (saveAndAnotherBtn) {
      setTooltip(saveAndAnotherBtn, "حفظ هذا الحساب والبدء فوراً في إضافة حساب آخر", "Ctrl+Shift+Enter");
    }

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          name: nameInput.value,
          account_set: accountSetCombo.getValue(),
          contact_name: contactNameInput.value,
          phone: phoneInput.value,
          address: addressInput.value,
          is_active: isEdit
            ? Boolean(existingAccount.is_active)
            : isDuplicate
              ? duplicateFrom.is_active !== false
              : true,
          notes: notesInput.value,
        };

        const validationError = validateAccountPayload(payload, state.accounts, existingAccount?.id || null);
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
            await accountsService.update(existingAccount.id, payload);
            showToast("تم تحديث بيانات الحساب بنجاح.", "success");
            close();
          } else {
            await accountsService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من الحساب بنجاح." : "تمت إضافة الحساب الجديد بنجاح.",
              "success"
            );
            if (keepOpenAfterSave) {
              keepOpenAfterSave = false;
              submitting = false;
              saveBtn.disabled = false;
              if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
              saveBtn.textContent = submitLabel;
              nameInput.value = "";
              dupBanner.checkNow();
              contactNameInput.value = "";
              phoneInput.value = "";
              addressInput.value = "";
              nameInput.focus({ preventScroll: true });
              await loadAccounts();
              return;
            }
            close();
          }
          await loadAccounts();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ الحساب.";
          errorBanner.hidden = false;
          submitting = false;
          saveBtn.disabled = false;
          if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = false;
          saveBtn.textContent = submitLabel;
        }
      },
    }, [
      duplicateBanner ? el("div", { className: "form-field form-field--full" }, [duplicateBanner]) : null,
      el("div", { className: "form-field form-field--full" }, [errorBanner]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "اسم الحساب",
          el("span", { className: "form-required", text: "*" }),
        ]),
        nameInput,
        dupBanner.element,
        isDuplicate && uniqueOriginals.get("name")
          ? el("span", { className: "form-help form-help--unique", text: `حقل فريد — الأصل: ${uniqueOriginals.get("name")}` })
          : null,
      ]),
      el("div", { className: "form-field" }, [
        el("label", { className: "form-label" }, [
          "فئة الحساب",
          el("span", { className: "form-required", text: "*" }),
        ]),
        accountSetCombo.element,
      ]),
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
        ? `تعديل حساب: ${existingAccount.name}`
        : isDuplicate
          ? `نسخ حساب: ${duplicateFrom.name}`
          : "إضافة حساب جديد",
      variant: "form",
      eyebrow: "دليل الحسابات",
      body: [form],
      footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => {
        dupBanner.destroy();
        accountSetCombo.destroy();
      },
    });

    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(account) {
    try {
      await accountsService.toggleActive(account);
      showToast(
        account.is_active ? `تم تعطيل الحساب "${account.name}".` : `تم تفعيل الحساب "${account.name}".`,
        "success"
      );
      await loadAccounts();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة الحساب.", "error");
    }
  }

  async function handleDeleteAccount(account) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف الحساب",
      message: `هل أنت متأكد من حذف الحساب "${account.name}" نهائياً؟`,
      confirmText: "نعم، احذف الحساب",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await accountsService.remove(account.id);
      showToast(`تم حذف الحساب "${account.name}" بنجاح.`, "success");
      await loadAccounts();
    } catch (err) {
      showToast(err.message || "تعذر حذف الحساب.", "error");
    }
  }

  function renderKpis() {
    const total = state.accounts.length;
    const activeCount = state.accounts.filter((a) => a.is_active).length;
    const inactiveCount = total - activeCount;
    const activePercent = total > 0 ? (activeCount / total) * 100 : 0;
    const inactivePercent = total > 0 ? (inactiveCount / total) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "إجمالي الحسابات",
          value: formatNumber(total, 0),
          hint: "كافة الحسابات وجهات التعامل المسجلة في الدليل",
          icon: "cards",
          tone: "teal",
        },
        {
          label: "الحسابات النشطة",
          value: formatNumber(activeCount, 0),
          hint: "متاحة في القيود والمشتريات والمبيعات",
          icon: "checkCircle",
          tone: "green",
          percent: activePercent,
        },
        {
          label: "الحسابات المعطلة",
          value: formatNumber(inactiveCount, 0),
          hint: "موقوفة مؤقتاً عن الحركات الجديدة",
          icon: "power",
          tone: "amber",
          percent: inactivePercent,
        },
      ],
      { ariaLabel: "ملخص الحسابات" }
    );
  }

  const dataTable = createDataTable({
    id: "accounts",
    title: "دليل الحسابات",
    icon: "cards",
    itemLabel: "حساب مسجل",
    searchPlaceholder: "ابحث باسم الحساب أو الفئة أو المسؤول أو الهاتف... (اضغط /)",
    searchInputId: "accounts-search-input",
    defaultSort: null,
    columns: accountColumns,
    isRowInactive: (account) => !account.is_active,
    detailTitle: (account) => account.name,
    detailMeta: (account) => {
      const setName = getAccountSetName(account);
      return `دليل الحسابات • ${setName && setName !== "—" ? setName : "بدون فئة"}`;
    },
    detailFields: (account) => [
      { label: "اسم الحساب", value: el("strong", { text: account.name }) },
      { label: "فئة الحساب", value: getAccountSetName(account) },
      { label: "اسم المسؤول", value: account.contact_name || "—" },
      {
        label: "رقم الهاتف",
        value: account.phone
          ? el("span", { className: "ltr-num", text: account.phone })
          : "—",
      },
      { label: "العنوان", value: account.address || "—", fullWidth: true },
      { label: "الملاحظات", value: account.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(account.created) },
      { label: "آخر تحديث", value: formatDateTime(account.updated) },
    ],
    getRowActions: (account) => [
      {
        id: "edit",
        label: "تعديل البيانات",
        icon: "edit",
        onSelect: () => openAccountFormModal(account),
      },
      {
        id: "duplicate",
        label: "نسخ إلى حساب جديد",
        icon: "copy",
        onSelect: () => openAccountFormModal(null, { duplicateFrom: account }),
      },
      {
        id: "toggle",
        label: account.is_active ? "تعطيل الحساب" : "تفعيل الحساب",
        icon: "power",
        onSelect: () => handleToggleActive(account),
      },
      {
        id: "delete",
        label: "حذف الحساب",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteAccount(account),
      },
    ],
    renderCard: (account, { actionMenuButton, cardCheckbox, isInactive, isSelected }) =>
      el("article", {
        className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: isInactive ? "حساب معطل — اضغط لعرض التفاصيل" : "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: account.name }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          el("div", { className: "item-card-meta" }, [
            el("span", { className: "item-badge-chip", text: getAccountSetName(account) }),
            account.contact_name
              ? el("span", { className: "item-weight-pill" }, [
                  el("span", { text: "المسؤول: " }),
                  el("strong", { text: account.contact_name }),
                ])
              : null,
            account.phone
              ? el("span", { className: "item-weight-pill" }, [
                  el("span", { text: "الهاتف: " }),
                  el("strong", { className: "ltr-num", text: account.phone }),
                ])
              : null,
          ]),
          account.address
            ? el("p", { className: "item-set-notes", text: `العنوان: ${account.address}` })
            : null,
          account.notes
            ? el("p", { className: "item-set-notes", text: account.notes })
            : (!account.address
                ? el("p", { className: "item-set-notes item-set-notes--empty", text: "لا توجد ملاحظات مسجلة" })
                : null),
        ]),
        el("div", { className: "data-card-footer" }, [
          el("span", {
            className: `card-status-pill ${isInactive ? "card-status-pill--inactive" : "card-status-pill--active"}`,
          }, [
            el("span", { className: "card-status-dot", "aria-hidden": "true" }),
            el("span", { text: isInactive ? "معطل" : "نشط" }),
          ]),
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
        { key: "name", label: "اسم الحساب", type: "text", unique: true, maxLength: 120 },
        { key: "account_set", label: "فئة الحساب", type: "enum", options: accountSetSelectOptions },
        { key: "contact_name", label: "اسم المسؤول", type: "text", maxLength: 120 },
        { key: "phone", label: "رقم الهاتف", type: "text", maxLength: 40 },
        { key: "address", label: "العنوان", type: "text", maxLength: 250 },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "الحساب نشط ومتاح للاستخدام في النظام",
        },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateAccountPayload({ ...target, ...patch }, state.accounts, target.id);
        }
        if ("contact_name" in patch && normalizeText(patch.contact_name).length > 120) {
          return "اسم المسؤول يجب ألا يتجاوز 120 حرفاً.";
        }
        if ("phone" in patch && normalizeText(patch.phone).length > 40) {
          return "رقم الهاتف يجب ألا يتجاوز 40 حرفاً.";
        }
        if ("address" in patch && normalizeText(patch.address).length > 250) {
          return "العنوان يجب ألا يتجاوز 250 حرفاً.";
        }
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const account of selectedRows) {
          try {
            await accountsService.update(account.id, {
              name: "name" in patch ? patch.name : account.name,
              account_set: "account_set" in patch ? patch.account_set : account.account_set,
              contact_name: "contact_name" in patch ? patch.contact_name : (account.contact_name || ""),
              phone: "phone" in patch ? patch.phone : (account.phone || ""),
              address: "address" in patch ? patch.address : (account.address || ""),
              is_active: "is_active" in patch ? Boolean(patch.is_active) : Boolean(account.is_active),
              notes: "notes" in patch ? patch.notes : (account.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadAccounts();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث الحسابات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} حساب وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} حساب بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const account of selectedRows) {
        try {
          await accountsService.remove(account.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadAccounts();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} حساب وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} حساب بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "accounts",
      sheetName: "دليل الحسابات",
      importTitle: "استيراد الحسابات من Excel",
      templateRows: [
        {
          name: "مزارع النيل لتوريد الألبان",
          account_set: state.accountSets[0]?.id || "",
          contact_name: "أحمد عبد الرحمن",
          phone: "01012345678",
          address: "طريق مصر الإسكندرية الزراعي",
          notes: "مثال لحساب مورد",
          is_active: true,
        },
        {
          name: "أسواق الخير للمواد الغذائية",
          account_set: state.accountSets[0]?.id || "",
          contact_name: "خالد منصور",
          phone: "01234567890",
          address: "شارع التحرير - الدقي",
          notes: "مثال لحساب عميل",
          is_active: true,
        },
      ],
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name);
        return list.find((a) => nameNorm && normalizeText(a.name) === nameNorm);
      },
      validateRecord: (record, list, editingId) => validateAccountPayload(record, list, editingId),
      onCreateRow: (record) => accountsService.create(record),
      onUpdateRow: (id, record) => accountsService.update(id, record),
      onImportComplete: () => loadAccounts(),
      missingEntities: {
        getSources: () => ({
          accounts: state.accounts,
          accountSets: state.accountSets,
        }),
        fields: [
          { key: "account_set", label: "فئة الحساب", entity: "accountSet" },
        ],
        onEntitiesResolved: () => syncAccountSetOptions(),
      },
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — الحسابات",
      missingEntities: {
        getSources: () => ({
          accounts: state.accounts,
          accountSets: state.accountSets,
        }),
        fields: [
          { key: "account_set", label: "فئة الحساب", entity: "accountSet" },
        ],
        onEntitiesResolved: () => syncAccountSetOptions(),
      },
      fields: [
        { key: "name", label: "اسم الحساب", type: "text", required: true, unique: true, maxLength: 120, placeholder: "مثال: مزارع النيل" },
        {
          key: "account_set",
          label: "فئة الحساب",
          type: "enum",
          required: true,
          options: accountSetSelectOptions,
          placeholder: "اختر فئة الحساب...",
          carryOver: true,
          inlineCreate: createInlineCreateConfig({
            entity: "accountSet",
            getContext: () => ({ accountSets: state.accountSets }),
            onCreated: ({ record, select }) => {
              if (!record?.id) return;
              if (!state.accountSets.some((s) => s.id === record.id)) state.accountSets.push(record);
              syncAccountSetOptions();
              select?.setValue(record.id, { emit: true });
            },
          }),
        },
        { key: "contact_name", label: "اسم المسؤول", type: "text", maxLength: 120, placeholder: "اسم المسؤول" },
        { key: "phone", label: "رقم الهاتف", type: "text", maxLength: 40, placeholder: "010..." },
        { key: "address", label: "العنوان", type: "text", maxLength: 250, placeholder: "العنوان" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
      ],
      validate: (record, allRows) => validateAccountPayload(record, allRows, null),
      onCreateRow: (record) => accountsService.create(record),
      onComplete: () => loadAccounts(),
    },
    primaryAction: {
      label: "إضافة حساب جديد",
      icon: "plus",
      onClick: () => openAccountFormModal(null),
    },
    onRefresh: () => loadAccounts(),
    emptyTitle: "لا توجد حسابات مسجلة حتى الآن. ابدأ بإضافة أول حساب.",
    emptyFilteredTitle: "لا توجد حسابات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول حساب",
    onCreateEmpty: () => openAccountFormModal(null),
    onRetry: () => loadAccounts(),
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
      dataTable.setData(state.accounts, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadAccounts();
    },
    destroy() {
      dataTable.destroy();
    },
  };
}
