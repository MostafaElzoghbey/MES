import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatNumber, normalizeText } from "../utils/format.js";
import { unitsService, validateUnitPayload } from "../services/unitsService.js";
import { confirmDialog, openModal } from "../components/modal.js";
import { showToast } from "../components/toast.js";

/**
 * شاشة إدارة وحدات القياس (Units Management Screen).
 */
export function createUnitsPage(container) {
  const state = {
    units: [],
    loading: true,
    error: null,
    search: "",
    statusFilter: "all",
  };

  function getOrderedUnits(list) {
    return [...list].sort((a, b) => a.name.localeCompare(b.name, "ar"));
  }

  function getFilteredUnits() {
    const q = normalizeText(state.search).toLowerCase();
    const filtered = state.units.filter((unit) => {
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

  function openUnitFormModal(existingUnit = null) {
    const isEdit = Boolean(existingUnit);
    let submitting = false;

    const errorBanner = el("div", { className: "form-error", hidden: true });
    const nameInput = el("input", {
      className: "input",
      type: "text",
      placeholder: "مثال: كيلوجرام",
      value: existingUnit?.name || "",
      maxLength: 80,
      required: true,
    });
    const symbolInput = el("input", {
      className: "input",
      type: "text",
      placeholder: "مثال: كجم",
      value: existingUnit?.symbol || "",
      maxLength: 20,
      required: true,
    });
    const isActiveCheckbox = el("input", {
      type: "checkbox",
      checked: existingUnit ? Boolean(existingUnit.is_active) : true,
    });
    const notesInput = el("textarea", {
      className: "textarea",
      rows: 3,
      maxLength: 500,
      placeholder: "ملاحظات اختيارية حول استخدام الوحدة في المصنع والمخازن",
    });
    notesInput.value = existingUnit?.notes || "";

    const saveBtn = el("button", {
      type: "button",
      className: "btn btn-primary",
      text: isEdit ? "حفظ التعديلات" : "إضافة الوحدة",
    });

    const form = el("form", {
      className: "form-grid",
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;

        const payload = {
          name: nameInput.value,
          symbol: symbolInput.value,
          is_active: isActiveCheckbox.checked,
          notes: notesInput.value,
        };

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
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "checkbox-row" }, [
          isActiveCheckbox,
          el("span", { text: "الوحدة نشطة ومتاحة للاستخدام في الفواتير والمخازن" }),
        ]),
      ]),
      el("div", { className: "form-field form-field--full" }, [
        el("label", { className: "form-label", text: "ملاحظات" }),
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
    const inactiveCount = total - activeCount;

    const kpis = [
      {
        label: "إجمالي وحدات القياس",
        value: formatNumber(total, 0),
        hint: "كافة الوحدات المعرّفة في الدليل",
        icon: "scale",
        tone: "teal",
      },
      {
        label: "الوحدات النشطة",
        value: formatNumber(activeCount, 0),
        hint: "متاحة للاختيار في الفواتير والمخازن",
        icon: "checkCircle",
        tone: "green",
      },
      {
        label: "الوحدات المعطلة",
        value: formatNumber(inactiveCount, 0),
        hint: "موقوفة مؤقتاً عن الاستخدام الجديد",
        icon: "power",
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

  function createUnitActionButtons(unit) {
    return [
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
        const row = el("tr", { className: unit.is_active ? "" : "row-inactive" }, [
          el("td", {}, [
            el("strong", { text: unit.name }),
          ]),
          el("td", {}, [
            el("span", { className: "unit-symbol-chip", text: unit.symbol }),
          ]),
          el("td", {}, [
            unit.notes
              ? el("span", { className: "unit-notes-text", text: unit.notes })
              : el("span", { className: "unit-notes-empty", text: "—" }),
          ]),
          el("td", {}, [
            el("span", {
              className: `badge ${unit.is_active ? "badge-active" : "badge-inactive"}`,
              text: unit.is_active ? "نشطة" : "معطلة",
            }),
          ]),
          el("td", {}, [
            el("div", { className: "row-actions" }, createUnitActionButtons(unit)),
          ]),
        ]);

        tbody.appendChild(row);

        const mobileCard = el("article", {
          className: `unit-card ${unit.is_active ? "" : "unit-card--inactive"}`,
        }, [
          el("div", { className: "unit-card-head" }, [
            el("div", { className: "unit-title-row" }, [
              el("strong", { text: unit.name }),
              el("span", { className: "unit-symbol-chip", text: unit.symbol }),
            ]),
            el("span", {
              className: `badge ${unit.is_active ? "badge-active" : "badge-inactive"}`,
              text: unit.is_active ? "نشطة" : "معطلة",
            }),
          ]),
          unit.notes ? el("div", { className: "unit-notes", text: unit.notes }) : null,
          el("div", { className: "unit-card-actions" }, createUnitActionButtons(unit)),
        ]);

        mobileCards.appendChild(mobileCard);
      }

      const table = el("table", { className: "data-table" }, [
        el("thead", {}, [
          el("tr", {}, [
            el("th", { text: "اسم الوحدة" }),
            el("th", { text: "الرمز" }),
            el("th", { text: "الملاحظات" }),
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
      toolbar,
      tableContainer,
    ]);
  }

  const kpiSlot = el("div");
  const tableSlot = el("div");
  let slotsMounted = false;

  function ensureSlots() {
    if (slotsMounted) return;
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
