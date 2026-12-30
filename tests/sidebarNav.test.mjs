import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function createFakeDom() {
  class FakeNode {
    constructor(tag, ns = null) {
      this.tagName = String(tag).toUpperCase();
      this.namespaceURI = ns;
      this.children = [];
      this.attributes = {};
      this.dataset = {};
      this.listeners = {};
      this.className = "";
      this.textContent = "";
      this.disabled = false;
      this.type = "";
      const classes = new Set();
      this.classList = {
        add: (...cls) => cls.forEach((c) => c && classes.add(c)),
        remove: (...cls) => cls.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      };
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "disabled") this.disabled = true;
    }
    hasAttribute(k) {
      return k in this.attributes;
    }
    removeAttribute(k) {
      delete this.attributes[k];
      if (k === "disabled") this.disabled = false;
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child);
    }
    get firstChild() {
      return this.children[0] || null;
    }
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    }
  }

  return {
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (ns, tag) => new FakeNode(tag, ns),
    createTextNode: (text) => ({ textContent: String(text), children: [] }),
    FakeNode,
  };
}

function collectNodes(root, predicate, acc = []) {
  if (!root || typeof root !== "object") return acc;
  if (predicate(root)) acc.push(root);
  if (Array.isArray(root.children)) {
    for (const ch of root.children) collectNodes(ch, predicate, acc);
  }
  return acc;
}

test("sidebar navigation defaults to daily-transactions, orders sections logically, omits status tags, and avoids Alt+Number", async () => {
  const fakeDoc = createFakeDom();
  const prevDoc = globalThis.document;
  globalThis.document = fakeDoc;

  try {
    const { DEFAULT_ROUTE, NAV_SECTIONS, getLiveNavItems, renderSidebar } = await import(
      "../frontend/js/components/sidebar.js"
    );

    assert.equal(DEFAULT_ROUTE, "daily-transactions");
    assert.equal(NAV_SECTIONS[0].items[0].id, "daily-transactions");
    assert.equal(NAV_SECTIONS[0].items[0].status, "live");

    // Ensure no duplicate route IDs across all sections
    const allIds = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.id));
    assert.equal(new Set(allIds).size, allIds.length);

    // Ensure all live items have valid routes in app.js
    const appSource = fs.readFileSync(path.join(ROOT, "frontend/js/app.js"), "utf8");
    const liveItems = getLiveNavItems();
    assert.equal(liveItems.length, 15);
    assert.equal(liveItems[0].id, "daily-transactions");
    assert.equal(liveItems[1].id, "vouchers");
    assert.ok(liveItems.some((i) => i.id === "system-settings"));
    // Numeric shortcuts are disabled entirely (positional numbering used
    // to silently reassign keys when screens were inserted).
    assert.ok(liveItems.every((i) => i.shortcutKey === null));
    const prodNav = liveItems.find((i) => i.id === "production");
    assert.equal(prodNav?.label, "الإنتاج");
    const bomsNav = liveItems.find((i) => i.id === "boms");
    assert.equal(bomsNav?.label, "وصفات التصنيع");
    for (const item of liveItems) {
      assert.ok(
        appSource.includes(`${item.id}:`) || appSource.includes(`"${item.id}":`),
        `Route ${item.id} must be registered in app.js ROUTES`
      );
    }

    // Ensure Alt+<digit> is completely absent from sidebar.js and app.js
    const sidebarSource = fs.readFileSync(path.join(ROOT, "frontend/js/components/sidebar.js"), "utf8");
    assert.equal(/Alt\+[0-9]/.test(sidebarSource), false);
    assert.equal(/Alt\+[0-9]/.test(appSource), false);
    assert.equal(sidebarSource.includes("Alt+${"), false);

    // Render sidebar and inspect DOM
    const container = fakeDoc.createElement("aside");
    renderSidebar(container, { backendOnline: true });

    const allTextNodes = collectNodes(container, (n) => Boolean(n.textContent)).map((n) => n.textContent);
    assert.equal(allTextNodes.includes("مفعّل"), false, "Should remove مفعّل badge");
    assert.equal(allTextNodes.includes("قريباً"), false, "Should remove قريباً badge");

    const navTagNodes = collectNodes(container, (n) => String(n.className || "").includes("nav-tag"));
    assert.equal(navTagNodes.length, 0, "Should not render .nav-tag elements");

    const buttons = collectNodes(container, (n) => String(n.className || "").includes("nav-item-btn"));
    assert.equal(buttons.length, allIds.length);

    const firstBtn = buttons[0];
    assert.equal(firstBtn.attributes["data-route"], "daily-transactions");
    assert.equal(firstBtn.disabled, false);
    assert.ok(firstBtn.className.includes("is-active"));
    assert.equal(firstBtn.attributes["aria-current"], "page");
    assert.equal(firstBtn.dataset.shortcut, undefined);

    // Disabled future screens are dimmed via disabled state and have no shortcut
    const disabledBtns = buttons.filter((b) => b.disabled);
    assert.equal(disabledBtns.length, allIds.length - liveItems.length);
    for (const db of disabledBtns) {
      assert.equal(db.attributes["aria-disabled"], "true");
      assert.equal(db.dataset.shortcut, undefined);
    }

    // index.html initial metadata matches default route (daily-transactions)
    const indexHtml = fs.readFileSync(path.join(ROOT, "frontend/index.html"), "utf8");
    assert.ok(indexHtml.includes("الحركات اليومية"));
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
