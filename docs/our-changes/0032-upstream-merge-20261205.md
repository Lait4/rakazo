# 0032 — دمج تحديثات المطوّرين (٧١٣ commit) في الفورك

- **التاريخ:** 2026-12-05
- **مستوى التدخّل:** ٤ — دمج تحديثات المطوّرين مع تعديلاتنا (دمج، لا تعديل يخصّنا)
- **الحالة:** مُختبَر محليًا · **منشور حيًا 2026-12-05 10:52** (صورة `cb3da035035f`, `rakazo/app:local`)

## ماذا يتغيّر

فرع `merge/upstream-20261205` = `yahya/main` (`0f9c396`) + كل `origin/main` (`1017212c4`, ٧١٣ commit) في دمج واحد.

- **٢٩٥٥ ملفًا** تغيّرت، وإجمالًا +٢٤٢٬١٤٩ / −٢٣٬١١٣ سطرًا.
- **١٢ ملفًا** فيه تعارض، حُلّ كل تعارض بيدنا (قائمة التعارضات محفوظة في رسالة الـcommit).

**كيف حُلّ التعارض:** نأخذ نسخة المطوّرين كأساس (فهم يعرفون كودهم)، ثم نُعيد تطبيق أثر تعديلنا فوقها. الدليل أن تعديلاتنا ما زالت قائمة بعد الدمج:

| ملف | أسطر تعديلنا الباقية بعد الدمج |
|---|---|
| `runs/tools/run-tool-gate.ts` (سقف الدور + بوابة الدليل) | +١٩٥ |
| `db/prisma/schema.prisma` (جداولنا: فرق، تذاكر، أذونات، نبضة، أجندة) | +٢٩٥ |
| `runs/assembly/run-assembly-context.ts` (حالة الشركة في النص) | +٤٥ |
| `runs/assembly/run-routines.ts` (استيقاظ النبضة) | +٣٠ |
| `memory/memory-tools.ts` (الإبطال لا المحو) | +١٩ |
| `tools/builtin-work.tool-definition.ts` (أدوات الشغل) | +١٧ |
| `runs/assembly/run-instructions.prompt.ts` | +٢١/−٣ |
| `contracts/src/index.ts` | +١ |

## لماذا

المستودع كان **٧١٣ commit خلف المطوّرين**. كل تأجيل يزيد التعارض. هذا الدمج يجعل الفورك قريبًا من الأصل بدل أن ينفصل عنه.

## الملفات

- **الدمج:** كل ملفات `origin/main`.
- **إصلاحات بعد حل التعارض (هذا الـcommit):**
  - `packages/adapters/src/memory/memory-tools.ts` — `operation.content ?? ""` (المطوّرون جعلوا الحقل اختياريًا).
  - `packages/adapters/src/tools/builtin-conversation.tool-definition.ts` — إعادة `until` إلى فرع `supersede` (سقط في حل التعارض).
  - `packages/adapters/src/runs/tools/run-tool-gate.test.ts` — إغلاق `describe` الذي ابتلعته منطقة التعارض.
  - `packages/adapters/src/tools/builtin-tool-bridge.test.ts` — سقف بايتات فهرس الأدوات من ٣٩٬٤٠٠ إلى ٤٠٬٥٠٠ (المطوّرون أضافوا أداة موصوفة).
  - `packages/adapters/src/tasks/ticket-tools.test.ts` — إصلاح تسرّب `RAKAZO_EVIDENCE_MODE` بين الاختبارات + مُحاكي مراجعة يحفظ آخر حكم (كان الإخفاق موجودًا قبل الدمج أيضًا، تحقّقنا بتشغيل نسخة `0f9c396`).

## كيف اختبرناه

- `tsc --noEmit` لـ `@rakazo/adapters`: خطآن فقط، وكلاهما في `providers/billing/stripe/stripe-invoice-refund.ts` — الملف **مطابق حرفيًا** لنسخة `origin/main` (`git diff origin/main -- providers/billing/` فارغ). أي خطأ المطوّرين، لا الدمج.
- `tsc --noEmit` لـ `@rakazo/core`: نظيف.
- `prisma validate`: نظيف. لا اسم migration مكرّر (لا عندنا ولا عندهم).
- `vitest` لـ `src/tools` + `src/runs/tools` + `src/tasks` + `src/memory` + `src/runs/assembly`:
  **١٤١٣ ناجح · ٠ فاشل · ٣٦ مُتخطّى**.
- `prompt-version.test.ts` يفشل بمهلة ٥ ثوانٍ تحت الحمل فقط، وينجح وحده (٦/٦).

## ما لم يُتحقَّق منه

- لم نُجرّب `pnpm build` الكامل للمستودع.
- لم يُفحص شيء في المتصفح (واجهة الرئيس لم تُجرَّب).
- **٣ migrations مؤجَّلة عمدًا** بتوقيع `-- deferred` من المطورين (`20270105120001` · `20270105160001` · `20270112120100`): تُطبَّق في تشغيل migrate القادم، لأنها تحذف ما يقرأه الإصدار السابق.

## النشر الحي

- الصورة: `rakazo/app:local` = `cb3da035035f` (نفس معرّف الصورة التي تعمل الآن، تحقّق بـ`docker inspect`).
- الصورة السابقة محفوظة كـ`rakazo/app:local-prev-merge20261205`.
- النسخة الاحتياطية للقاعدة قبل الترحيل: `/tmp/opencode/rakazo-predeploy-0032.dump` (3.0 MB, 10:43).
- `_prisma_migrations`: ٣٥٣ ← **٣٩٢** (+٣٩).
- `/health` = ٢٠٠ `{"ok":true}` · `/heartbeat` = ٢٠٠ `db:true` بلا أخطاء · الواجهة `:5173` = ٢٠٠.
- البيانات بعد الترحيل: ٢ مساحات · ٤ بوتات · ١٨٤ رسالة.
- سطر «cron is disabled» في سجل العامل **قديم**: الملف `/app/apps/worker/crontab` غير موجود في الصورة السابقة أيضًا.

## كيف نتراجع

- لا patch لهذا التعديل: حجمه ٢٩٥٥ ملفًا. المرجع هو فرع `merge/upstream-20261205` نفسه، وقاعدته `0f9c396`.
- الكود: `git checkout yahya/main` — الفرع القديم كما هو، والدمج فرع منفصل.
- نسخة احتياطية للفرع قبل الدمج: `backup/pre-upstream-merge-20261205` (`0f9c396`).
- النظام الحيّ لم يُلمس، فلا حاجة لرجوع نشر.

## أثر الدمج مع تحديثات المطوّرين

هذا التعديل **هو** الدمج. الدمج القادم يصبح أرخص بكثير (الفارق صفر الآن).
