# 0010 — الرئيس وحده يعيّن

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملفاتهم + ملفات جديدة + migration
- **الحالة:** مُختبَر

## ماذا يتغيّر

- حقل `isChief` على `Bot` — رئيس واحد محدَّد بوضوح، لا بالتخمين من غياب الأب.
- أداة `approve_hire`: الرئيس فقط يحوّل طلب تعيين معلَّق إلى بوت فعلي، ويربطه بفريقه، ويسجّل `hire.approved`.
- بوابة في `spawn_bot`: عند `RAKAZO_HIRING_MODE=enforce` لا يستطيع غير الرئيس إنشاء بوت.
- الوضع الافتراضي `off` — سلوك راكازو الأصلي كما هو.

## لماذا

القاعدة: «كل من غير الرئيس يعيّنه الرئيس بطلب من رئيس الفرقة». الخطوة ٩ أنشأت الطلب؛ هذه الخطوة تغلق الحلقة: لا بوت بلا طلب، ولا تعيين بغير الرئيس، وسجلّ يُظهر من عيّن مَن.

## الملفات

- `packages/db/prisma/schema.prisma` — حقل `isChief`
- `packages/db/prisma/migrations/20261128020000_chief_marker/migration.sql`
- `packages/adapters/src/runs/tools/run-tools-hire.ts` — معالج `approve_hire`
- `packages/adapters/src/runs/tools/run-tools-hire.test.ts` — ٤ اختبارات جديدة
- `packages/adapters/src/runs/tools/run-tools-fleet.ts` — بوابة `spawn_bot`
- `packages/adapters/src/runs/tools/run-tools-fleet-hiring.test.ts` — اختباران جديدان
- `packages/adapters/src/tools/builtin-fleet.tool-definition.ts` — تعريف الأداة
- `packages/contracts/src/bots/builtin-tools.ts` — اسم الأداة
- `packages/adapters/src/runs/tools/run-tool-selection.ts` — إخفاؤها عن الوكلاء الفرعيين
- `docs/our-changes/0010-chief-hiring.md` (هذا الملف)

## كيف اختبرناه

- `prisma validate` — ناجح · `pnpm db:generate` — ناجح
- `check` لـ`contracts` و`db` و`adapters` — ناجحة
- `run-tools-hire.test.ts` — **٨/٨ ناجحة** (٤ للطلب + ٤ للموافقة)
- `run-tools-fleet-hiring.test.ts` — **٢/٢ ناجحة**
- `index.test.ts` + `run-tool-selection.test.ts` + `executor.test.ts` — **٢٠٣/٢٠٣ ناجحة**
- contracts: **١٢٣٤/١٢٣٤ ناجحة**
- adapters كاملة: **١٣٠٥٩ ناجحة، ٣ فشل** — اثنان بيئيان سابقان (timeout في `workspace-save-policy` تحت حمل، وproxy في `pi-model-stream-transport`)، وواحد سابق أيضًا: `builtin-tool-bridge` يتوقّع ≤٣٨٣١٩ بايت ويقرأ ٣٨٣٤٧؛ الأدوات الجديدة ليست في المجموعة المثبَّتة التي يقيسها الاختبار، وظل الرقم كما هو بعد تقصير أوصافنا.

**ما لم يُختبر:** لم تُطبَّق الـmigration على قاعدة حية، ولم يُشغَّل الرئيس بالوضع `enforce` فعليًا.

## كيف نتراجع

`git revert <commit>`، أو إبقاء `RAKAZO_HIRING_MODE=off` الذي يعيد السلوك الأصلي فورًا.

## أثر الدمج مع تحديثات المطوّرين

متوسط: تعديل على `spawn_bot` و`builtin-tools.ts` و`schema.prisma`. بوابة `spawn_bot` هي نقطة التعارض الأهم؛ أعد إضافتها بعد تحديثهم.
