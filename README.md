# نظام إدارة التصنيع الذكي (MES)

نظام عربي (`RTL`) لإدارة التصنيع: التكاليف، المخازن، الإنتاج، والربحية.

## البنية والتقنيات
- **Backend:** PocketBase (`backend/pb_migrations` + `backend/pb_hooks`).
- **Frontend:** Vanilla JS (ES Modules) + HTML/CSS بدون أي build step.
- **Tests:** Node built-in test runner (`node --test`).

## التشغيل والاختبار
```bash
./scripts/start.sh   # http://127.0.0.1:8090
npm test             # تشغيل اختبارات tests/*.test.mjs
```

راجع [الخطة المعمارية](docs/architecture.md) لنمط بناء الجداول والشاشات.
