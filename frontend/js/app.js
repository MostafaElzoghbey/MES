import { pbClient } from "./api/pbClient.js";
import { openShortcutsHelpModal } from "./components/shortcutsModal.js";
import { DEFAULT_ROUTE, getLiveNavItems, renderSidebar } from "./components/sidebar.js";
import { mountThemeSwitcher } from "./components/themeSwitcher.js";
import { showToast } from "./components/toast.js";
import { initTooltips, setTooltip } from "./components/tooltip.js";
import { createAccountsPage } from "./pages/accountsPage.js";
import { createAccountsSetsPage } from "./pages/accountsSetsPage.js";
import { createDailyTransactionsPage } from "./pages/dailyTransactionsPage.js";
import { createItemFamiliesPage } from "./pages/itemFamiliesPage.js";
import { createItemsPage } from "./pages/itemsPage.js";
import { createItemUnitsRelationsPage } from "./pages/itemUnitsRelationsPage.js";
import { createItemsSetsPage } from "./pages/itemsSetsPage.js";
import { createOperationTypesPage } from "./pages/operationTypesPage.js";
import { createProductionDetailsPage } from "./pages/productionDetailsPage.js";
import { createProductionLinesPage } from "./pages/productionLinesPage.js";
import { PENDING_PRODUCTION_RECIPE_KEY, createProductionPage } from "./pages/productionPage.js";
import { createReorderLevelsPage } from "./pages/reorderLevelsPage.js";
import { createSystemSettingsPage } from "./pages/systemSettingsPage.js";
import { createUnitsPage } from "./pages/unitsPage.js";
import { createVouchersPage } from "./pages/vouchersPage.js";
import {
  applyKpisVisible,
  getStoredKpisVisible,
  toggleKpisVisible,
} from "./services/kpiVisibilityService.js";
import {
  applyModalStyle,
  applyShortcutHints,
  getStoredModalStyleId,
  getStoredShortcutHints,
} from "./services/modalStyleService.js";
import { systemSettingsService } from "./services/systemSettingsService.js";
import { clearChildren, syncOverlayLock } from "./utils/dom.js";
import { createIcon } from "./utils/icons.js";
import { shortcutManager } from "./utils/shortcuts.js";

const SIDEBAR_STORAGE_KEY = "mes_sidebar_collapsed";
const ROUTE_STORAGE_KEY = "mes_active_route";
const MOBILE_BREAKPOINT = 980;

