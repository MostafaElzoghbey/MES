import { pbClient } from "./api/pbClient.js";
import { renderSidebar } from "./components/sidebar.js";
import { createUnitsPage } from "./pages/unitsPage.js";

function initMobileMenu() {
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const toggleBtn = document.getElementById("mobile-menu-btn");

  const closeMenu = () => {
    sidebar?.classList.remove("is-open");
    if (backdrop) backdrop.hidden = true;
  };

  toggleBtn?.addEventListener("click", () => {
    const isOpen = sidebar?.classList.toggle("is-open");
    if (backdrop) backdrop.hidden = !isOpen;
  });

  backdrop?.addEventListener("click", closeMenu);

  return closeMenu;
}

async function resolveBackendHealth() {
  const badge = document.getElementById("connection-badge");
  const textNode = badge?.querySelector(".status-text");

  try {
    await pbClient.detectAndCheckHealth();
    if (badge && textNode) {
      badge.className = "status-pill status-pill--ok";
      textNode.textContent = "متصل بقاعدة البيانات";
    }
    return true;
  } catch (_) {
    if (badge && textNode) {
      badge.className = "status-pill status-pill--error";
      textNode.textContent = "الخادم غير متصل";
    }
    return false;
  }
}

async function bootstrap() {
  if (window.__MES_BOOTSTRAPPED__) return;
  window.__MES_BOOTSTRAPPED__ = true;

  const sidebarEl = document.getElementById("sidebar");
  const mainEl = document.getElementById("main-content");
  const closeMenu = initMobileMenu();

  renderSidebar(sidebarEl, {
    activeRoute: "units",
    onNavigate: () => {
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
