# 0024 — الرئيس مالك النظام

- **التاريخ:** 2026-11-29
- **مستوى التدخّل:** ٣ — تعديل ملفاتنا وملفاتهم + migration + إعداد + تعليمات بوت في قاعدة البيانات
- **الحالة:** مُختبَرة محليًا، بانتظار النشر والتحقق الحيّ

## ماذا يتغيّر

خمس نقاط اتفق عليها يحيى، كلها على الرئيس نفسه، لا على واجهة ثانية:

1. **حالة الشركة تُحقن في كل تشغيل للرئيس** (`<company_state>`): الفرق، عدد البوتات، التذاكر المفتوحة والمتأخرة، المصروف، طلبات التعيين وطلبات رؤساء الفرق، وآخر خمس تشغيلات فاشلة. تُقرأ من قاعدة البيانات في بداية التشغيل، لا من ذاكرة سابقة. تُحقن للرئيس فقط.
2. **دستور الرئيس** (`config/chief-constitution.md`) يُثبَّت في تعليمات بوت الرئيس: دوره، حلقة العمل، ما يقرّره وحده، ما يعود ليحيى، ومعنى «تم».
3. **مدقق مستقل** (`review_work`): لا يستطيع بوت أن يضع تذكرة في `done` بلا أحدث حكم `pass` من بوت آخر على **نفس الدليل**. الحكم بالفشل يُعيد التذكرة إلى `doing` مع الأسباب. الدليل يُفحص قواعدًا ثابتة: رابط، ملف، نتيجة اختبار، أو commit.
4. **صلاحية الرئيس**: `roles.yaml` يعطيه `allow: ["*"]` بلا سقف يمنعه، ويُعفى من بطاقة الموافقة على `set_child_instructions` و`set_child_bot_model`. محرك الموافقة وحده يبقى للمال والنشر والحذف والتوقيع. أُصلح فاحص السياسة ليقبل صيغة «كل شيء إلا» ("allow *" + deny).
5. **قناة رئيس الفرقة → الرئيس**: `create_team` ينشئ فريقًا ورئيسه الدائم؛ `request_hire` لطلب عامل؛ `request_to_chief` لكل طلب آخر (صلاحية، أداة، بوت، تنظيم، معلومة من فريق آخر، ميزانية)؛ `list_chief_requests` و`resolve_chief_request` لقراءة الرئيس وردّه. الطلب يُحفظ في قاعدة البيانات ويُوقظ الرئيس برسالة.

## لماذا

الرئيس كان يعرف وظيفته من ورقة تعليمات فقط: لا يرى حالة شركته، لا يملك أدوات التعيين فعليًا، ولا أحد يفحص ما يقوله «تم». النتيجة كانت إجابات من التخمين وادّعاءات بلا دليل. هذه النقاط الخمس تغلق الحلقة: يعرف → يقرّر → ينفّذ → يُفحص → يرفع لك.

## الملفات

### ملفات جديدة
- `packages/adapters/src/runs/assembly/company-state.prompt.ts` + اختباره
- `packages/db/prisma/migrations/20270101000400_ticket_reviews_and_chief_requests/migration.sql`
- `config/chief-constitution.md`
- `docs/our-changes/0024-chief-organization.md`

### معدّلة
- `packages/db/prisma/schema.prisma` — نموذجا `TicketReview` و`ChiefRequest` وعلاقاتهما
- `packages/adapters/src/tasks/ticket-tools.ts` — التقييم، الحكم، بوابة `done`
- `packages/adapters/src/tools/builtin-work.tool-definition.ts` — `review_work`
- `packages/adapters/src/runs/tools/run-tools-tasks.ts` — معالج `review_work`
- `packages/adapters/src/tools/builtin-fleet.tool-definition.ts` — أدوات الفريق والطلبات
- `packages/adapters/src/runs/tools/run-tools-hire.ts` — معالجاتها
- `packages/adapters/src/runs/tools/run-tool-selection.ts` — إخفاؤها عن subagent
- `packages/adapters/src/runs/assembly/run-assembly-context.ts` — حقن الحالة
- `packages/adapters/src/runs/assembly/run-instructions.prompt.ts` — موضع الحالة وتوضيح `update_bot`
- `packages/adapters/src/runs/turn/run-model-turn.ts` — تمرير الحالة
- `packages/adapters/src/runs/tools/run-tool-gate.ts` — إعفاء الرئيس من بطاقة تعليمات البوت
- `packages/core/src/node/role-policy.ts` — قبول `allow: ["*"]` مع deny
- `packages/contracts/src/bots/builtin-tools.ts` — أسماء الأدوات الجديدة
- `config/roles.yaml`

