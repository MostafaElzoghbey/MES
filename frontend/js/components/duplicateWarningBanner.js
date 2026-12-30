import { clearChildren, el } from "../utils/dom.js";
import { findSimilarRecords } from "../utils/fuzzyArabic.js";
import { createIcon } from "../utils/icons.js";

/**
 * شريط تحذير ذكي غير مانع عند اكتشاف أسماء عربية متشابهة أثناء الإنشاء/التعديل.
 * يمنح المستخدم زر نقرة واحدة لاستخدام السجل الموجود بدلاً من إنشاء مكرر.
 */
export function createDuplicateWarningBanner({
  input,
  getExistingRecords = () => [],
  getLabel = (r) => r?.name ?? "",
  getId = (r) => r?.id ?? "",
  getMeta = null,
  excludeId = null,
  useUnitSynonyms = false,
  threshold = 0.72,
  limit = 3,
  debounceMs = 150,
  onUseExisting = null,
  isEnabled = () => true,
} = {}) {
  const root = el("div", {
    className: "dup-warn-banner",
    role: "status",
    "aria-live": "polite",
    hidden: true,
  });

  let timerId = null;
  let lastMatches = [];

  function renderMatches(matches) {
    lastMatches = matches;
    clearChildren(root);

    if (!matches || matches.length === 0) {
      root.hidden = true;
      return;
    }

    const hasExact = matches.some((m) => m.matchType === "exact" || m.matchType === "normalized");
    root.classList.toggle("is-exact", hasExact);

    const head = el("div", { className: "dup-warn-banner__head" }, [
      createIcon("alert", { size: 15 }),
      el("span", {
        text: hasExact
          ? "تنبيه: يوجد سجل مطابق أو شبه مطابق مسجّل بالفعل:"
          : "تنبيه تشابه: توجد سجلات قريبة في الاسم، تأكد قبل الإنشاء:",
      }),
    ]);

    const list = el(
      "div",
      { className: "dup-warn-banner__list" },
      matches.map((m) => {
        const metaText = typeof getMeta === "function" ? getMeta(m.record) : "";
        return el("div", { className: "dup-warn-item" }, [
          el("div", { className: "dup-warn-item__info" }, [
            el("strong", { text: m.label }),
            el("span", {
              className: "dup-warn-item__reason",
              text: metaText ? `${m.reason} • ${metaText}` : m.reason,
            }),
          ]),
          typeof onUseExisting === "function"
            ? el("button", {
                type: "button",
                className: "btn btn-secondary btn-sm dup-warn-item__btn modal-skip-enter",
                text: "استخدام الموجود",
                onClick: (e) => {
                  e.preventDefault();
                  onUseExisting(m.record, m);
                },
              })
            : null,
        ]);
      })
    );

    root.append(head, list);
    root.hidden = false;
  }

  function checkNow() {
    if (!isEnabled() || !input) {
      renderMatches([]);
      return [];
    }
    const rawVal = input.value;
    if (!rawVal || String(rawVal).trim().length < 2) {
      renderMatches([]);
      return [];
    }
    const matches = findSimilarRecords(rawVal, getExistingRecords(), {
      getLabel,
      getId,
      excludeId,
      threshold,
      limit,
      useUnitSynonyms,
    });
    renderMatches(matches);
    return matches;
  }

  function scheduleCheck() {
    clearTimeout(timerId);
    timerId = setTimeout(checkNow, debounceMs);
  }

  if (input && typeof input.addEventListener === "function") {
    input.addEventListener("input", scheduleCheck);
  }

  return {
    element: root,
    checkNow,
    getMatches() {
      return lastMatches;
    },
    destroy() {
      clearTimeout(timerId);
      if (input && typeof input.removeEventListener === "function") {
        input.removeEventListener("input", scheduleCheck);
      }
    },
  };
}
