# المعمارية ونمط التطوير (MES)

المشروع في مراحله الأولى ويتبع نمطاً ثابتاً ومباشراً لكل جدول/شاشة. التزم بهذا النمط وتجنب التعقيد الزائد (avoid over-engineering).

## النمط الثابت لكل كيان (Entity Pattern)
1. **الخلفية (`backend/`):**
   - `pb_migrations/`: تعريف الجدول والبيانات التأسيسية (Seed).
   - `pb_hooks/<entity>.pb.js`: قواعد التحقق ومنطق العمل (Validation Hooks).
   - الجداول الحالية: `units`, `itemsSets`, `itemFamilies`, `items`, `itemUnitsRelations`, `accountsSets`, `accounts`, `productionLines`, `reorderLevels`, `dailyTransactions`, `operationTypes`, `productionDetails`, `systemSettings`.

2. **الواجهة الأمامية (`frontend/js/`):**
   - `services/<entity>Service.js`: طبقة الاتصال عبر `api/pbClient.js`.
   - `pages/<entity>Page.js`: شاشة العرض باستخدام المكونات المشتركة (`dataTable.js`, `modal.js`, `quickEntryGridModal.js`, `excelModal.js`, `kpiGrid.js`) والمحركات (`tableEngine.js`, `quickEntryEngine.js`, `excelEngine.js`).
   - شاشة وصفات التصنيع (`#boms` / `productionDetailsPage.js`) تدير تعريف وصفات التصنيع في `productionDetails`؛ وشاشة الإنتاج (`#production` / `productionPage.js`) تقرأ الوصفات من `productionDetails` وتصب الحركات المعتمدة أو المسودة في `dailyTransactions`.
   - نشر دفعة الإنتاج يتم عبر endpoint ذرّي ومضاد للتكرار `POST /api/production-batches` (`productionBatches.pb.js`): كل الأسطر تُحفظ بنفس ترتيب الطلب الأصلي مع سجل `productionBatchRequests` (`idempotency_key` فريد + `payload_hash` + `response_snapshot`) داخل DB transaction واحدة (تنجح كليًا أو تتراجع كليًا). إعادة إرسال نفس المفتاح مع نفس البيانات ترجع النتيجة الأصلية (`replayed: true`) دون إنشاء حركات مكررة، بينما استخدامه مع بيانات مختلفة يرجع `409 Conflict`. يتم تقليص `response_snapshot` بعد 7 أيام وحذف الإيصالات المنتهية بعد 30 يوماً تلقائياً (`cronAdd` + `onBootstrap`) لضمان عدم تضخم قاعدة البيانات. عند غياب الـendpoint (404) ترجع الواجهة للحفظ التسلسلي مع إرفاق ما تم إنشاؤه بأي خطأ.
   - **عقد الفلترة والبحث والترتيب الموحّد (`dataTable.js`):**
     - **الهيدر المدمج (الحل 4):** يبرز أزرار الإدخال اليومية الثلاثة مباشرة (`إدخال متعدد` + `إدخال سريع` + `إضافة جديد`) بجانب شريط أيقونات مصغّرة للأدوات الثانوية (`header-utils-group`: بحث وتصفية، تبديل جدول/كروت، تحديث، Excel).
     - **شريط الأدوات القابل للطي (`.toolbar`):** مطوي افتراضياً (`toolbarOpen: false`) لإبراز البيانات، ويُفتح تلقائياً عند الضغط على أيقونة البحث أو اختصارات `/` و`F` أو عند تفعيل فلتر/بحث من بطاقات KPI أو التنبيهات (`setColumnFilter` / `setSearch`).
     - الفلاتر السريعة (`quickFilter: true`) تُعرض تلقائياً كأزرار اختيار متعدد (`toolbar-quick-filter` باستخدام `createMultiSelect` مع `showSearch: "auto"` و`clearLabel: "إلغاء الكل"`) وتعرض القيم المتعددة القادمة من بطاقات KPI بدقة دون تصفيرها إلى "الكل".
     - زر `"تصفية"` واختصار `F` يعرضان **جميع** الأعمدة القابلة للفلترة (بما فيها أعمدة الفلاتر السريعة)، وعدّاده يعكس **إجمالي** الفلاتر النشطة، مع زر **`إلغاء التصفية`** واحد موحّد بين خانة البحث والفلاتر عند وجود أي فلتر نشط. نافذة الفلتر مخصّصة للفلترة فقط (بدون صف ترتيب مكرر)، وتُظهر خانة بحث تلقائياً لقوائم الاختيار التي تتجاوز 6 خيارات.
     - **الترتيب التكيّفي:** أداة `joined-sort-control` تُخفى تلقائياً في وضع الجدول على سطح المكتب (الترتيب عبر رؤوس الأعمدة) وتظهر تلقائياً في وضع الكروت أو شاشات الموبايل (`<= 720px`)، مع استمرار عمل الاختصار `S` داخل حدود الشاشة بالكامل.
     - **شرائح الفلاتر النشطة (`active-filters-bar`):** لا تُكرر نص البحث ولا الفلاتر السريعة الظاهرة بالفعل، وكل شريحة نشطة قابلة للنقر لتعديلها مباشرة.
     - **الواجهة البرمجية العامة للجدول:** حافظ على استخدام `setColumnFilter` و`setSearch` و`clearAllFilters` عند ربط KPIs أو التنبيهات.
     - **قاعدة حالة التفعيل (`is_active`) لنماذج السجل الواحد والإدخال السريع:** يُمنع وضع حقل أو مفتاح `is_active` داخل نماذج الإضافة أو التعديل الفردية أو شريط الإدخال السريع؛ التغيير بين التفعيل والتعطيل يتم عبر زر «تعطيل / تفعيل» (تحديث جزئي PATCH يحمي بقية البيانات)، وتُحفظ السجلات الجديدة مفعّلة افتراضياً (`is_active: true`) مع الحفاظ على حالة السجل الأصلي عند النسخ (`duplicate`). *(استثناء قائم مؤقتاً: نماذج التعديل الجماعي `bulkEdit` في بعض الجداول الأساسية لا تزال تتضمن `is_active` حتى يتم توحيدها في خطوة مستقلة.)*
   - **قاعدة عرض المسار (`من حساب` ← `إلى حساب`) لكل الشاشات والأنماط:** في شاشات الإضافة والتعديل والعرض تُعرض حقول «من حساب» و«إلى حساب» في سطر واحد دائماً باستخدام `.form-flow-box` أو `.form-account-pair` أو `.detail-route-box` عبر جميع أنماط النوافذ ومقاسات الشاشات.
   - **قفل التمرير الموحّد للمودالات:** استعمل `syncOverlayLock()` من `utils/dom.js` لضبط `has-overlay-open` على `<html>` و`<body>` معاً مع تعويض عرض شريط التمرير، واحصر التمرير داخل `.modal-body` بـ `min-height: 0` و`overscroll-behavior: contain` بدون `touch-action: none`.
   - **الطباعة القياسية (`printEngine.js` + `printModal.js`):** كل جدول يرث زر الطباعة (`P` / `Alt+P`) وزر `"طباعة المحدد"` في شريط التحديد الجماعي تلقائياً. تطبع النافذة الصفوف المحددة (مرتبة حسب الترتيب الحالي) إن وُجد تحديد، وإلا تطبع النتائج المصفاة والمرتبة حالياً أو الصفحة الحالية، عبر مستند A4 عربي RTL مع معاينة مباشرة، تكرار رأس الجدول في كل صفحة، و`iframe` مخفي. يمكن لأي شاشة تخصيص الطباعة اختيارياً عبر `print: { title, subtitle, columns, orientation, showSignatures, systemName }` أو `col.printValue` / `col.printTotal` / `col.printable: false`.
   - اختصارات تنقّل الأرقام (Shift+1..9) معطّلة عمدًا: ترقيم المواضع كان يعيد تعيين اختصارات الصفحات القائمة بصمت عند إدخال شاشات جديدة.