const ROUTES = {
  units: {
    title: "وحدات القياس",
    subtitle: "إدارة وتعريف وحدات القياس المعتمدة للمواد الخام والمنتجات في النظام",
    createPage: createUnitsPage,
  },
  "item-sets": {
    title: "فئات الأصناف",
    subtitle: "إدارة وتعريف فئات الأصناف والخامات المعتمدة في دليل النظام",
    createPage: createItemsSetsPage,
  },
  "item-families": {
    title: "عائلات الأصناف",
    subtitle: "إدارة وتعريف عائلات الأصناف المشتركة (مثل رومي، شيدر، ألبان خام) لربط الأصناف المتقاربة",
    createPage: createItemFamiliesPage,
  },
  "account-sets": {
    title: "فئات الحسابات",
    subtitle: "إدارة وتعريف فئات الحسابات المعتمدة في الدليل المحاسبي والمالي للنظام",
    createPage: createAccountsSetsPage,
  },
  accounts: {
    title: "دليل الحسابات",
    subtitle: "إدارة وتعريف دليل الحسابات والعملاء والموردين وجهات التعامل المعتمدة في النظام",
    createPage: createAccountsPage,
  },
  "production-lines": {
    title: "خطوط الإنتاج",
    subtitle: "إدارة وتعريف خطوط الإنتاج المعتمدة لعمليات التصنيع والتشغيل في النظام",
    createPage: createProductionLinesPage,
  },
  boms: {
    title: "وصفات التصنيع",
    subtitle: "إدارة تفاصيل الإنتاج والتعبئة (الأصناف المدخلة والمخرجة والتعبئة والوحدات والمخازن الافتراضية)",
    createPage: (el, ctx) =>
      createProductionDetailsPage(el, {
        onNavigateToProduction: (recipeId) => {
          try {
            sessionStorage.setItem(PENDING_PRODUCTION_RECIPE_KEY, recipeId);
          } catch (_) {
            // ignore storage errors
          }
          ctx?.navigate?.("production");
        },
      }),
  },
  production: {
    title: "الإنتاج",
    subtitle: "تسجيل عمليات الإنتاج الفعلي اعتماداً على وصفات التصنيع وتحديث الحركات اليومية والأرصدة آلياً",
    createPage: createProductionPage,
  },
  items: {
    title: "الأصناف والخامات",
    subtitle: "إدارة وتعريف دليل الأصناف والمنتجات والخامات المعتمدة في النظام",
    createPage: createItemsPage,
  },
  "item-units-relations": {
    title: "وحدات الأصناف",
    subtitle: "إدارة ربط الأصناف بوحدات القياس ومعاملات التحويل والأسعار الاسترشادية",
    createPage: createItemUnitsRelationsPage,
  },
  "reorder-levels": {
    title: "حدود الطلب للمخازن",
    subtitle: "تعيين حد الطلب وحد الأمان لكل صنف بالمخزن وتفعيل التنبيهات الصفراء والحمراء",
    createPage: createReorderLevelsPage,
  },
  "daily-transactions": {
    title: "الحركات اليومية",
    subtitle: "دفتر الحركات اليومية الموحد لفواتير البيع والشراء وعمليات الإنتاج والنقل المخزني والتسويات",
    createPage: (el, ctx) => createDailyTransactionsPage(el, { navigate: ctx?.navigate }),
  },
  vouchers: {
    title: "الفواتير والمستندات",
    subtitle: "شاشة إدخال الفواتير متعددة البنود فائقة السرعة والترحيل الذرّي إلى دفتر الحركات اليومية",
    createPage: (el, ctx) => createVouchersPage(el, { navigate: ctx?.navigate }),
  },
  "operation-types": {
    title: "أنواع العمليات وقواعد التوجيه",
    subtitle: "التحكم الديناميكي في قواعد الحسابات المسموحة والحسابات الافتراضية والاختصارات السريعة لكل عملية",
    createPage: createOperationTypesPage,
  },
  "system-settings": {
    title: "إعدادات النظام",
    subtitle: "تخصيص نمط النوافذ والمظهر وتفضيلات سرعة الإدخال وتجربة الاستخدام في جميع الشاشات",
    createPage: (el, ctx) =>
      createSystemSettingsPage(el, {
        onSettingsApplied: (settings) => {
          ctx?.onSettingsApplied?.(settings);
        },
      }),
  },
};

const ROUTE_ALIASES = {
  "production-details": "boms",
};

function resolveRouteId(rawRoute) {
  const cleaned = String(rawRoute || "").replace(/^#\/?/, "").trim();
  return ROUTE_ALIASES[cleaned] || cleaned;
}

function readDesktopSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch (_) {
    return false;
  }
}

function writeDesktopSidebarCollapsed(collapsed) {
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
  } catch (_) {
    // ignore storage errors
  }
}

function syncOverlayBodyLock() {
  syncOverlayLock();
}

