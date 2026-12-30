import { clearChildren, el } from "../utils/dom.js";
import { normalizeSearchText } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { getTopOverlayZIndex } from "./modal.js";

function normalizeOptions(options = []) {
  return (options || []).map((opt) => {
    if (typeof opt === "string") {
      return { value: opt, label: opt, disabled: false };
    }
    return {
      value: String(opt?.value ?? ""),
      label: String(opt?.label ?? opt?.value ?? ""),
      disabled: Boolean(opt?.disabled),
    };
  });
}

/**
 * قائمة اختيار متعددة القيم مع بحث فوري ولوحة تحكم سريعة (Multi-Select Combobox).
 * تُستخدم في الإدخال السريع والتعديل الجماعي لتمكين اختيار عدة فئات/قيم
 * بنفس تجربة فورمة الإدخال العادية.
 */
export function createMultiSelect({
  options = [],
  values = [],
  placeholder = "اختر...",
  searchPlaceholder = "ابحث...",
  selectAllLabel = "تحديد الكل",
  clearLabel = "تفريغ",
  allSelectedLabel = "",
  showSearch = true,
  disabled = false,
  className = "",
  ariaLabel = "",
  inlineCreate = null,
  gridMode = false,
  onChange = null,
  onOpen = null,
} = {}) {
  let normalizedOptions = normalizeOptions(options);
  let selected = new Set(
    (Array.isArray(values) ? values : []).map((v) => String(v ?? "")).filter(Boolean)
  );
  let currentPlaceholder = placeholder;
  let isDisabled = Boolean(disabled);
  let isOpen = false;
  let inlineCreateConfig = inlineCreate;

  const valueLabelEl = el("span", { className: "multi-select__label" });
  const arrowEl = el("span", { className: "multi-select__arrow", "aria-hidden": "true" }, [
    createIcon("chevronDown", { size: 15 }),
  ]);
  const trigger = el(
    "button",
    {
      type: "button",
      className: "multi-select__trigger",
      disabled: isDisabled,
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-label": ariaLabel || currentPlaceholder,
    },
    [valueLabelEl, arrowEl]
  );

  const searchInput = el("input", {
    type: "text",
    className: "multi-select__search-input",
    placeholder: searchPlaceholder,
    autocomplete: "off",
  });
  const listEl = el("div", { className: "multi-select__list", role: "listbox", "aria-multiselectable": "true" });

  const selectAllBtn = el("button", {
    type: "button",
    className: "multi-select__action",
    text: selectAllLabel,
  });
  const clearBtn = el("button", {
    type: "button",
    className: "multi-select__action multi-select__action--clear",
    text: clearLabel,
  });

  const searchWrap = el("div", { className: "multi-select__search-wrap" }, [
    el("span", { className: "multi-select__search-icon" }, [createIcon("search", { size: 14 })]),
    searchInput,
  ]);

  function shouldShowSearch() {
    if (showSearch === "auto") return normalizedOptions.length > 6;
    return Boolean(showSearch);
  }

  function syncSearchVisibility() {
    searchWrap.hidden = !shouldShowSearch();
  }

  const createLabelEl = el("span", { className: "searchable-select__create-label" });
  const createKbdEl = el("kbd", {
    className: "searchable-select__create-kbd",
    dir: "ltr",
    text: inlineCreateConfig?.shortcut || "Alt+C",
  });
  const createBtn = el(
    "button",
    {
      type: "button",
      className: "searchable-select__create-btn",
      hidden: true,
      onClick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        invokeInlineCreate(searchInput.value);
      },
    },
    [
      el("span", { className: "searchable-select__create-main" }, [
        createIcon("plus", { size: 14 }),
        createLabelEl,
      ]),
      createKbdEl,
    ]
  );
  const createFooterEl = el("div", { className: "searchable-select__create-footer", hidden: true }, [createBtn]);

  function hasCreateAction() {
    return Boolean(inlineCreateConfig && typeof inlineCreateConfig.onCreate === "function");
  }

  function syncCreateFooter(query = "") {
    if (!hasCreateAction()) {
      createFooterEl.hidden = true;
      createBtn.hidden = true;
      return;
    }
    const clean = String(query || "").trim();
    const base = inlineCreateConfig.label || "إضافة سجل جديد";
    createLabelEl.textContent = clean ? `إنشاء "${clean}" (${base})` : base;
    createKbdEl.textContent = inlineCreateConfig.shortcut || "Alt+C";
    createFooterEl.hidden = false;
    createBtn.hidden = false;
  }

  function invokeInlineCreate(rawQuery = "") {
    if (!hasCreateAction()) return;
    const query = String(rawQuery || "").trim();
    close({ restoreFocus: false });
    inlineCreateConfig.onCreate({
      query,
      trigger,
      addValue: (val, opts) => {
        if (val) selected.add(String(val));
        syncTriggerUi();
        emitChange();
        if (opts?.advance !== false && !gridMode) {
          requestAnimationFrame(() => {
            if (!trigger.isConnected) return;
            const ae = document.activeElement;
            if (ae && ae !== trigger && ae !== document.body) return;
            trigger.dispatchEvent(new CustomEvent("mes:field-commit", { bubbles: true, cancelable: true }));
          });
        }
      },
    });
  }

  const popover = el(
    "div",
    { className: "multi-select__popover", dir: "rtl" },
    [
      searchWrap,
      el("div", { className: "multi-select__actions" }, [selectAllBtn, clearBtn]),
      listEl,
      createFooterEl,
    ]
  );

  syncSearchVisibility();

  const root = el(
    "div",
    { className: `multi-select${className ? ` ${className}` : ""}` },
    [trigger]
  );

  // The root can receive programmatic focus (e.g. spreadsheet cell navigation)
  // and opens the popover without letting Enter/Arrow keys bubble to the host grid.
  root.tabIndex = -1;
  root.addEventListener("keydown", (e) => {
    if (isDisabled || gridMode || e.defaultPrevented) return;
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopImmediatePropagation();
      open();
    }
  });

  function syncTriggerUi() {
    const labels = normalizedOptions
      .filter((opt) => selected.has(opt.value))
      .map((opt) => opt.label);
    const allSelected =
      allSelectedLabel &&
      normalizedOptions.length > 0 &&
      selected.size === normalizedOptions.length &&
      normalizedOptions.every((opt) => selected.has(opt.value));
    if (labels.length === 0) {
      valueLabelEl.textContent = currentPlaceholder;
    } else if (allSelected) {
      valueLabelEl.textContent = allSelectedLabel;
    } else if (labels.length <= 2) {
      valueLabelEl.textContent = labels.join("، ");
    } else {
      valueLabelEl.textContent = `${labels.length} قيم محددة`;
    }
    root.classList.toggle("multi-select--has-value", labels.length > 0);
    root.classList.toggle("multi-select--disabled", isDisabled);
    root.classList.toggle("multi-select--open", isOpen);
    trigger.disabled = isDisabled;
    trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
  }

  function positionPopover() {
    if (!isOpen || !document.body.contains(trigger)) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(rect.width, 240);
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openAbove = spaceBelow < 260 && spaceAbove > spaceBelow;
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
      popover.classList.add("multi-select__popover--above");
    } else {
      popover.style.bottom = "auto";
      popover.style.top = `${rect.bottom + 4}px`;
      popover.classList.remove("multi-select__popover--above");
    }

    // Measure actual non-list chrome (padding, borders, gaps, search, actions, create footer)
    // so the inline-create footer is never pushed below the viewport bottom.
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

  function renderList() {
    clearChildren(listEl);
    const query = normalizeSearchText(searchInput.value);
    syncCreateFooter(searchInput.value);
    const filtered = normalizedOptions.filter((opt) => {
      if (!query) return true;
      return normalizeSearchText(`${opt.label} ${opt.value}`).includes(query);
    });

    if (filtered.length === 0) {
      listEl.appendChild(
        el("div", { className: "multi-select__empty", text: "لا توجد نتائج مطابقة للبحث" })
      );
      return;
    }

    for (const opt of filtered) {
      const isSelected = selected.has(opt.value);
      const cb = el("input", {
        type: "checkbox",
        checked: isSelected,
        disabled: opt.disabled,
      });
      cb.dataset.value = opt.value;
      cb.addEventListener("change", () => {
        const hadFocus = document.activeElement === cb;
        if (cb.checked) selected.add(opt.value);
        else selected.delete(opt.value);
        syncTriggerUi();
        emitChange();
        renderList();
        // إعادة بناء القائمة تحذف عنصر الاختيار المركّز؛ أعد التركيز لنظيره الجديد
        // حتى يستطيع مستخدم لوحة المفاتيح متابعة التحديد بالمسافة/الأسهم.
        if (hadFocus) {
          const replacement = [...listEl.querySelectorAll("input[type='checkbox']")].find(
            (node) => node.dataset.value === opt.value && !node.disabled
          );
          replacement?.focus({ preventScroll: true });
        }
      });
      listEl.appendChild(
        el("label", { className: `multi-select__option${isSelected ? " is-selected" : ""}` }, [
          cb,
          el("span", { className: "multi-select__option-label", text: opt.label }),
        ])
      );
    }
  }

  function emitChange() {
    if (typeof onChange === "function") {
      onChange([...selected]);
    }
  }

  function open() {
    if (isDisabled || isOpen) return;
    if (typeof onOpen === "function") onOpen();
    isOpen = true;
    searchInput.value = "";
    syncSearchVisibility();
    popover.style.zIndex = String(getTopOverlayZIndex());
    document.body.appendChild(popover);
    syncTriggerUi();
    renderList();
    positionPopover();
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    requestAnimationFrame(() => {
      if (shouldShowSearch()) searchInput.focus();
      else (listEl.querySelector("input[type='checkbox']") || clearBtn).focus({ preventScroll: true });
    });
  }

  function close({ restoreFocus = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    if (popover.parentNode) popover.parentNode.removeChild(popover);
    document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    window.removeEventListener("resize", handleViewportChange);
    window.removeEventListener("scroll", handleViewportChange, true);
    syncTriggerUi();
    if (restoreFocus && document.body.contains(trigger)) trigger.focus();
  }

  function handleOutsidePointerDown(e) {
    if (!isOpen) return;
    if (root.contains(e.target) || popover.contains(e.target)) return;
    close({ restoreFocus: false });
  }

  function handleViewportChange(e) {
    if (!isOpen) return;
    if (e?.type === "scroll" && popover.contains(e.target)) return;
    if (!document.body.contains(trigger)) {
      close({ restoreFocus: false });
      return;
    }
    positionPopover();
  }

  trigger.addEventListener("click", (e) => {
    e.preventDefault();
    if (isOpen) close({ restoreFocus: false });
    else open();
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
    if (e.key === "ArrowDown" || e.key === "Enter") {
      if (gridMode) return;
      e.preventDefault();
      e.stopPropagation();
      open();
    } else if (e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      open();
    }
  });

  searchInput.addEventListener("input", renderList);

  searchInput.addEventListener("keydown", (e) => {
    if (hasCreateAction() && matchesShortcutEvent(e, inlineCreateConfig.shortcut || "Alt+C")) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      invokeInlineCreate(searchInput.value);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close({ restoreFocus: true });
    } else if (e.key === "Tab") {
      close({ restoreFocus: false });
    }
  });

  // على مستوى الحاوية كلها: عند خلو القائمة بلا بحث يقع التركيز على زر
  // "تفريغ" (خارج listEl)، ويجب أن يستمر Escape في إغلاق القائمة من هناك أيضًا.
  popover.addEventListener("keydown", (e) => {
    if (hasCreateAction() && matchesShortcutEvent(e, inlineCreateConfig.shortcut || "Alt+C")) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      invokeInlineCreate(searchInput.value);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close({ restoreFocus: true });
    }
  });

  selectAllBtn.addEventListener("click", (e) => {
    e.preventDefault();
    for (const opt of normalizedOptions) {
      if (!opt.disabled) selected.add(opt.value);
    }
    syncTriggerUi();
    emitChange();
    renderList();
  });

  clearBtn.addEventListener("click", (e) => {
    e.preventDefault();
    selected.clear();
    syncTriggerUi();
    emitChange();
    renderList();
  });

  syncTriggerUi();

  return {
    element: root,
    getValue() {
      return [...selected];
    },
    setValue(nextValues = []) {
      selected = new Set(
        (Array.isArray(nextValues) ? nextValues : []).map((v) => String(v ?? "")).filter(Boolean)
      );
      syncTriggerUi();
      if (isOpen) renderList();
    },
    setOptions(nextOptions = [], { values } = {}) {
      normalizedOptions = normalizeOptions(nextOptions);
      if (Array.isArray(values)) {
        selected = new Set(values.map((v) => String(v ?? "")).filter(Boolean));
      }
      syncSearchVisibility();
      syncTriggerUi();
      if (isOpen) {
        renderList();
        positionPopover();
      }
    },
    close() {
      close({ restoreFocus: false });
    },
    setDisabled(nextDisabled) {
      isDisabled = Boolean(nextDisabled);
      if (isDisabled && isOpen) close({ restoreFocus: false });
      else syncTriggerUi();
    },
    setPlaceholder(nextPlaceholder) {
      currentPlaceholder = nextPlaceholder || "اختر...";
      syncTriggerUi();
    },
    setInlineCreate(nextConfig) {
      inlineCreateConfig = nextConfig;
      if (isOpen) syncCreateFooter(searchInput.value);
    },
    trigger,
    isDropdownOpen() {
      return isOpen;
    },
    openDropdown() {
      open();
    },
    focus(opts) {
      trigger.focus(opts);
    },
    destroy() {
      close({ restoreFocus: false });
    },
  };
}
