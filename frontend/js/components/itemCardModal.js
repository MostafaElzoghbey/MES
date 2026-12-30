import { clearChildren, el } from "../utils/dom.js";
import { formatNumber, normalizeText, toWesternDigits } from "../utils/format.js";
import { normalizeBarcodeValue } from "../utils/fuzzyArabic.js";
import { createIcon } from "../utils/icons.js";
import { matchesShortcutEvent } from "../utils/shortcuts.js";
import { resolveStorage } from "../utils/storage.js";
import { itemsService, validateItemPayload } from "../services/itemsService.js";
import { parseSubUnits } from "../services/uomGroupsService.js";
import { createDuplicateWarningBanner } from "./duplicateWarningBanner.js";
import {
  openItemFamilyQuickModal,
  openItemSetQuickModal,
  openUnitQuickModal,
  openUomGroupFormModal,
} from "./masterQuickModals.js";
import { confirmDialog, openModal } from "./modal.js";
import { createSearchableSelect } from "./searchableSelect.js";
import { setTooltip } from "./tooltip.js";
import { showToast } from "./toast.js";

/**
 * بطاقة الصنف الموحّدة (Unified Item Card — All-in-One Item + Base Unit + 0..N Sub-Units).
 *
 * تدعم وضعين:
 * - "full": للإدارة الكاملة من شاشة الأصناف (بيانات + كود/باركود + قالب وحدات + أساسية + فرعية + أسعار).
 * - "compact": للإنشاء الفوري السريع بضغطة Alt+C من داخل الفواتير والحركات، مع زر توسعة فورية بدون فقدان البيانات.
 *
 * كل حفظ يمرّ عبر الـ endpoint الذرّي POST / PUT /api/items-with-units في معاملة SQLite واحدة.
 */

const PRICE_FIELD_META = [
  { key: "purchase_price", label: "سعر الشراء" },
  { key: "retail_price", label: "سعر قطاعي" },
  { key: "wholesale_price", label: "سعر جملة" },
  { key: "special_price", label: "سعر خاص" },
];

function priceToInput(val) {
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? String(num) : "";
}

/**
 * Pure helper for applying a UoM Group template onto existing item sub-unit drafts.
 * - Matches existing rows by unit ID to preserve relation `id`, prices, barcodes, and touched state.
 * - Keeps locked/used rows intact even if absent from the template (prevents delete failures & data loss).
 * - Marks newly introduced template rows with `fromTemplate: true` so "مسح القالب" removes ONLY template rows.
 */
export function mergeUomTemplateSubUnits({
  existingDrafts = [],
  templateSubs = [],
  lockedUnitIds = [],
  baseUnitId = "",
} = {}) {
  const lockedSet = new Set(
    (Array.isArray(lockedUnitIds) ? lockedUnitIds : []).map((id) => normalizeText(id)).filter(Boolean)
  );
  const existingByUnit = new Map();
  const manualOrSavedDrafts = [];

  for (const d of Array.isArray(existingDrafts) ? existingDrafts : []) {
    if (!d) continue;
    const uId = normalizeText(d.unit);
    if (uId) existingByUnit.set(uId, d);
    manualOrSavedDrafts.push(d);
  }

  const next = [];
  const usedUnits = new Set(baseUnitId ? [baseUnitId] : []);

  for (const s of Array.isArray(templateSubs) ? templateSubs : []) {
    const unitId = normalizeText(s?.unit || "");
    if (!unitId || usedUnits.has(unitId)) continue;
    usedUnits.add(unitId);

    const tplFactor =
      s?.conversion_factor !== undefined && s?.conversion_factor !== null
        ? String(s.conversion_factor)
        : "";
    const existing = existingByUnit.get(unitId);

    if (existing) {
      const isLocked = Boolean(existing.id && lockedSet.has(unitId));
      const factorChanged = !isLocked && tplFactor && normalizeText(existing.conversion_factor) !== normalizeText(tplFactor);
      const nextTouched = { ...(existing.touched || {}) };
      if (factorChanged) nextTouched.conversion_factor = true;
      next.push({
        ...existing,
        conversion_factor: isLocked ? existing.conversion_factor : (tplFactor || existing.conversion_factor),
        touched: nextTouched,
      });
    } else {
      next.push({
        id: "",
        unit: unitId,
        conversion_factor: tplFactor,
        purchase_price: "",
        retail_price: "",
        wholesale_price: "",
        special_price: "",
        barcode: "",
        showPrices: false,
        fromTemplate: true,
        touched: {},
      });
    }
  }

  // Preserve saved relations and manual non-template drafts not listed in the template
  // so applying a template never silently drops locked rows, prices, or barcodes.
  for (const d of manualOrSavedDrafts) {
    const unitId = normalizeText(d.unit);
    if (unitId && usedUnits.has(unitId)) continue;
    const hasSavedId = Boolean(d.id);
    const isLocked = Boolean(hasSavedId && unitId && lockedSet.has(unitId));
    const hasCustomData = Boolean(
      !d.fromTemplate
      && (unitId || PRICE_FIELD_META.some((p) => String(d[p.key] || "").trim() !== "") || normalizeBarcodeValue(d.barcode || ""))
    );
    if (isLocked || hasSavedId || hasCustomData) {
      next.push(d);
      if (unitId) usedUnits.add(unitId);
    }
  }

  return next;
}

const MRU_ITEM_SET_KEY = "mes_mru_item_set";

function readMruItemSet(validSets = []) {
  const store = resolveStorage();
  if (!store) return "";
  try {
    const id = normalizeText(store.getItem(MRU_ITEM_SET_KEY) || "");
    if (!id) return "";
    return validSets.some((s) => s.id === id && s.is_active !== false) ? id : "";
  } catch (_) {
    return "";
  }
}

function writeMruItemSet(setId) {
  const clean = normalizeText(setId);
  if (!clean) return;
  const store = resolveStorage();
  if (!store) return;
  try {
    store.setItem(MRU_ITEM_SET_KEY, clean);
  } catch (_) {
    // ignore storage quota errors
  }
}

