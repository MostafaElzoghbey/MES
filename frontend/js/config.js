/**
 * إعدادات التطبيق العامة.
 * عند التقديم عبر PocketBase (--publicDir)، يعمل الـ API على نفس المنفذ تلقائياً.
 */
export const APP_CONFIG = {
  appName: "مِصنَعك الذكي",
  appSubtitle: "نظام إدارة التصنيع والتكاليف",
  apiBaseUrl: typeof window !== "undefined" && window.location.protocol !== "file:"
    ? window.location.origin
    : "http://127.0.0.1:8090",
  fallbackApiUrls: [
    "http://127.0.0.1:8090",
    "http://localhost:8090",
  ],
};
