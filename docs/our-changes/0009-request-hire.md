# 0009 — أداة طلب تعيين موظف

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملفاتهم + ملفات جديدة + migration
- **الحالة:** مُختبَر

## ماذا يتغيّر

يُضاف جدول `hire_requests` وأداة `request_hire`:

- رئيس الفرقة فقط يستطيع طلب موظف، ول نفسه فقط.
- الطلب يحمل: الفريق، الدور، السبب، الأدوات المطلوبة، وحالة `pending`.
- يُسجَّل حدث تدقيق `hire.requested` باسم الطالب والفريق والدور.
- **لا ينشأ أي بوت.** الطلب مجرد ورقة تنتظر موافقة الرئيس في الخطوة التالية.

## لماذا

القاعدة المتفق عليها: «كل من غير الرئيس يعيّنه الرئيس بطلب من رئيس الفرقة». هذه الخطوة تنفّذ نصفها — **الطلب** — وتترك التعيين للخطوة ١٠. فصل الاثنين يمنع رئيس الفرقة من منح صلاحية بنفسه، ويترك أثرًا مكتوبًا قبل أي تعيين.

## الملفات

- `packages/db/prisma/schema.prisma` — نموذج `HireRequest` وعلاقته بـ`Space` و`Team`
- `packages/db/prisma/migrations/20261128010000_hire_requests/migration.sql`
- `packages/adapters/src/runs/tools/run-tools-hire.ts` (جديد) — معالج الأداة
- `packages/adapters/src/runs/tools/run-tools-hire.test.ts` (جديد) — ٤ اختبارات
- `packages/adapters/src/runs/tools/run-tools.ts` — تسجيل الأداة
- `packages/adapters/src/runs/tools/run-tool-selection.ts` — إخفاؤها عن الوكلاء الفرعيين
- `packages/adapters/src/tools/builtin-fleet.tool-definition.ts` — تعريف الأداة للنموذج
- `packages/contracts/src/bots/builtin-tools.ts` — اسم الأداة في قائمة الأدوات المدمجة
- `docs/our-changes/0009-request-hire.md` (هذا الملف)

## كيف اختبرناه

- `prisma validate` — ناجح
- `pnpm db:generate` — ناجح
- مقارنة الـmigration بمخرجات `prisma migrate diff` — مطابقة
- `pnpm --filter @rakazo/contracts check` — ناجح
- `pnpm --filter @rakazo/db check` — ناجح
- `pnpm --filter @rakazo/adapters check` — ناجح
- `run-tools-hire.test.ts` — **٤/٤ ناجحة**: طلب صالح، غير رئيس، فريق آخر، دور مفقود
- `index.test.ts` + `run-tool-selection.test.ts` + `executor.test.ts` — **٢٠٣/٢٠٣ ناجحة**

**ملاحظة أثناء التنفيذ:** أضفنا الاسم أولًا إلى `FLEET_TOOL_NAMES` فظهر خطأ TypeScript في `fleet-tools.ts` لأن وظائف إعداد بطاقة الموافقة لا تغطي الاسم الجديد. أزلناه من تلك القائمة — الأداة مسجّلة كأداة مدمجة عادية، ومعالجها يفرض قاعدة الرئيس — فزال الخطأ. لم نغيّر `fleet-tools.ts`.

**ما لم يُختبر:** لم تُطبَّق الـmigration على قاعدة حية، ولم يُشغَّل النموذج بالأداة فعليًا.

## كيف نتراجع

`git revert <commit>` — يحذف الجدول والأداة. لا بيانات مستخدم بعد.

## أثر الدمج مع تحديثات المطوّرين

متوسط: تعديل على `builtin-tools.ts` و`builtin-fleet.tool-definition.ts` و`schema.prisma`. عند تحديثهم نعيد إضافة الاسم والوصف والحقول إلى ملفاتهم الجديدة.
