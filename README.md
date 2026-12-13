# نظام إدارة التصنيع الذكي (MES)

نظام عربي (`RTL`) لإدارة التصنيع: التكاليف، المخازن، الإنتاج، والربحية.

## البنية والتقنيات
- **Backend:** PocketBase (`backend/pb_migrations` + `backend/pb_hooks`).
- **Frontend:** Vanilla JS (ES Modules) + HTML/CSS بدون أي build step.
- **Tests:** Node built-in test runner (`node --test`).

## التجهيز
يحتاج المشروع ملف PocketBase التنفيذي في المسار `backend/pocketbase`، وهو مستثنى من Git في `.gitignore`، لذلك يُنزَّل مرة واحدة على كل جهاز قبل التشغيل أو الاختبار:

```bash
curl -LO https://github.com/pocketbase/pocketbase/releases/download/v0.40.6/pocketbase_0.40.6_linux_amd64.zip
unzip pocketbase_0.40.6_linux_amd64.zip pocketbase -d backend/
chmod +x backend/pocketbase
```

لأنظمة أخرى (macOS أو Windows أو ARM) نزّل الملف المناسب من صفحة الإصدارات:
<https://github.com/pocketbase/pocketbase/releases/tag/v0.40.6>
ثم ضعه باسم `pocketbase` داخل `backend/`.

## التشغيل والاختبار
```bash
./scripts/start.sh   # http://127.0.0.1:8090
npm test             # تشغيل اختبارات tests/*.test.mjs
```

راجع [الخطة المعمارية](docs/architecture.md) لنمط بناء الجداول والشاشات.
