import { showToast } from "../components/toast.js";
import { openItemCardModal } from "../components/itemCardModal.js";
import {
  openAccountQuickModal,
  openAccountSetQuickModal,
  openItemFamilyQuickModal,
  openItemSetQuickModal,
  openItemUnitQuickModal,
  openOperationTypeQuickModal,
  openProductionLineQuickModal,
  openUnitQuickModal,
  openUomGroupFormModal,
} from "../components/masterQuickModals.js";
import { openRecipeFormModal } from "../components/recipeFormModal.js";
import { accountsService } from "./accountsService.js";
import { accountsSetsService } from "./accountsSetsService.js";
import { itemFamiliesService } from "./itemFamiliesService.js";
import { itemsService } from "./itemsService.js";
import { itemsSetsService } from "./itemsSetsService.js";
import { itemUnitsRelationsService } from "./itemUnitsRelationsService.js";
import { operationTypesService } from "./operationTypesService.js";
import { productionDetailsService } from "./productionDetailsService.js";
import { productionLinesService } from "./productionLinesService.js";
import { unitsService } from "./unitsService.js";
import { uomGroupsService } from "./uomGroupsService.js";

/**
 * سجل الإنشاء الفوري الموحّد (Centralized Inline Quick-Create Registry)
 * يخدم جميع الشاشات الحالية والـ 14+ والقادمة مستقبلاً بسطر إعداد واحد فقط:
 *   inlineCreate: createInlineCreateConfig({ entity: "item", getContext, onCreated })
 *
 * المزايا:
 * - كل كيان مرتبط بنموذجه الرسمي أو المختصر (مع حارس التشابه وتكديس النوافذ ومنع is_active).
 * - إن لم تُمرّر بيانات الكاش في `context`، يجلبها السجل تلقائياً من الخادم (Zero-boilerplate للشاشات القادمة).
 * - قناة إشعارات خفيفة (`onEntityCreated`) لتزامن الشاشات والصفحات المفتوحة.
 */

const listeners = new Set();

export function onEntityCreated(handler) {
  if (typeof handler !== "function") return () => {};
  listeners.add(handler);
  return () => listeners.delete(handler);
}

export function emitEntityCreated(event) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (_) {
      // isolate subscriber errors
    }
  }
}

async function ensureList(provided, loader) {
  if (Array.isArray(provided)) return provided;
  return loader();
}

function isOriginAlive(isAlive) {
  return typeof isAlive !== "function" ? true : Boolean(isAlive());
}

