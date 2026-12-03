import { pbClient } from "./api/pbClient.js";
import { renderSidebar } from "./components/sidebar.js";
import { mountThemeSwitcher } from "./components/themeSwitcher.js";
import { showToast } from "./components/toast.js";
import { createUnitsPage } from "./pages/unitsPage.js";

function syncOverlayBodyLock() {
  const sidebarOpen = document.getElementById("sidebar")?.classList.contains("is-open");
  const modalOpen = Boolean(document.getElementById("modal-root")?.hasChildNodes());
  document.body.classList.toggle("has-overlay-open", Boolean(sidebarOpen || modalOpen));
}

function initMobileMenu() {
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const toggleBtn = document.getElementById("mobile-menu-btn");

  const closeMenu = () => {
    sidebar?.classList.remove("is-open");
    if (backdrop) backdrop.hidden = true;
    toggleBtn?.setAttribute("aria-expanded", "false");
    syncOverlayBodyLock();
  };

  const openMenu = () => {
    sidebar?.classList.add("is-open");
    if (backdrop) backdrop.hidden = false;
    toggleBtn?.setAttribute("aria-expanded", "true");
    syncOverlayBodyLock();
  };

  toggleBtn?.addEventListener("click", () => {
    if (sidebar?.classList.contains("is-open")) {
      closeMenu();
    } else {
      openMenu();
    }
  });

  backdrop?.addEventListener("click", closeMenu);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && sidebar?.classList.contains("is-open")) {
      closeMenu();
      toggleBtn?.focus();
    }
  });

  window.addEventListener("resize", () => {
    if (window.innerWidth > 980 && sidebar?.classList.contains("is-open")) {
      closeMenu();
    }
  });

  return closeMenu;
}

async function resolveBackendHealth() {
  const badge = document.getElementById("connection-badge");
  const textNode = badge?.querySelector(".status-text");

  try {
    await pbClient.detectAndCheckHealth();
    if (badge && textNode) {
      badge.className = "status-pill status-pill--ok";
      badge.title = "متصل بقاعدة البيانات المحلية";
      textNode.textContent = "النظام متصل";
    }
    return true;
  } catch (_) {
    if (badge && textNode) {
      badge.className = "status-pill status-pill--error";
      badge.title = "تعذر الوصول إلى خادم PocketBase";
      textNode.textContent = "غير متصل";
    }
    return false;
  }
}

async function bootstrap() {
  if (window.__MES_BOOTSTRAPPED__) return;
  window.__MES_BOOTSTRAPPED__ = true;

  const sidebarEl = document.getElementById("sidebar");
  const mainEl = document.getElementById("main-content");
  const themeSlotEl = document.getElementById("theme-switcher-slot");
  const closeMenu = initMobileMenu();

  mountThemeSwitcher(themeSlotEl, {
    onThemeChange: (theme) => {
      showToast(`تم تفعيل ثيم "${theme.name}"`, "success", 2500);
    },
  });

  renderSidebar(sidebarEl, {
    activeRoute: "units",
    onNavigate: () => {
      closeMenu();
    },
    onClose: () => {
      closeMenu();
    },
  });

  const unitsPage = createUnitsPage(mainEl);

  await resolveBackendHealth();
  unitsPage.mount();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