function initSidebarToggle() {
  const appShell = document.getElementById("app");
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const getToggleBtn = () =>
    document.getElementById("sidebar-toggle-btn") || document.getElementById("mobile-menu-btn");

  let desktopCollapsed = readDesktopSidebarCollapsed();

  const isMobileViewport = () => window.innerWidth <= MOBILE_BREAKPOINT;

  const updateToggleButtonIcon = (isVisible) => {
    const toggleBtn = getToggleBtn();
    if (!toggleBtn) return;
    clearChildren(toggleBtn);
    if (isMobileViewport()) {
      toggleBtn.appendChild(createIcon(isVisible ? "close" : "menu", { size: 18 }));
    } else {
      toggleBtn.appendChild(createIcon(isVisible ? "chevronRight" : "menu", { size: 18 }));
    }
  };

  const syncSidebarUI = () => {
    const toggleBtn = getToggleBtn();
    if (isMobileViewport()) {
      appShell?.classList.remove("is-sidebar-collapsed");
      const mobileOpen = Boolean(sidebar?.classList.contains("is-open"));
      if (backdrop) backdrop.classList.toggle("is-open", mobileOpen);
      toggleBtn?.setAttribute("aria-expanded", String(mobileOpen));
      toggleBtn?.setAttribute("aria-label", mobileOpen ? "إغلاق القائمة الجانبية" : "فتح القائمة الجانبية");
      setTooltip(toggleBtn, mobileOpen ? "إغلاق القائمة الجانبية" : "فتح القائمة الجانبية", "B");
      sidebar?.setAttribute("aria-hidden", String(!mobileOpen));
      updateToggleButtonIcon(mobileOpen);
    } else {
      sidebar?.classList.remove("is-open");
      if (backdrop) backdrop.classList.remove("is-open");
      appShell?.classList.toggle("is-sidebar-collapsed", desktopCollapsed);
      const desktopVisible = !desktopCollapsed;
      toggleBtn?.setAttribute("aria-expanded", String(desktopVisible));
      toggleBtn?.setAttribute("aria-label", desktopVisible ? "إخفاء القائمة الجانبية" : "إظهار القائمة الجانبية");
      setTooltip(toggleBtn, desktopVisible ? "إخفاء القائمة الجانبية" : "إظهار القائمة الجانبية", "B");
      sidebar?.setAttribute("aria-hidden", String(desktopCollapsed));
      updateToggleButtonIcon(desktopVisible);
    }
    syncOverlayBodyLock();
  };

  const closeSidebar = ({ onlyMobile = false } = {}) => {
    if (isMobileViewport()) {
      sidebar?.classList.remove("is-open");
    } else if (!onlyMobile) {
      desktopCollapsed = true;
      writeDesktopSidebarCollapsed(true);
    }
    syncSidebarUI();
  };

  const openSidebar = () => {
    if (isMobileViewport()) {
      sidebar?.classList.add("is-open");
      syncSidebarUI();
      sidebar?.querySelector(".sidebar-close-btn, .nav-item-btn:not(:disabled)")?.focus({ preventScroll: true });
      return;
    } else {
      desktopCollapsed = false;
      writeDesktopSidebarCollapsed(false);
    }
    syncSidebarUI();
  };

  const toggleSidebar = () => {
    if (isMobileViewport()) {
      if (sidebar?.classList.contains("is-open")) {
        closeSidebar();
      } else {
        openSidebar();
      }
    } else {
      desktopCollapsed = !desktopCollapsed;
      writeDesktopSidebarCollapsed(desktopCollapsed);
      syncSidebarUI();
    }
  };

  // Event delegation guarantees toggle works reliably even if header button is re-rendered
  document.addEventListener("click", (e) => {
    if (e.target?.closest?.("#sidebar-toggle-btn, #mobile-menu-btn")) {
      e.preventDefault();
      toggleSidebar();
    }
  });

  backdrop?.addEventListener("click", () => closeSidebar({ onlyMobile: true }));

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isMobileViewport() && sidebar?.classList.contains("is-open")) {
      closeSidebar({ onlyMobile: true });
      getToggleBtn()?.focus();
    }
  });

  window.addEventListener("resize", syncSidebarUI);
  syncSidebarUI();

  return { closeSidebar, toggleSidebar };
}

function initKpiToggle() {
  const getToggleBtn = () => document.getElementById("kpi-toggle-btn");

  const syncKpiToggleUI = (visible) => {
    const toggleBtn = getToggleBtn();
    if (!toggleBtn) return;
    toggleBtn.classList.toggle("is-active", visible);
    toggleBtn.setAttribute("aria-pressed", String(visible));
    const label = visible ? "إخفاء مؤشرات الأداء (KPIs)" : "إظهار مؤشرات الأداء (KPIs)";
    toggleBtn.setAttribute("aria-label", label);
    setTooltip(toggleBtn, label, "M");
  };

  const toggleKpis = () => {
    const next = toggleKpisVisible({ persist: true });
    syncKpiToggleUI(next);
    systemSettingsService.saveSettings({ kpis_visible_default: next }, { applyImmediately: false });
    return next;
  };

  const initialVisible = applyKpisVisible(getStoredKpisVisible(), { persist: false });
  syncKpiToggleUI(initialVisible);

  document.addEventListener("click", (e) => {
    if (e.target?.closest?.("#kpi-toggle-btn")) {
      e.preventDefault();
      toggleKpis();
    }
  });

  return { toggleKpis, syncKpiToggleUI };
}

