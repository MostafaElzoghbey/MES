import { el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatDateTime, formatNumber, normalizeText } from "../utils/format.js";
import { buildDuplicateDraft } from "../utils/tableEngine.js";
import { accountsSetsService, validateAccountSetPayload } from "../services/accountsSetsService.js";
import { createDuplicateWarningBanner } from "../components/duplicateWarningBanner.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { setTooltip } from "../components/tooltip.js";
import { showToast } from "../components/toast.js";
import { createDataTable } from "../components/dataTable.js";
import { renderKpiGrid } from "../components/kpiGrid.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";

/**
 * شاشة إدارة فئات الحسابات (Accounts Sets Management Screen).
 */
export function createAccountsSetsPage(container) {
  const state = {
    accountSets: [],
    loading: true,
    error: null,
  };

  async function loadAccountsSets() {
    const savedY = window.scrollY;
    const isInitialLoad = state.accountSets.length === 0;
    state.loading = true;
    state.error = null;

    if (isInitialLoad) {
      dataTable.setLoading(true);
    }

    try {
      state.accountSets = await accountsSetsService.list();
    } catch (err) {
      state.error = err.message || "تعذر تحميل فئات الحسابات.";
    } finally {
      state.loading = false;
      render();
      if (savedY > 0) {
        window.scrollTo({ top: savedY, behavior: "instant" });
      }
    }
  }

  const accountSetColumns = [
    {
      key: "name",
      label: "اسم فئة الحساب",
      type: "text",
      required: true,
      unique: true,
      aliases: ["الاسم", "الفئة", "فئة الحساب", "الحساب", "name", "account", "category", "title"],
      sortable: true,
      filterable: true,
      searchable: true,
      primary: true,
      renderCell: (accountSet) =>
        el("div", { className: "table-primary-cell" }, [
          el("strong", { text: accountSet.name }),
          !accountSet.is_active ? el("span", { className: "badge badge-inactive-inline", text: "معطلة" }) : null,
        ]),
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
      renderCell: (accountSet) =>
        accountSet.notes
          ? el("span", { className: "account-set-notes-text", text: accountSet.notes })
          : el("span", { className: "account-set-notes-empty", text: "—" }),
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
      exportLabels: ["نشطة", "معطلة"],
      filterOptions: [
        { value: true, label: "النشطة فقط" },
        { value: false, label: "المعطلة فقط" },
      ],
    },
    {
      key: "is_stock_holding",
      label: "يحمل مخزوناً",
      type: "boolean",
      defaultValue: false,
      aliases: ["يحمل مخزونًا", "يحمل مخزوناً", "مخزنية", "stock_holding", "is_stock_holding"],
      hideInTable: true,
      hideInCard: true,
      sortable: true,
      filterable: true,
      searchable: false,
      exportLabels: ["يحمل مخزوناً", "لا يحمل مخزوناً"],
      filterOptions: [
        { value: true, label: "يحمل مخزوناً فقط" },
        { value: false, label: "لا يحمل مخزوناً فقط" },
      ],
    },
  ];

  function openAccountSetFormModal(existingAccountSet = null, { duplicateFrom = null } = {}) {
    const isEdit = Boolean(existingAccountSet);
    const isDuplicate = Boolean(!isEdit && duplicateFrom);
    const duplicateInfo = isDuplicate ? buildDuplicateDraft(duplicateFrom, accountSetColumns) : null;
    const initialData = isEdit ? existingAccountSet : isDuplicate ? duplicateInfo.draft : null;
    const uniqueOriginals = new Map(
      (duplicateInfo?.skippedUnique || []).map((item) => [item.key, item.originalValue])
    );

    let submitting = false;
    let keepOpenAfterSave = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const duplicateBanner = isDuplicate
      ? el("div", {
          className: "bulk-info-banner",
          text: `نسخ من "${duplicateFrom.name}": تم نسخ البيانات المشتركة تلقائياً، وتفريغ الحقول الفريدة لتفادي التكرار.`,
        })
      : null;

    const nameInput = el("input", {
      className: `input ${isDuplicate ? "input-needs-unique" : ""}`.trim(),
      type: "text",
      placeholder: isDuplicate
        ? `أدخل اسماً جديداً (الأصل: ${uniqueOriginals.get("name") || ""})`
        : "مثال: الأصول",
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
      getExistingRecords: () => state.accountSets,
      excludeId: existingAccountSet?.id || null,
    });

    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول فئة الحساب",
    });
    notesInput.value = initialData?.notes || "";

    const stockHoldingInput = el("input", {
      type: "checkbox",
      checked: Boolean(initialData?.is_stock_holding),
    });

    const submitLabel = isEdit
      ? "حفظ التعديلات"
      : isDuplicate
        ? "حفظ النسخة الجديدة"
        : "إضافة فئة حساب جديدة";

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
      setTooltip(saveAndAnotherBtn, "حفظ هذه الفئة والبدء فوراً في إضافة فئة أخرى", "Ctrl+Shift+Enter");
    }

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          name: nameInput.value,
          is_active: isEdit
            ? Boolean(existingAccountSet.is_active)
            : isDuplicate
              ? duplicateFrom.is_active !== false
              : true,
          is_stock_holding: Boolean(stockHoldingInput.checked),
          notes: notesInput.value,
        };

        const validationError = validateAccountSetPayload(payload, state.accountSets, existingAccountSet?.id || null);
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
            await accountsSetsService.update(existingAccountSet.id, payload);
            showToast("تم تحديث بيانات فئة الحساب بنجاح.", "success");
            close();
          } else {
            await accountsSetsService.create(payload);
            showToast(
              isDuplicate ? "تم إنشاء نسخة جديدة من الفئة بنجاح." : "تمت إضافة فئة الحساب الجديدة بنجاح.",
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
              nameInput.focus({ preventScroll: true });
              await loadAccountsSets();
              return;
            }
            close();
          }
          await loadAccountsSets();
        } catch (err) {
          keepOpenAfterSave = false;
          errorBanner.textContent = err.message || "تعذر حفظ فئة الحساب.";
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
          "اسم فئة الحساب",
          el("span", { className: "form-required", text: "*" }),
        ]),
        nameInput,
        dupBanner.element,
        isDuplicate && uniqueOriginals.get("name")
          ? el("span", { className: "form-help form-help--unique", text: `حقل فريد — الأصل: ${uniqueOriginals.get("name")}` })
          : null,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "form-label", text: "ملاحظات" }),
        notesInput,
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "op-sets-checklist__item" }, [
          stockHoldingInput,
          el("span", { text: "فئة تحمل مخزوناً (تخضع لفحص توافر الرصيد عند الصرف)" }),
        ]),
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
        ? `تعديل فئة: ${existingAccountSet.name}`
        : isDuplicate
          ? `نسخ فئة: ${duplicateFrom.name}`
          : "إضافة فئة حساب جديدة",
      variant: "form",
      eyebrow: "فئات الحسابات",
      body: [form],
      footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
      onClose: () => dupBanner.destroy(),
    });

    nameInput.focus({ preventScroll: true });
  }

  async function handleToggleActive(accountSet) {
    try {
      await accountsSetsService.toggleActive(accountSet);
      showToast(
        accountSet.is_active ? `تم تعطيل فئة "${accountSet.name}".` : `تم تفعيل فئة "${accountSet.name}".`,
        "success"
      );
      await loadAccountsSets();
    } catch (err) {
      showToast(err.message || "تعذر تغيير حالة الفئة.", "error");
    }
  }

  async function handleDeleteAccountSet(accountSet) {
    const confirmed = await confirmDialog({
      title: "تأكيد حذف الفئة",
      message: `هل أنت متأكد من حذف فئة "${accountSet.name}" نهائياً؟`,
      confirmText: "نعم، احذف الفئة",
      cancelText: "تراجع",
      danger: true,
    });

    if (!confirmed) return;

    try {
      await accountsSetsService.remove(accountSet.id);
      showToast(`تم حذف فئة "${accountSet.name}" بنجاح.`, "success");
      await loadAccountsSets();
    } catch (err) {
      showToast(err.message || "تعذر حذف الفئة.", "error");
    }
  }

  function renderKpis() {
    const total = state.accountSets.length;
    const activeCount = state.accountSets.filter((s) => s.is_active).length;
    const inactiveCount = total - activeCount;
    const activePercent = total > 0 ? (activeCount / total) * 100 : 0;
    const inactivePercent = total > 0 ? (inactiveCount / total) * 100 : 0;

    return renderKpiGrid(
      [
        {
          label: "إجمالي فئات الحسابات",
          value: formatNumber(total, 0),
          hint: "كافة الفئات المعرّفة في الدليل",
          icon: "cards",
          tone: "teal",
        },
        {
          label: "الفئات النشطة",
          value: formatNumber(activeCount, 0),
          hint: "متاحة للاختيار في الحسابات والقيود",
          icon: "checkCircle",
          tone: "green",
          percent: activePercent,
        },
        {
          label: "الفئات المعطلة",
          value: formatNumber(inactiveCount, 0),
          hint: "موقوفة مؤقتاً عن الاستخدام الجديد",
          icon: "power",
          tone: "amber",
          percent: inactivePercent,
        },
      ],
      { ariaLabel: "ملخص فئات الحسابات" }
    );
  }

  const dataTable = createDataTable({
    id: "accountsSets",
    title: "دليل فئات الحسابات",
    icon: "cards",
    itemLabel: "فئة حساب مسجلة",
    searchPlaceholder: "ابحث باسم فئة الحساب أو الملاحظة... (اضغط /)",
    searchInputId: "accounts-sets-search-input",
    defaultSort: null,
    columns: accountSetColumns,
    isRowInactive: (accountSet) => !accountSet.is_active,
    detailTitle: (accountSet) => accountSet.name,
    detailMeta: () => "فئات الحسابات",
    detailFields: (accountSet) => [
      { label: "اسم فئة الحساب", value: el("strong", { text: accountSet.name }) },
      { label: "الملاحظات", value: accountSet.notes || "لا توجد ملاحظات مسجلة", fullWidth: true },
      { label: "تاريخ الإضافة", value: formatDateTime(accountSet.created) },
      { label: "آخر تحديث", value: formatDateTime(accountSet.updated) },
    ],
    getRowActions: (accountSet) => [
      {
        id: "edit",
        label: "تعديل البيانات",
        icon: "edit",
        onSelect: () => openAccountSetFormModal(accountSet),
      },
      {
        id: "duplicate",
        label: "نسخ إلى سجل جديد",
        icon: "copy",
        onSelect: () => openAccountSetFormModal(null, { duplicateFrom: accountSet }),
      },
      {
        id: "toggle",
        label: accountSet.is_active ? "تعطيل الفئة" : "تفعيل الفئة",
        icon: "power",
        onSelect: () => handleToggleActive(accountSet),
      },
      {
        id: "delete",
        label: "حذف الفئة",
        icon: "trash",
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteAccountSet(accountSet),
      },
    ],
    renderCard: (accountSet, { actionMenuButton, cardCheckbox, isInactive, isSelected }) =>
      el("article", {
        className: `data-card ${isInactive ? "data-card--inactive" : ""} ${isSelected ? "data-card--selected" : ""}`.trim(),
        title: isInactive ? "فئة معطلة — اضغط لعرض التفاصيل" : "اضغط لعرض التفاصيل والتعديل",
      }, [
        el("div", { className: "data-card-head" }, [
          el("div", { className: "data-card-head-main" }, [
            cardCheckbox,
            el("div", { className: "data-card-title-block" }, [
              el("div", { className: "data-card-title-row" }, [
                el("strong", { className: "data-card-title", text: accountSet.name }),
              ]),
            ]),
          ]),
          el("div", { className: "data-card-menu" }, [actionMenuButton]),
        ]),
        el("div", { className: "data-card-body" }, [
          accountSet.notes
            ? el("p", { className: "account-set-notes", text: accountSet.notes })
            : el("p", { className: "account-set-notes account-set-notes--empty", text: "لا توجد ملاحظات مسجلة" }),
        ]),
        el("div", { className: "data-card-footer" }, [
          el("span", {
            className: `card-status-pill ${isInactive ? "card-status-pill--inactive" : "card-status-pill--active"}`,
          }, [
            el("span", { className: "card-status-dot", "aria-hidden": "true" }),
            el("span", { text: isInactive ? "معطلة" : "نشطة" }),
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
        { key: "name", label: "اسم فئة الحساب", type: "text", unique: true, maxLength: 120 },
        { key: "notes", label: "الملاحظات", type: "text", multiline: true, maxLength: 500, placeholder: "ملاحظات مشتركة..." },
        {
          key: "is_active",
          label: "حالة التفعيل",
          type: "boolean",
          checkboxLabel: "الفئة نشطة ومتاحة للاستخدام في الحسابات والقيود",
        },
        {
          key: "is_stock_holding",
          label: "يحمل مخزوناً",
          type: "boolean",
          checkboxLabel: "الفئة تحمل مخزوناً (تخضع لفحص توافر الرصيد عند الصرف)",
        },
      ],
      validate: (patch, selectedRows) => {
        if (selectedRows.length === 1) {
          const target = selectedRows[0];
          return validateAccountSetPayload({ ...target, ...patch }, state.accountSets, target.id);
        }
        if ("notes" in patch && normalizeText(patch.notes).length > 500) {
          return "الملاحظات يجب ألا تتجاوز 500 حرف.";
        }
        return null;
      },
      onSave: async ({ selectedRows, patch }) => {
        let updated = 0;
        let failed = 0;
        for (const accountSet of selectedRows) {
          try {
            await accountsSetsService.update(accountSet.id, {
              name: "name" in patch ? patch.name : accountSet.name,
              is_active: "is_active" in patch ? Boolean(patch.is_active) : Boolean(accountSet.is_active),
              is_stock_holding:
                "is_stock_holding" in patch ? Boolean(patch.is_stock_holding) : Boolean(accountSet.is_stock_holding),
              notes: "notes" in patch ? patch.notes : (accountSet.notes || ""),
            });
            updated++;
          } catch (_) {
            failed++;
          }
        }
        await loadAccountsSets();
        if (failed > 0 && updated === 0) {
          throw new Error("تعذر تحديث الفئات المحددة.");
        }
        showToast(
          failed > 0
            ? `تم تحديث ${formatNumber(updated, 0)} فئة وفشل ${formatNumber(failed, 0)}.`
            : `تم تحديث ${formatNumber(updated, 0)} فئة بنجاح.`,
          failed > 0 ? "warning" : "success"
        );
      },
    },
    onBulkDelete: async (selectedRows) => {
      let deleted = 0;
      let failed = 0;
      for (const accountSet of selectedRows) {
        try {
          await accountsSetsService.remove(accountSet.id);
          deleted++;
        } catch (_) {
          failed++;
        }
      }
      await loadAccountsSets();
      showToast(
        failed > 0
          ? `تم حذف ${formatNumber(deleted, 0)} فئة وتعذر حذف ${formatNumber(failed, 0)}.`
          : `تم حذف ${formatNumber(deleted, 0)} فئة بنجاح.`,
        failed > 0 && deleted === 0 ? "error" : "success"
      );
    },
    excel: {
      filePrefix: "accountsSets",
      sheetName: "فئات الحسابات",
      importTitle: "استيراد فئات الحسابات من Excel",
      templateRows: [
        { name: "الأصول", notes: "الحسابات المتعلقة بالممتلكات والموارد", is_active: true },
        { name: "المصروفات", notes: "التكاليف التشغيلية والإدارية", is_active: true },
      ],
      findExisting: (record, list) => {
        const nameNorm = normalizeText(record.name);
        return list.find((s) => nameNorm && normalizeText(s.name) === nameNorm);
      },
      validateRecord: (record, list, editingId) => validateAccountSetPayload(record, list, editingId),
      onCreateRow: (record) => accountsSetsService.create(record),
      onUpdateRow: (id, record) => accountsSetsService.update(id, record),
      onImportComplete: () => loadAccountsSets(),
    },
    quickEntry: {
      gridTitle: "إدخال سريع متعدد — فئات الحسابات",
      fields: [
        { key: "name", label: "اسم فئة الحساب", type: "text", required: true, unique: true, maxLength: 120, placeholder: "مثال: الأصول" },
        { key: "notes", label: "الملاحظات", type: "text", maxLength: 500, placeholder: "ملاحظات اختيارية", carryOver: true },
        { key: "is_stock_holding", label: "يحمل مخزوناً", type: "boolean", defaultValue: false },
      ],
      validate: (record, allRows) => validateAccountSetPayload(record, allRows, null),
      onCreateRow: (record) => accountsSetsService.create(record),
      onComplete: () => loadAccountsSets(),
    },
    primaryAction: {
      label: "إضافة فئة جديدة",
      icon: "plus",
      onClick: () => openAccountSetFormModal(null),
    },
    onRefresh: () => loadAccountsSets(),
    emptyTitle: "لا توجد فئات حسابات مسجلة حتى الآن. ابدأ بإضافة أول فئة حساب.",
    emptyFilteredTitle: "لا توجد فئات مطابقة لخيارات البحث أو التصفية الحالية.",
    emptyActionLabel: "إضافة أول فئة",
    onCreateEmpty: () => openAccountSetFormModal(null),
    onRetry: () => loadAccountsSets(),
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
      dataTable.setData(state.accountSets, {
        loading: state.loading,
        error: state.error,
      });
    });
  }

  return {
    mount() {
      ensureSlots();
      loadAccountsSets();
    },
    destroy() {
      dataTable.destroy();
    },
  };
}
