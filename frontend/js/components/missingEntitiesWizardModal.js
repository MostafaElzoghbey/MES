import { clearChildren, el } from "../utils/dom.js";
import { formatNumber, normalizeText } from "../utils/format.js";
import { createIcon } from "../utils/icons.js";
import {
  MISSING_ENTITY_LABELS,
  TIER_META,
  executeMissingEntitiesPlan,
  getEntitySourceList,
  normalizeMissingLookupKey,
  validateMissingEntityDraft,
} from "../utils/missingEntitiesEngine.js";
import { accountsService } from "../services/accountsService.js";
import { accountsSetsService, isStockHoldingAccountSet } from "../services/accountsSetsService.js";
import { emitEntityCreated } from "../services/inlineCreateRegistry.js";
import { itemFamiliesService } from "../services/itemFamiliesService.js";
import { itemsService } from "../services/itemsService.js";
import { itemsSetsService } from "../services/itemsSetsService.js";
import { itemUnitsRelationsService } from "../services/itemUnitsRelationsService.js";
import { productionLinesService } from "../services/productionLinesService.js";
import { unitsService } from "../services/unitsService.js";
import { uomGroupsService } from "../services/uomGroupsService.js";
import { openItemCardModal } from "./itemCardModal.js";
import { openOperationTypeQuickModal } from "./masterQuickModals.js";
import { openModal } from "./modal.js";
import { createSearchableSelect } from "./searchableSelect.js";
import { showToast } from "./toast.js";

/**
 * معالج إنشاء وربط النواقص الذكي (Missing Entities Resolution Wizard).
 * - يُفتح كـ نافذة متداخلة (Stacked Modal) فوق جدول الإدخال السريع أو نافذة Excel أو الفواتير
 *   دون إغلاقها أو فقدان أي صف.
 * - يرتب النواقص طوبولوجياً في 3 مستويات (مستقلة ← أصناف/حسابات ← علاقات صنف-وحدة).
 * - يقترح تلقائياً ربط الأسماء العربية المتشابهة بالسجلات الموجودة لمنع التكرار.
 * - يحفظ النتائج الجزئية بأمان ويعرض العناصر الفاشلة فقط لإعادة المحاولة.
 * - يلتزم بقواعد الأمان المحاسبية (لا حقل is_active، لا إنشاء صامت لأنواع العمليات،
 *   وتحديد صريح لتصنيف is_stock_holding ومعامل التحويل للوحدات الفرعية).
 */

const PRICE_FIELD_META = [
  { key: "purchase_price", label: "شراء" },
  { key: "retail_price", label: "قطاعي" },
  { key: "wholesale_price", label: "جملة" },
  { key: "special_price", label: "خاص" },
];

function upsertRecord(list, record) {
  if (!Array.isArray(list) || !record?.id) return;
  const idx = list.findIndex((r) => r && r.id === record.id);
  if (idx >= 0) list[idx] = record;
  else list.push(record);
}

function getSourceArrayKey(entity) {
  const map = {
    unit: "units",
    itemSet: "itemSets",
    itemFamily: "itemFamilies",
    uomGroup: "uomGroups",
    productionLine: "productionLines",
    accountSet: "accountSets",
    item: "items",
    account: "accounts",
    operationType: "operationTypes",
    itemUnitRelation: "itemUnitsRelations",
  };
  return map[entity] || null;
}

function formatRowChips(rowNumbers = [], max = 6) {
  const unique = [...new Set(rowNumbers)].sort((a, b) => a - b);
  if (unique.length === 0) return "—";
  const shown = unique.slice(0, max).map((n) => formatNumber(n, 0)).join("، ");
  const extra = unique.length - max;
  return extra > 0 ? `صف ${shown} (+${formatNumber(extra, 0)})` : `صف ${shown}`;
}

export function buildDefaultMissingEntitiesServices() {
  return {
    createUnit: (data) => unitsService.create(data),
    createItemSet: (data) => itemsSetsService.create(data),
    createItemFamily: (data) => itemFamiliesService.create(data),
    createProductionLine: (data) => productionLinesService.create(data),
    createAccountSet: (data) => accountsSetsService.create(data),
    createUomGroup: (data) => uomGroupsService.create(data),
    createAccount: (data) => accountsService.create(data),
    createItem: (data) => itemsService.create(data),
    createItemWithUnits: (req) => itemsService.saveWithUnits(req),
    createItemUnitRelation: (data) => itemUnitsRelationsService.create(data),
    updateItemUnitRelation: (id, data) => itemUnitsRelationsService.update(id, data),
  };
}