async function resolveBackendHealth() {
  try {
    await pbClient.detectAndCheckHealth();
    return true;
  } catch (_) {
    showToast("تعذر الوصول إلى خادم قاعدة البيانات المحلي.", "error", 5000);
    return false;
  }
}

async function bootstrap() {
  if (window.__MES_BOOTSTRAPPED__) return;
  window.__MES_BOOTSTRAPPED__ = true;

  initTooltips();
  shortcutManager.attach(document);

  const sidebarEl = document.getElementById("sidebar");
  const mainEl = document.getElementById("main-content");
  const pageTitleEl = document.getElementById("page-title");
  const pageSubtitleEl = document.getElementById("page-subtitle");
  const themeSlotEl = document.getElementById("theme-switcher-slot");
  const shortcutsBtn = document.getElementById("shortcuts-help-btn");
  const { closeSidebar, toggleSidebar } = initSidebarToggle();
  const { toggleKpis, syncKpiToggleUI } = initKpiToggle();

  // Apply cached modal style and shortcut hints immediately (zero flash)
  applyModalStyle(getStoredModalStyleId(), { persist: false });
  applyShortcutHints(getStoredShortcutHints(), { persist: false });

  let activeRoute = null;
  let activePage = null;
  let backendOnline = true;

  function readInitialRoute() {
    const hashRoute = resolveRouteId(window.location.hash);
    if (hashRoute && ROUTES[hashRoute]) return hashRoute;
    try {
      const saved = resolveRouteId(localStorage.getItem(ROUTE_STORAGE_KEY));
      if (saved && ROUTES[saved]) return saved;
    } catch (_) {
      // ignore storage errors
    }
    return DEFAULT_ROUTE;
  }

  function persistRoute(route, { updateHash = true } = {}) {
    try {
      localStorage.setItem(ROUTE_STORAGE_KEY, route);
    } catch (_) {
      // ignore storage errors
    }
    if (updateHash && window.location.hash !== `#${route}`) {
      history.replaceState(null, "", `#${route}`);
    }
  }

  function mountRoute(routeId, { updateHash = true } = {}) {
    const resolved = resolveRouteId(routeId);
    const route = ROUTES[resolved] ? resolved : DEFAULT_ROUTE;
    if (activePage && typeof activePage.destroy === "function") {
      activePage.destroy();
    }
    clearChildren(mainEl);
    const { title, subtitle, createPage } = ROUTES[route];
    if (pageTitleEl) pageTitleEl.textContent = title;
    if (pageSubtitleEl) pageSubtitleEl.textContent = subtitle;
    document.title = `نظام إدارة التصنيع الذكي | ${title}`;
    activeRoute = route;
    persistRoute(route, { updateHash });
    activePage = createPage(mainEl, {
      navigate: navigateToRoute,
      onSettingsApplied: (settings) => {
        themeSwitcher?.syncTheme?.(settings.theme_id);
        syncKpiToggleUI(Boolean(settings.kpis_visible_default));
      },
    });
    return activePage;
  }

  const themeSwitcher = mountThemeSwitcher(themeSlotEl, {
    onThemeChange: (theme) => {
      showToast(`تم تفعيل ثيم "${theme.name}"`, "success", 2500);
      systemSettingsService.saveSettings({ theme_id: theme.id }, { applyImmediately: false });
    },
    onOpenSettings: () => navigateToRoute("system-settings"),
  });

  if (shortcutsBtn) {
    setTooltip(shortcutsBtn, "دليل اختصارات لوحة المفاتيح", "?");
    shortcutsBtn.addEventListener("click", () => openShortcutsHelpModal());
  }

  shortcutManager.register("global.help", {
    keys: "?",
    altKeys: ["Ctrl+/"],
    label: "عرض دليل اختصارات لوحة المفاتيح",
    category: "عام والتنقل",
    scope: "global",
    handler: () => openShortcutsHelpModal(),
  });

  shortcutManager.register("global.toggleSidebar", {
    keys: "B",
    altKeys: ["Alt+B"],
    label: "إخفاء / إظهار القائمة الجانبية",
    category: "عام والتنقل",
    scope: "global",
    handler: () => toggleSidebar(),
  });

  shortcutManager.register("global.toggleKpis", {
    keys: "M",
    altKeys: ["Alt+M"],
    label: "إظهار / إخفاء مؤشرات الأداء (KPIs)",
    category: "عام والتنقل",
    scope: "global",
    handler: () => toggleKpis(),
  });

  shortcutManager.register("global.themeSwitcher", {
    keys: "T",
    altKeys: ["Alt+T"],
    label: "تغيير مظهر النظام (الثيمات)",
    category: "عام والتنقل",
    scope: "global",
    handler: () => themeSwitcher.toggle(),
  });

  const liveNavItems = getLiveNavItems();

  function renderNav() {
    renderSidebar(sidebarEl, {
      activeRoute,
      backendOnline,
      onNavigate: (routeId) => navigateToRoute(routeId),
      onClose: () => {
        closeSidebar();
      },
    });
  }

  function navigateToRoute(rawRouteId, { pushHistory = true } = {}) {
    const routeId = resolveRouteId(rawRouteId);
    if (!ROUTES[routeId]) return;
    closeSidebar({ onlyMobile: true });
    if (routeId === activeRoute) return;
    if (pushHistory && window.location.hash !== `#${routeId}`) {
      history.pushState(null, "", `#${routeId}`);
    }
    mountRoute(routeId, { updateHash: false }).mount();
    renderNav();
    const activeBtn = sidebarEl?.querySelector(`.nav-item-btn[data-route="${routeId}"]`);
    activeBtn?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }

  function stepRoute(delta) {
    if (liveNavItems.length === 0) return;
    const currentIndex = liveNavItems.findIndex((item) => item.id === activeRoute);
    const baseIndex = currentIndex >= 0 ? currentIndex : 0;
    const nextIndex = (baseIndex + delta + liveNavItems.length) % liveNavItems.length;
    navigateToRoute(liveNavItems[nextIndex].id);
  }

  shortcutManager.register("global.navNext", {
    keys: "]",
    altKeys: ["Alt+]"],
    label: "الانتقال إلى الشاشة التالية",
    category: "التنقل بين الشاشات",
    scope: "global",
    handler: () => stepRoute(1),
  });

  shortcutManager.register("global.navPrev", {
    keys: "[",
    altKeys: ["Alt+["],
    label: "الانتقال إلى الشاشة السابقة",
    category: "التنقل بين الشاشات",
    scope: "global",
    handler: () => stepRoute(-1),
  });

  for (const item of liveNavItems) {
    if (!item.shortcutKey || !ROUTES[item.id]) continue;
    shortcutManager.register(`global.nav.${item.shortcutKey}`, {
      keys: item.shortcutKey,
      altKeys: [`Shift+${item.shortcutKey}`],
      label: `الانتقال إلى: ${item.label}`,
      category: "التنقل بين الشاشات",
      scope: "global",
      handler: () => navigateToRoute(item.id),
    });
  }

  const topbarEl = document.getElementById("topbar");
  if (topbarEl) {
    const syncTopbarHeight = () => {
      const h = Math.ceil(topbarEl.getBoundingClientRect().height);
      if (h > 0) {
        document.documentElement.style.setProperty("--topbar-height", `${h}px`);
      }
    };
    syncTopbarHeight();
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(syncTopbarHeight).observe(topbarEl);
    } else {
      window.addEventListener("resize", syncTopbarHeight);
    }
  }

  window.addEventListener("hashchange", () => {
    const hashRoute = resolveRouteId(window.location.hash);
    if (hashRoute && ROUTES[hashRoute] && hashRoute !== activeRoute) {
      navigateToRoute(hashRoute, { pushHistory: false });
    }
  });

  backendOnline = await resolveBackendHealth();
  if (backendOnline) {
    systemSettingsService.getSettings({ syncDom: true }).then((res) => {
      if (res?.synced && res.settings) {
        themeSwitcher?.syncTheme?.(res.settings.theme_id);
        syncKpiToggleUI(Boolean(res.settings.kpis_visible_default));
      }
    });
  }
  mountRoute(readInitialRoute()).mount();
  renderNav();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
