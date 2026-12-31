import { clearChildren, el } from "../utils/dom.js";
import { normalizeSearchText } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { getTopOverlayZIndex } from "./modal.js";

function normalizeSearchKey(val) {
  return normalizeSearchText(val);
}

function normalizeOptions(options = []) {
  return (options || []).map((opt) => {
    if (typeof opt === "string") {
      return { value: opt, label: opt, subLabel: "", searchText: "", disabled: false };
    }
    return {
      value: String(opt?.value ?? ""),
      label: String(opt?.label ?? opt?.value ?? ""),
      subLabel: String(opt?.subLabel ?? ""),
      searchText: String(opt?.searchText ?? ""),
      disabled: Boolean(opt?.disabled),
    };
  });
}

/**
 * قائمة اختيار قابلة للبحث الفوري والتنقل بلوحة المفاتيح (Searchable Combobox).
 * تفتح القائمة في طبقة ثابتة أعلى أعلى مودال متداخل لتفادي القص أو الاختباء.
 * تدعم الإنشاء الفوري المضمّن (`inlineCreate` / `Alt+C`) والبحث برموز إضافية (`searchText`).
 */
export function createSearchableSelect({
  options = [],
  value = "",
  placeholder = "اختر...",
  searchPlaceholder = "ابحث بالكتابة...",
  required = false,
  disabled = false,
  className = "",
  ariaLabel = "",
  minPopoverWidth = 230,
  inlineCreate = null,
  gridMode = false,
  onChange = null,
  onSearchKeydown = null,
} = {}) {
  let normalizedOptions = normalizeOptions(options);
  let currentValue = String(value ?? "");
  let currentPlaceholder = placeholder;
  let isDisabled = Boolean(disabled);
  let isOpen = false;
  let activeIndex = -1;
  let filteredOptions = [...normalizedOptions];
  // Unified index map matching the rendered list order: optional clear row,
  // filtered options, and optional inline-create footer button.
  let selectableRows = [];
  let inlineCreateConfig = inlineCreate;

  const valueLabelEl = el("span", {
    className: "searchable-select__label",
  });
  const arrowEl = el(
    "span",
    { className: "searchable-select__arrow", "aria-hidden": "true" },
    [createIcon("chevronDown", { size: 15 })]
  );

  const trigger = el(
    "button",
    {
      type: "button",
      className: "searchable-select__trigger",
      disabled: isDisabled,
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-required": required ? "true" : "false",
      "aria-label": ariaLabel || currentPlaceholder,
    },
    [valueLabelEl, arrowEl]
  );

  const hiddenInput = el("input", {
    type: "hidden",
    disabled: isDisabled,
    value: currentValue,
  });

  const root = el(
    "div",
    {
      className: `searchable-select${className ? ` ${className}` : ""}`,
    },
    [hiddenInput, trigger]
  );

  const searchInput = el("input", {
    type: "text",
    className: "searchable-select__search-input",
    placeholder: searchPlaceholder,
    autocomplete: "off",
  });

  const listEl = el("div", {
    className: "searchable-select__list",
    role: "listbox",
  });

  const createBtnLabelEl = el("span", { className: "searchable-select__create-label" });
  const createBtnKbdEl = el("kbd", { className: "searchable-select__create-kbd", dir: "ltr", text: "Alt+C" });
  const createActionBtn = el(
    "button",
    {
      type: "button",
      className: "searchable-select__create-btn",
      hidden: true,
      onMouseEnter: () => {
        if (!hasCreateAction()) return;
        const createIdx = selectableRows.findIndex((entry) => entry.kind === "create");
        if (createIdx >= 0) {
          activeIndex = createIdx;
          updateHighlight();
        }
      },
      onClick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        invokeInlineCreate(searchInput.value);
      },
    },
    [
      el("span", { className: "searchable-select__create-main" }, [
        createIcon("plus", { size: 14 }),
        createBtnLabelEl,
      ]),
      createBtnKbdEl,
    ]
  );

  const createFooterEl = el(
    "div",
    { className: "searchable-select__create-footer", hidden: true },
    [createActionBtn]
  );

  const popover = el(
    "div",
    {
      className: "searchable-select__popover",
      dir: "rtl",
    },
    [
      el("div", { className: "searchable-select__search-wrap" }, [
        el("span", { className: "searchable-select__search-icon" }, [createIcon("search", { size: 14 })]),
        searchInput,
      ]),
      listEl,
      createFooterEl,
    ]
  );

  function hasCreateAction() {
    return Boolean(inlineCreateConfig && typeof inlineCreateConfig.onCreate === "function");
  }

  function formatCreateLabel(queryText) {
    const clean = String(queryText || "").trim();
    if (typeof inlineCreateConfig?.getLabel === "function") {
      return inlineCreateConfig.getLabel(clean);
    }
    const baseLabel = inlineCreateConfig?.label || "إضافة سجل جديد";
    return clean ? `إنشاء "${clean}" (${baseLabel})` : baseLabel;
  }

  function syncCreateFooter(queryText) {
    if (!hasCreateAction()) {
      createFooterEl.hidden = true;
      createActionBtn.hidden = true;
      return;
    }
    createBtnLabelEl.textContent = formatCreateLabel(queryText);
    createBtnKbdEl.textContent = inlineCreateConfig.shortcut || "Alt+C";
    createFooterEl.hidden = false;
    createActionBtn.hidden = false;
  }

  function scheduleAdvanceAfterCreate(savedTrigger, opts) {
    if (opts?.advance === false || gridMode) return;
    requestAnimationFrame(() => {
      if (!savedTrigger.isConnected) return;
      const ae = document.activeElement;
      if (ae && ae !== savedTrigger && ae !== document.body) return;
      savedTrigger.dispatchEvent(new CustomEvent("mes:field-commit", { bubbles: true, cancelable: true }));
    });
  }

  function invokeInlineCreate(rawQuery = "") {
    if (!hasCreateAction()) return;
    const query = String(rawQuery || "").trim();
    const savedTrigger = trigger;
    close({ restoreFocus: false });
    inlineCreateConfig.onCreate({
      query,
      trigger: savedTrigger,
      select: {
        setValue: (v, opts) => {
          selectValue(v, opts);
          scheduleAdvanceAfterCreate(savedTrigger, opts);
        },
        setOptions: (nextOpts, opts) => {
          normalizedOptions = normalizeOptions(nextOpts);
          if (opts?.placeholder !== undefined) currentPlaceholder = opts.placeholder;
          if (opts?.value !== undefined) currentValue = String(opts.value ?? "");
          syncTriggerUi();
          if (isOpen) renderOptionsList();
          if (opts?.value !== undefined && opts.value !== "") {
            scheduleAdvanceAfterCreate(savedTrigger, opts);
          }
        },
        commitAndAdvance: () => {
          if (savedTrigger.isConnected) {
            savedTrigger.dispatchEvent(new CustomEvent("mes:field-commit", { bubbles: true, cancelable: true }));
          }
        },
        focus: (opts) => trigger.focus(opts),
      },
    });
  }

  function invokeInlineEdit() {
    if (!inlineCreateConfig || typeof inlineCreateConfig.onEditSelected !== "function") return;
    if (!currentValue) return;
    const selected = findOption(currentValue);
    close({ restoreFocus: true });
    inlineCreateConfig.onEditSelected({
      value: currentValue,
      option: selected,
      trigger,
    });
  }

  function findOption(val) {
    return normalizedOptions.find((opt) => opt.value === String(val ?? "")) || null;
  }

  function syncTriggerUi() {
    const selected = findOption(currentValue);
    const hasVal = Boolean(currentValue && selected);
    valueLabelEl.textContent = selected ? selected.label : currentPlaceholder;
    root.classList.toggle("searchable-select--has-value", hasVal);
    root.classList.toggle("searchable-select--disabled", isDisabled);
    root.classList.toggle("searchable-select--open", isOpen);
    trigger.disabled = isDisabled;
    trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
    hiddenInput.disabled = isDisabled;
    hiddenInput.value = currentValue;
  }

  function positionPopover() {
    if (!isOpen || !document.body.contains(trigger)) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(rect.width, Number(minPopoverWidth) || 230);
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openAbove = spaceBelow < 240 && spaceAbove > spaceBelow;
    const available = Math.max(120, Math.floor(openAbove ? spaceAbove : spaceBelow));

    popover.style.width = `${Math.min(width, vw - 24)}px`;
    popover.style.maxHeight = `${available}px`;

    let left = rect.left;
    if (left + width > vw - 12) {
      left = Math.max(12, rect.right - width);
    }
    popover.style.left = `${Math.max(12, left)}px`;

    if (openAbove) {
      popover.style.top = "auto";
      popover.style.bottom = `${vh - rect.top + 4}px`;
      popover.classList.add("searchable-select__popover--above");
    } else {
      popover.style.bottom = "auto";
      popover.style.top = `${rect.bottom + 4}px`;
      popover.classList.remove("searchable-select__popover--above");
    }

    const popStyle = getComputedStyle(popover);
    const padBorder =
      (parseFloat(popStyle.paddingTop) || 0)
      + (parseFloat(popStyle.paddingBottom) || 0)
      + (parseFloat(popStyle.borderTopWidth) || 0)
      + (parseFloat(popStyle.borderBottomWidth) || 0);
    const gap = parseFloat(popStyle.rowGap || popStyle.gap) || 0;
    let visibleSiblings = 0;
    let chromeSum = padBorder;
    for (const child of popover.children) {
      if (child === listEl) continue;
      if (child.hidden) continue;
      const cs = getComputedStyle(child);
      if (cs.display === "none") continue;
      visibleSiblings += 1;
      chromeSum += child.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
    }
    chromeSum += gap * visibleSiblings;
    const maxListHeight = Math.max(56, Math.min(280, Math.floor(available - chromeSum)));
    listEl.style.maxHeight = `${maxListHeight}px`;
  }

  function renderOptionsList() {
    clearChildren(listEl);
    selectableRows = [];
    const rawQuery = searchInput.value;
    const query = normalizeSearchKey(rawQuery);
    filteredOptions = normalizedOptions.filter((opt) => {
      if (!query) return true;
      const hay = normalizeSearchKey(`${opt.label} ${opt.subLabel} ${opt.searchText}`);
      return hay.includes(query);
    });

    const showClearRow =
      !required
      && !isDisabled
      && Boolean(currentValue)
      && !query
      && !normalizedOptions.some((o) => o.value === "");

    syncCreateFooter(rawQuery);

    if (showClearRow) {
      const clearRowIdx = selectableRows.length;
      selectableRows.push({ kind: "clear", disabled: false });
      const clearRow = el(
        "button",
        {
          type: "button",
          role: "option",
          "aria-selected": "false",
          className: "searchable-select__option searchable-select__option--clear",
          onMouseEnter: () => {
            activeIndex = clearRowIdx;
            updateHighlight();
          },
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            selectValue("", { emit: true });
            close({ restoreFocus: true });
          },
        },
        [el("span", { className: "searchable-select__option-main", text: "— إلغاء الاختيار —" })]
      );
      listEl.appendChild(clearRow);
    }

    if (filteredOptions.length === 0) {
      const shortcutText = inlineCreateConfig?.shortcut || "Alt+C";
      listEl.appendChild(
        el("div", { className: "searchable-select__empty" }, [
          el("span", { text: "لا توجد نتائج مطابقة" }),
          hasCreateAction()
            ? el("span", {
                className: "shortcut-hint",
                text: ` — اضغط Enter أو ${shortcutText} للإنشاء فوراً`,
              })
            : null,
        ])
      );
      if (hasCreateAction()) {
        selectableRows.push({ kind: "create", disabled: false });
      }
      if (activeIndex < 0 || activeIndex >= selectableRows.length) {
        activeIndex = selectableRows.length > 0 ? selectableRows.length - 1 : -1;
      }
      updateHighlight();
      return;
    }

    const offsetForClear = showClearRow ? 1 : 0;
    const totalSelectable = offsetForClear + filteredOptions.length + (hasCreateAction() ? 1 : 0);
    if (activeIndex < 0 || activeIndex >= totalSelectable) {
      const selectedIdx = filteredOptions.findIndex((o) => o.value === currentValue);
      activeIndex = selectedIdx >= 0 ? offsetForClear + selectedIdx : offsetForClear;
    }

    filteredOptions.forEach((opt) => {
      const rowIdx = selectableRows.length;
      selectableRows.push({ kind: "option", option: opt, disabled: Boolean(opt.disabled) });
      const isSelected = opt.value === currentValue;
      const isActive = rowIdx === activeIndex;
      const itemEl = el(
        "button",
        {
          type: "button",
          role: "option",
          "aria-selected": isSelected ? "true" : "false",
          disabled: opt.disabled,
          className: `searchable-select__option${isSelected ? " is-selected" : ""}${isActive ? " is-highlighted" : ""}`,
          onMouseEnter: () => {
            activeIndex = rowIdx;
            updateHighlight();
          },
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (opt.disabled) return;
            selectValue(opt.value, { emit: true });
            close({ restoreFocus: true });
          },
        },
        [
          el("span", { className: "searchable-select__option-main", text: opt.label }),
          opt.subLabel
            ? el("span", { className: "searchable-select__option-sub", text: opt.subLabel })
            : null,
        ]
      );
      listEl.appendChild(itemEl);
    });

    if (hasCreateAction()) {
      selectableRows.push({ kind: "create", disabled: false });
    }

    updateHighlight();
    scrollActiveIntoView();
  }

  function updateHighlight() {
    const items = listEl.querySelectorAll(".searchable-select__option");
    items.forEach((item, idx) => {
      item.classList.toggle("is-highlighted", idx === activeIndex);
    });
    const createIdx = selectableRows.findIndex((entry) => entry.kind === "create");
    const isCreateActive = createIdx >= 0 && activeIndex === createIdx;
    createActionBtn.classList.toggle("is-highlighted", isCreateActive);
    if (isCreateActive && typeof createActionBtn.scrollIntoView === "function") {
      createActionBtn.scrollIntoView({ block: "nearest" });
    }
  }

  function scrollActiveIntoView() {
    const activeEntry = selectableRows[activeIndex];
    if (!activeEntry) return;
    if (activeEntry.kind === "create") {
      if (typeof createActionBtn.scrollIntoView === "function") {
        createActionBtn.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    const items = listEl.querySelectorAll(".searchable-select__option");
    const activeEl = items[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }

  function handleOutsidePointerDown(e) {
    if (!isOpen) return;
    if (root.contains(e.target) || popover.contains(e.target)) return;
    close({ restoreFocus: false });
  }

  function restoreFocusWithoutScroll(scrollHost) {
    if (document.body.contains(trigger) && !trigger.disabled) {
      trigger.focus({ preventScroll: true });
      return;
    }
    const dialog = scrollHost?.closest?.(".modal-dialog, .qe-lines-popover") || document.body;
    const fallback = dialog?.querySelector?.(
      '.modal-close-btn:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])'
    );
    fallback?.focus?.({ preventScroll: true });
  }

  function handleViewportChange(e) {
    if (!isOpen) return;
    if (e?.type === "scroll" && popover.contains(e.target)) return;
    if (!document.body.contains(trigger)) {
      close({ restoreFocus: false });
      return;
    }
    if (e?.type === "scroll") {
      const scrollHost = trigger.closest(".modal-body, .qe-lines-popover__body");
      if (scrollHost) {
        const tRect = trigger.getBoundingClientRect();
        const hRect = scrollHost.getBoundingClientRect();
        if (tRect.bottom <= hRect.top + 4 || tRect.top >= hRect.bottom - 4) {
          const hadFocus = popover.contains(document.activeElement) || root.contains(document.activeElement);
          close({ restoreFocus: false });
          if (hadFocus) {
            restoreFocusWithoutScroll(scrollHost);
          }
          return;
        }
      }
    }
    positionPopover();
  }

  function open(initialQuery = "") {
    if (isDisabled || isOpen) return;
    isOpen = true;
    searchInput.value = initialQuery;
    activeIndex = -1;
    popover.style.zIndex = String(getTopOverlayZIndex());
    document.body.appendChild(popover);
    syncTriggerUi();
    renderOptionsList();
    positionPopover();

    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);

    requestAnimationFrame(() => {
      searchInput.focus();
      if (initialQuery) {
        searchInput.setSelectionRange(initialQuery.length, initialQuery.length);
      }
    });
  }

  function close({ restoreFocus = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    if (popover.parentNode) {
      popover.parentNode.removeChild(popover);
    }
    document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    window.removeEventListener("resize", handleViewportChange);
    window.removeEventListener("scroll", handleViewportChange, true);
    syncTriggerUi();
    if (restoreFocus && document.body.contains(trigger)) {
      trigger.focus();
    }
  }

  function selectValue(nextVal, { emit = true } = {}) {
    const nextStr = String(nextVal ?? "");
    const changed = currentValue !== nextStr;
    currentValue = nextStr;
    syncTriggerUi();
    if (emit && changed && typeof onChange === "function") {
      onChange(currentValue, findOption(currentValue));
    }
  }

  trigger.addEventListener("click", (e) => {
    e.preventDefault();
    if (isOpen) {
      close({ restoreFocus: false });
    } else {
      open("");
    }
  });

  trigger.addEventListener("keydown", (e) => {
    if (isDisabled) return;
    if (hasCreateAction() && matchesShortcutEvent(e, inlineCreateConfig.shortcut || "Alt+C")) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      invokeInlineCreate("");
      return;
    }
    if (inlineCreateConfig?.allowEditSelected && matchesShortcutEvent(e, "Alt+E") && currentValue) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      invokeInlineEdit();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (gridMode) return;
      e.preventDefault();
      open("");
    } else if (e.key === " ") {
      e.preventDefault();
      open("");
    } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.shiftKey || gridMode) {
        // Let modal/grid Enter navigation move to the next/previous field
        return;
      }
      if (currentValue && findOption(currentValue) && trigger.closest(".modal-dialog form")) {
        // Already selected inside a modal form: let central Enter handler advance to next field
        return;
      }
      e.preventDefault();
      open("");
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      open(e.key);
    }
  });

  searchInput.addEventListener("input", () => {
    activeIndex = 0;
    renderOptionsList();
  });

  searchInput.addEventListener("keydown", (e) => {
    if (typeof onSearchKeydown === "function" && onSearchKeydown(e) === true) {
      return;
    }
    if (hasCreateAction() && matchesShortcutEvent(e, inlineCreateConfig.shortcut || "Alt+C")) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      invokeInlineCreate(searchInput.value);
      return;
    }
    if (inlineCreateConfig?.allowEditSelected && matchesShortcutEvent(e, "Alt+E") && currentValue) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      invokeInlineEdit();
      return;
    }
    const totalCount = selectableRows.length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (totalCount > 0) {
        activeIndex = (activeIndex + 1) % totalCount;
        updateHighlight();
        scrollActiveIntoView();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (totalCount > 0) {
        activeIndex = (activeIndex - 1 + totalCount) % totalCount;
        updateHighlight();
        scrollActiveIntoView();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const entry = selectableRows[activeIndex];
      if (!entry) return;
      if (entry.kind === "create") {
        invokeInlineCreate(searchInput.value);
        return;
      }
      if (entry.kind === "clear") {
        selectValue("", { emit: true });
        close({ restoreFocus: true });
        trigger.dispatchEvent(new CustomEvent("mes:field-commit", { bubbles: true, cancelable: true }));
        return;
      }
      const chosen = entry.option;
      if (chosen && !chosen.disabled) {
        selectValue(chosen.value, { emit: true });
        close({ restoreFocus: true });
        trigger.dispatchEvent(new CustomEvent("mes:field-commit", { bubbles: true, cancelable: true }));
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close({ restoreFocus: true });
    } else if (e.key === "Tab") {
      close({ restoreFocus: gridMode });
    }
  });

  syncTriggerUi();

  return {
    element: root,
    trigger,
    getValue() {
      return currentValue;
    },
    setValue(val, opts = {}) {
      selectValue(val, { emit: Boolean(opts.emit) });
      if (isOpen) renderOptionsList();
    },
    setOptions(nextOpts = [], opts = {}) {
      normalizedOptions = normalizeOptions(nextOpts);
      if (opts.placeholder !== undefined) {
        currentPlaceholder = opts.placeholder;
      }
      if (opts.value !== undefined) {
        currentValue = String(opts.value ?? "");
      } else if (currentValue && !findOption(currentValue)) {
        currentValue = "";
      }
      syncTriggerUi();
      if (isOpen) renderOptionsList();
    },
    setDisabled(nextDisabled, nextPlaceholder) {
      isDisabled = Boolean(nextDisabled);
      if (nextPlaceholder !== undefined) {
        currentPlaceholder = nextPlaceholder;
      }
      if (isDisabled && isOpen) {
        close({ restoreFocus: false });
      } else {
        syncTriggerUi();
      }
    },
    setInlineCreate(nextConfig) {
      inlineCreateConfig = nextConfig;
      if (isOpen) syncCreateFooter(searchInput.value);
    },
    openDropdown(initialQuery = "") {
      open(initialQuery);
    },
    closeDropdown(opts) {
      close(opts);
    },
    isDropdownOpen() {
      return isOpen;
    },
    commitAndAdvance() {
      if (trigger.isConnected) {
        trigger.dispatchEvent(new CustomEvent("mes:field-commit", { bubbles: true, cancelable: true }));
      }
    },
    focus(opts) {
      trigger.focus(opts);
    },
    destroy() {
      close({ restoreFocus: false });
    },
  };
}
