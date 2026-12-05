/**
 * أدوات مساعدة لبناء عناصر DOM بأمان (دون حقن HTML غير موثوق).
 */

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;

    if (key === "className") {
      node.className = String(value);
    } else if (key === "text") {
      node.textContent = String(value);
    } else if (key === "dataset" && typeof value === "object") {
      for (const [dKey, dVal] of Object.entries(value)) {
        if (dVal !== undefined && dVal !== null) {
          node.dataset[dKey] = String(dVal);
        }
      }
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) {
      node.setAttribute(key, "");
    } else {
      node.setAttribute(key, String(value));
    }
  }

  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === "string" || typeof child === "number") {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }

  return node;
}

export function clearChildren(container) {
  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }
}

export function createSwitchControl({
  checked = true,
  label = "حالة التفعيل",
  activeBadge = "نشطة",
  inactiveBadge = "معطلة",
  activeDescription = "متاحة للاستخدام",
  inactiveDescription = "موقوفة مؤقتاً عن الاستخدام الجديد",
  onChange = null,
} = {}) {
  const input = el("input", {
    type: "checkbox",
    role: "switch",
    className: "switch-input",
    checked: Boolean(checked),
  });

  const badgeEl = el("span", { className: "switch-status-badge" });
  const descEl = el("span", { className: "switch-desc" });
  const card = el("label", { className: "switch-card" }, [
    el("span", { className: "switch-content" }, [
      el("span", { className: "switch-title-row" }, [
        el("span", { className: "switch-title", text: label }),
        badgeEl,
      ]),
      descEl,
    ]),
    el("span", { className: "switch-control", "aria-hidden": "true" }, [
      input,
      el("span", { className: "switch-track" }, [
        el("span", { className: "switch-thumb" }),
      ]),
    ]),
  ]);

  function sync() {
    const isOn = Boolean(input.checked);
    card.classList.toggle("is-checked", isOn);
    badgeEl.className = `switch-status-badge ${isOn ? "badge-active" : "switch-status-badge--off"}`;
    badgeEl.textContent = isOn ? activeBadge : inactiveBadge;
    descEl.textContent = isOn ? activeDescription : inactiveDescription;
  }

  input.addEventListener("change", () => {
    sync();
    if (typeof onChange === "function") {
      onChange(input.checked);
    }
  });

  sync();
  return { element: card, input };
}
