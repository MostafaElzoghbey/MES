/**
 * Link visible form labels to their controls so every control gets a
 * non-empty accessible name (label `for` + control `id`, plus
 * `aria-labelledby` for composite controls and their inner inputs).
 * Generated ids are document-unique via a module-level counter, so
 * several forms can be mounted at the same time without collisions.
 */

let fieldLabelSeq = 0;

export function applyFieldLabels(root, { prefix = "field", fieldSelector = ".form-field" } = {}) {
  if (!root) return;
  const idPrefix = `${prefix}-${++fieldLabelSeq}-`;
  let i = 0;
  for (const field of root.querySelectorAll(fieldSelector)) {
    const label = field.querySelector("label.form-label, .form-label");
    const matched = [...field.querySelectorAll("input:not([type='hidden']), select, textarea, [role='combobox'], .searchable-select__trigger, .multi-select__trigger")];
    const controls = matched.filter((c) => !matched.some((o) => o !== c && o.contains(c)));
    if (controls.length === 0) continue;
    i += 1;
    if (label && !label.id) label.id = `${idPrefix}label-${i}`;
    controls.forEach((control, idx) => {
      if (!control.id) control.id = idx === 0 ? `${idPrefix}control-${i}` : `${idPrefix}control-${i}-${idx + 1}`;
      if (!label) return;
      // The visible label binds to (and names) the first control only.
      // Additional controls in the same field get their own distinct name:
      // their existing aria-label if present, else the field label plus a
      // suffix from their placeholder (or position), never a duplicate.
      let extraName = "";
      if (idx === 0) {
        label.htmlFor = control.id;
        control.setAttribute("aria-labelledby", label.id);
      } else {
        extraName = control.getAttribute("aria-label") || "";
        if (!extraName) {
          const labelText = (label.textContent || "").replace(/\s+/g, " ").trim();
          const suffix = (control.getAttribute("placeholder") || "").trim() || String(idx + 1);
          extraName = labelText ? `${labelText} - ${suffix}` : suffix;
          control.setAttribute("aria-label", extraName);
        }
      }
      const inner = control.querySelector && control.querySelector("input:not([type='hidden'])");
      if (inner && !inner.getAttribute("aria-label") && !inner.getAttribute("aria-labelledby")) {
        if (!inner.id) inner.id = `${control.id}-input`;
        if (idx === 0) {
          inner.setAttribute("aria-labelledby", label.id);
        } else {
          inner.setAttribute("aria-label", extraName);
        }
      }
    });
  }
}
