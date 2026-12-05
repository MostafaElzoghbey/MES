import { pbClient } from "./api/pbClient.js";
import { renderSidebar } from "./components/sidebar.js";
import { mountThemeSwitcher } from "./components/themeSwitcher.js";
import { showToast } from "./components/toast.js";
import { createUnitsPage } from "./pages/unitsPage.js";
import { clearChildren } from "./utils/dom.js";
import { createIcon } from "./utils/icons.js";

const SIDEBAR_STORAGE_KEY = "mes_sidebar_collapsed";
const MOBILE_BREAKPOINT = 980;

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
  const sidebarOpen = document.getElementById("sidebar")?.classList.contains("is-open");
  const modalOpen = Boolean(document.getElementById("modal-root")?.hasChildNodes());
  document.body.classList.toggle("has-overlay-open", Boolean(sidebarOpen || modalOpen));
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
      toggleBtn?.setAttribute("title", mobileOpen ? "إغلاق القائمة الجانبية" : "فتح القائمة الجانبية");
      sidebar?.setAttribute("aria-hidden", String(!mobileOpen));
      updateToggleButtonIcon(mobileOpen);
    } else {
      sidebar?.classList.remove("is-open");
      if (backdrop) backdrop.classList.remove("is-open");
      appShell?.classList.toggle("is-sidebar-collapsed", desktopCollapsed);
      const desktopVisible = !desktopCollapsed;
      toggleBtn?.setAttribute("aria-expanded", String(desktopVisible));
      toggleBtn?.setAttribute("aria-label", desktopVisible ? "إخفاء القائمة الجانبية" : "إظهار القائمة الجانبية");
      toggleBtn?.setAttribute("title", desktopVisible ? "إخفاء القائمة الجانبية" : "إظهار القائمة الجانبية");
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

  return closeSidebar;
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

  const sidebarEl = document.getElementById("sidebar");
  const mainEl = document.getElementById("main-content");
  const themeSlotEl = document.getElementById("theme-switcher-slot");
  const closeSidebar = initSidebarToggle();

  mountThemeSwitcher(themeSlotEl, {
    onThemeChange: (theme) => {
      showToast(`تم تفعيل ثيم "${theme.name}"`, "success", 2500);
    },
  });

  renderSidebar(sidebarEl, {
    activeRoute: "units",
    onNavigate: () => {
      closeSidebar({ onlyMobile: true });
    },
    onClose: () => {
      closeSidebar();
    },
  });

  const unitsPage = createUnitsPage(mainEl);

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

  await resolveBackendHealth();
  unitsPage.mount();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