## كيف اختبرناه

- `pnpm --filter @rakazo/adapters check` و`@rakazo/core` و`@rakazo/db` و`@rakazo/contracts`: نظيف.
- اختبارات مستهدفة: ٤٥/٤٥ نجحت (تقييم الدليل، بوابة المراجعة، حالة الشركة، سياسة الأدوار).
- مجموعة الـadapters كاملة: ١٣٤٧٤ اختبارًا، ٦ فشلوا؛ أصلحنا الثلاثة المتعلقة بنا، والباقي فشل بيئة/توقيت: اختبار proxy (متغير بيئة الوكيل)، اختبار صفحة الشراء (نجح عند إعادة تشغيله)، اختبار حفظ مساحة العمل (نجح عند إعادة تشغيله).
- لم يُختبر بعد على النظام المنشور؛ هذا ما يفعله قسم النشر أدناه.
- **أثناء التحقق الحيّ** ظهر خطأ فعلي: `Batch $transaction([...]) cannot carry a database context` في `create_team`، فبقي الفريق بلا رئيس. أُصلح باستخدام معاملة تفاعلية `async (tx) =>`، وجُعلت حالة «فريق بلا رئيس» تُكمل بدل أن تُبلَّغ كـ`duplicate`. التحقق النهائي بعد إعادة النشر موثَّق في سجل الجلسة.

## النشر والتثبيت

```bash
# من /home/ubuntu/rakazo
cp /tmp/opencode/rakazo-predeploy-0024.dump        # نسخة قبل الترحيل
docker compose --env-file .env -f docker-compose.images.yml -f docker-compose.local.yml build api worker web migrate
docker compose --env-file .env -f docker-compose.images.yml -f docker-compose.local.yml up -d api worker web migrate
# بعد جاهزية postgres: migrations تُطبَّق تلقائيًا؛ تحقّق:
docker exec rakazo-postgres-1 psql -U rakazo -d rakazo -c '\dt ticket_reviews' -c '\dt chief_requests'
```

تفعيل بوابة الدليل: في `docker-compose.local.yml` يصير `RAKAZO_EVIDENCE_MODE: "enforce"` لـ`api` و`worker`، ثم إعادة تشغيلهما.

تثبيت الدستور (بعد نسخة احتياطية ثانية):

```bash
docker exec -i rakazo-postgres-1 psql -U rakazo -d rakazo <<'SQL'
UPDATE bots
SET instructions = pg_read_file('/dev/stdin'),
    "updatedAt" = now()
WHERE id = 'cmwwo2imvj4fufwj4lluqklv1';
SQL
```

الطريقة العملية المستخدمة: يُقرأ نص `config/chief-constitution.md` ويُمرَّر عبر `psql` بمتغير آمن؛ لا يُكتب الدستور في سطر أوامر. يُحتفظ بنسخة التعليمات القديمة قبل الاستبدال.

## كيف نتراجع

- الكود: `git revert` للcommit الواحد، ثم بناء الصورة القديمة وإعادة النشر من النسخة الاحتياطية.
- قاعدة البيانات: `DROP TABLE ticket_reviews, chief_requests` تعكس الـmigration (بعد إيقاف api/worker). لا تُحذف بيانات أخرى.
- الدستور: تعليمات v4 محفوظة في `/tmp/opencode/chief-instructions-v4.md` وفي سجل الجلسة.
- الإعداد: إرجاع `RAKAZO_EVIDENCE_MODE: "off"` وملف `roles.yaml` السابق من الـpatch.

## أثر الدمج مع تحديثات المطوّرين

- تغييراتنا على `ticket-tools.ts` و`run-tool-gate.ts` و`run-instructions.prompt.ts` ونصوص الأدوات هي تعديلات على ملفاتهم؛ عند rebase نعيد تطبيق الأثر لا الملف كاملًا.
- الجداول الجديدة مستقلة؛ لا تلمس جداول المطوّرين سوى إضافة حقل علاقة على `Ticket` و`Team` و`Space`.
- `promptVersion` يتغيّر بسبب نصوص الأدوات؛ القديم يبقى قابلًا للمقارنة في سجل التشغيلات.
