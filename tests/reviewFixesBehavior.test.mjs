import test from "node:test";
import assert from "node:assert/strict";

// Lightweight DOM shim so real modal.js / searchableSelect.js / masterQuickModals.js
// run and behave identically to the browser without external dependencies.
function installDomShim() {
  const listeners = new WeakMap();

  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _sync(str) {
      this._set = new Set(String(str || "").split(/\s+/).filter(Boolean));
    }
    add(...cls) { cls.forEach((c) => c && this._set.add(c)); }
    remove(...cls) { cls.forEach((c) => this._set.delete(c)); }
    toggle(c, force) {
      if (force === undefined) {
        if (this._set.has(c)) { this._set.delete(c); return false; }
        this._set.add(c); return true;
      }
      if (force) this._set.add(c); else this._set.delete(c);
      return Boolean(force);
    }
    contains(c) { return this._set.has(c); }
    toString() { return [...this._set].join(" "); }
  }

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false;
      this.propagationStopped = false;
      this.immediateStopped = false;
      this.target = null;
      this.currentTarget = null;
      Object.assign(this, init);
    }
    preventDefault() { if (this.cancelable !== false) this.defaultPrevented = true; }
    stopPropagation() { this.propagationStopped = true; }
    stopImmediatePropagation() { this.immediateStopped = true; this.propagationStopped = true; }
  }

  class FakeElement {
    constructor(tag = "div") {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = {};
      this.dataset = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.classList = new FakeClassList(this);
      this.hidden = false;
      this.disabled = false;
      this.inert = false;
      this.value = "";
      this.textContent = "";
      this.type = "";
      this.tabIndex = 0;
      this.isConnected = false;
      this.offsetParent = this;
      this._listeners = new Map();
    }
    get className() { return this.classList.toString(); }
    set className(v) { this.classList._sync(v); }
    get firstChild() { return this.children[0] || null; }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "class") this.classList._sync(v);
      if (k === "type") this.type = String(v);
      if (k === "value") this.value = String(v);
      if (k === "disabled") this.disabled = true;
      if (k === "hidden") this.hidden = true;
      if (k === "readonly") this.readOnly = true;
    }
    getAttribute(k) { return this.attributes[k] ?? null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); }
    removeAttribute(k) {
      delete this.attributes[k];
      if (k === "disabled") this.disabled = false;
      if (k === "hidden") this.hidden = false;
      if (k === "readonly") this.readOnly = false;
    }
    appendChild(node) {
      if (!node) return node;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
      markConnected(node, this.isConnected);
      return node;
    }
    append(...nodes) { nodes.forEach((n) => n && this.appendChild(typeof n === "string" ? makeText(n) : n)); }
    replaceChildren(...nodes) {
      this.children.forEach((c) => { c.parentNode = null; markConnected(c, false); });
      this.children = [];
      this.append(...nodes);
    }
    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        node.parentNode = null;
        markConnected(node, false);
      }
      return node;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    hasChildNodes() { return this.children.length > 0; }
    contains(target) {
      if (target === this) return true;
      for (const c of this.children) {
        if (c && typeof c.contains === "function" && c.contains(target)) return true;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSimple(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (matchesSimple(c, selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push({ fn, capture });
    }
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(type, list.filter((l) => !(l.fn === fn && l.capture === capture)));
    }
    dispatchEvent(evt) {
      if (!(evt instanceof FakeEvent)) evt = new FakeEvent(evt.type, evt);
      evt.target = this;
      const chain = [];
      let cur = this;
      while (cur) { chain.push(cur); cur = cur.parentNode; }
      chain.push(globalThis.document);
      // Capture phase
      for (let i = chain.length - 1; i >= 0; i--) {
        const node = chain[i];
        evt.currentTarget = node;
        const list = [...(node._listeners?.get(evt.type) || [])];
        for (const l of list) {
          if (l.capture) {
            l.fn.call(node, evt);
            if (evt.immediateStopped) return !evt.defaultPrevented;
          }
        }
        if (evt.propagationStopped) return !evt.defaultPrevented;
      }
      // Bubble phase
      for (let i = 0; i < chain.length; i++) {
        const node = chain[i];
        evt.currentTarget = node;
        const list = [...(node._listeners?.get(evt.type) || [])];
        for (const l of list) {
          if (!l.capture) {
            l.fn.call(node, evt);
            if (evt.immediateStopped) return !evt.defaultPrevented;
          }
        }
        if (evt.propagationStopped || (!evt.bubbles && i > 0)) break;
      }
      return !evt.defaultPrevented;
    }
    focus() {
      if (!this.disabled) globalThis.document.activeElement = this;
    }
    select() {}
    scrollIntoView() {}
    getBoundingClientRect() {
      return { top: 100, bottom: 136, left: 100, right: 320, width: 220, height: 36 };
    }
    setSelectionRange() {}
    requestSubmit() {
      const ev = new FakeEvent("submit", { bubbles: true, cancelable: true });
      this.dispatchEvent(ev);
    }
  }

  function makeText(text) {
    return { nodeType: 3, textContent: String(text), parentNode: null, isConnected: false, children: [], contains() { return false; } };
  }

  function markConnected(node, state) {
    if (!node) return;
    node.isConnected = state;
    if (Array.isArray(node.children)) node.children.forEach((c) => markConnected(c, state));
  }

  function matchesSingle(el, part) {
    if (!el || !el.tagName) return false;
    let p = part.trim();
    if (!p) return false;
    if (p.includes(":not(:disabled)")) {
      if (el.disabled) return false;
      p = p.replace(":not(:disabled)", "");
    }
    if (p.includes(":not([hidden])")) {
      if (el.hidden) return false;
      p = p.replace(":not([hidden])", "");
    }
    if (p.includes(":not([readonly])")) {
      if (el.readOnly) return false;
      p = p.replace(":not([readonly])", "");
    }
    if (p.includes(":not([type='hidden'])") || p.includes(':not([type="hidden"])')) {
      if (el.type === "hidden") return false;
      p = p.replace(/:not\(\[type=['"]hidden['"]\]\)/g, "");
    }
    const idMatch = p.match(/^#([\w-]+)$/);
    if (idMatch) return el.id === idMatch[1];
    const clsMatches = [...p.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    const tagMatch = p.match(/^([a-zA-Z0-9]+)/);
    if (tagMatch && el.tagName !== tagMatch[1].toUpperCase()) return false;
    for (const c of clsMatches) {
      if (!el.classList.contains(c)) return false;
    }
    return clsMatches.length > 0 || Boolean(tagMatch);
  }

  function matchesSimple(el, selector) {
    if (!el || !el.tagName || !selector) return false;
    return String(selector).split(",").some((group) => {
      const parts = group.trim().split(/\s+/);
      if (!matchesSingle(el, parts[parts.length - 1])) return false;
      if (parts.length === 1) return true;
      let cur = el.parentNode;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cur && !matchesSingle(cur, parts[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    });
  }

  const docElement = new FakeElement("html");
  docElement.isConnected = true;
  const body = new FakeElement("body");
  docElement.appendChild(body);
  const modalRoot = new FakeElement("div");
  modalRoot.id = "modal-root";
  body.appendChild(modalRoot);
  const toastRoot = new FakeElement("div");
  toastRoot.id = "toast-root";
  body.appendChild(toastRoot);

  const doc = {
    documentElement: docElement,
    body,
    activeElement: body,
    _listeners: new Map(),
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (t) => makeText(t),
    getElementById: (id) => {
      if (id === "modal-root") return modalRoot;
      if (id === "toast-root") return toastRoot;
      return null;
    },
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
    contains: (node) => docElement.contains(node),
    addEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push({ fn, capture });
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(type, list.filter((l) => !(l.fn === fn && l.capture === capture)));
    },
    dispatchEvent(evt) {
      if (!(evt instanceof FakeEvent)) evt = new FakeEvent(evt.type, evt);
      evt.target = evt.target || body;
      const list = [...(this._listeners.get(evt.type) || [])];
      for (const l of list) {
        l.fn.call(doc, evt);
        if (evt.immediateStopped) break;
      }
      return !evt.defaultPrevented;
    },
  };

  globalThis.HTMLElement = FakeElement;
  globalThis.Element = FakeElement;
  globalThis.Node = FakeElement;
  globalThis.Event = FakeEvent;
  globalThis.CustomEvent = FakeEvent;
  globalThis.document = doc;
  globalThis.window = {
    location: new URL("http://localhost:8090/"),
    innerWidth: 1366,
    innerHeight: 768,
    scrollY: 0,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    getComputedStyle: () => ({
      display: "flex",
      visibility: "visible",
      position: "fixed",
      paddingTop: "6px",
      paddingBottom: "6px",
      borderTopWidth: "1px",
      borderBottomWidth: "1px",
      marginTop: "0px",
      marginBottom: "0px",
      rowGap: "4px",
      gap: "4px",
    }),
  };
  globalThis.getComputedStyle = globalThis.window.getComputedStyle;
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };

  return { doc, body, modalRoot, FakeElement, FakeEvent, listeners };
}

test("normalized Arabic duplicate validation blocks collisions across frontend services", async () => {
  const { validateUnitPayload } = await import("../frontend/js/services/unitsService.js");
  const { validateItemPayload } = await import("../frontend/js/services/itemsService.js");
  const { validateAccountPayload } = await import("../frontend/js/services/accountsService.js");
  const { validateItemSetPayload } = await import("../frontend/js/services/itemsSetsService.js");
  const { validateItemFamilyPayload } = await import("../frontend/js/services/itemFamiliesService.js");
  const { validateAccountSetPayload } = await import("../frontend/js/services/accountsSetsService.js");
  const { validateProductionLinePayload } = await import("../frontend/js/services/productionLinesService.js");
  const { validateUomGroupPayload } = await import("../frontend/js/services/uomGroupsService.js");
  const { validateOperationTypePayload } = await import("../frontend/js/services/operationTypesService.js");

  assert.match(validateUnitPayload({ name: "شيكاره" }, [{ id: "u1", name: "شيكارة" }]), /التطبيع/);
  const legacy = [{ id: "a", name: "أرز" }, { id: "b", name: "ارز" }];
  assert.equal(validateItemPayload({ name: "أرز", notes: "تعديل" }, legacy, "a"), null);
  assert.match(validateItemPayload({ name: "إرز" }, legacy, "a"), /التطبيع/);
  assert.match(validateItemPayload({ name: "لبن  طازج ٥٠٠" }, [{ id: "i1", name: "لبن طازج 500" }]), /التطبيع/);
  assert.match(validateAccountPayload({ name: "شركه الامل", account_set: "s1" }, [{ id: "a1", name: "شركة الأمل" }]), /التطبيع/);
  assert.match(validateItemSetPayload({ name: "البان" }, [{ id: "s1", name: "ألبان" }]), /التطبيع/);
  assert.match(validateItemFamilyPayload({ name: "جبن رومي" }, [{ id: "f1", name: "جبن رومى" }]), /التطبيع/);
  assert.match(validateAccountSetPayload({ name: "مخازن فرعيه" }, [{ id: "as1", name: "مخازن فرعية" }]), /التطبيع/);
  assert.match(validateProductionLinePayload({ name: "خط التعبئه" }, [{ id: "l1", name: "خط التعبئة" }]), /التطبيع/);
  assert.match(validateUomGroupPayload({ name: "اوزان قياسيه", base_unit: "u1" }, [{ id: "g1", name: "أوزان قياسية" }]), /التطبيع/);
  assert.match(
    validateOperationTypePayload(
      { name: "تحويل مخزني", allowed_from_sets: ["s1"], allowed_to_sets: ["s2"] },
      [{ id: "o1", name: "تحويل مخزنى" }]
    ),
    /التطبيع/
  );
  // Different numeric size must remain allowed
  assert.equal(validateItemPayload({ name: "جبن 250 جم" }, [{ id: "i1", name: "جبن 500 جم" }]), null);
});

test("3-layer modal stack preserves parent inputs, enforces onBeforeClose, replace top-only, and restores trigger focus", async () => {
  const { doc, body, modalRoot, FakeEvent } = installDomShim();
  const { openModal, closeModal, closeAllModals, getModalStackDepth } = await import(
    "../frontend/js/components/modal.js"
  );

  const txTrigger = doc.createElement("button");
  body.appendChild(txTrigger);
  txTrigger.focus();

  const txQtyInput = doc.createElement("input");
  txQtyInput.value = "42";
  const txItemTrigger = doc.createElement("button");

  // Layer 1: Transaction
  let allowLayer1Close = false;
  let layer1BeforeCloseCalls = 0;
  openModal({
    title: "حركة يومية",
    body: [txQtyInput, txItemTrigger],
    onBeforeClose: () => {
      layer1BeforeCloseCalls += 1;
      return allowLayer1Close;
    },
  });
  assert.equal(getModalStackDepth(), 1);

  // Layer 2: Item (opened with initialRestoreFocus = txItemTrigger)
  const itemNameInput = doc.createElement("input");
  itemNameInput.value = "جبن طازج";
  const itemUnitTrigger = doc.createElement("button");
  openModal({
    title: "إنشاء صنف",
    stackKey: "quick-create:item",
    initialRestoreFocus: txItemTrigger,
    body: [itemNameInput, itemUnitTrigger],
  });
  assert.equal(getModalStackDepth(), 2);
  assert.equal(modalRoot.children[0].inert, true, "Layer 1 must be inert when covered");
  assert.equal(modalRoot.children[1].inert, false);

  // Layer 3: Unit (opened with initialRestoreFocus = itemUnitTrigger)
  openModal({
    title: "إضافة وحدة",
    stackKey: "quick-create:unit",
    initialRestoreFocus: itemUnitTrigger,
    body: [doc.createElement("input")],
  });
  assert.equal(getModalStackDepth(), 3);
  assert.equal(modalRoot.children[1].inert, true, "Layer 2 must be inert when covered");

  // replace: true must replace ONLY the top layer (depth stays 3, layers 1 & 2 stay intact)
  openModal({
    title: "إضافة وحدة بديلة",
    replace: true,
    initialRestoreFocus: itemUnitTrigger,
    body: [doc.createElement("input")],
  });
  assert.equal(getModalStackDepth(), 3, "replace: true must only replace the top layer");
  assert.equal(txQtyInput.value, "42");
  assert.equal(itemNameInput.value, "جبن طازج");

  // Escape closes Layer 3 and restores focus to itemUnitTrigger (NOT body)
  doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape", cancelable: true }));
  assert.equal(getModalStackDepth(), 2);
  assert.equal(doc.activeElement, itemUnitTrigger, "Canceling Layer 3 must restore focus to itemUnitTrigger");
  assert.equal(modalRoot.children[1].inert, false);
  assert.equal(itemNameInput.value, "جبن طازج");

  // Escape closes Layer 2 and restores focus to txItemTrigger
  doc.dispatchEvent(new FakeEvent("keydown", { key: "Escape", cancelable: true }));
  assert.equal(getModalStackDepth(), 1);
  assert.equal(doc.activeElement, txItemTrigger, "Canceling Layer 2 must restore focus to txItemTrigger");
  assert.equal(txQtyInput.value, "42");

  // closeModal() must respect onBeforeClose guard on Layer 1
  closeModal();
  assert.equal(layer1BeforeCloseCalls, 1);
  assert.equal(getModalStackDepth(), 1, "onBeforeClose returning false must prevent closeModal()");

  allowLayer1Close = true;
  closeModal();
  assert.equal(layer1BeforeCloseCalls, 2);
  assert.equal(getModalStackDepth(), 0);
  closeAllModals();
});

test("openAccountQuickModal enforces fail-closed allowedSetIds: [] vs restricted vs undefined", async () => {
  const { modalRoot } = installDomShim();
  const { closeAllModals } = await import("../frontend/js/components/modal.js");
  const { openAccountQuickModal } = await import("../frontend/js/components/masterQuickModals.js");

  const sets = [
    { id: "set_a", name: "موردون", is_active: true },
    { id: "set_b", name: "عملاء", is_active: true },
  ];

  // Case 1: allowedSetIds: [] -> fail-closed! Save button disabled, set combo disabled, error shown
  openAccountQuickModal({ accountSets: sets, allowedSetIds: [], sideLabel: "من حساب" });
  let dialog = modalRoot.querySelector(".modal-dialog");
  let saveBtn = dialog.querySelector(".modal-footer .btn-primary");
  let setTrigger = dialog.querySelector(".searchable-select__trigger");
  assert.equal(saveBtn.disabled, true, "Save must be disabled when allowedSetIds is empty []");
  assert.equal(setTrigger.disabled, true, "Account set selector must be disabled when allowedSetIds is empty []");
  assert.ok([...dialog.querySelectorAll(".form-error")].some((node) =>
    !node.hidden && node.textContent.includes("قائمة فئات الحسابات المسموحة فارغة")
  ), "Error message must be shown when allowedSetIds is empty []");
  closeAllModals();

  // Case 2: allowedSetIds: ["set_b"] -> restricts & auto-selects single eligible set
  openAccountQuickModal({ accountSets: sets, allowedSetIds: ["set_b"], sideLabel: "إلى حساب" });
  dialog = modalRoot.querySelector(".modal-dialog");
  saveBtn = dialog.querySelector(".modal-footer .btn-primary");
  const hiddenVal = dialog.querySelector("input");
  const labelEl = dialog.querySelector(".searchable-select__label");
  assert.equal(saveBtn.disabled, false);
  assert.equal(labelEl.textContent, "عملاء", "Single eligible set must be auto-selected");
  closeAllModals();

  // Case 3: allowedSetIds: undefined -> open (not restricted)
  openAccountQuickModal({ accountSets: sets, allowedSetIds: undefined });
  dialog = modalRoot.querySelector(".modal-dialog");
  saveBtn = dialog.querySelector(".modal-footer .btn-primary");
  setTrigger = dialog.querySelector(".searchable-select__trigger");
  assert.equal(saveBtn.disabled, false);
  assert.equal(setTrigger.disabled, false, "undefined allowedSetIds must stay unrestricted");
  closeAllModals();
  assert.ok(hiddenVal);
});

test("openItemUnitQuickModal renders non-positive optional base prices as blank instead of 0", async () => {
  const { modalRoot } = installDomShim();
  const { closeAllModals } = await import("../frontend/js/components/modal.js");
  const { openItemUnitQuickModal } = await import("../frontend/js/components/masterQuickModals.js");

  openItemUnitQuickModal({
    item: { id: "item_1", name: "صنف قديم" },
    units: [{ id: "u_kg", name: "كيلو", is_active: true }],
    existingRelations: [
      {
        id: "rel_base",
        item: "item_1",
        unit: "",
        is_base: true,
        conversion_factor: 1,
        purchase_price: 0,
        wholesale_price: 45,
        retail_price: 0,
        special_price: null,
        barcode: "BC-BASE",
      },
    ],
  });

  const dialog = modalRoot.querySelector(".modal-dialog");
  const numberInputs = [...dialog.querySelectorAll("input")].filter((el) => el.type === "number");
  // Order: conversion_factor (1), purchase_price, wholesale_price, retail_price, special_price
  assert.equal(numberInputs[0].value, "1");
  assert.equal(numberInputs[1].value, "", "0 purchase_price must render blank");
  assert.equal(numberInputs[2].value, "45", "positive wholesale_price must be preserved");
  assert.equal(numberInputs[3].value, "", "0 retail_price must render blank");
  assert.equal(numberInputs[4].value, "", "null special_price must render blank");

  closeAllModals();
});

test("Arabic similarity respects numeric boundaries, precision, Arabic decimal separator, hamza-initial words, and repeated synonyms", async () => {
  const { computeNameSimilarity, extractNumericTokens } = await import("../frontend/js/utils/fuzzyArabic.js");
  assert.deepEqual(extractNumericTokens("٠٠٢.٥٠٠"), ["2.5"]);
  assert.deepEqual(extractNumericTokens("٠٫٥"), ["0.5"]);
  assert.deepEqual(extractNumericTokens("٥٫٠"), ["5"]);
  assert.deepEqual(extractNumericTokens(".5"), ["0.5"]);
  assert.equal(computeNameSimilarity("لبن ٠٫٥ لتر", "لبن 0.5 لتر").matchType, "normalized");
  assert.equal(computeNameSimilarity("لبن .5 لتر", "لبن 0.5 لتر").matchType, "normalized");
  assert.equal(computeNameSimilarity("لبن .5 لتر", "لبن 5 لتر").matchType, "none");
  assert.equal(computeNameSimilarity("جبن 2 قطعة 500 جم", "جبن 500 قطعة 2 جم").matchType, "none");
  assert.equal(computeNameSimilarity("لبن ٠٫٥ لتر", "لبن ٥٫٠ لتر").matchType, "none");
  assert.equal(computeNameSimilarity("جبن 2 50 جم", "جبن 250 جم").matchType, "none");
  assert.equal(computeNameSimilarity("عبوة 12345678901234560", "عبوة 12345678901234561").matchType, "none");
  assert.equal(computeNameSimilarity("ألبان", "بان").matchType, "none");
  assert.equal(computeNameSimilarity("اللبن", "لبن").matchType, "similar");
  const a = "كرتونة علبة 12";
  const b = "كرتونة زجاجة 12";
  for (const [left, right] of [[a, b], [b, a]]) {
    assert.equal(computeNameSimilarity(left, right, { useUnitSynonyms: true }).matchType, "none");
  }
});

test("openModal replace:true delegates returned close handle after async onBeforeClose resolves", async () => {
  const { modalRoot } = installDomShim();
  const { openModal, closeAllModals, getModalStackDepth } = await import("../frontend/js/components/modal.js");
  closeAllModals();

  let resolveGuard;
  openModal({
    title: "أول",
    body: "body1",
    onBeforeClose: () => new Promise((resolve) => { resolveGuard = resolve; }),
  });
  assert.equal(getModalStackDepth(), 1);

  const closeReplacement = openModal({
    title: "بديل",
    body: "body2",
    replace: true,
  });

  resolveGuard(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(getModalStackDepth(), 1);
  assert.equal(modalRoot.querySelector(".modal-title")?.textContent, "بديل");

  const didClose = closeReplacement();
  assert.equal(didClose, true);
  assert.equal(getModalStackDepth(), 0);
});
