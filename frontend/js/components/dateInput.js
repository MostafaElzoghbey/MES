import { el } from "../utils/dom.js";
import { formatDateDmy, parseDateToIso } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";

/**
 * عنصر إدخال تاريخ موحّد بصيغة DD/MM/YYYY (الشهر في المنتصف بين اليوم والسنة)
 * مع زر تقويم تفاعلي يفتح منتقي التاريخ دون تغيير تنسيق العرض.
 */
export function createDateInput({
  value = "",
  placeholder = "DD/MM/YYYY",
  required = false,
  disabled = false,
  readOnly = false,
  className = "",
  ariaLabel = "التاريخ",
  onChange = null,
  onInput = null,
  onKeydown = null,
} = {}) {
  let currentIso = parseDateToIso(value);

  const textInput = el("input", {
    type: "text",
    inputMode: "numeric",
    dir: "ltr",
    className: `input ltr-num date-dmy-input ${className}`.trim(),
    placeholder,
    value: currentIso ? formatDateDmy(currentIso) : String(value || ""),
    required,
    disabled,
    readOnly,
    "aria-label": ariaLabel,
  });

  const nativePicker = el("input", {
    type: "date",
    className: "date-native-picker",
    tabIndex: -1,
    "aria-hidden": "true",
    value: currentIso || "",
  });

  const pickerBtn = el(
    "button",
    {
      type: "button",
      className: "date-picker-btn",
      tabIndex: -1,
      disabled: disabled || readOnly,
      "aria-label": "اختيار التاريخ من التقويم",
      onClick: () => {
        if (disabled || readOnly) return;
        nativePicker.value = parseDateToIso(textInput.value) || currentIso || "";
        if (typeof nativePicker.showPicker === "function") {
          try {
            nativePicker.showPicker();
            return;
          } catch (_) {
            // fallback below
          }
        }
        nativePicker.click();
      },
    },
    [createIcon("calendar", { size: 15 })]
  );

  function setIsoValue(nextVal, { emitChange = false } = {}) {
    const iso = parseDateToIso(nextVal);
    currentIso = iso;
    textInput.value = iso ? formatDateDmy(iso) : "";
    nativePicker.value = iso || "";
    if (emitChange && typeof onChange === "function") {
      onChange(iso);
    }
  }

  function getIsoValue() {
    const parsed = parseDateToIso(textInput.value);
    return parsed || currentIso || "";
  }

  textInput.addEventListener("input", () => {
    const parsed = parseDateToIso(textInput.value);
    if (parsed) {
      currentIso = parsed;
      nativePicker.value = parsed;
    } else if (!textInput.value.trim()) {
      currentIso = "";
      nativePicker.value = "";
    }
    if (typeof onInput === "function") {
      onInput(parsed || textInput.value);
    }
  });

  textInput.addEventListener("blur", () => {
    const parsed = parseDateToIso(textInput.value);
    if (parsed) {
      const prev = currentIso;
      currentIso = parsed;
      textInput.value = formatDateDmy(parsed);
      nativePicker.value = parsed;
      if (parsed !== prev && typeof onChange === "function") {
        onChange(parsed);
      }
    }
  });

  textInput.addEventListener("keydown", (e) => {
    if (typeof onKeydown === "function") {
      onKeydown(e);
    }
  });

  nativePicker.addEventListener("change", () => {
    if (nativePicker.value) {
      setIsoValue(nativePicker.value, { emitChange: true });
    }
  });

  const element = el("div", { className: "date-input-wrap" }, [
    textInput,
    pickerBtn,
    nativePicker,
  ]);

  return {
    element,
    input: textInput,
    getIsoValue,
    setIsoValue,
    get value() {
      return getIsoValue();
    },
    set value(v) {
      setIsoValue(v);
    },
    focus(opts) {
      textInput.focus(opts);
    },
  };
}
