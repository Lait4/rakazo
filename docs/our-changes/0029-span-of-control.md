# 0029 — سقف الفرق والعمال (span of control)

## المشكلة

الرئيس الوحيد الذي يقرّر كل شيء يتحوّل إلى عنق زجاجة بمجرد أن يكبر التنظيم. عشرون فريقًا بأربعة
عمال = ثمانون بوتًا، وكل واحد يستطيع أن يفتح طلبًا. لا شيء في النظام كان يمنع الرئيس من إنشاء
الفريق الحادي والعشرين، ولا من حشو فريق بعشرة عمال. النتيجة: طابور قرارات لا ينتهي، وكلفة رموز
تنمو بلا سقف، وقرارات تُتخذ بلا قراءة.

## ما أضفناه

**قيدان في الكود، لا في الكلام:**

- `RAKAZO_TEAMS_MAX` — عدد الفرق المفتوحة لكل مساحة. الافتراضي **6**.
- `RAKAZO_TEAM_WORKERS_MAX` — عدد العمال في الفريق، **لا يُحسب فيهم القائد**. الافتراضي **4**.

ثلاثة أماكن تُطبَّق فيها:

1. `create_team` — يُرفض إن كان عدد الفرق المفتوحة قد بلغ السقف.
2. `approve_hire` — يُرفض إن كان الفريق قد امتلأ، قبل استدعاء `spawnBot` (لا بوت يُنشأ ثم يُلغى).
3. `assign_bot_to_team` — نقل بوت موجود إلى فريق ممتلئ يُرفض، إلا إذا صار قائدًا له.

كل رفض **يقول البديل**: «أعطِ الشغل للقائد أو لعامل موجود»، و«سقف أعلى قرار المالك لا قرارك».
والقيمة غير الصالحة (صفر، نص، سالب) **لا ترفع السقف**: ترجع للافتراضي.

## لماذا

- نظرية التنظيم: سقف التحكم ليس رقمًا اعتباطيًا؛ الأبحاث تربط السقف الواسع بتراجع دور القائد
  وقدرته على المتابعة.
- بيانات الأنظمة متعددة الوكلاء: المنفعة تنمو **لوجستيًا** مع عدد الوكلاء ثم تشبع، فالزيادة بعد
  حدّ معيّن كلفة بلا مقابل.
- تصميم راكازو نفسه: قرار واحد عند الرئيس يعني أن كل إضافة تزيد طابوره. السقف يجعل الزيادة
  **قرار المالك** لا أثرًا جانبيًا.

## الملفات

- `packages/adapters/src/bots/span-limits.ts` (جديد) — الحدود والفحص ونص الرفض.
- `packages/adapters/src/bots/span-limits.test.ts` (جديد) — الافتراضي، والفشل المُغلق، والاستعلام.
- `packages/adapters/src/runs/tools/run-tools-hire.ts` — الفحوص الثلاثة.
- `packages/adapters/src/runs/tools/run-tools-hire.quota.test.ts` (جديد) — رفض حقيقي بلا إنشاء بوت.
- `.env.example` — المتغيّران.

## كيف اختبرناه

- `vitest run src/bots/span-limits.test.ts src/runs/tools/run-tools-hire.test.ts` — 38 اختبارًا ناجحًا.
- `vitest run src/runs/tools/run-tools-hire.quota.test.ts` — الرفض يحدث و`spawnBot` لم يُستدعَ.
- `tsc --noEmit` — لا أخطاء جديدة (خطأان قديمان في `stripe-invoice-refund.ts` ليسا من هذا التغيير).

## كيف نتراجع

سقف أعلى: `RAKAZO_TEAMS_MAX=20` و`RAKAZO_TEAM_WORKERS_MAX=10` في `~/rakazo/.env` وإعادة تشغيل
`api` و`worker`. تعطيل كامل غير مقصود: لا يوجد مفتاح إيقاف، لأن السقف هو الضمانة؛ الرفع هو
التراجع المقصود.

## أثر الدمج مع تحديثات المطوّرين

إضافة بحتة: ملف جديد + ثلاثة فحوص داخل دوال قائمة. لا تغيير في المخطط، ولا هجرة، ولا واجهة.

## الدليل الحقيقي (٢ ديسمبر ٢٠٢٦)

شغّلنا الأدوات نفسها على قاعدة البيانات الحقيقية، بسقفين صناعيين (`RAKAZO_TEAMS_MAX=1`,
`RAKAZO_TEAM_WORKERS_MAX=1`) لاختبار الحد بلا انتظار:

- `create_team` الأول: نجح (`teamId cmx5dm5jq…`).
- `create_team` الثاني: رُفض —
  `Open teams limit reached (1). Delegate to an existing team or archive one first. A higher ceiling is the owner's decision, not yours.`
- `approve_hire` الأول: نجح، أُنشئ عامل واحد (`cmx5dm5np…`).
- `approve_hire` الثاني: رُفض —
  `Workers in this team limit reached (1). Give the work to the lead or an existing worker instead of hiring another. A higher ceiling is the owner's decision, not yours.`
- بعد التنظيف: `bots=1 teams=0 hire_requests=0 work_requests=0 leases=0 running=0`.

النشر: `rakazo/app:local` مبنية من `main`، الحاويات `api/worker/web/migrate` أُعيد تشغيلها
بالملفين، `/health` = 200، والكود الجديد موجود في `apps/api/dist/index.js` و`apps/worker/dist/index.js`.
نسخة ما قبل النشر: `/tmp/rakazo-predeploy-0029.dump` (2.2MB). صورة الرجوع:
`rakazo/app:local-prev-0029-backup`. السقفان مكتوبان صراحةً في `docker-compose.local.yml`.