export const INLINE_CREATE_ENTITIES = {
  unit: {
    label: "إضافة وحدة جديدة",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const units = await ensureList(context.units, () => unitsService.list());
      if (!isOriginAlive(isAlive)) return null;
      return openUnitQuickModal({
        initialName: query,
        existingUnits: units,
        initialRestoreFocus,
        onCreated: (record) => {
          emitEntityCreated({ entity: "unit", record });
          onResult?.({ entity: "unit", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "unit", record, reused: true });
        },
      });
    },
  },

  itemSet: {
    label: "إضافة فئة صنف جديدة",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const itemSets = await ensureList(context.itemSets, () => itemsSetsService.list());
      if (!isOriginAlive(isAlive)) return null;
      return openItemSetQuickModal({
        initialName: query,
        existingSets: itemSets,
        initialRestoreFocus,
        onCreated: (record) => {
          emitEntityCreated({ entity: "itemSet", record });
          onResult?.({ entity: "itemSet", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "itemSet", record, reused: true });
        },
      });
    },
  },

  itemFamily: {
    label: "إضافة عائلة صنف جديدة",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const itemFamilies = await ensureList(context.itemFamilies, () => itemFamiliesService.list());
      if (!isOriginAlive(isAlive)) return null;
      return openItemFamilyQuickModal({
        initialName: query,
        existingFamilies: itemFamilies,
        initialRestoreFocus,
        onCreated: (record) => {
          emitEntityCreated({ entity: "itemFamily", record });
          onResult?.({ entity: "itemFamily", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "itemFamily", record, reused: true });
        },
      });
    },
  },

  uomGroup: {
    label: "إنشاء قالب وحدات جديد",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const [uomGroups, units] = await Promise.all([
        ensureList(context.uomGroups, () => uomGroupsService.list()),
        ensureList(context.units, () => unitsService.list()),
      ]);
      if (!isOriginAlive(isAlive)) return null;
      return openUomGroupFormModal({
        initialName: query,
        existingGroups: uomGroups,
        units,
        initialRestoreFocus,
        onUnitCreated: (u) => {
          emitEntityCreated({ entity: "unit", record: u });
          context.onMasterDataChanged?.({ type: "unit", record: u });
        },
        onCreated: (record) => {
          emitEntityCreated({ entity: "uomGroup", record });
          onResult?.({ entity: "uomGroup", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "uomGroup", record, reused: true });
        },
      });
    },
  },

  item: {
    label: "إنشاء صنف جديد",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const [items, itemSets, itemFamilies, units, uomGroups, relations] = await Promise.all([
        ensureList(context.items, () => itemsService.list()),
        ensureList(context.itemSets, () => itemsSetsService.list()),
        ensureList(context.itemFamilies, () => itemFamiliesService.list()),
        ensureList(context.units, () => unitsService.list()),
        ensureList(context.uomGroups, () => uomGroupsService.list()),
        ensureList(context.relations, () => itemUnitsRelationsService.list()),
      ]);
      if (!isOriginAlive(isAlive)) return null;
      return openItemCardModal({
        existingItem: context.existingItem || null,
        mode: context.mode || (context.existingItem ? "full" : "compact"),
        focusTarget: context.focusTarget || "name",
        initialName: query,
        initialBarcode: context.initialBarcode || "",
        preferredPriceField: context.preferredPriceField || "purchase_price",
        items,
        itemSets,
        itemFamilies,
        units,
        uomGroups,
        relations,
        initialRestoreFocus,
        onMasterDataChanged: (evt) => {
          emitEntityCreated({ entity: evt.type, record: evt.record, relations: evt.relations });
          context.onMasterDataChanged?.(evt);
        },
        onSaved: (bundle) => {
          emitEntityCreated({ entity: "item", record: bundle.item, meta: bundle, relations: bundle.relations });
          onResult?.({
            entity: "item",
            record: bundle.item,
            meta: bundle,
            reused: false,
          });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "item", record, reused: true });
        },
      });
    },
  },

  itemUnitRelation: {
    label: "إضافة / تعيين وحدة للصنف",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const [units, relations] = await Promise.all([
        ensureList(context.units, () => unitsService.list()),
        ensureList(context.relations, () => itemUnitsRelationsService.list()),
      ]);
      if (!isOriginAlive(isAlive)) return null;
      return openItemUnitQuickModal({
        item: context.item || null,
        itemId: context.itemId || "",
        itemName: context.itemName || "",
        initialUnitName: query,
        existingRelations: relations,
        units,
        initialRestoreFocus,
        onUnitCreated: (u) => {
          emitEntityCreated({ entity: "unit", record: u });
          context.onMasterDataChanged?.({ type: "unit", record: u });
        },
        onSaved: (record, meta) => {
          emitEntityCreated({ entity: "itemUnitRelation", record, meta });
          onResult?.({ entity: "itemUnitRelation", record, meta, reused: false });
        },
      });
    },
  },

  accountSet: {
    label: "إضافة فئة حساب جديدة",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const accountSets = await ensureList(context.accountSets, () => accountsSetsService.list());
      if (!isOriginAlive(isAlive)) return null;
      return openAccountSetQuickModal({
        initialName: query,
        existingSets: accountSets,
        defaultStockHolding: Boolean(context.defaultStockHolding),
        lockStockHolding: Boolean(context.lockStockHolding),
        initialRestoreFocus,
        onCreated: (record) => {
          emitEntityCreated({ entity: "accountSet", record });
          onResult?.({ entity: "accountSet", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "accountSet", record, reused: true });
        },
      });
    },
  },

  account: {
    label: "إضافة حساب جديد",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const [accounts, accountSets] = await Promise.all([
        ensureList(context.accounts, () => accountsService.list()),
        ensureList(context.accountSets, () => accountsSetsService.list()),
      ]);
      if (!isOriginAlive(isAlive)) return null;
      return openAccountQuickModal({
        initialName: query,
        existingAccounts: accounts,
        accountSets,
        allowedSetIds: Array.isArray(context.allowedSetIds) ? context.allowedSetIds : undefined,
        onlyStockHolding: Boolean(context.onlyStockHolding),
        sideLabel: context.sideLabel || "",
        initialRestoreFocus,
        onAccountSetCreated: (s) => {
          emitEntityCreated({ entity: "accountSet", record: s });
          context.onMasterDataChanged?.({ type: "accountSet", record: s });
        },
        onCreated: (record) => {
          emitEntityCreated({ entity: "account", record });
          onResult?.({ entity: "account", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "account", record, reused: true });
        },
      });
    },
  },

  productionLine: {
    label: "إضافة خط إنتاج جديد",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const lines = await ensureList(context.productionLines, () => productionLinesService.list());
      if (!isOriginAlive(isAlive)) return null;
      return openProductionLineQuickModal({
        initialName: query,
        existingLines: lines,
        initialRestoreFocus,
        onCreated: (record) => {
          emitEntityCreated({ entity: "productionLine", record });
          onResult?.({ entity: "productionLine", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "productionLine", record, reused: true });
        },
      });
    },
  },

  operationType: {
    label: "إضافة نوع عملية جديد",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const [operationTypes, accountSets, accounts] = await Promise.all([
        ensureList(context.operationTypes, () => operationTypesService.list()),
        ensureList(context.accountSets, () => accountsSetsService.list()),
        ensureList(context.accounts, () => accountsService.list()),
      ]);
      if (!isOriginAlive(isAlive)) return null;
      return openOperationTypeQuickModal({
        initialName: query,
        existingOperationTypes: operationTypes,
        accountSets,
        accounts,
        defaultTone: context.defaultTone || "adjustment",
        initialRestoreFocus,
        onAccountSetCreated: (s) => {
          emitEntityCreated({ entity: "accountSet", record: s });
          context.onMasterDataChanged?.({ type: "accountSet", record: s });
        },
        onAccountCreated: (a) => {
          emitEntityCreated({ entity: "account", record: a });
          context.onMasterDataChanged?.({ type: "account", record: a });
        },
        onCreated: (record) => {
          emitEntityCreated({ entity: "operationType", record });
          onResult?.({ entity: "operationType", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "operationType", record, reused: true });
        },
      });
    },
  },

  productionRecipe: {
    label: "إنشاء وصفة تصنيع جديدة",
    shortcut: "Alt+C",
    async open({ query = "", context = {}, initialRestoreFocus = null, isAlive = null, onResult }) {
      const [
        existingRecords,
        items,
        units,
        itemUnitsRelations,
        accounts,
        accountSets,
        operationTypes,
        itemSets,
        itemFamilies,
        uomGroups,
      ] = await Promise.all([
        ensureList(context.recipes, () => productionDetailsService.list()),
        ensureList(context.items, () => itemsService.list()),
        ensureList(context.units, () => unitsService.list()),
        ensureList(context.itemUnitsRelations, () => itemUnitsRelationsService.list()),
        ensureList(context.accounts, () => accountsService.list()),
        ensureList(context.accountSets, () => accountsSetsService.list()),
        ensureList(context.operationTypes, () => operationTypesService.list()),
        ensureList(context.itemSets, () => itemsSetsService.list()),
        ensureList(context.itemFamilies, () => itemFamiliesService.list()),
        ensureList(context.uomGroups, () => uomGroupsService.list()),
      ]);
      if (!isOriginAlive(isAlive)) return null;
      return openRecipeFormModal({
        initialName: query,
        existingRecords,
        items,
        units,
        itemUnitsRelations,
        accounts,
        accountSets,
        operationTypes,
        itemSets,
        itemFamilies,
        uomGroups,
        initialRestoreFocus,
        onMasterDataChanged: (evt) => {
          emitEntityCreated({ entity: evt.type, record: evt.record, relations: evt.relations });
          context.onMasterDataChanged?.(evt);
        },
        onSaved: (record) => {
          emitEntityCreated({ entity: "productionRecipe", record });
          onResult?.({ entity: "productionRecipe", record, reused: false });
        },
        onUseExisting: (record) => {
          onResult?.({ entity: "productionRecipe", record, reused: true });
        },
      });
    },
  },
};

