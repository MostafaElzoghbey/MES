import { clearChildren, el } from "../utils/dom.js";
import { createIcon } from "../utils/icons.js";
import { formatShortcutTokens, shortcutManager } from "../utils/shortcuts.js";
import { openModal } from "./modal.js";

/**
 * نافذة دليل اختصارات لوحة المفاتيح (Keyboard Shortcuts Cheat Sheet).
 * تُعرض عند الضغط على (?) أو زر الاختصارات في الشريط العلوي، وتُحدّث تلقائياً من السجل المركزي.
 */

const BUILTIN_CONTEXT_SHORTCUTS = [
  {
    category: "النوافذ والنماذج (Modals)",
    items: [
      { label: "حفظ النموذج وإغلاقه", keys: "Ctrl+Enter", altKeys: ["Ctrl+S"] },
      { label: "حفظ وإضافة سجل آخر مباشرة", keys: "Ctrl+Shift+Enter" },
      { label: "الإنشاء الفوري داخل أي قائمة اختيار دون مغادرة الشاشة", keys: "Alt+C" },
      { label: "تعديل أو توسيع السجل المختار (مثل بطاقة الصنف الكاملة)", keys: "Alt+E" },
      { label: "إغلاق النافذة أو القائمة المفتوحة", keys: "Escape" },
      { label: "التنقل بين الحقول", keys: "Tab" },
    ],
  },
  {
    category: "الإدخال السريع المتعدد (Grid)",
    items: [
      { label: "حفظ السطر والانتقال للسطر التالي", keys: "Enter" },
      { label: "لصق صفوف وأعمدة مباشرة من Excel", keys: "Ctrl+V" },
      { label: "تكرار بيانات السطر الحالي للسطر التالي", keys: "Ctrl+D" },
      { label: "الإنشاء الفوري في الأعمدة المعلَّمة بـ (+)", keys: "Alt+C" },
      { label: "تعديل السجل المختار في الأعمدة الداعمة للتعديل السريع", keys: "Alt+E" },
      { label: "حفظ جميع الصفوف المدخلة دفعة واحدة", keys: "Ctrl+Enter" },
      { label: "التنقل بين الخلايا كجدول بيانات (فوق/تحت/يمين/يسار)", keys: "ArrowUp", altKeys: ["ArrowLeft"] },
    ],
  },
  {
    category: "شاشة الفواتير الموحّدة (#vouchers)",
    items: [
      { label: "القفز الفوري لخانة الصنف وإضافة بند جديد", keys: "F2" },
      { label: "إضافة بند جديد أسفل السطر النشط", keys: "Alt+Insert" },
      { label: "تكرار السطر النشط", keys: "Ctrl+D" },
      { label: "حذف السطر النشط", keys: "Alt+Delete" },
      { label: "حفظ الفاتورة كمسودة", keys: "Ctrl+S" },
      { label: "اعتماد الفاتورة ذرّياً", keys: "Ctrl+Enter" },
      { label: "اعتماد الفاتورة وبدء فاتورة جديدة بنفس النوع والحسابات", keys: "Ctrl+Shift+Enter" },
    ],
  },
];

export function renderShortcutBadges(combo) {
  const tokens = formatShortcutTokens(combo);
  if (tokens.length === 0) return null;
  const wrap = el("span", { className: "kbd-group", dir: "ltr" });
  tokens.forEach((tok, idx) => {
    if (idx > 0) {
      wrap.appendChild(el("span", { className: "kbd-sep", text: "+" }));
    }
    wrap.appendChild(el("kbd", { className: "kbd-key", text: tok }));
  });
  return wrap;
}

export function openShortcutsHelpModal() {
  const searchInput = el("input", {
    type: "text",
    className: "input",
    placeholder: "ابحث عن اختصار أو إجراء...",
    "aria-label": "بحث في اختصارات لوحة المفاتيح",
  });

  const listContainer = el("div", { className: "shortcuts-cheat-grid" });

  function buildGroups() {
    const dynamicGroups = shortcutManager.getByCategory();
    const merged = new Map();

    for (const g of dynamicGroups) {
      merged.set(g.category, [...g.items]);
    }
    for (const g of BUILTIN_CONTEXT_SHORTCUTS) {
      if (!merged.has(g.category)) merged.set(g.category, []);
      merged.get(g.category).push(...g.items);
    }

    return [...merged.entries()].map(([category, items]) => ({ category, items }));
  }

  function renderList(query = "") {
    clearChildren(listContainer);
    const q = query.trim().toLowerCase();
    const groups = buildGroups();
    let totalShown = 0;

    for (const group of groups) {
      const filteredItems = group.items.filter((item) => {
        if (!q) return true;
        const text = `${item.label} ${item.keys || ""} ${(item.altKeys || []).join(" ")} ${group.category}`.toLowerCase();
        return text.includes(q);
      });

      if (filteredItems.length === 0) continue;
      totalShown += filteredItems.length;

      const card = el("section", { className: "shortcuts-group-card" }, [
        el("h3", { className: "shortcuts-group-title", text: group.category }),
        el("ul", { className: "shortcuts-group-list" }, filteredItems.map((item) => {
          const primaryCombo = item.keys || "";
          const secondaryCombo = Array.isArray(item.altKeys) && item.altKeys.length > 0 ? item.altKeys[0] : "";
          return el("li", { className: "shortcut-row" }, [
            el("span", { className: "shortcut-row-label", text: item.label }),
            el("span", { className: "shortcut-row-keys" }, [
              primaryCombo ? renderShortcutBadges(primaryCombo) : null,
              secondaryCombo ? el("span", { className: "shortcut-or", text: "أو" }) : null,
              secondaryCombo ? renderShortcutBadges(secondaryCombo) : null,
            ]),
          ]);
        })),
      ]);

      listContainer.appendChild(card);
    }

    if (totalShown === 0) {
      listContainer.appendChild(
        el("div", { className: "empty-state", style: "grid-column: 1 / -1; padding: 1.5rem;" }, [
          el("p", { text: "لا توجد اختصارات مطابقة لبحثك." }),
        ])
      );
    }
  }

  searchInput.addEventListener("input", () => {
    renderList(searchInput.value);
  });

  renderList("");

  const noteBanner = el("div", { className: "bulk-info-banner" }, [
    el("span", { text: "جميع الاختصارات تعمل بسلاسة سواء كانت لوحة المفاتيح باللغة العربية أو الإنجليزية." }),
  ]);

  const close = openModal({
    title: "دليل اختصارات لوحة المفاتيح",
    variant: "utility",
    body: [
      noteBanner,
      el("div", { className: "shortcuts-search-wrap" }, [
        el("span", { className: "shortcuts-search-icon" }, [createIcon("search", { size: 15 })]),
        searchInput,
      ]),
      listContainer,
    ],
  });

  requestAnimationFrame(() => searchInput.focus({ preventScroll: true }));
}