export function openItemCardModal({
  existingItem = null,
  duplicateFrom = null,
  mode = "full",
  focusTarget = "name", // "name" | "base_unit" | "barcode"
  initialName = "",
  initialBarcode = "",
  preferredPriceField = "purchase_price",
  items = [],
  itemSets = [],
  itemFamilies = [],
  units = [],
  uomGroups = [],
  relations = [],
  usedUnitsMap = null,
  onSaved = null,
  onUseExisting = null,
  onMasterDataChanged = null,
  restoreFocus = true,
  initialRestoreFocus = null,
} = {}) {
  const isEdit = Boolean(existingItem);
  const isDuplicate = Boolean(!isEdit && duplicateFrom);
  const sourceItem = isEdit ? existingItem : isDuplicate ? duplicateFrom : null;

  let currentMode = isEdit ? "full" : mode;
  let localItems = Array.isArray(items) ? [...items] : [];
  let localSets = Array.isArray(itemSets) ? [...itemSets] : [];
  let localFamilies = Array.isArray(itemFamilies) ? [...itemFamilies] : [];
  let localUnits = Array.isArray(units) ? [...units] : [];
  let localGroups = Array.isArray(uomGroups) ? [...uomGroups] : [];
  const localRelations = Array.isArray(relations) ? [...relations] : [];

  const sourceRels = sourceItem
    ? localRelations.filter((r) => normalizeText(r.item) === normalizeText(sourceItem.id))
    : [];
  const sourceBaseRel = sourceRels.find((r) => Boolean(r.is_base)) || null;
  const sourceSubRels = sourceRels
    .filter((r) => !r.is_base)
    .sort((a, b) => (Number(a.conversion_factor) || 0) - (Number(b.conversion_factor) || 0));

  const subUnitDrafts = sourceSubRels.map((rel) => ({
    id: isEdit ? rel.id : "",
    initialUnit: isEdit ? normalizeText(rel.unit || "") : "",
    initialUpdated: isEdit ? String(rel.updated || "") : "",
    unit: normalizeText(rel.unit || ""),
    conversion_factor: rel.conversion_factor !== undefined && rel.conversion_factor !== null
      ? String(rel.conversion_factor)
      : "",
    purchase_price: priceToInput(rel.purchase_price),
    retail_price: priceToInput(rel.retail_price),
    wholesale_price: priceToInput(rel.wholesale_price),
    special_price: priceToInput(rel.special_price),
    barcode: isEdit ? normalizeBarcodeValue(rel.barcode || "") : "",
    showPrices: PRICE_FIELD_META.some((p) => Number(rel[p.key]) > 0) || Boolean(isEdit && rel.barcode),
    fromTemplate: false,
    touched: {},
  }));

  const hasSubUnitContent = (sub) => {
    if (!sub) return false;
    if (normalizeText(sub.id)) return true;
    if (normalizeText(sub.unit)) return true;
    if (String(sub.conversion_factor ?? "").trim() !== "") return true;
    if (normalizeBarcodeValue(sub.barcode || "")) return true;
    return PRICE_FIELD_META.some((pf) => {
      const raw = sub[pf.key];
      if (raw === null || raw === undefined) return false;
      const cleaned = toWesternDigits(String(raw)).replace(/,/g, "").trim();
      return cleaned !== "" && Number(cleaned) !== 0;
    });
  };

  let subUnitsMutated = false;
  const baseUnitTouched = {
    unit: false,
    purchase_price: false,
    retail_price: false,
    wholesale_price: false,
    special_price: false,
    barcode: false,
  };
  const initialBaseUnitId = normalizeText(sourceBaseRel?.unit || "");

  const subCombos = [];
  let submitting = false;
  let keepOpenAfterSave = false;
  let inheritDuplicateActive = isDuplicate;

  const errorBanner = el("div", { className: "form-error", hidden: true });
  const unitUsageReasons = { ...(usedUnitsMap && typeof usedUnitsMap === "object" ? usedUnitsMap : {}) };
  let unitUsageReady = Promise.resolve(!isEdit || Boolean(usedUnitsMap));
  let isDisposed = false;
  const legacyMissingBaseNotice = isEdit && (!sourceBaseRel || !normalizeText(sourceBaseRel.unit))
    ? el("div", {
        className: "bulk-info-banner",
        text: "هذا الصنف لا يملك وحدة أساسية معيّنة بعد. اختر الوحدة الأساسية أدناه ثم اضغط حفظ لتفعيل استخدامه في الفواتير والحركات.",
      })
    : null;
  const duplicateBanner = isDuplicate
    ? el("div", {
        className: "bulk-info-banner",
        text: `نسخ من "${duplicateFrom.name}": تم نسخ الفئة والعائلة وقالب الوحدات والوحدة الأساسية والفرعية والأسعار، وتفريغ الاسم والكود والباركود.`,
      })
    : null;

  function getUnitName(unitId) {
    const found = localUnits.find((u) => u.id === unitId);
    return found ? found.name : "";
  }

  function toSetOptions(includeId = "") {
    return localSets
      .filter((s) => s.is_active !== false || (includeId && s.id === includeId))
      .map((s) => ({
        value: s.id,
        label: s.is_active === false ? `${s.name} (معطلة)` : s.name,
      }));
  }

  function toFamilyOptions(includeId = "") {
    return localFamilies
      .filter((f) => f.is_active !== false || (includeId && f.id === includeId))
      .map((f) => ({
        value: f.id,
        label: f.is_active === false ? `${f.name} (معطلة)` : f.name,
      }));
  }

  function toUnitOptions(includeId = "") {
    return localUnits
      .filter((u) => u.is_active !== false || (includeId && u.id === includeId))
      .map((u) => ({
        value: u.id,
        label: u.is_active === false ? `${u.name} (معطلة)` : u.name,
      }));
  }

  function toGroupOptions(includeId = "") {
    return localGroups
      .filter((g) => g.is_active !== false || (includeId && g.id === includeId))
      .map((g) => {
        const baseName = getUnitName(g.base_unit) || g.expand?.base_unit?.name || "";
        const subCount = parseSubUnits(g.sub_units).length;
        return {
          value: g.id,
          label: g.is_active === false ? `${g.name} (معطل)` : g.name,
          subLabel: baseName
            ? `${baseName}${subCount > 0 ? ` + ${formatNumber(subCount, 0)} فرعية` : ""}`
            : "",
        };
      });
  }

  function syncUnitOptionsEverywhere() {
    baseUnitCombo.setOptions(toUnitOptions(baseUnitCombo.getValue()));
    subCombos.forEach((entry) => {
      entry.combo.setOptions(toUnitOptions(entry.combo.getValue()));
      entry.updatePreview();
    });
  }

  function registerUnit(unit) {
    if (!unit?.id) return;
    if (!localUnits.some((u) => u.id === unit.id)) localUnits.push(unit);
    syncUnitOptionsEverywhere();
    uomGroupCombo.setOptions(toGroupOptions(uomGroupCombo.getValue()));
    onMasterDataChanged?.({ type: "unit", record: unit });
  }

  // ---- Item Fields ----
  const nameInput = el("input", {
    className: `input ${isDuplicate ? "input-needs-unique" : ""}`.trim(),
    type: "text",
    required: true,
    maxLength: 120,
    placeholder: isDuplicate
      ? `أدخل اسماً جديداً (الأصل: ${duplicateFrom.name})`
      : "مثال: جبن أبيض طازج 500 جم",
    value: isEdit ? existingItem.name : isDuplicate ? "" : initialName,
  });
  if (isDuplicate) {
    nameInput.addEventListener("input", () => {
      nameInput.classList.toggle("input-needs-unique", !normalizeText(nameInput.value));
    });
  }

  const dupBanner = createDuplicateWarningBanner({
    input: nameInput,
    getExistingRecords: () => localItems,
    excludeId: existingItem?.id || null,
    getMeta: (rec) => {
      const base = localRelations.find((r) => r.item === rec.id && r.is_base && r.unit);
      const uName = base ? getUnitName(base.unit) : "";
      return uName ? `الوحدة: ${uName}` : "";
    },
    onUseExisting: !isEdit && typeof onUseExisting === "function"
      ? (rec) => {
          close();
          onUseExisting(rec);
        }
      : null,
  });

  const itemCodeInput = el("input", {
    className: "input ltr-num",
    type: "text",
    maxLength: 60,
    placeholder: "اختياري — مثال: RAW-001",
    value: isEdit ? normalizeText(existingItem.item_code || "") : "",
  });

  const itemBarcodeInput = el("input", {
    className: "input ltr-num",
    type: "text",
    maxLength: 80,
    placeholder: "اختياري — امسح أو اكتب الباركود",
    value: isEdit ? normalizeBarcodeValue(existingItem.barcode || "") : normalizeBarcodeValue(initialBarcode || ""),
  });

  const netWeightInput = el("input", {
    className: "input ltr-num",
    type: "number",
    step: "any",
    min: "0",
    placeholder: "اختياري — مثال: 0.500",
    value:
      sourceItem?.net_weight !== undefined
      && sourceItem?.net_weight !== null
      && Number(sourceItem.net_weight) > 0
        ? String(sourceItem.net_weight)
        : "",
  });

  const notesInput = el("textarea", {
    className: "textarea",
    rows: 2,
    maxLength: 500,
    placeholder: "ملاحظات اختيارية حول الصنف ومواصفاته",
  });
  notesInput.value = sourceItem?.notes || "";

  const defaultItemSetId = sourceItem?.item_set
    ? sourceItem.item_set
    : (!isEdit && !isDuplicate && currentMode === "compact")
      ? readMruItemSet(localSets)
      : "";

  const itemSetCombo = createSearchableSelect({
    options: toSetOptions(defaultItemSetId),
    value: defaultItemSetId,
    placeholder: "بدون فئة (اختياري)...",
    searchPlaceholder: "ابحث عن فئة...",
    ariaLabel: "فئة الصنف",
    inlineCreate: {
      label: "إضافة فئة جديدة",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        openItemSetQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingSets: localSets,
          onCreated: (created) => {
            if (!localSets.some((s) => s.id === created.id)) localSets.push(created);
            select.setOptions(toSetOptions(created.id), { value: created.id });
            onMasterDataChanged?.({ type: "itemSet", record: created });
          },
          onUseExisting: (existing) => {
            select.setValue(existing.id, { emit: true });
          },
        });
      },
    },
  });

  const itemFamilyCombo = createSearchableSelect({
    options: toFamilyOptions(sourceItem?.item_family || ""),
    value: sourceItem?.item_family || "",
    placeholder: "بدون عائلة (اختياري)...",
    searchPlaceholder: "ابحث عن عائلة...",
    ariaLabel: "عائلة الصنف",
    inlineCreate: {
      label: "إضافة عائلة جديدة",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        openItemFamilyQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingFamilies: localFamilies,
          onCreated: (created) => {
            if (!localFamilies.some((f) => f.id === created.id)) localFamilies.push(created);
            select.setOptions(toFamilyOptions(created.id), { value: created.id });
            onMasterDataChanged?.({ type: "itemFamily", record: created });
          },
          onUseExisting: (existing) => {
            select.setValue(existing.id, { emit: true });
          },
        });
      },
    },
  });

  // ---- Base Unit & Prices ----
  const baseUnitCombo = createSearchableSelect({
    options: toUnitOptions(sourceBaseRel?.unit || ""),
    value: sourceBaseRel?.unit || "",
    placeholder: "اختر الوحدة الأساسية...",
    searchPlaceholder: "ابحث عن وحدة...",
    required: true,
    ariaLabel: "الوحدة الأساسية",
    inlineCreate: {
      label: "إضافة وحدة جديدة",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        openUnitQuickModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingUnits: localUnits,
          onCreated: (created) => {
            registerUnit(created);
            select.setValue(created.id, { emit: true });
          },
          onUseExisting: (existing) => {
            select.setValue(existing.id, { emit: true });
          },
        });
      },
    },
    onChange: (val) => {
      baseUnitTouched.unit = normalizeText(val) !== initialBaseUnitId;
      subCombos.forEach((entry) => entry.updatePreview());
    },
  });

  const baseUnitUsageHint = el("div", {
    className: "form-hint",
    hidden: true,
  });

  function syncBaseUnitUsageLock() {
    if (!isEdit || !initialBaseUnitId) return;
    const reason = unitUsageReasons[initialBaseUnitId] || "";
    const locked = Boolean(reason);
    baseUnitCombo.setDisabled(locked);
    if (locked) {
      baseUnitUsageHint.textContent = `لا يمكن تغيير الوحدة الأساسية لأنها مرتبطة بـ ${reason}.`;
      baseUnitUsageHint.hidden = false;
      baseUnitCombo.element.title = baseUnitUsageHint.textContent;
    } else {
      baseUnitUsageHint.textContent = "";
      baseUnitUsageHint.hidden = true;
      baseUnitCombo.element.removeAttribute("title");
    }
  }
  syncBaseUnitUsageLock();

  const basePriceInputs = {};
  for (const pf of PRICE_FIELD_META) {
    basePriceInputs[pf.key] = el("input", {
      className: "input ltr-num",
      type: "number",
      step: "any",
      min: "0",
      placeholder: "اختياري",
      value: priceToInput(sourceBaseRel?.[pf.key]),
      "aria-label": `${pf.label} للوحدة الأساسية`,
      onInput: () => {
        baseUnitTouched[pf.key] = true;
      },
    });
  }

  const baseUnitBarcodeInput = el("input", {
    className: "input ltr-num",
    type: "text",
    maxLength: 80,
    placeholder: "باركود الوحدة الأساسية (اختياري)",
    value: isEdit ? normalizeBarcodeValue(sourceBaseRel?.barcode || "") : "",
    onInput: () => {
      baseUnitTouched.barcode = true;
    },
  });

  // ---- UoM Group Template ----
  async function applyUomGroupTemplate(groupId) {
    if (!groupId) return;
    const grp = localGroups.find((g) => g.id === groupId);
    if (!grp) return;

    const grpSubs = parseSubUnits(grp.sub_units);
    const hasExistingCustomUnits =
      subUnitDrafts.length > 0 && subUnitDrafts.some((r) => r.unit || r.conversion_factor);
    if (hasExistingCustomUnits) {
      const ok = await confirmDialog({
        title: "تطبيق قالب الوحدات",
        message: `سيتم دمج وحدات قالب "${grp.name}" مع البطاقة. إذا أصبحت وحدة فرعية هي الوحدة الأساسية، فسيُزال سطرها الفرعي. معامل التحويل يُنسخ ولا يُربط بشكل حيّ. هل تريد المتابعة؟`,
        confirmText: "نعم، طبّق القالب",
        cancelText: "إبقاء الحالي",
      });
      if (!ok) return;
    }

    const usageKnown = await unitUsageReady;
    if (isDisposed || submitting || uomGroupCombo.getValue() !== groupId) return;
    if (!usageKnown) {
      showToast("تعذر التحقق من استخدام وحدات الصنف. أعد فتح البطاقة وحاول مجدداً.", "warning");
      return;
    }

    const currentBaseUnit = baseUnitCombo.getValue();
    const nextBaseUnit = normalizeText(grp.base_unit) || currentBaseUnit;
    const lockedUnitIds = Object.keys(unitUsageReasons);
    const baseChanges = nextBaseUnit !== currentBaseUnit;
    if (nextBaseUnit && (
      subUnitDrafts.some((row) => row.id && row.unit === nextBaseUnit && lockedUnitIds.includes(nextBaseUnit))
      || (nextBaseUnit !== initialBaseUnitId && lockedUnitIds.includes(initialBaseUnitId))
    )) {
      showToast("لا يمكن تطبيق القالب لأن تغيير الوحدة الأساسية يؤثر على وحدة مستخدمة.", "warning");
      return;
    }

    const merged = mergeUomTemplateSubUnits({
      existingDrafts: subUnitDrafts,
      templateSubs: grpSubs,
      lockedUnitIds,
      baseUnitId: nextBaseUnit,
    });
    const templateUnits = new Set(grpSubs.map((row) => normalizeText(row?.unit)));
    if (baseChanges && merged.some((row) =>
      !templateUnits.has(row.unit) || (row.id && lockedUnitIds.includes(row.unit))
    )) {
      showToast("لا يمكن تغيير الوحدة الأساسية بهذا القالب لأن بعض معاملات التحويل الحالية ستبقى دون تحديث.", "warning");
      return;
    }

    if (baseChanges) baseUnitCombo.setValue(nextBaseUnit, { emit: true });
    subUnitDrafts.length = 0;
    for (const row of merged) subUnitDrafts.push(row);
    subUnitsMutated = true;
    clearTemplateBtn.hidden = false;
    renderSubUnits();
    showToast(`تم تطبيق قالب "${grp.name}" (${formatNumber(grpSubs.length, 0)} وحدة فرعية).`, "info", 2400);
  }

  function clearUomGroupTemplate() {
    uomGroupCombo.setValue("", { emit: false });
    applyTemplateBtn.hidden = true;
    clearTemplateBtn.hidden = true;
    // Remove ONLY template-copied (unsaved) sub-units; keep all saved/manual rows intact.
    const keptExisting = subUnitDrafts.filter((r) => Boolean(r.id) || !r.fromTemplate);
    if (keptExisting.length !== subUnitDrafts.length) subUnitsMutated = true;
    subUnitDrafts.length = 0;
    for (const r of keptExisting) subUnitDrafts.push(r);
    if (!isEdit) {
      baseUnitCombo.setValue("", { emit: true });
    }
    renderSubUnits();
    showToast("تم مسح قالب الوحدات والوحدات المنسوخة منه.", "info", 2200);
  }

  const uomGroupCombo = createSearchableSelect({
    options: toGroupOptions(sourceItem?.uom_group || ""),
    value: sourceItem?.uom_group || "",
    placeholder: "بدون قالب (تحديد يدوي للوحدات)...",
    searchPlaceholder: "ابحث عن قالب...",
    ariaLabel: "قالب الوحدات",
    inlineCreate: {
      label: "إنشاء قالب وحدات جديد",
      shortcut: "Alt+C",
      onCreate: ({ query, select, trigger }) => {
        openUomGroupFormModal({
          initialName: query,
          initialRestoreFocus: trigger || null,
          existingGroups: localGroups,
          units: localUnits,
          onUnitCreated: (u) => registerUnit(u),
          onCreated: async (created) => {
            if (!localGroups.some((g) => g.id === created.id)) localGroups.push(created);
            select.setOptions(toGroupOptions(created.id), { value: created.id });
            onMasterDataChanged?.({ type: "uomGroup", record: created });
            await applyUomGroupTemplate(created.id);
          },
          onUseExisting: async (existing) => {
            select.setValue(existing.id, { emit: false });
            await applyUomGroupTemplate(existing.id);
          },
        });
      },
    },
    onChange: (val) => {
      applyTemplateBtn.hidden = !val;
      clearTemplateBtn.hidden = !val;
      if (val && !isEdit) {
        applyUomGroupTemplate(val);
      }
    },
  });

  const applyTemplateBtn = el("button", {
    type: "button",
    className: "btn btn-secondary btn-sm modal-skip-enter",
    text: "نسخ وحدات القالب الآن",
    hidden: !sourceItem?.uom_group,
    onClick: () => applyUomGroupTemplate(uomGroupCombo.getValue()),
  });

  const clearTemplateBtn = el("button", {
    type: "button",
    className: "btn btn-ghost btn-sm modal-skip-enter",
    text: "مسح القالب",
    hidden: !sourceItem?.uom_group,
    onClick: () => clearUomGroupTemplate(),
  });

  // ---- Sub-Units List ----
  const subUnitsContainer = el("div", { className: "ic-subunits-list" });
  const emptySubsHint = el("div", {
    className: "ic-subunits-empty",
    text: "اختياري: يمكنك الاكتفاء بالوحدة الأساسية فقط، أو إضافة وحدة فرعية واحدة أو أكثر (مثل: كرتونة = 24 قطعة).",
  });

  function renderSubUnits() {
    while (subCombos.length > 0) {
      subCombos.pop().combo.destroy();
    }
    clearChildren(subUnitsContainer);

    if (subUnitDrafts.length === 0) {
      subUnitsContainer.appendChild(emptySubsHint);
      return;
    }

    subUnitDrafts.forEach((row, idx) => {
      const origUnitId = normalizeText(row.unit);
      const usageReason = row.id && origUnitId ? (unitUsageReasons[origUnitId] || "") : "";
      const isLockedByUsage = Boolean(usageReason);
      const previewEl = el("span", { className: "ic-factor-preview" });
      const updatePreview = () => {
        const subName = getUnitName(row.unit);
        const baseName = getUnitName(baseUnitCombo.getValue());
        const num = Number(String(row.conversion_factor || "").replace(/,/g, ""));
        if (subName && baseName && Number.isFinite(num) && num > 0) {
          previewEl.textContent = `1 ${subName} = ${formatNumber(num, 6)} ${baseName}`;
          previewEl.hidden = false;
        } else {
          previewEl.hidden = true;
        }
      };

      const combo = createSearchableSelect({
        options: toUnitOptions(row.unit),
        value: row.unit,
        placeholder: "اختر وحدة فرعية...",
        searchPlaceholder: "ابحث عن وحدة...",
        disabled: isLockedByUsage,
        ariaLabel: `الوحدة الفرعية ${idx + 1}`,
        inlineCreate: isLockedByUsage ? null : {
          label: "إضافة وحدة جديدة",
          shortcut: "Alt+C",
          onCreate: ({ query, select, trigger }) => {
            openUnitQuickModal({
              initialName: query,
              initialRestoreFocus: trigger || null,
              existingUnits: localUnits,
              onCreated: (created) => {
                registerUnit(created);
                row.unit = created.id;
                select.setValue(created.id, { emit: true });
              },
              onUseExisting: (existing) => {
                row.unit = existing.id;
                select.setValue(existing.id, { emit: true });
              },
            });
          },
        },
        onChange: (val) => {
          row.unit = val;
          row.touched = { ...(row.touched || {}), unit: true };
          subUnitsMutated = true;
          updatePreview();
        },
      });
      subCombos.push({ combo, updatePreview });

      const factorInput = el("input", {
        className: "input ltr-num",
        type: "number",
        step: "any",
        min: "0.000001",
        placeholder: "مثال: 24 أو 0.001",
        value: row.conversion_factor,
        "aria-label": `معامل التحويل ${idx + 1}`,
        onInput: () => {
          row.conversion_factor = factorInput.value;
          row.touched = { ...(row.touched || {}), conversion_factor: true };
          subUnitsMutated = true;
          updatePreview();
        },
      });

      const subPricesWrap = el("div", {
        className: "ic-subunit-prices",
        hidden: !row.showPrices,
      }, [
        el("div", { className: "form-row-4" }, PRICE_FIELD_META.map((pf) =>
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: pf.label }),
            el("input", {
              className: "input ltr-num",
              type: "number",
              step: "any",
              min: "0",
              placeholder: "اختياري",
              value: row[pf.key],
              onInput: (e) => {
                row[pf.key] = e.target.value;
                row.touched = { ...(row.touched || {}), [pf.key]: true };
                subUnitsMutated = true;
              },
            }),
          ])
        )),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "باركود هذه الوحدة (اختياري)" }),
          el("input", {
            className: "input ltr-num",
            type: "text",
            maxLength: 80,
            placeholder: "مثال: باركود الكرتونة",
            value: row.barcode,
            onInput: (e) => {
              row.barcode = e.target.value;
              row.touched = { ...(row.touched || {}), barcode: true };
              subUnitsMutated = true;
            },
          }),
        ]),
      ]);

      const togglePricesBtn = el("button", {
        type: "button",
        className: "btn btn-ghost btn-sm modal-skip-enter",
        text: row.showPrices ? "إخفاء الأسعار والباركود" : "الأسعار والباركود",
        onClick: () => {
          row.showPrices = !row.showPrices;
          subPricesWrap.hidden = !row.showPrices;
          togglePricesBtn.textContent = row.showPrices ? "إخفاء الأسعار والباركود" : "الأسعار والباركود";
        },
      });

      const removeBtn = el("button", {
        type: "button",
        className: "btn btn-ghost btn-icon modal-skip-enter",
        disabled: isLockedByUsage,
        "aria-label": `حذف الوحدة الفرعية ${idx + 1}`,
        onClick: () => {
          if (isLockedByUsage) return;
          subUnitDrafts.splice(idx, 1);
          subUnitsMutated = true;
          renderSubUnits();
        },
      }, [createIcon("trash", { size: 15 })]);
      setTooltip(
        removeBtn,
        isLockedByUsage
          ? `لا يمكن حذف أو تغيير هذه الوحدة لأنها مرتبطة بـ: ${usageReason}`
          : row.id
            ? "حذف الوحدة (يُمنع إن كانت مستخدمة في حركات أو وصفات)"
            : "إزالة السطر"
      );

      updatePreview();

      const usageBadge = isLockedByUsage
        ? el("span", { className: "badge badge-warning", text: "مرتبطة بحركات" })
        : row.id
          ? el("span", { className: "badge badge-neutral", text: "مربوطة مسبقاً" })
          : null;
      if (usageBadge && isLockedByUsage) {
        setTooltip(usageBadge, `لا يمكن تغيير الوحدة أو حذفها لأنها مرتبطة بـ: ${usageReason}`);
      }

      subUnitsContainer.appendChild(
        el("div", { className: "ic-subunit-row" }, [
          el("div", { className: "ic-subunit-main" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: `وحدة فرعية #${formatNumber(idx + 1, 0)}` }),
              combo.element,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: "معامل التحويل" }),
              factorInput,
            ]),
            el("div", { className: "ic-subunit-actions" }, [togglePricesBtn, removeBtn]),
          ]),
          el("div", { className: "ic-subunit-meta-bar" }, [
            previewEl,
            usageBadge,
          ]),
          subPricesWrap,
        ])
      );
    });
  }

  const addSubUnitBtn = el("button", {
    type: "button",
    className: "btn btn-secondary btn-sm modal-skip-enter",
    onClick: () => {
      subUnitDrafts.push({
        id: "",
        unit: "",
        conversion_factor: "",
        purchase_price: "",
        retail_price: "",
        wholesale_price: "",
        special_price: "",
        barcode: "",
        showPrices: false,
        fromTemplate: false,
        touched: {},
      });
      subUnitsMutated = true;
      renderSubUnits();
      subCombos[subCombos.length - 1]?.combo?.focus?.({ preventScroll: true });
    },
  }, [createIcon("plus", { size: 14 }), el("span", { text: "إضافة وحدة فرعية" })]);

  // ---- Dynamic Layout Switching (compact <-> full without losing inputs!) ----
  const formContentHost = el("div", { className: "form-stack" });
  const preferredPriceMeta =
    PRICE_FIELD_META.find((p) => p.key === preferredPriceField) || PRICE_FIELD_META[0];

  const expandToFullBtn = el("button", {
    type: "button",
    className: "btn btn-ghost btn-sm ic-expand-btn modal-skip-enter",
    onClick: () => {
      currentMode = "full";
      formContentHost.closest(".modal-dialog")?.classList.add("modal-dialog--wide");
      renderFormLayout();
    },
  }, [
    createIcon("layers", { size: 14 }),
    el("span", { text: "توسيع البطاقة (قالب وحدات، وحدات فرعية، أسعار كاملة، باركود، عائلة)" }),
  ]);

  function renderFormLayout() {
    clearChildren(formContentHost);
    if (legacyMissingBaseNotice) formContentHost.appendChild(legacyMissingBaseNotice);
    if (duplicateBanner) formContentHost.appendChild(duplicateBanner);
    formContentHost.appendChild(errorBanner);

    if (currentMode === "compact") {
      formContentHost.append(
        el("section", { className: "form-section" }, [
          el("div", { className: "form-row-2" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "اسم الصنف",
                el("span", { className: "form-required", text: "*" }),
              ]),
              nameInput,
              dupBanner.element,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label" }, [
                "الوحدة الأساسية",
                el("span", { className: "form-required", text: "*" }),
              ]),
              baseUnitCombo.element,
              baseUnitUsageHint,
            ]),
          ]),
          el("div", { className: "form-row-2" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: "قالب وحدات (اختياري)" }),
              uomGroupCombo.element,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: `${preferredPriceMeta.label} الاسترشادي (اختياري)` }),
              basePriceInputs[preferredPriceMeta.key],
            ]),
          ]),
          el("div", { className: "form-row-2" }, [
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: "فئة الصنف (اختياري)" }),
              itemSetCombo.element,
            ]),
            el("div", { className: "form-field" }, [
              el("label", { className: "form-label", text: "كود الصنف / باركود (اختياري)" }),
              initialBarcode ? itemBarcodeInput : itemCodeInput,
            ]),
          ]),
          el("div", { className: "ic-compact-footer-link" }, [
            clearTemplateBtn,
            expandToFullBtn,
          ]),
        ])
      );
      return;
    }

    renderSubUnits();
    formContentHost.append(
      el("section", { className: "form-section" }, [
        el("div", { className: "form-section-head" }, [
          el("div", { className: "form-section-title" }, [
            el("span", { className: "form-section-num", text: "1" }),
            el("span", { text: "البيانات الأساسية للصنف" }),
          ]),
        ]),
        el("div", { className: "form-row-2" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              "اسم الصنف",
              el("span", { className: "form-required", text: "*" }),
            ]),
            nameInput,
            dupBanner.element,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "فئة الصنف (اختياري)" }),
            itemSetCombo.element,
          ]),
        ]),
        el("div", { className: "form-row-2" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "عائلة الصنف (اختياري)" }),
            itemFamilyCombo.element,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الوزن الصافي (اختياري)" }),
            netWeightInput,
          ]),
        ]),
        el("div", { className: "form-row-2" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "كود الصنف / SKU (اختياري)" }),
            itemCodeInput,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "الباركود الرئيسي (اختياري)" }),
            itemBarcodeInput,
          ]),
        ]),
      ]),

      el("section", { className: "form-section" }, [
        el("div", { className: "form-section-head" }, [
          el("div", { className: "form-section-title" }, [
            el("span", { className: "form-section-num", text: "2" }),
            el("span", { text: "الوحدة الأساسية وقالب الوحدات" }),
          ]),
          el("div", { style: "display:flex;gap:0.4rem;flex-wrap:wrap;" }, [
            clearTemplateBtn,
            applyTemplateBtn,
          ]),
        ]),
        el("div", { className: "form-row-2" }, [
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: "تطبيق قالب وحدات جاهز (اختياري)" }),
            uomGroupCombo.element,
          ]),
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label" }, [
              "الوحدة الأساسية (معامل = 1)",
              el("span", { className: "form-required", text: "*" }),
            ]),
            baseUnitCombo.element,
            baseUnitUsageHint,
          ]),
        ]),
        el("div", { className: "form-row-4" }, PRICE_FIELD_META.map((pf) =>
          el("div", { className: "form-field" }, [
            el("label", { className: "form-label", text: pf.label }),
            basePriceInputs[pf.key],
          ])
        )),
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "باركود الوحدة الأساسية (اختياري)" }),
          baseUnitBarcodeInput,
        ]),
      ]),

      el("section", { className: "form-section" }, [
        el("div", { className: "form-section-head" }, [
          el("div", { className: "form-section-title" }, [
            el("span", { className: "form-section-num", text: "3" }),
            el("span", { text: "الوحدات الفرعية ومعاملات التحويل (اختياري)" }),
          ]),
          addSubUnitBtn,
        ]),
        subUnitsContainer,
      ]),

      el("section", { className: "form-section" }, [
        el("div", { className: "form-field" }, [
          el("label", { className: "form-label", text: "ملاحظات عامة على الصنف (اختياري)" }),
          notesInput,
        ]),
      ])
    );
  }

  // ---- Validation & Atomic Submit ----
  function validateCardLocally() {
    const itemPayload = {
      name: nameInput.value,
      item_set: itemSetCombo.getValue(),
      item_family: itemFamilyCombo.getValue(),
      item_code: itemCodeInput.value,
      barcode: itemBarcodeInput.value,
      net_weight: netWeightInput.value,
      notes: notesInput.value,
    };
    const itemErr = validateItemPayload(itemPayload, localItems, existingItem?.id || null);
    if (itemErr) return itemErr;

    const baseUnitId = baseUnitCombo.getValue();
    if (!baseUnitId) {
      return "يرجى اختيار الوحدة الأساسية للصنف (أو إنشاء وحدة جديدة من داخل القائمة).";
    }

    const seenUnits = new Set(baseUnitId ? [baseUnitId] : []);
    const seenBarcodes = new Set();
    const mainBc = normalizeBarcodeValue(itemBarcodeInput.value);
    if (mainBc) seenBarcodes.add(mainBc);
    const baseBc = normalizeBarcodeValue(baseUnitBarcodeInput.value);
    if (baseBc) {
      if (seenBarcodes.has(baseBc)) {
        return `الباركود "${baseBc}" مكرر بين الصنف الرئيسي والوحدة الأساسية.`;
      }
      seenBarcodes.add(baseBc);
    }

    for (let i = 0; i < subUnitDrafts.length; i++) {
      const sub = subUnitDrafts[i];
      if (!hasSubUnitContent(sub)) continue;
      if (!sub.unit) return `يرجى اختيار الوحدة في السطر الفرعي رقم ${i + 1}.`;
      if (seenUnits.has(sub.unit)) {
        return sub.unit === baseUnitId
          ? `الوحدة في السطر الفرعي رقم ${i + 1} هي نفس الوحدة الأساسية للصنف.`
          : `الوحدة في السطر الفرعي رقم ${i + 1} مكررة أكثر من مرة.`;
      }
      seenUnits.add(sub.unit);

      const factorCleaned = toWesternDigits(String(sub.conversion_factor || "")).replace(/,/g, "").trim();
      const factorNum = Number(factorCleaned);
      if (!factorCleaned || !Number.isFinite(factorNum) || factorNum <= 0) {
        return `معامل التحويل في السطر الفرعي رقم ${i + 1} يجب أن يكون رقماً موجباً أكبر من الصفر.`;
      }

      const sbc = normalizeBarcodeValue(sub.barcode || "");
      if (sbc) {
        if (seenBarcodes.has(sbc)) {
          return `الباركود "${sbc}" مكرر داخل بطاقة الصنف.`;
        }
        seenBarcodes.add(sbc);
      }
    }

    return null;
  }

  const submitLabel = isEdit
    ? "حفظ الصنف ووحداته"
    : isDuplicate
      ? "حفظ النسخة الجديدة"
      : "إنشاء الصنف ووحداته";

  const saveBtn = el("button", {
    type: "button",
    className: "btn btn-primary",
  }, [createIcon("save", { size: 15 }), el("span", { text: submitLabel })]);
  setTooltip(saveBtn, submitLabel, "Ctrl+Enter");

  const saveAndAnotherBtn = !isEdit && !onUseExisting
    ? el("button", {
        type: "button",
        className: "btn btn-secondary",
        text: "حفظ وإضافة آخر",
      })
    : null;
  if (saveAndAnotherBtn) {
    setTooltip(saveAndAnotherBtn, "حفظ هذا الصنف والبدء فوراً في إضافة صنف آخر", "Ctrl+Shift+Enter");
  }

  const setBusy = (busy) => {
    submitting = busy;
    saveBtn.disabled = busy;
    if (saveAndAnotherBtn) saveAndAnotherBtn.disabled = busy;
    const lbl = saveBtn.querySelector("span");
    if (lbl) lbl.textContent = busy ? "جاري الحفظ..." : submitLabel;
  };

  const form = el("form", {
    className: "form-stack",
    onSubmit: async (e) => {
      e.preventDefault();
      if (submitting) return;
      const errMsg = validateCardLocally();
      if (errMsg) {
        errorBanner.textContent = errMsg;
        errorBanner.hidden = false;
        return;
      }
      errorBanner.hidden = true;
      setBusy(true);

      const baseUnitId = baseUnitCombo.getValue();
      const baseUnitPayload = isEdit
        ? {
            ...(baseUnitTouched.unit ? { unit: baseUnitId } : {}),
            ...(baseUnitTouched.purchase_price ? { purchase_price: basePriceInputs.purchase_price.value } : {}),
            ...(baseUnitTouched.retail_price ? { retail_price: basePriceInputs.retail_price.value } : {}),
            ...(baseUnitTouched.wholesale_price ? { wholesale_price: basePriceInputs.wholesale_price.value } : {}),
            ...(baseUnitTouched.special_price ? { special_price: basePriceInputs.special_price.value } : {}),
            ...(baseUnitTouched.barcode ? { barcode: baseUnitBarcodeInput.value } : {}),
          }
        : {
            unit: baseUnitId,
            purchase_price: basePriceInputs.purchase_price.value,
            retail_price: basePriceInputs.retail_price.value,
            wholesale_price: basePriceInputs.wholesale_price.value,
            special_price: basePriceInputs.special_price.value,
            barcode: baseUnitBarcodeInput.value,
          };

      const activeSubRows = subUnitDrafts.filter((r) => hasSubUnitContent(r));
      const subUnitsPayload = isEdit && !subUnitsMutated
        ? undefined
        : activeSubRows.map((r) => {
            if (isEdit && r.id) {
              const t = r.touched || {};
              const out = { id: r.id };
              if (r.initialUnit) out.expectedUnit = r.initialUnit;
              if (r.initialUpdated) out.expectedUpdated = r.initialUpdated;
              if (t.unit) out.unit = r.unit;
              if (t.conversion_factor) out.conversion_factor = r.conversion_factor;
              for (const pf of PRICE_FIELD_META) {
                if (t[pf.key]) out[pf.key] = r[pf.key];
              }
              if (t.barcode) out.barcode = r.barcode;
              return out;
            }
            return {
              unit: r.unit,
              conversion_factor: r.conversion_factor,
              purchase_price: r.purchase_price,
              retail_price: r.retail_price,
              wholesale_price: r.wholesale_price,
              special_price: r.special_price,
              barcode: r.barcode,
            };
          });

      const payload = {
        existingItemId: isEdit ? existingItem.id : null,
        item: {
          name: nameInput.value,
          item_set: itemSetCombo.getValue(),
          item_family: itemFamilyCombo.getValue(),
          uom_group: uomGroupCombo.getValue(),
          item_code: itemCodeInput.value,
          barcode: itemBarcodeInput.value,
          net_weight: netWeightInput.value,
          notes: notesInput.value,
          ...(isEdit
            ? {}
            : { is_active: inheritDuplicateActive ? duplicateFrom.is_active !== false : true }),
        },
        ...(!isEdit || Object.keys(baseUnitPayload).length > 0 ? { baseUnit: baseUnitPayload } : {}),
        ...(isEdit && subUnitsPayload !== undefined ? { expectedSubUnitIds: sourceSubRels.map((r) => r.id) } : {}),
        ...(isEdit && (subUnitsPayload !== undefined || Object.keys(baseUnitPayload).length > 0)
          ? { expectedBaseUnitId: initialBaseUnitId }
          : {}),
        ...(subUnitsPayload !== undefined ? { subUnits: subUnitsPayload } : {}),
      };

      try {
        const result = await itemsService.saveWithUnits(payload);
        if (payload.item.item_set) writeMruItemSet(payload.item.item_set);
        showToast(
          isEdit
            ? `تم تحديث الصنف "${result.item.name}" ووحداته بنجاح.`
            : `تم إنشاء الصنف "${result.item.name}" مع وحداته بنجاح.`,
          "success"
        );

        if (!isEdit && keepOpenAfterSave) {
          keepOpenAfterSave = false;
          inheritDuplicateActive = false;
          localItems.push(result.item);
          nameInput.value = "";
          dupBanner.checkNow();
          itemCodeInput.value = "";
          itemBarcodeInput.value = "";
          baseUnitBarcodeInput.value = "";
          netWeightInput.value = "";
          PRICE_FIELD_META.forEach((pf) => {
            basePriceInputs[pf.key].value = "";
          });
          subUnitDrafts.forEach((s) => {
            s.id = "";
            s.barcode = "";
          });
          renderFormLayout();
          setBusy(false);
          if (typeof onSaved === "function") await onSaved(result, { keepOpen: true });
          nameInput.focus({ preventScroll: true });
          return;
        }

        close();
        if (typeof onSaved === "function") await onSaved(result, { keepOpen: false });
      } catch (err) {
        keepOpenAfterSave = false;
        errorBanner.textContent = err.message || "تعذر حفظ الصنف ووحداته.";
        errorBanner.hidden = false;
        setBusy(false);
      }
    },
  }, [formContentHost]);

  saveBtn.addEventListener("click", () => {
    keepOpenAfterSave = false;
    form.requestSubmit();
  });
  if (saveAndAnotherBtn) {
    saveAndAnotherBtn.addEventListener("click", () => {
      keepOpenAfterSave = true;
      form.requestSubmit();
    });
  }
  form.addEventListener("keydown", (e) => {
    if (!isEdit && saveAndAnotherBtn && matchesShortcutEvent(e, "Ctrl+Shift+Enter")) {
      e.preventDefault();
      keepOpenAfterSave = true;
      form.requestSubmit();
    }
  });

  renderFormLayout();

  const close = openModal({
    title: isEdit
      ? `بطاقة الصنف: ${existingItem.name}`
      : isDuplicate
        ? `نسخ صنف ووحداته: ${duplicateFrom.name}`
        : currentMode === "compact"
          ? "إنشاء صنف جديد مع وحدته الأساسية"
          : "إضافة صنف جديد (بطاقة موحّدة)",
    wide: currentMode === "full",
    variant: "form",
    stackKey: "quick-create:item",
    eyebrow: "الأصناف ووحدات القياس",
    restoreFocus,
    initialRestoreFocus,
    body: [form],
    footerEnd: [saveBtn, saveAndAnotherBtn].filter(Boolean),
    onClose: () => {
      isDisposed = true;
      dupBanner.destroy();
      itemSetCombo.destroy();
      itemFamilyCombo.destroy();
      uomGroupCombo.destroy();
      baseUnitCombo.destroy();
      while (subCombos.length > 0) {
        subCombos.pop().combo.destroy();
      }
    },
  });

  if (initialName) dupBanner.checkNow();
  if (isEdit && existingItem?.id && !usedUnitsMap && typeof itemsService.getUnitUsage === "function") {
    unitUsageReady = itemsService
      .getUnitUsage(existingItem.id)
      .then((res) => {
        if (isDisposed || !res?.reasons || typeof res.reasons !== "object" || Array.isArray(res.reasons)) return false;
        let changed = false;
        for (const [uid, reason] of Object.entries(res.reasons)) {
          if (unitUsageReasons[uid] !== reason) {
            unitUsageReasons[uid] = reason;
            changed = true;
          }
        }
        if (changed) {
          syncBaseUnitUsageLock();
          if (currentMode === "full") {
            renderSubUnits();
          }
        }
        return true;
      })
      .catch(() => false);
  }
  if (focusTarget === "base_unit") {
    baseUnitCombo.focus({ preventScroll: true });
  } else if (focusTarget === "barcode") {
    itemBarcodeInput.focus({ preventScroll: true });
  } else {
    nameInput.focus({ preventScroll: true });
  }

  return close;
}