export function getInlineCreateEntity(entityKey) {
  return INLINE_CREATE_ENTITIES[entityKey] || null;
}

export function listInlineCreateEntityKeys() {
  return Object.keys(INLINE_CREATE_ENTITIES);
}

export function openInlineCreate(entityKey, options = {}) {
  const def = getInlineCreateEntity(entityKey);
  if (!def) {
    throw new Error(`Unknown inline-create entity: ${entityKey}`);
  }
  return def.open(options);
}

/**
 * مُنشئ الإعداد الموحّد الجاهز للتمرير مباشرةً إلى:
 * - createSearchableSelect({ inlineCreate: ... })
 * - createMultiSelect({ inlineCreate: ... })
 * - quickEntryGridModal field.inlineCreate
 */
export function createInlineCreateConfig({
  entity,
  label = "",
  shortcut = "",
  allowEditSelected = false,
  getContext = null,
  onCreated = null,
  onEditSelected = null,
} = {}) {
  const def = getInlineCreateEntity(entity);
  if (!def) {
    throw new Error(`Unknown inline-create entity: ${entity}`);
  }

  return {
    entity,
    label: label || def.label,
    shortcut: shortcut || def.shortcut || "Alt+C",
    allowEditSelected: Boolean(allowEditSelected),
    onCreate: ({ query = "", select = null, addValue = null, trigger = null, rowData = null } = {}) => {
      const context = typeof getContext === "function" ? (getContext({ query, trigger, rowData }) || {}) : {};
      const wasConnected = Boolean(trigger && trigger.isConnected);
      def.open({
        query,
        context,
        initialRestoreFocus: trigger || null,
        isAlive: () => (!wasConnected || Boolean(trigger?.isConnected)),
        onResult: (result) => {
          if (typeof onCreated === "function") {
            onCreated({ ...result, select, addValue, trigger, rowData });
          } else if (result?.record?.id) {
            if (select?.setValue) select.setValue(result.record.id, { emit: true });
            if (addValue) addValue(result.record.id);
          }
        },
      }).catch((err) => {
        showToast(err?.message || "تعذر تحميل بيانات الإضافة. حاول مرة أخرى.", "error");
      });
    },
    ...(typeof onEditSelected === "function"
      ? {
          onEditSelected,
        }
      : {}),
  };
}
