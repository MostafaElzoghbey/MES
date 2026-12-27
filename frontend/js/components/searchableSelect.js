import { clearChildren, el } from "../utils/dom.js";
import { normalizeSearchText } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";

function normalizeSearchKey(val) {
  return normalizeSearchText(val);
}

function normalizeOptions(options = []) {
  return (options || []).map((opt) => {
    if (typeof opt === "string") {
      return { value: opt, label: opt, subLabel: "" };
    }
    return {
      value: String(opt?.value ?? ""),
      label: String(opt?.label ?? opt?.value ?? ""),
      subLabel: String(opt?.subLabel ?? ""),
      disabled: Boolean(opt?.disabled),
    };
  });
}

/**
 * قائمة اختيار قابلة للبحث الفوري والتنقل بلوحة المفاتيح (Searchable Combobox).
 * تفتح القائمة في طبقة ثابتة أعلى المودال لتفادي القص مع التمرير.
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
  onChange = null,
} = {}) {
  let normalizedOptions = normalizeOptions(options);
  let currentValue = String(value ?? "");
  let currentPlaceholder = placeholder;
  let isDisabled = Boolean(disabled);
  let isOpen = false;
  let activeIndex = -1;
  let filteredOptions = [...normalizedOptions];

  const valueLabelEl = el("span", {
    className: "searchable-select__label",
  });
  const clearBtn = el(
    "button",
    {
      type: "button",
      className: "searchable-select__clear",
      tabIndex: -1,
      "aria-label": "مسح الاختيار",
    },
    [createIcon("close", { size: 13 })]
  );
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
    [valueLabelEl, clearBtn, arrowEl]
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
    ]
  );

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
    clearBtn.hidden = isDisabled || required || !hasVal;
  }

  function positionPopover() {
    if (!isOpen || !document.body.contains(trigger)) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(rect.width, Number(minPopoverWidth) || 230);
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openAbove = spaceBelow < 210 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(150, Math.min(280, openAbove ? spaceAbove - 52 : spaceBelow - 52));

    listEl.style.maxHeight = `${maxHeight}px`;
    popover.style.width = `${Math.min(width, vw - 24)}px`;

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
  }

  function renderOptionsList() {
    clearChildren(listEl);
    const query = normalizeSearchKey(searchInput.value);
    filteredOptions = normalizedOptions.filter((opt) => {
      if (!query) return true;
      const hay = normalizeSearchKey(`${opt.label} ${opt.subLabel}`);
      return hay.includes(query);
    });

    if (filteredOptions.length === 0) {
      activeIndex = -1;
      listEl.appendChild(
        el("div", {
          className: "searchable-select__empty",
          text: "لا توجد نتائج مطابقة للبحث",
        })
      );
      return;
    }

    if (activeIndex < 0 || activeIndex >= filteredOptions.length) {
      const selectedIdx = filteredOptions.findIndex((o) => o.value === currentValue);
      activeIndex = selectedIdx >= 0 ? selectedIdx : 0;
    }

    filteredOptions.forEach((opt, idx) => {
      const isSelected = opt.value === currentValue;
      const isActive = idx === activeIndex;
      const itemEl = el(
        "button",
        {
          type: "button",
          role: "option",
          "aria-selected": isSelected ? "true" : "false",
          disabled: opt.disabled,
          className: `searchable-select__option${isSelected ? " is-selected" : ""}${isActive ? " is-highlighted" : ""}`,
          onMouseEnter: () => {
            activeIndex = idx;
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

    scrollActiveIntoView();
  }

  function updateHighlight() {
    const items = listEl.querySelectorAll(".searchable-select__option");
    items.forEach((item, idx) => {
      item.classList.toggle("is-highlighted", idx === activeIndex);
    });
  }

  function scrollActiveIntoView() {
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

  clearBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    selectValue("", { emit: true });
    if (isOpen) renderOptionsList();
  });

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
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === " ") {
      e.preventDefault();
      open("");
    } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.shiftKey) {
        // Let modal Enter/Shift+Enter navigation move to the previous field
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
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        activeIndex = (activeIndex + 1) % filteredOptions.length;
        updateHighlight();
        scrollActiveIntoView();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        activeIndex = (activeIndex - 1 + filteredOptions.length) % filteredOptions.length;
        updateHighlight();
        scrollActiveIntoView();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const chosen = filteredOptions[activeIndex];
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
      close({ restoreFocus: false });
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
    focus(opts) {
      trigger.focus(opts);
    },
    destroy() {
      close({ restoreFocus: false });
    },
  };
}
