# 0035 — الوصول لك بدليل، «مستحيل» بدليل، وصلاحية الفريق بقرار الرئيس

## المشكلة
1. التصعيد كان وعدًا في نصّ: لا قناة، ولا إثبات وصول، فيمكن أن يُظنّ أنك عرفت ولم تعرف.
2. «ما قدرت» كان كلمة. لا شيء يمنع الرئيس من الرجوع لك قبل أن يجرّب، ولا يثبت أنه جرّب.
3. لا طريق للفريق يطلب به صلاحية، ولا للرئيس يوافق أو يعدّل أو يرفض بقرار مكتوب.
4. الرئيس كان يصحى بفحص كل ١٥ دقيقة، لا بالحدث.

## ما صار

### ١) وصول بدليل — `authority/escalation-delivery.ts` + `authority-store.ts`
قناة واحدة تُضبط بـ`RAKAZO_ESCALATION_URL` (https)، ورمز اختياري `RAKAZO_ESCALATION_TOKEN`.
كل محاولة تُكتب في `escalation_deliveries` قبل إرسالها وبعده: القناة، الرمز، هل وصل، رمز HTTP،
الخطأ. **لا وصول إلا بـ2xx**؛ الخطأ والشبكة والمهلة كلها «لم يصل»، والرئيس يقولها بنفسه:
`NOT DELIVERED … The owner does not know yet.` وبلا قناة مضبوطة: «لم يصل» لا «أُرسل».

### ٢) «مستحيل» بدليل — `authority/blocked-paths.ts`
`record_path_attempt` يكتب كل طريق فشل مع خطئه في `path_attempts`.
`provenImpossible` يشترط: **٣ طرق مختلفة** على الأقل، كل واحدة بخطأ مكتوب، و**ساعة بلا طريق جديد**.
الناقص يُقال بالاسم: «طريقان فقط، المطلوب ٣»، «آخر محاولة قبل ١٠ دقائق، والمطلوب ٦٠ دقيقة».
و`escalate_to_owner` يرفض الوصول لك بسبب هدف غير مُثبت مستحيلًا، ويُرجع قائمة الناقص.
الاستثناء الوحيد: فعل محجوز لك (مال، نشر، حذف، توقيع) — يخرج فورًا.

### ٣) صلاحية الفريق بقرار الرئيس — `request_permission` / `decide_permission`
الفريق يطلب **فعلًا واحدًا** بسببه ودليله في `permission_requests`. الرئيس يقرر مرة واحدة:
`approve` تُنشئ `Grant` مصدره `chief` ومقيّد بالطلب؛ `modify` تُنشئه بمدى أضيق؛ `reject` تُغلقه.
**الفعل المحجوز لك يُرفض هنا** ويُوجَّه إليك. القرار بلا سبب مكتوب مرفوض، والطلب يُقرَّر مرة واحدة.

### ٤) الرئيس يتحرك على الحدث — `authority/chief-wake.ts`
`wakeChiefOnEvent` تسحب نبضة الرئيس إلى «الآن» وتُدرج مهمّتها فورًا، بدل انتظار المؤقّت.
مُوصولة عند إنشاء طلب عمل أو طلب توظيف (نقطة واحدة الآن، وكل نقطة أخرى سطر واحد).
نبضتان خلال دقيقة تُدمجان: حدث واحد لكل موجة، لا حدث لكل حادثة.

## الآثار في القاعدة
`escalation_deliveries`، `path_attempts`، `permission_requests` (نصوص عادية، بلا مفاتيح أجنبية،
فلا تموت الصفوف بموت البوت). هجرة `20270201090200_authority_paths_permissions`.

## الاختبارات
`src/authority/authority.test.ts` — ٩ اختبارات: عدّ الطرق المختلفة، الرفض بطريقين، الرفض وطريق
قبل ١٠ دقائق، القبول بثلاثة + ساعة هدوء، محاولة بلا خطأ لا تُثبت شيئًا، لا قناة ⇒ رفض، 200 ⇒
وصل، 500 ⇒ لم يصل، انقطاع شبكة ⇒ «لا يعرف بعد».

## سلوك الستوك
بلا `RAKAZO_ESCALATION_URL` لا يتغيّر شيء في العمل العادي: الأداة موجودة وتقول «لم يصل» بصدق.
لا حظر جديد، ولا قرار يُؤخذ تلقائيًا.

## غير مُثبت
لم أُرسل تصعيدًا حقيقيًا إلى قناة حقيقية (لا قناة مضبوطة بعد)، ولم أُشغّل دورة «طلب صلاحية →
قرار رئيس» على بيانات حيّة. المُثبت: الاختبارات، وبناء الحزمة، وتطبيق الهجرة.

## Follow-up: what the coherence audit changed (commit `1a20434e2`)

Three incoherences the tests caught, all now fixed:

- **A lead's live block was too wide.** `loadRuntimeBriefing` filtered bots by "has a team", so every lead saw every team. It now looks up its own team's name and shows only that team.
- **The new tools were unknown to two safety lists.** Strict-login bots classify every built-in tool; the five new names were in neither class. They are now classified, and `export_team`/`import_team` count as code-capable because they read and write workspace files.
- **A plain bot carried the whole organization.** `system_state`, `lab_decide`, the two team-file tools and the fourteen team/request tools were offered to every bot, so a bot on a 32k window could not fit its own instructions (`required 25,877 tokens > 24,576 available`). They now follow the same fleet-management switch as the rest of the organization tools, and that window fits again (`69 → 53` tools).