export function openMissingEntitiesWizardModal({
  title = "معالج النواقص الذكي",
  subtitle = "راجع القيم غير الموجودة في النظام، واربط المتشابهات أو أنشئها دفعة واحدة بالترتيب الصحيح.",
  entries: initialEntries = [],
  lookupSources = {},
  services = null,
  onEntitiesResolved = null,
  onAfterClose = null,
  initialRestoreFocus = null,
} = {}) {
  if (!Array.isArray(initialEntries) || initialEntries.length === 0) {
    return () => false;
  }

  const execServices = services || buildDefaultMissingEntitiesServices();
  // Work on shallow-cloned entry objects so cancelling doesn't mutate caller state
  let entries = initialEntries.map((e) => ({
    ...e,
    draft: { ...(e.draft || {}) },
    rowNumbers: Array.isArray(e.rowNumbers) ? [...e.rowNumbers] : [],
    fieldLabels: Array.isArray(e.fieldLabels) ? [...e.fieldLabels] : [],
    suggestions: Array.isArray(e.suggestions) ? [...e.suggestions] : [],
    constraints: e.constraints ? { ...e.constraints } : null,
    relationMeta: e.relationMeta ? { ...e.relationMeta } : null,
  }));

  const errorByKey = new Map();
  const selectedKeys = new Set();
  const accumulatedAliasMap = new Map();
  let accumulatedCreated = [];
  let accumulatedLinked = [];
  let filterKey = "all"; // "all" | "tier0" | "tier1" | "tier2" | "attention" | "failed"
  let executing = false;
  let hasResolvedAny = false;
  let controlCleanups = [];

  const summarySlot = el("div", { className: "mew-summary-bar" });
  const filtersSlot = el("div", { className: "mew-filters-bar" });
  const bulkSlot = el("div", { className: "mew-bulk-bar" });
  const progressWrap = el("div", { className: "qe-progress-wrap", hidden: true });
  const progressFill = el("div", { className: "qe-progress-fill" });
  const progressText = el("span", { className: "qe-progress-text" });
  progressWrap.append(
    el("div", { className: "qe-progress-track" }, [progressFill]),
    progressText
  );
  const bodySlot = el("div", { className: "mew-sections" });

  const footerStart = el("div", { className: "mew-footer-info" });
  const cancelBtn = el("button", {
    type: "button",
    className: "btn btn-secondary",
    text: "إغلاق",
    onClick: () => close(),
  });
  const applyBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
  });

  function clearControls() {
    while (controlCleanups.length > 0) {
      try {
        controlCleanups.pop()();
      } catch {
        // ignore cleanup error
      }
    }
  }

  function buildRefOptions(entity, { placeholderLabel = "", allowedSetIds = null, onlyStockHolding = false } = {}) {
    const existingList = getEntitySourceList(lookupSources, entity).filter((rec) => {
      if (!rec || rec.is_active === false) return false;
      if (entity === "accountSet") {
        if (onlyStockHolding && !isStockHoldingAccountSet(rec)) return false;
        if (Array.isArray(allowedSetIds) && allowedSetIds.length > 0 && !allowedSetIds.includes(rec.id)) {
          return false;
        }
      }
      if (entity === "account") {
        if (Array.isArray(allowedSetIds) && allowedSetIds.length > 0 && !allowedSetIds.includes(rec.account_set)) {
          return false;
        }
      }
      return true;
    });

    const opts = existingList.map((rec) => ({
      value: rec.id,
      label: rec.name || rec.id,
      subLabel:
        entity === "accountSet"
          ? (isStockHoldingAccountSet(rec) ? "يحمل مخزوناً" : "طرف خارجي")
          : "",
    }));

    // Include queued Tier-0 records (both create & link) so Tier-1 items/accounts can reference them seamlessly!
    if (["unit", "itemSet", "itemFamily", "uomGroup", "accountSet"].includes(entity)) {
      for (const q of entries.filter((e) => e.entity === entity && (e.action === "create" || (e.action === "link" && e.targetId)))) {
        if (entity === "accountSet") {
          if (q.action === "create") {
            if (onlyStockHolding && q.draft.is_stock_holding !== true) continue;
            if (Array.isArray(allowedSetIds) && allowedSetIds.length > 0) continue;
          } else {
            const linkedSet = existingList.find((r) => r.id === q.targetId);
            if (!linkedSet) continue;
          }
        }
        if (q.action === "link") {
          const targetRec = getEntitySourceList(lookupSources, entity).find((r) => r && r.id === q.targetId);
          opts.unshift({
            value: `__ref:${q.key}`,
            label: `${q.rawValue} ← ${targetRec?.name || "سجل مرتبط"}`,
            subLabel: "سيُربط بالسجل الموجود تلقائياً",
          });
        } else {
          const label = normalizeText(q.draft.name) || q.rawValue;
          opts.unshift({
            value: `__ref:${q.key}`,
            label: `${label} (سيُنشأ الآن)`,
            subLabel: "قيد الإنشاء في المستوى 1",
          });
        }
      }
    }

    if (placeholderLabel) {
      return opts;
    }
    return opts;
  }

  function needsAttention(entry) {
    if (entry.action === "skip") return false;
    if (entry.action === "link") return !normalizeText(entry.targetId);
    if (entry.sensitive && !normalizeText(entry.draft.createdRecordId)) return true;
    if (entry.entity === "item" && normalizeText(entry.draft.createdRecordId)) return false;
    if (entry.entity === "accountSet" && typeof entry.draft.is_stock_holding !== "boolean") return true;
    if (entry.entity === "account" && !normalizeText(entry.draft.account_set)) return true;
    if (entry.entity === "itemUnitRelation" && entry.relationMeta?.relationMode !== "assign_base") {
      const f = Number(String(entry.draft.conversion_factor ?? "").replace(/,/g, "").trim());
      if (!Number.isFinite(f) || f <= 0) return true;
    }
    return false;
  }

  function syncCountsAndFooter() {
    const total = entries.length;
    const createCount = entries.filter((e) => e.action === "create").length;
    const linkCount = entries.filter((e) => e.action === "link").length;
    const skipCount = entries.filter((e) => e.action === "skip").length;
    const attentionCount = entries.filter(needsAttention).length;
    const failedCount = errorByKey.size;
    const actionableCount = createCount + linkCount;

    clearChildren(summarySlot);
    summarySlot.append(
      ...[
        el("span", { className: "mew-stat-pill", text: `الإجمالي: ${formatNumber(total, 0)}` }),
        el("span", { className: "mew-stat-pill mew-stat-pill--create", text: `إنشاء: ${formatNumber(createCount, 0)}` }),
        el("span", { className: "mew-stat-pill mew-stat-pill--link", text: `ربط: ${formatNumber(linkCount, 0)}` }),
        skipCount > 0
          ? el("span", { className: "mew-stat-pill mew-stat-pill--skip", text: `تخطي: ${formatNumber(skipCount, 0)}` })
          : null,
        attentionCount > 0
          ? el("span", { className: "mew-stat-pill mew-stat-pill--warn", text: `تحتاج إكمال: ${formatNumber(attentionCount, 0)}` })
          : null,
        failedCount > 0
          ? el("span", { className: "mew-stat-pill mew-stat-pill--error", text: `فشل: ${formatNumber(failedCount, 0)}` })
          : null,
      ].filter(Boolean)
    );

    const tabs = [
      { key: "all", label: "الكل", count: total, alwaysShow: true },
      { key: "tier0", label: "كيانات مستقلة", count: entries.filter((e) => e.tier === 0).length },
      { key: "tier1", label: "أصناف وحسابات", count: entries.filter((e) => e.tier === 1).length },
      { key: "tier2", label: "علاقات صنف-وحدة", count: entries.filter((e) => e.tier === 2).length },
      { key: "attention", label: "تحتاج مراجعة", count: attentionCount, variant: "warn" },
      { key: "failed", label: "أخطاء التنفيذ", count: failedCount, variant: "danger" },
    ];
    if (filterKey !== "all" && !tabs.some((t) => t.key === filterKey && (t.alwaysShow || t.count > 0))) {
      filterKey = "all";
    }

    clearChildren(filtersSlot);
    tabs
      .filter((t) => t.alwaysShow || t.count > 0)
      .forEach((tab) => {
        filtersSlot.appendChild(
          el("button", {
            type: "button",
            className: `excel-filter-pill excel-filter-pill--${tab.variant || "neutral"} ${filterKey === tab.key ? "is-active" : ""}`.trim(),
            "aria-pressed": String(filterKey === tab.key),
            onClick: () => {
              filterKey = tab.key;
              renderAll();
            },
          }, [
            el("span", { text: tab.label }),
            el("span", { className: "excel-filter-count ltr-num", text: formatNumber(tab.count, 0) }),
          ])
        );
      });

    clearChildren(footerStart);
    if (attentionCount > 0) {
      footerStart.appendChild(
        el("span", {
          className: "mew-footer-hint is-warn",
          text: `${formatNumber(attentionCount, 0)} عناصر تحتاج استكمال الحقول الإلزامية قبل التنفيذ.`,
        })
      );
    } else if (actionableCount > 0) {
      footerStart.appendChild(
        el("span", {
          className: "mew-footer-hint is-ok",
          text: `جاهز لتنفيذ ${formatNumber(actionableCount, 0)} عنصر بالترتيب الاعتمادي الصحيح.`,
        })
      );
    } else {
      footerStart.appendChild(
        el("span", {
          className: "mew-footer-hint",
          text: "كل العناصر مضبوطة على التخطي.",
        })
      );
    }

    applyBtn.disabled = executing || actionableCount === 0;
    clearChildren(applyBtn);
    applyBtn.append(
      createIcon("checkCircle", { size: 15 }),
      el("span", {
        text: executing
          ? "جاري التنفيذ..."
          : actionableCount > 0
            ? `اعتماد وتنفيذ (${formatNumber(actionableCount, 0)})`
            : "لا توجد عناصر للتنفيذ",
      })
    );
    cancelBtn.disabled = executing;
    cancelBtn.textContent = hasResolvedAny ? "إغلاق ومتابعة" : "إلغاء";
  }

  function renderBulkBar() {
    clearChildren(bulkSlot);
    const hasSuggestLinks = entries.some((e) => e.suggestions?.length > 0 && e.action !== "link");
    const createItems = entries.filter((e) => e.entity === "item" && e.action === "create");
    const createAccounts = entries.filter((e) => e.entity === "account" && e.action === "create");

    const quickRow = el("div", { className: "mew-bulk-row" }, [
      hasSuggestLinks
        ? el("button", {
            type: "button",
            className: "btn btn-secondary btn-sm",
            disabled: executing,
            onClick: () => {
              let count = 0;
              for (const e of entries) {
                if (e.suggestions?.length > 0 && e.action !== "link") {
                  e.action = "link";
                  e.targetId = e.suggestions[0].id;
                  count += 1;
                }
              }
              if (count > 0) {
                showToast(`تم تفعيل الربط الذكي لـ ${formatNumber(count, 0)} عنصر متشابه.`, "info", 2400);
                renderAll();
              }
            },
          }, [createIcon("link", { size: 14 }), el("span", { text: "ربط جميع المتشابهات" })])
        : null,
      el("button", {
        type: "button",
        className: "btn btn-ghost btn-sm",
        disabled: executing,
        onClick: () => {
          entries.forEach((e) => {
            if (e.action !== "skip") return;
            if (e.sensitive) return;
            e.action = e.suggestions?.[0]?.score >= 0.88 ? "link" : "create";
            if (e.action === "link") e.targetId = e.suggestions[0].id;
          });
          renderAll();
        },
      }, [el("span", { text: "تفعيل غير الحساس" })]),
      el("button", {
        type: "button",
        className: "btn btn-ghost btn-sm",
        disabled: executing,
        onClick: () => {
          entries.forEach((e) => { e.action = "skip"; });
          renderAll();
        },
      }, [el("span", { text: "تخطي الكل" })]),
    ].filter(Boolean));
    bulkSlot.appendChild(quickRow);

    // Bulk apply bar for Items (set item_set / item_family / uom_group in 1 click)
    if (createItems.length >= 2) {
      const selectedItemCount = createItems.filter((e) => selectedKeys.has(e.key)).length;
      const setOpts = buildRefOptions("itemSet");
      const famOpts = buildRefOptions("itemFamily");
      const grpOpts = buildRefOptions("uomGroup");

      let chosenSet = "";
      let chosenFam = "";
      let chosenGrp = "";

      const setSelect = createSearchableSelect({
        options: setOpts,
        value: "",
        placeholder: "فئة الصنف...",
        searchPlaceholder: "ابحث...",
        ariaLabel: "فئة الصنف للتطبيق الجماعي",
        onChange: (val) => { chosenSet = val; },
      });
      const famSelect = createSearchableSelect({
        options: famOpts,
        value: "",
        placeholder: "عائلة الصنف...",
        searchPlaceholder: "ابحث...",
        ariaLabel: "عائلة الصنف للتطبيق الجماعي",
        onChange: (val) => { chosenFam = val; },
      });
      const grpSelect = createSearchableSelect({
        options: grpOpts,
        value: "",
        placeholder: "قالب الوحدات...",
        searchPlaceholder: "ابحث...",
        ariaLabel: "قالب الوحدات للتطبيق الجماعي",
        onChange: (val) => { chosenGrp = val; },
      });
      controlCleanups.push(() => setSelect.destroy(), () => famSelect.destroy(), () => grpSelect.destroy());

      bulkSlot.appendChild(
        el("div", { className: "mew-bulk-apply-box" }, [
          el("span", {
            className: "mew-bulk-apply-label",
            text: selectedItemCount > 0
              ? `تطبيق سريع على ${formatNumber(selectedItemCount, 0)} أصناف محددة:`
              : `تطبيق سريع على كل الأصناف الجديدة (${formatNumber(createItems.length, 0)}):`,
          }),
          el("div", { className: "mew-bulk-apply-controls" }, [
            setSelect.element,
            famSelect.element,
            grpSelect.element,
            el("button", {
              type: "button",
              className: "btn btn-secondary btn-sm",
              disabled: executing,
              onClick: () => {
                if (!chosenSet && !chosenFam && !chosenGrp) {
                  showToast("اختر فئة أو عائلة أو قالب وحدات أولاً للتطبيق.", "warning", 2500);
                  return;
                }
                const targets = selectedItemCount > 0
                  ? createItems.filter((e) => selectedKeys.has(e.key))
                  : createItems;
                const grpObj = chosenGrp && !chosenGrp.startsWith("__ref:")
                  ? getEntitySourceList(lookupSources, "uomGroup").find((g) => g.id === chosenGrp)
                  : null;
                for (const it of targets) {
                  if (chosenSet) it.draft.item_set = chosenSet;
                  if (chosenFam) it.draft.item_family = chosenFam;
                  if (chosenGrp) {
                    it.draft.uom_group = chosenGrp;
                    if (grpObj?.base_unit) {
                      it.draft.base_unit = grpObj.base_unit;
                    } else if (chosenGrp.startsWith("__ref:")) {
                      const qGrp = entries.find((e) => `__ref:${e.key}` === chosenGrp);
                      if (qGrp?.draft?.base_unit) it.draft.base_unit = qGrp.draft.base_unit;
                    }
                  }
                }
                showToast(`تم التطبيق على ${formatNumber(targets.length, 0)} صنف.`, "success", 2200);
                renderAll();
              },
            }, [createIcon("check", { size: 13 }), el("span", { text: "تطبيق" })]),
          ]),
        ])
      );
    }

    // Bulk apply bar for Accounts (respecting each account's allowedSetIds & onlyStockHolding)
    if (createAccounts.length >= 2) {
      const selectedAccCount = createAccounts.filter((e) => selectedKeys.has(e.key)).length;
      const accSetOpts = buildRefOptions("accountSet");
      let chosenAccSet = "";
      const accSetSelect = createSearchableSelect({
        options: accSetOpts,
        value: "",
        placeholder: "اختر فئة حساب...",
        searchPlaceholder: "ابحث...",
        ariaLabel: "فئة الحساب للتطبيق الجماعي",
        onChange: (val) => { chosenAccSet = val; },
      });
      controlCleanups.push(() => accSetSelect.destroy());

      bulkSlot.appendChild(
        el("div", { className: "mew-bulk-apply-box" }, [
          el("span", {
            className: "mew-bulk-apply-label",
            text: selectedAccCount > 0
              ? `تطبيق فئة حساب على ${formatNumber(selectedAccCount, 0)} حسابات محددة:`
              : `تطبيق فئة حساب على الحسابات الجديدة (${formatNumber(createAccounts.length, 0)}):`,
          }),
          el("div", { className: "mew-bulk-apply-controls" }, [
            accSetSelect.element,
            el("button", {
              type: "button",
              className: "btn btn-secondary btn-sm",
              disabled: executing,
              onClick: () => {
                if (!chosenAccSet) {
                  showToast("اختر فئة حساب أولاً.", "warning", 2200);
                  return;
                }
                const targets = selectedAccCount > 0
                  ? createAccounts.filter((e) => selectedKeys.has(e.key))
                  : createAccounts;
                const setList = getEntitySourceList(lookupSources, "accountSet");
                const chosenObj = !chosenAccSet.startsWith("__ref:")
                  ? setList.find((s) => s.id === chosenAccSet)
                  : null;
                let applied = 0;
                let skipped = 0;
                for (const acc of targets) {
                  const allowed = acc.constraints?.allowedSetIds;
                  const stockOnly = Boolean(acc.constraints?.onlyStockHolding);
                  if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(chosenAccSet)) {
                    skipped += 1;
                    continue;
                  }
                  if (stockOnly && chosenObj && !isStockHoldingAccountSet(chosenObj)) {
                    skipped += 1;
                    continue;
                  }
                  if (stockOnly && chosenAccSet.startsWith("__ref:")) {
                    const q = entries.find((e) => `__ref:${e.key}` === chosenAccSet);
                    if (!q || q.draft.is_stock_holding !== true) {
                      skipped += 1;
                      continue;
                    }
                  }
                  acc.draft.account_set = chosenAccSet;
                  applied += 1;
                }
                showToast(
                  skipped > 0
                    ? `تم تطبيق الفئة على ${formatNumber(applied, 0)} حساب (تخطي ${formatNumber(skipped, 0)} لعدم توافق القيود).`
                    : `تم تطبيق الفئة على ${formatNumber(applied, 0)} حساب.`,
                  skipped > 0 ? "warning" : "success",
                  2800
                );
                renderAll();
              },
            }, [createIcon("check", { size: 13 }), el("span", { text: "تطبيق" })]),
          ]),
        ])
      );
    }
  }

  function buildCardFields(entry) {
    const wrap = el("div", { className: "mew-card-fields" });

    if (entry.action === "skip") {
      wrap.appendChild(
        el("div", {
          className: "mew-skip-note",
          text: entry.sensitive
            ? "تم تخطي هذا النوع الحساس — يمكنك اختيار الربط بنوع موجود أو فتح النموذج الكامل."
            : "سيتم تخطي هذا العنصر وستبقى صفوفه غير مربوطة حتى تتم معالجتها يدوياً.",
        })
      );
      return wrap;
    }

    if (entry.action === "link") {
      if (entry.entity === "itemUnitRelation") {
        wrap.appendChild(el("div", { className: "mew-skip-note", text: "سيُتحقق من العلاقة تلقائياً عند التنفيذ." }));
        return wrap;
      }
      const allowedSetIds = entry.entity === "account" ? entry.constraints?.allowedSetIds : null;
      const listOpts = getEntitySourceList(lookupSources, entry.entity)
        .filter((rec) => {
          if (!rec) return false;
          if (entry.entity === "account" && Array.isArray(allowedSetIds) && allowedSetIds.length > 0) {
            return allowedSetIds.includes(rec.account_set);
          }
          return true;
        })
        .map((rec) => ({
          value: rec.id,
          label: rec.is_active === false ? `${rec.name} (معطل)` : (rec.name || rec.id),
          subLabel:
            entry.entity === "item" && rec.item_code ? `كود: ${rec.item_code}` : "",
        }));

      const linkSelect = createSearchableSelect({
        options: listOpts,
        value: entry.targetId || "",
        placeholder: `اختر ${MISSING_ENTITY_LABELS[entry.entity]?.singular || "سجل"} موجود للربط...`,
        searchPlaceholder: "ابحث...",
        disabled: executing,
        ariaLabel: `ربط ${entry.rawValue}`,
        onChange: (val) => {
          entry.targetId = val;
          errorByKey.delete(entry.key);
          syncCountsAndFooter();
        },
      });
      controlCleanups.push(() => linkSelect.destroy());
      wrap.appendChild(
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "الربط بالسجل الموجود:" }),
          linkSelect.element,
        ])
      );
      return wrap;
    }

    // action === "create"
    if (entry.entity === "operationType") {
      const doneRec = entry.draft.createdRecordId
        ? getEntitySourceList(lookupSources, "operationType").find((o) => o.id === entry.draft.createdRecordId)
        : null;
      if (doneRec) {
        wrap.appendChild(
          el("div", { className: "mew-safe-ok" }, [
            createIcon("checkCircle", { size: 15 }),
            el("span", { text: `تم إنشاء نوع العملية "${doneRec.name}" عبر النموذج الكامل وسيتم ربطه.` }),
          ])
        );
      } else {
        wrap.appendChild(
          el("div", { className: "mew-sensitive-box" }, [
            createIcon("shield", { size: 16 }),
            el("div", { className: "mew-sensitive-box__body" }, [
              el("strong", { text: "قاعدة أمان محاسبية: لا يُنشأ نوع عملية بصمت" }),
              el("span", { text: "يجب تحديد فئات الحسابات المسموحة للمصدر والوجهة صراحةً لضمان سلامة التوجيه المحاسبي." }),
            ]),
            el("button", {
              type: "button",
              className: "btn btn-primary btn-sm",
              disabled: executing,
              onClick: () => {
                openOperationTypeQuickModal({
                  initialName: entry.rawValue,
                  existingOperationTypes: getEntitySourceList(lookupSources, "operationType"),
                  accountSets: getEntitySourceList(lookupSources, "accountSet"),
                  accounts: getEntitySourceList(lookupSources, "account"),
                  onAccountSetCreated: (s) => {
                    upsertRecord(lookupSources.accountSets, s);
                    emitEntityCreated({ entity: "accountSet", record: s });
                  },
                  onAccountCreated: (a) => {
                    upsertRecord(lookupSources.accounts, a);
                    emitEntityCreated({ entity: "account", record: a });
                  },
                  onCreated: (rec) => {
                    upsertRecord(lookupSources.operationTypes, rec);
                    emitEntityCreated({ entity: "operationType", record: rec });
                    entry.draft.createdRecordId = rec.id;
                    entry.action = "create";
                    errorByKey.delete(entry.key);
                    renderAll();
                  },
                  onUseExisting: (rec) => {
                    entry.action = "link";
                    entry.targetId = rec.id;
                    errorByKey.delete(entry.key);
                    renderAll();
                  },
                });
              },
            }, [createIcon("plus", { size: 14 }), el("span", { text: "فتح نموذج نوع العملية الكامل" })]),
          ])
        );
      }
      return wrap;
    }

    if (entry.entity === "itemUnitRelation") {
      const meta = entry.relationMeta || {};
      const isBase = meta.relationMode === "assign_base";
      const factorInput = el("input", {
        type: "number",
        step: "any",
        min: "0.000001",
        className: `input ltr-num ${!isBase && !normalizeText(entry.draft.conversion_factor) ? "input-needs-attention" : ""}`.trim(),
        disabled: executing || isBase,
        placeholder: isBase ? "1" : "مثال: 24 أو 0.001",
        value: isBase ? "1" : String(entry.draft.conversion_factor ?? ""),
        onInput: () => {
          entry.draft.conversion_factor = factorInput.value;
          factorInput.classList.toggle("input-needs-attention", !isBase && !normalizeText(factorInput.value));
          const num = Number(factorInput.value);
          hintEl.textContent = Number.isFinite(num) && num > 0
            ? `1 ${meta.unitRef?.label || "وحدة"} = ${formatNumber(num, 4)} وحدة أساسية`
            : "أدخل عدد الوحدات الأساسية داخل وحدة واحدة من هذا القياس.";
          errorByKey.delete(entry.key);
          syncCountsAndFooter();
        },
      });
      const hintEl = el("span", {
        className: "mew-field-hint",
        text: isBase
          ? "سيُعيَّن هذا القياس كوحدة أساسية للصنف (المعامل ثابت = 1)."
          : (Number(entry.draft.conversion_factor) > 0
            ? `1 ${meta.unitRef?.label || "وحدة"} = ${formatNumber(Number(entry.draft.conversion_factor), 4)} وحدة أساسية`
            : "أدخل عدد الوحدات الأساسية داخل وحدة واحدة من هذا القياس."),
      });

      const grid = el("div", { className: "mew-fields-grid" }, [
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label" }, [
            el("span", { text: "معامل التحويل" }),
            !isBase ? el("span", { className: "form-required", text: " *" }) : null,
          ]),
          factorInput,
          hintEl,
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "باركود الوحدة (اختياري)" }),
          el("input", {
            type: "text",
            maxLength: 80,
            className: "input ltr-num",
            disabled: executing,
            value: String(entry.draft.barcode ?? ""),
            placeholder: "باركود الكرتونة مثلاً",
            onInput: (e) => { entry.draft.barcode = e.target.value; },
          }),
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
          el("input", {
            type: "text",
            maxLength: 500,
            className: "input",
            disabled: executing,
            value: String(entry.draft.notes ?? ""),
            placeholder: "ملاحظات اختيارية",
            onInput: (e) => { entry.draft.notes = e.target.value; },
          }),
        ]),
      ]);
      const relPrices = el("div", { className: "mew-fields-grid mew-fields-grid--prices" },
        PRICE_FIELD_META.map((pf) =>
          el("div", { className: "form-field" }, [
            el("label", {
              className: "form-label",
              text: `سعر ${pf.label}${entry.inferred?.prices?.[pf.key] ? " (مستنتج)" : ""}`,
            }),
            el("input", {
              type: "number",
              step: "any",
              min: "0",
              className: "input ltr-num",
              disabled: executing,
              value: String(entry.draft[pf.key] ?? ""),
              placeholder: "اختياري",
              onInput: (e) => { entry.draft[pf.key] = e.target.value; },
            }),
          ])
        )
      );
      wrap.append(grid, relPrices);
      return wrap;
    }

    // Standard editable name input
    const nameInput = el("input", {
      type: "text",
      className: "input",
      maxLength: 120,
      disabled: executing,
      value: String(entry.draft.name ?? entry.rawValue),
      placeholder: "الاسم الرسمي للإنشاء...",
      onInput: () => {
        entry.draft.name = nameInput.value;
        errorByKey.delete(entry.key);
      },
    });

    if (["unit", "itemSet", "itemFamily", "productionLine"].includes(entry.entity)) {
      wrap.appendChild(
        el("div", { className: "mew-fields-grid mew-fields-grid--2" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              el("span", { text: "الاسم الرسمي" }),
              el("span", { className: "form-required", text: " *" }),
            ]),
            nameInput,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
            el("input", {
              type: "text",
              className: "input",
              maxLength: 500,
              disabled: executing,
              value: String(entry.draft.notes ?? ""),
              placeholder: "ملاحظات اختيارية",
              onInput: (e) => { entry.draft.notes = e.target.value; },
            }),
          ]),
        ])
      );
      return wrap;
    }

    if (entry.entity === "accountSet") {
      const stockBtn = el("button", {
        type: "button",
        className: `segmented-toggle-btn is-positive ${entry.draft.is_stock_holding === true ? "is-active" : ""}`.trim(),
        disabled: executing,
        text: "يحمل مخزوناً (مخزن/منفذ/سيارة)",
        onClick: () => {
          entry.draft.is_stock_holding = true;
          errorByKey.delete(entry.key);
          renderAll();
        },
      });
      const nonStockBtn = el("button", {
        type: "button",
        className: `segmented-toggle-btn ${entry.draft.is_stock_holding === false ? "is-active" : ""}`.trim(),
        disabled: executing,
        text: "لا يحمل مخزوناً (مورد/عميل/طرف)",
        onClick: () => {
          entry.draft.is_stock_holding = false;
          errorByKey.delete(entry.key);
          renderAll();
        },
      });
      const unset = typeof entry.draft.is_stock_holding !== "boolean";
      wrap.append(
        el("div", { className: "mew-fields-grid mew-fields-grid--2" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              el("span", { text: "اسم فئة الحساب" }),
              el("span", { className: "form-required", text: " *" }),
            ]),
            nameInput,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              el("span", { text: "هل تحمل هذه الفئة مخزوناً؟" }),
              el("span", { className: "form-required", text: " *" }),
            ]),
            el("div", {
              className: `segmented-toggle ${unset ? "is-needs-attention" : ""}`.trim(),
              role: "group",
            }, [stockBtn, nonStockBtn]),
          ]),
        ]),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
          el("input", {
            type: "text",
            className: "input",
            maxLength: 500,
            disabled: executing,
            value: String(entry.draft.notes ?? ""),
            placeholder: "ملاحظات اختيارية",
            onInput: (e) => { entry.draft.notes = e.target.value; },
          }),
        ])
      );
      return wrap;
    }

    if (entry.entity === "uomGroup") {
      const unitSelect = createSearchableSelect({
        options: buildRefOptions("unit"),
        value: entry.draft.base_unit || "",
        placeholder: "اختر الوحدة الأساسية...",
        searchPlaceholder: "ابحث...",
        disabled: executing,
        ariaLabel: `الوحدة الأساسية لقالب ${entry.rawValue}`,
        onChange: (val) => {
          entry.draft.base_unit = val;
          errorByKey.delete(entry.key);
          syncCountsAndFooter();
        },
      });
      controlCleanups.push(() => unitSelect.destroy());
      wrap.appendChild(
        el("div", { className: "mew-fields-grid mew-fields-grid--2" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              el("span", { text: "اسم القالب" }),
              el("span", { className: "form-required", text: " *" }),
            ]),
            nameInput,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              el("span", { text: "الوحدة الأساسية للقالب" }),
              el("span", { className: "form-required", text: " *" }),
            ]),
            unitSelect.element,
          ]),
        ])
      );
      return wrap;
    }

    if (entry.entity === "account") {
      const allowedSetIds = entry.constraints?.allowedSetIds ?? null;
      const onlyStock = Boolean(entry.constraints?.onlyStockHolding);
      const setOpts = buildRefOptions("accountSet", { allowedSetIds, onlyStockHolding: onlyStock });
      const setSelect = createSearchableSelect({
        options: setOpts,
        value: entry.draft.account_set || "",
        placeholder: setOpts.length === 0
          ? "لا توجد فئة مسموحة متاحة"
          : (onlyStock ? "اختر فئة مخزن..." : "اختر فئة الحساب..."),
        searchPlaceholder: "ابحث في الفئات المسموحة...",
        disabled: executing,
        ariaLabel: `فئة الحساب لـ ${entry.rawValue}`,
        onChange: (val) => {
          entry.draft.account_set = val;
          errorByKey.delete(entry.key);
          syncCountsAndFooter();
        },
      });
      controlCleanups.push(() => setSelect.destroy());

      wrap.append(
        ...[
          entry.constraints?.conflict
            ? el("div", {
                className: "mew-inline-warn",
                text: "تنبيه: هذا الحساب ورد في أعمدة ذات قواعد متعارضة — يرجى تحديد الفئة المناسبة يدوياً.",
              })
            : null,
          setOpts.length === 0
            ? el("div", {
                className: "mew-inline-warn",
                text: "لا توجد فئة حساب مسموحة متاحة حالياً في النظام. يمكنك إنشاء فئة مناسبة أولاً أو اختيار التخطي.",
              })
            : null,
          onlyStock
            ? el("span", {
                className: "mew-field-hint",
                text: "مقيّد بالفئات التي تحمل مخزوناً فقط (مخزن / منفذ بيع / سيارة).",
              })
            : null,
          el("div", { className: "mew-fields-grid" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                el("span", { text: "اسم الحساب" }),
                el("span", { className: "form-required", text: " *" }),
              ]),
              nameInput,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                el("span", { text: "فئة الحساب" }),
                el("span", { className: "form-required", text: " *" }),
              ]),
              setSelect.element,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: "اسم المسؤول (اختياري)" }),
              el("input", {
                type: "text",
                className: "input",
                maxLength: 120,
                disabled: executing,
                value: String(entry.draft.contact_name ?? ""),
                placeholder: "اختياري",
                onInput: (e) => { entry.draft.contact_name = e.target.value; },
              }),
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: "رقم الهاتف (اختياري)" }),
              el("input", {
                type: "text",
                className: "input ltr-num",
                maxLength: 40,
                disabled: executing,
                value: String(entry.draft.phone ?? ""),
                placeholder: "010...",
                onInput: (e) => { entry.draft.phone = e.target.value; },
              }),
            ]),
          ]),
          el("div", { className: "mew-fields-grid mew-fields-grid--2" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: "العنوان (اختياري)" }),
              el("input", {
                type: "text",
                className: "input",
                maxLength: 250,
                disabled: executing,
                value: String(entry.draft.address ?? ""),
                placeholder: "اختياري",
                onInput: (e) => { entry.draft.address = e.target.value; },
              }),
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: "ملاحظات (اختياري)" }),
              el("input", {
                type: "text",
                className: "input",
                maxLength: 500,
                disabled: executing,
                value: String(entry.draft.notes ?? ""),
                placeholder: "اختياري",
                onInput: (e) => { entry.draft.notes = e.target.value; },
              }),
            ]),
          ]),
        ].filter(Boolean)
      );
      return wrap;
    }

    if (entry.entity === "item") {
      if (entry.draft.createdRecordId) {
        const doneItem = getEntitySourceList(lookupSources, "item").find((it) => it.id === entry.draft.createdRecordId);
        if (doneItem) {
          wrap.appendChild(
            el("div", { className: "mew-safe-ok" }, [
              createIcon("checkCircle", { size: 15 }),
              el("span", { text: `تم إنشاء الصنف "${doneItem.name}" مع وحداته عبر البطاقة الكاملة وسيتم ربطه.` }),
            ])
          );
          return wrap;
        }
      }

      const unitSelect = createSearchableSelect({
        options: buildRefOptions("unit"),
        value: entry.draft.base_unit || "",
        placeholder: "الوحدة الأساسية (موصى به)...",
        searchPlaceholder: "ابحث عن وحدة...",
        disabled: executing,
        ariaLabel: `الوحدة الأساسية لـ ${entry.rawValue}`,
        onChange: (val) => {
          entry.draft.base_unit = val;
          errorByKey.delete(entry.key);
          syncCountsAndFooter();
        },
      });
      const setSelect = createSearchableSelect({
        options: buildRefOptions("itemSet"),
        value: entry.draft.item_set || "",
        placeholder: "بدون فئة (اختياري)",
        searchPlaceholder: "ابحث...",
        disabled: executing,
        ariaLabel: `فئة الصنف لـ ${entry.rawValue}`,
        onChange: (val) => { entry.draft.item_set = val; },
      });
      const famSelect = createSearchableSelect({
        options: buildRefOptions("itemFamily"),
        value: entry.draft.item_family || "",
        placeholder: "بدون عائلة (اختياري)",
        searchPlaceholder: "ابحث...",
        disabled: executing,
        ariaLabel: `عائلة الصنف لـ ${entry.rawValue}`,
        onChange: (val) => { entry.draft.item_family = val; },
      });
      const grpSelect = createSearchableSelect({
        options: buildRefOptions("uomGroup"),
        value: entry.draft.uom_group || "",
        placeholder: "بدون قالب (اختياري)",
        searchPlaceholder: "ابحث...",
        disabled: executing,
        ariaLabel: `قالب الوحدات لـ ${entry.rawValue}`,
        onChange: (val) => {
          entry.draft.uom_group = val;
          const grpObj = val && !val.startsWith("__ref:")
            ? getEntitySourceList(lookupSources, "uomGroup").find((g) => g.id === val)
            : null;
          if (grpObj?.base_unit) {
            entry.draft.base_unit = grpObj.base_unit;
            unitSelect.setValue(grpObj.base_unit, { emit: false });
          }
        },
      });
      controlCleanups.push(
        () => unitSelect.destroy(),
        () => setSelect.destroy(),
        () => famSelect.destroy(),
        () => grpSelect.destroy()
      );

      const priceRow = el("div", { className: "mew-fields-grid mew-fields-grid--prices" },
        PRICE_FIELD_META.map((pf) =>
          el("div", { className: "form-field" }, [
            el("label", {
              className: "form-label",
              text: `سعر ${pf.label}${entry.inferred?.prices?.[pf.key] ? " (مستنتج)" : ""}`,
            }),
            el("input", {
              type: "number",
              step: "any",
              min: "0",
              className: "input ltr-num",
              disabled: executing,
              value: String(entry.draft[pf.key] ?? ""),
              placeholder: "اختياري",
              onInput: (e) => { entry.draft[pf.key] = e.target.value; },
            }),
          ])
        )
      );

      const openFullCardRow = el("div", { className: "mew-item-card-actions" }, [
        el("span", {
          className: "mew-field-hint",
          text: "لإضافة وحدات فرعية متعددة أو باركود خاص بكل وحدة تعبئة:",
        }),
        el("button", {
          type: "button",
          className: "btn btn-secondary btn-sm",
          disabled: executing,
          onClick: () => {
            openItemCardModal({
              mode: "full",
              initialName: normalizeText(entry.draft.name) || entry.rawValue,
              initialBarcode: normalizeText(entry.draft.barcode),
              items: getEntitySourceList(lookupSources, "item"),
              itemSets: getEntitySourceList(lookupSources, "itemSet"),
              itemFamilies: getEntitySourceList(lookupSources, "itemFamily"),
              units: getEntitySourceList(lookupSources, "unit"),
              uomGroups: getEntitySourceList(lookupSources, "uomGroup"),
              relations: getEntitySourceList(lookupSources, "itemUnitRelation"),
              onMasterDataChanged: (evt) => {
                const srcKey = getSourceArrayKey(evt?.type || evt?.entity);
                if (srcKey && Array.isArray(lookupSources[srcKey]) && evt?.record?.id) {
                  upsertRecord(lookupSources[srcKey], evt.record);
                }
                if (Array.isArray(evt?.relations) && Array.isArray(lookupSources.itemUnitsRelations)) {
                  for (const rel of evt.relations) upsertRecord(lookupSources.itemUnitsRelations, rel);
                }
                emitEntityCreated(evt);
              },
              onSaved: (bundle) => {
                const itemRec = bundle?.item || bundle;
                if (!itemRec?.id) return;
                upsertRecord(lookupSources.items, itemRec);
                if (Array.isArray(bundle?.relations) && Array.isArray(lookupSources.itemUnitsRelations)) {
                  for (const rel of bundle.relations) upsertRecord(lookupSources.itemUnitsRelations, rel);
                }
                emitEntityCreated({ entity: "item", record: itemRec, meta: bundle, relations: bundle?.relations });
                entry.draft.createdRecordId = itemRec.id;
                entry.action = "create";
                errorByKey.delete(entry.key);
                renderAll();
              },
              onUseExisting: (rec) => {
                entry.action = "link";
                entry.targetId = rec.id;
                errorByKey.delete(entry.key);
                renderAll();
              },
            });
          },
        }, [createIcon("edit", { size: 13 }), el("span", { text: "فتح بطاقة الصنف الكاملة" })]),
      ]);

      wrap.append(
        el("div", { className: "mew-fields-grid" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              el("span", { text: "اسم الصنف" }),
              el("span", { className: "form-required", text: " *" }),
            ]),
            nameInput,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              el("span", { text: "الوحدة الأساسية" }),
              entry.inferred?.baseUnitRef
                ? el("span", { className: "mew-inferred-badge", text: "مستنتجة من الصف" })
                : null,
            ]),
            unitSelect.element,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "فئة الصنف" }),
            setSelect.element,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "عائلة الصنف" }),
            famSelect.element,
          ]),
        ]),
        el("div", { className: "mew-fields-grid" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "قالب الوحدات" }),
            grpSelect.element,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "كود الصنف (SKU)" }),
            el("input", {
              type: "text",
              maxLength: 60,
              className: "input ltr-num",
              disabled: executing,
              value: String(entry.draft.item_code ?? ""),
              placeholder: "اختياري",
              onInput: (e) => { entry.draft.item_code = e.target.value; },
            }),
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الباركود الرئيسي" }),
            el("input", {
              type: "text",
              maxLength: 80,
              className: "input ltr-num",
              disabled: executing,
              value: String(entry.draft.barcode ?? ""),
              placeholder: "اختياري",
              onInput: (e) => { entry.draft.barcode = e.target.value; },
            }),
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الوزن الصافي" }),
            el("input", {
              type: "number",
              step: "any",
              min: "0",
              className: "input ltr-num",
              disabled: executing,
              value: String(entry.draft.net_weight ?? ""),
              placeholder: "اختياري",
              onInput: (e) => { entry.draft.net_weight = e.target.value; },
            }),
          ]),
        ]),
        priceRow,
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "الملاحظات (اختياري)" }),
          el("input", {
            type: "text",
            maxLength: 500,
            className: "input",
            disabled: executing,
            value: String(entry.draft.notes ?? ""),
            placeholder: "ملاحظات اختيارية حول الصنف",
            onInput: (e) => { entry.draft.notes = e.target.value; },
          }),
        ]),
        openFullCardRow
      );
      return wrap;
    }

    return wrap;
  }

  function renderEntryCard(entry) {
    const labelMeta = MISSING_ENTITY_LABELS[entry.entity] || { singular: entry.entity };
    const errMsg = errorByKey.get(entry.key) || "";
    const showCheckbox = (entry.entity === "item" || entry.entity === "account") && entry.action === "create";

    const selectBox = showCheckbox
      ? el("input", {
          type: "checkbox",
          className: "mew-card-checkbox",
          checked: selectedKeys.has(entry.key),
          "aria-label": `تحديد ${entry.rawValue}`,
          onChange: (e) => {
            if (e.target.checked) selectedKeys.add(entry.key);
            else selectedKeys.delete(entry.key);
            renderBulkBar();
          },
        })
      : null;

    const actionToggle = el("div", { className: "segmented-toggle mew-action-toggle", role: "group" }, [
      entry.entity !== "itemUnitRelation"
        ? el("button", {
            type: "button",
            className: `segmented-toggle-btn ${entry.action === "link" ? "is-active" : ""}`.trim(),
            disabled: executing,
            text: "ربط بموجود",
            onClick: () => {
              entry.action = "link";
              if (!entry.targetId && entry.suggestions?.[0]) entry.targetId = entry.suggestions[0].id;
              errorByKey.delete(entry.key);
              renderAll();
            },
          })
        : null,
      el("button", {
        type: "button",
        className: `segmented-toggle-btn is-positive ${entry.action === "create" ? "is-active" : ""}`.trim(),
        disabled: executing,
        text: entry.entity === "itemUnitRelation" ? "إنشاء الربط" : "إنشاء جديد",
        onClick: () => {
          entry.action = "create";
          errorByKey.delete(entry.key);
          renderAll();
        },
      }),
      el("button", {
        type: "button",
        className: `segmented-toggle-btn ${entry.action === "skip" ? "is-active" : ""}`.trim(),
        disabled: executing,
        text: "تخطي",
        onClick: () => {
          entry.action = "skip";
          errorByKey.delete(entry.key);
          renderAll();
        },
      }),
    ].filter(Boolean));

    const suggestionsBar =
      entry.suggestions?.length > 0 && entry.entity !== "itemUnitRelation"
        ? el("div", { className: "mew-suggest-bar" }, [
            el("div", { className: "mew-suggest-head" }, [
              createIcon("spark", { size: 13 }),
              el("span", { text: "سجلات قريبة مكتشفة في النظام:" }),
            ]),
            el(
              "div",
              { className: "mew-suggest-chips" },
              entry.suggestions.slice(0, 3).map((sug) => {
                const isSelected = entry.action === "link" && entry.targetId === sug.id;
                return el("button", {
                  type: "button",
                  className: `mew-suggest-chip ${isSelected ? "is-selected" : ""}`.trim(),
                  disabled: executing,
                  onClick: () => {
                    entry.action = "link";
                    entry.targetId = sug.id;
                    errorByKey.delete(entry.key);
                    renderAll();
                  },
                }, [
                  el("strong", { text: sug.label }),
                  el("span", {
                    className: "mew-suggest-score ltr-num",
                    text: `${Math.round((sug.score || 0) * 100)}%`,
                  }),
                  el("span", { className: "mew-suggest-reason", text: sug.reason || "" }),
                ]);
              })
            ),
          ])
        : null;

    return el(
      "article",
      {
        className: `mew-card mew-card--${entry.action} ${errMsg ? "has-error" : ""} ${needsAttention(entry) ? "needs-attention" : ""}`.trim(),
      },
      [
        el("div", { className: "mew-card-head" }, [
          el("div", { className: "mew-card-title-group" }, [
            selectBox,
            el("span", { className: `mew-entity-pill mew-entity-pill--${entry.entity}`, text: labelMeta.singular }),
            el("strong", { className: "mew-raw-name", text: entry.displayName }),
            entry.entity === "itemUnitRelation"
              ? el("span", {
                  className: `badge ${entry.relationMeta?.relationMode === "assign_base" ? "badge-success" : "badge-neutral"}`,
                  text: entry.relationMeta?.relationMode === "assign_base" ? "تعيين أساسية" : "وحدة فرعية",
                })
              : null,
            el("span", { className: "excel-row-chip ltr-num", text: formatRowChips(entry.rowNumbers) }),
            entry.occurrences > 1
              ? el("span", { className: "mew-count-chip ltr-num", text: `×${formatNumber(entry.occurrences, 0)}` })
              : null,
          ].filter(Boolean)),
          actionToggle,
        ]),
        suggestionsBar,
        buildCardFields(entry),
        errMsg
          ? el("div", { className: "form-error mew-card-error" }, [
              createIcon("alert", { size: 14 }),
              el("span", { text: errMsg }),
            ])
          : null,
      ].filter(Boolean)
    );
  }

  function renderSections() {
    clearChildren(bodySlot);

    const visibleEntries = entries.filter((e) => {
      if (filterKey === "tier0") return e.tier === 0;
      if (filterKey === "tier1") return e.tier === 1;
      if (filterKey === "tier2") return e.tier === 2;
      if (filterKey === "attention") return needsAttention(e);
      if (filterKey === "failed") return errorByKey.has(e.key);
      return true;
    });

    if (visibleEntries.length === 0) {
      bodySlot.appendChild(
        el("div", { className: "mew-empty" }, [
          el("span", { text: "لا توجد عناصر مطابقة للتصفية الحالية." }),
        ])
      );
      return;
    }

    for (const tierInfo of TIER_META) {
      const group = visibleEntries.filter((e) => e.tier === tierInfo.tier);
      if (group.length === 0) continue;
      bodySlot.appendChild(
        el("section", { className: "mew-tier-section" }, [
          el("div", { className: "mew-tier-head" }, [
            el("strong", { text: tierInfo.title }),
            el("span", { className: "mew-tier-sub", text: tierInfo.subtitle }),
            el("span", { className: "mew-tier-count ltr-num", text: formatNumber(group.length, 0) }),
          ]),
          el("div", { className: "mew-cards-list" }, group.map(renderEntryCard)),
        ])
      );
    }
  }

  function renderAll() {
    clearControls();
    syncCountsAndFooter();
    renderBulkBar();
    renderSections();
  }

  async function handleExecute() {
    if (executing) return;
    const actionable = entries.filter((e) => e.action !== "skip");
    if (actionable.length === 0) return;

    // Pre-validate locally before hitting the API using synthetic placeholder IDs
    // for queued Tier-0/Tier-1 items so real errors (empty name, invalid factor/weight/price)
    // are ALWAYS caught immediately while valid cross-tier refs pass.
    errorByKey.clear();
    const previewResolved = new Map();
    for (const e of entries) {
      if (e.action === "skip") continue;
      if (e.action === "link" && normalizeText(e.targetId)) {
        previewResolved.set(e.key, { id: e.targetId });
      } else if (e.action === "create") {
        previewResolved.set(e.key, {
          id: `__queued_${e.key}`,
          is_stock_holding: e.draft?.is_stock_holding,
        });
      }
    }
    let localErrCount = 0;
    for (const e of entries) {
      if (e.action === "skip") continue;
      const err = validateMissingEntityDraft(e, previewResolved, lookupSources);
      if (err) {
        errorByKey.set(e.key, err);
        localErrCount += 1;
      }
    }
    if (localErrCount > 0) {
      filterKey = "failed";
      renderAll();
      showToast(`يرجى استكمال ${formatNumber(localErrCount, 0)} حقول مطلوبة محددة باللون الأحمر.`, "warning", 3500);
      return;
    }

    executing = true;
    progressWrap.hidden = false;
    progressFill.style.width = "0%";
    progressText.textContent = `جاري تنفيذ 0 من ${formatNumber(actionable.length, 0)}...`;
    renderAll();

    const result = await executeMissingEntitiesPlan({
      entries,
      services: execServices,
      lookupSources,
      onProgress: ({ completed, total, entry }) => {
        const pct = total > 0 ? Math.round((completed / total) * 100) : 100;
        progressFill.style.width = `${pct}%`;
        progressText.textContent = `جاري معالجة (${completed}/${total}): ${entry.displayName}`;
      },
      onItemResolved: (entry, info) => {
        hasResolvedAny = true;
        const srcKey = getSourceArrayKey(entry.entity);
        if (info.action === "create" && info.record) {
          if (srcKey && Array.isArray(lookupSources[srcKey])) {
            upsertRecord(lookupSources[srcKey], info.record);
          }
          if (Array.isArray(info.meta?.relations) && Array.isArray(lookupSources.itemUnitsRelations)) {
            for (const rel of info.meta.relations) {
              upsertRecord(lookupSources.itemUnitsRelations, rel);
            }
          }
          emitEntityCreated({
            entity: entry.entity,
            record: info.record,
            meta: info.meta,
            relations: info.meta?.relations,
          });
        }
        if (info.entity !== "itemUnitRelation") {
          accumulatedAliasMap.set(`${info.entity}::${normalizeMissingLookupKey(info.rawValue)}`, {
            entity: info.entity,
            id: info.id,
            label: info.label,
          });
        }
      },
    });

    for (const [k, v] of result.aliasMap.entries()) {
      accumulatedAliasMap.set(k, v);
    }
    accumulatedCreated = [...accumulatedCreated, ...result.created];
    accumulatedLinked = [...accumulatedLinked, ...result.linked];

    if (typeof onEntitiesResolved === "function" && (result.created.length > 0 || result.linked.length > 0)) {
      await onEntitiesResolved({
        created: result.created,
        linked: result.linked,
        aliasMap: accumulatedAliasMap,
        resolvedByEntryKey: result.resolvedByEntryKey,
        failed: result.failed,
        skipped: result.skipped,
      });
    }

    executing = false;
    progressWrap.hidden = true;

    if (result.failed.length === 0) {
      const parts = [];
      if (result.created.length > 0) parts.push(`إنشاء ${formatNumber(result.created.length, 0)}`);
      if (result.linked.length > 0) parts.push(`ربط ${formatNumber(result.linked.length, 0)}`);
      showToast(
        parts.length > 0 ? `تمت معالجة النواقص بنجاح (${parts.join("، ")}) وإعادة ربط الصفوف تلقائياً.` : "لم يتم تنفيذ أي عناصر.",
        "success",
        3800
      );
      close();
      return;
    }

    // Safe partial success: keep ONLY failed entries in wizard with exact error messages
    errorByKey.clear();
    const failedKeys = new Set();
    for (const f of result.failed) {
      failedKeys.add(f.entry.key);
      errorByKey.set(f.entry.key, f.message);
    }
    entries = entries.filter((e) => failedKeys.has(e.key));
    filterKey = "all";
    renderAll();

    showToast(
      `نجح ${formatNumber(result.created.length + result.linked.length, 0)} عنصر وتم ربطهم تلقائياً، وتبقّى ${formatNumber(result.failed.length, 0)} يحتاج مراجعة.`,
      "warning",
      4800
    );
  }

  applyBtn.addEventListener("click", handleExecute);

  const infoBanner = el("div", { className: "bulk-info-banner mew-intro-banner" }, [
    createIcon("spark", { size: 15 }),
    el("span", { text: subtitle }),
  ]);

  const close = openModal({
    title,
    wide: true,
    variant: "utility",
    accentTone: "warning",
    stackKey: "missing-entities-wizard",
    initialRestoreFocus,
    onSubmitShortcut: () => {
      if (!executing) handleExecute();
    },
    onClose: () => {
      clearControls();
      if (typeof onAfterClose === "function") {
        onAfterClose({
          created: accumulatedCreated,
          linked: accumulatedLinked,
          aliasMap: accumulatedAliasMap,
          hasResolvedAny,
        });
      }
    },
    body: [infoBanner, summarySlot, filtersSlot, bulkSlot, progressWrap, bodySlot],
    footerStart: [footerStart],
    footerEnd: [cancelBtn, applyBtn],
  });

  renderAll();
  return close;
}