3. **الاختبارات (`tests/`):**
   - `<entity>Logic.test.mjs` و `<entity>Api.test.mjs` عبر `npm test`.

## ملاحظات مهمة للوكلاء (AI Agents)
- **بدون Build Step:** الملفات تُحمّل مباشرة كـ ES Modules؛ المكتبات الخارجية (مثل `exceljs.min.js`) موضوعة في `frontend/vendor/`.
- **الأمان:** قواعد الوصول (`listRule / viewRule / createRule / updateRule / deleteRule`) مقيَّدة بـ `@request.auth.id != ""` على كل جداول البيانات عبر migration `1796279500_lock_collection_api_rules`، فأي طلب بدون توكن لا يقرأ ولا يكتب شيئاً. يبقى `productionBatchRequests` و`deleteRule` في `systemSettings` للمشرف الأعلى فقط، والتحقق من صحة البيانات في `pb_hooks`. الواجهة لم يكن فيها نظام تسجيل دخول، فتحتاج توكن مستخدم (auth collection) لتقرأ البيانات.
- **قواعد العمليات الديناميكية (`operationTypes`):** جدول `operationTypes` يدير ديناميكياً أنواع العمليات في `dailyTransactions` وفئات الحسابات المسموحة (`allowed_from_sets` / `allowed_to_sets`) والحسابات الافتراضية وقائمة الأسعار الافتراضية واختصارات المستندات السريعة (`is_quick_preset`)، مع شاشة إدارة كاملة `#operation-types` ومكون البحث الفوري `searchableSelect`.
- **نظام النوافذ متعدد الأنماط وإعدادات النظام (`systemSettings`):** جدول `systemSettings` (سجل وحيد `key = "default"` محمي من الحذف عبر `deleteRule: null` و`pb_hooks/systemSettings.pb.js`) يحفظ نمط النوافذ (`executive-dialog` الافتراضي، `side-drawer`، `split-receipt`، `compact-workbench`)، الثيم (`theme_id`)، إظهار KPIs افتراضياً، تلميحات `<kbd>`، والتنقل بين الصفوف (`▲/▼` أو `Alt+↑/↓`). تُزامَن القيم عبر `systemSettingsService.js` مع `localStorage` وتُطبَّق على `<html>` داخل `<head>` لمنع الوميض. يدعم `modal.js` + `modals.css` المناطق الدلالية الموحّدة (`eyebrow`, `badges`, `summary`, `overflowActions`, `footerStart`, `footerEnd`, `rowNav`) وتنقل سريع بين الحقول بـ `Enter` / `Shift+Enter` في جميع الأنماط، بينما ينقل `dataTable.js` كل الإجراءات الزائدة عن زرّين وجميع إجراءات الخطر (`danger: true`) تلقائياً إلى قائمة `⋮`.
