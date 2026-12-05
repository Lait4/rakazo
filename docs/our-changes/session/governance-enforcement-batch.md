# حزمة تشغيل الحوكمة على البوابة — سجل تنفيذ

- **التاريخ:** 2026-11-30
- **الحالة:** الكود والاختبارات جاهزة؛ لم يُنشر بعد.

## ماذا يتغيّر

1. **الباب (roles/lease):**
   - فحص الدور يشتق الدور من مصدر واحد: خريطة `roles.local.yaml` أولًا، ثم علم التعيين
     (`isChief` → chief، `isTeamLead` → lead)، ثم عقد الإيجار الساري. بلا هذا كان العامل
     الجديد «غير مربوط» فيُرفض في وضع `enforce`.
   - `request_hire` يخزّن الدور بالشكل القانوني (حروف صغيرة) ويرفض دورًا غير معرّف في السقف.
   - الإيجار يُفحص فقط للأدوار المؤقتة (worker/researcher/builder/monitor/auditor)؛ الرئيس
     والقائد تعيينهما دائم.
   - `RAKAZO_ROLES_MODE: enforce` في `docker-compose.local.yml`. الإيجار ما زال `off` لأنه
     يحتاج عقدًا للعمال الحاليين (قرار المالك).
   - `shell` و`write_file` و`spawn_bot` لم تعد تعبر صامتة في تشغيل لم يبدأه المالك
     (spawn/ticket/bot message/webhook): تُمرَّر على محرك الموافقة. تشغيل المالك يبقى سلسًا.
   - `spawn_bot` مرفوض عند البوابة ما دام التعيين `enforce`: الباب الوحيد هو
     `request_hire` ثم `approve_hire`.

2. **الإثبات:**
   - `close_request` يقارن `acceptance_check` بمعايير القبول في الطلب، ويطلب `unknowns`
     صريحًا، ويحفظ الاثنين في `resolution` ويرسلهما للمُرسل.
   - أدلة التعلّم (`record_owner_observation`, `propose_playbook`, `verify_claim`,
     `conclude_experiment`) تستخدم نفس أرضية التذاكر: رابط/مسار/ملف/نتيجة اختبار/commit،
     لا مجرد جملة مطمئنة. دليل عدم التراجع يقبل قياسًا فيه أرقام.
   - مسار الملف في `assessEvidence` صار يقبل مسارًا بلا امتداد (`/home/ubuntu/note`).

3. **المنح:**
   - `Grant.scope` يُفحص فعلًا عند البوابة: منحة محددة بهدف لا تفتح كل هدف. الفحص متحفظ
     ويفشل مغلقًا.
   - تعليمات الرئيس نفسه = القواعد الأساسية: `update_bot` على نفسه بحقل `instructions`
     يُعامل كـ`core_rules` ويحتاج منحة مالك. كل بوت آخر يعدّل تعليماته بحرية.

4. **التعيين:**
   - `request_hire` و`create_team` يفحصان وضع التعيين أولًا.
   - `HireRequest.tools` تُفرض بـ`disabledBuiltinTools` على البوت الجديد، مع إبقاء حلقة
     الطلبات (request_to_lead / close_request / list_team_requests / read_team_charter / ask_user).

5. **التماسك:**
   - أدوات الحوكمة مذكورة في النص عندما تُعرض، وسطر if–then عند التسليم.
   - سطر spawn_bot المتعارض أُزيل من وصف `run_subagent` ومن نص التشغيل.
   - «بيانات لا تعليمات» في `company_state` صار يوضح أن قاعدة القرار هي التعليم instruction الوحيدة.
   - الرئيس يرى ميثاق كل فريق نشط (`<team_charters>`)؛ العضو يرى ميثاق فريقه.
   - تظهر فقط قواعد `PlaybookEntry` بحالة `active` (لا trial/verified) كقواعد سارية.

6. **الخلفية:**
   - تشغيل التذاكر الخلفي لا يُعرض عليه أي أداة حوكمة أو تعيين أو ميثاق.

7. **الهوية:**
   - خريطة `roles.local.yaml` صُحّحت: القائدان `lead`، scout `worker`، وأُضيف دور `lead`.

## كيف اختبرناه

- `vitest`: 73 اختبارًا مركّزًا (gate/hire/learning/selection/company-state/instructions) + 76
  (ticket-tools) ناجحة.
- شريحة واسعة: `packages/adapters/src/{runs,tools,tasks}` + `packages/core/src/node` →
  2869+ نجاح، وصفر فشل.
- `tsrs --noEmit` لـ adapters/core/contracts/db، و`prisma validate` نظيفان.
- ميزانية مخططات الأدوات ما زالت ضمن السقف (38650 بايت) بعد تقصير النصوص.

## لم يُنفَّذ عمدًا (يُقال صراحةً)

- **الإيجار `enforce`:** يحتاج عقد إيجار للعمال الحاليين (scout بلا عقد). لو فُعّل الآن
  سيُرفض. يبقى `off` حتى يقرر المالك: عقد جديد أم إبقاء الوضع.
- **`never` فوق `mandatory`:** اختبارات `action-approval` تؤكد أن «عدم السؤال» في وضع Never
  مقصود. لم أغيّره؛ يبقى قرارًا معلنًا لا صامتًا.
- **فرض حدود الميثاق داخل البوابة بالكامل:** النص فقط الآن؛ يحتاج مرحلة ثانية.
- **لقطة حالة الشركة قد تكون قديمة خلال الجولة** وسقف الطلبات المعلّقة 5/50: كما هي.

## كيف نتراجع

- `docker tag rakazo/app:local-prev-202611302016 rakazo/app:local` ثم إعادة تشغيل api/worker.
- نسخة قاعدة البيانات قبل الحزمة: `/tmp/opencode/rakazo-predeploy-governance.dump`.
- نسخ `roles.local.yaml` و`docker-compose.local.yml` في `/tmp/opencode/*.bak-*`.
- لا commit ولا push ولا rewrite تاريخ في هذه الحزمة.
