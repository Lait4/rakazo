# تعديلاتنا على راكازو

كل تعديل لنا = **commit واحد** في فرع `custom/main` + **ملف وصف واحد** + **patch واحد**.
`origin/main` يبقى كود المطوّرين كما هو، ولا يُدفع إليه شيء أبدًا.

## جدول التعديلات

| # | التعديل | مستوى التدخّل | الملفات | الحالة | التاريخ |
|---|---|---|---|---|---|
| 0001 | نظام تتبّع التعديلات (هذا المجلد) | ١ — ملفات جديدة | `docs/our-changes/**` | مُطبَّق | 2026-11-27 |
| 0002 | سقف الدور قبل قرار الموافقة | ٣ — تعديل ملف من ملفاتهم | `packages/core/src/node/role-policy.*` · `packages/adapters/src/runs/tools/run-tool-gate.ts` · `packages/core/package.json` · `config/roles.yaml` | مُختبَر | 2026-11-27 |
| 0003 | نبضة موقّعة ومراقب خارجي | ٣ — تعديل ملف من ملفاتهم | `apps/api/src/http/heartbeat.*` · `apps/api/src/app.ts` · `scripts/watch-heartbeat.mjs` | مُختبَر | 2026-11-27 |
| 0004 | قياس النتيجة بحالة و pass^k | ٣ — تعديل ملف من ملفاتهم | `packages/testkit/src/evals/state-diff.*` · `packages/testkit/src/evals/report.ts` | مُختبَر | 2026-11-27 |
| 0005 | مراجعة السقف: حذف حقول ميتة، فاحص إعداد، إثبات المسار | ٣ — تعديل ملفاتنا + إعداد | `role-policy.*` · `role-policy.config.test.ts` · `run-tool-gate.test.ts` · `heartbeat.*` · `config/roles.yaml` | مُختبَر | 2026-11-27 |
| 0006 | عشرون مهمة ذهبية ومشغّل قياس | ١ — ملفات جديدة | `packages/testkit/src/evals/golden-tasks.*` · `fixtures/golden-tasks.ts` | مُختبَر | 2026-11-27 |
| 0007 | أقل صلاحية عند عرض الأدوات | ٣ — تعديل ملفين + ملف جديد | `run-tool-selection.ts` · `run-assembly-capabilities.ts` · `role-tool-offer.test.ts` | مُختبَر | 2026-11-27 |
| 0008 | هيكل الفريق في قاعدة البيانات | ٣ — تعديل ملف + migration | `schema.prisma` · `migrations/20261128000000_team_structure/` | مُختبَر | 2026-11-28 |
| 0009 | أداة طلب تعيين موظف | ٣ — تعديل ملفات + migration | `run-tools-hire.*` · `builtin-fleet.tool-definition.ts` · `builtin-tools.ts` · `schema.prisma` | مُختبَر | 2026-11-28 |
| 0010 | الرئيس وحده يعيّن | ٣ — تعديل ملفات + migration | `run-tools-hire.ts` · `run-tools-fleet.ts` · `builtin-fleet.tool-definition.ts` · `schema.prisma` | مُختبَر | 2026-11-28 |
| 0011 | منع الرئيس من منح نفسه صلاحية | ٣ — تعديل ملفاتنا | `run-tools-hire.ts` · `run-tools-hire.test.ts` | مُختبَر | 2026-11-28 |
| 0012 | عقد الدليل | ٣ — تعديل ملفات + migration | `ticket-tools.ts` · `board.ts` · `schema.prisma` | مُختبَر | 2026-11-28 |
| 0013 | ميزانية الوكيل قبل التفويض | ٣ — تعديل ملفات + ملف جديد | `agent-budget.*` · `run-tools-messaging.ts` · `run-tools-hire.ts` | مُختبَر | 2026-11-28 |
| 0014 | إجازة الصلاحية تنتهي تلقائيًا | ٣ — تعديل ملفات + migration | `role-lease.*` · `run-tool-gate.ts` · `run-tools-hire.ts` · `schema.prisma` | مُختبَر | 2026-11-28 |
| 0015 | تنبيه التشغيلات العالقة | ٣ — تعديل ملفين | `heartbeat.ts` · `heartbeat.test.ts` · `watch-heartbeat.mjs` | مُختبَر | 2026-11-28 |
| 0016 | توسيع المهام الذهبية إلى ٢٥ | ٣ — تعديل ملفين | `fixtures/golden-tasks.ts` · `golden-tasks.test.ts` | مُختبَر | 2026-11-28 |
| 0017 | ذاكرة تُبطل ولا تمحو | ٣ — تعديل ملفين | `builtin-conversation.tool-definition.ts` · `memory-tools.ts` | مُختبَر | 2026-11-28 |
| 0018 | سجل بسلسلة تجزئة ومرساة | ٣ — تعديل ملفين + migration | `schema.prisma` · `audit-events.ts` | مُختبَر | 2026-11-28 |
| 0019 | دفتر الدروس بلا ذاكرة ثانية | ٣ — تعديل ملفين + ملف جديد | `lesson-journal.*` · `skill-tools.ts` · `builtin-fleet.tool-definition.ts` | مُختبَر | 2026-11-28 |
| 0020 | توافق اختبار أعمدة التدقيق | ٣ — تعديل ملفين | `audit-events.ts` · `run-tools-page-browser.test.ts` | مُختبَر | 2026-11-28 |
| 0021 | ربط بوتات حقيقية بالأدوار | ٢ — إعداد | `config/roles.yaml` | مُطبَّق | 2026-11-28 |
| 0022 | إصلاح سياق قاعدة بيانات النبضة | ٣ — تعديل ملف | `heartbeat.ts` | مُختبَر | 2026-11-28 |
| 0023 | سجل التسليم في الفورك | ١ — ملفات توثيق جديدة | `docs/our-changes/0023-fork-handover.md` · `session/**` | مُطبَّق | 2026-11-28 |
| 0024 | الرئيس مالك النظام: حالة الشركة، الدستور، مدقق مستقل، صلاحية، قناة رؤساء الفرق | ٣ — تعديل ملفات + migration + إعداد + تعليمات بوت | `company-state.prompt.*` · `ticket-tools.*` · `run-tools-hire.ts` · `role-policy.ts` · `config/roles.yaml` · `config/chief-constitution.md` · `migrations/20270101000400_*` | مُطبَّق ومُختبَر حيًا | 2026-11-29 |
| 0025 | الرئيس وحده يمنح الكمبيوترات والمعلومات والقدرات | ٣ — ملفات جديدة + تعديل ملفات + تعليمات بوت | `run-tools-computers.*` · `builtin-fleet.tool-definition.ts` · `company-state.prompt.*` · `config/chief-constitution.md` · `docs/our-changes/0025-*` | مُطبَّق ومُختبَر حيًا | 2026-11-29 |
| 0026 | نماذج مجانية إضافية من أوب كود (Google) | ٢ — إعداد في قاعدة النظام + توثيق | `docs/our-changes/0026-free-models.md` | مُطبَّق ومُختبَر حيًا | 2026-11-29 |
| 0027 | نبضة الرئيس: استيقاظ على الأحداث كل ١٥ دقيقة بلا نداء نموذج | ٣ — تعديل ملفات + إعداد | `chief-pulse.*` · `apps/worker/src/index.ts` · `docs/our-changes/0027-chief-pulse.md` | مُطبَّق ومُختبَر حيًا | 2026-12-01 |
| 0028 | أجندة الرئيس: جدول بنود بسبب استيقاظ رابع | ٣ — تعديل ملفات + migration | `chief_agenda_items` · `agenda-tools.ts` · `company-state.prompt.ts` · `docs/our-changes/0028-chief-agenda.md` | مُطبَّق ومُختبَر حيًا | 2026-12-01 |
| 0029 | سقف الفرق والعمال (span of control) | ٣ — كود + إعداد | `span-limits.ts` · `run-tools-hire.ts` · `docker-compose.local.yml` · `docs/our-changes/0029-span-of-control.md` | مُطبَّق ومُختبَر حيًا | 2026-12-02 |

| 0030 | تحقق حيّ من بطاقة القرار الستة + ربط مزوّد TokenRouter | ٢ — إعداد | `bots/update` · `docker-compose.local.yml` · `.env` · `docs/our-changes/0030-decision-card-live.md` | مُطبَّق ومُختبَر حيًا | 2026-12-02 |
| 0031 | الفريق كملف واحد: `export_team` + `import_team` | ٣ — أداتان جديدتان | `packages/adapters/src/tools/team-blueprint.*` · `run-tools-fleet.ts` · `run-tools-hire.*` · `builtin-fleet.tool-definition.ts` · `builtin-tools.ts` · `action-approval.ts` · `run-tool-selection.ts` | مُختبَر | 2026-12-03 |
| 0032 | دمج تحديثات المطوّرين (٧١٣ commit) مع تعديلاتنا | ٤ — دمج | ملفات `origin/main` + إصلاحات حل التعارض | مُطبَّق ومُختبَر حيًا | 2026-12-05 |
| 0033 | سلسلة الكلام المرفوضة تقنيًا + المختبر المقفل في حزمة الفريق + قرار الرئيس بالبصمة | ٣ — تعديل ملفات + ملفات جديدة + هجرتان | `messaging/message-hierarchy.*` · `lab/lab-section.*` · `lab/lab-decision.*` · `run-tools-messaging.ts` · `team-blueprint.ts` · `run-tools-fleet.ts` · `run-tools-hire.ts` · `builtin-fleet.tool-definition.ts` · `builtin-tools.ts` · `schema.prisma` | مُطبَّق ومُختبَر حيًا | 2026-12-06 |
| 0034 | وعي الرئيس بنظامه لحظة بلحظة: نموذج حيّ، توقّع، محاكاة، ومعايرة للنموذج نفسه | ٣ — تعديل ملفات + ملفات جديدة | `awareness/runtime-model.ts` · `awareness/runtime-awareness.ts` · `company-state.prompt.ts` · `run-assembly-context.ts` · `run-instructions.prompt.ts` · `run-tools-fleet.ts` · `builtin-fleet.tool-definition.ts` · `builtin-tools.ts` | مُطبَّق ومُختبَر (بلا تشغيل حيّ) | 2026-12-06 |
| 0035 | وصول لك بدليل، «مستحيل» بدليل، طلب صلاحية الفريق بقرار الرئيس، ونبضة على الحدث | ٤ — جداول جديدة + أدوات | `authority/*` · `run-tools-authority.ts` · `chief-wake.ts` · `run-tools-hire.ts` · `builtin-authority.tool-definition.ts` · هجرة 20270201090200 | مُطبَّق ومُختبَر (بلا قناة حقيقية) | 2026-12-06 |

**الحالات المستخدمة:** مُطبَّق · مُختبَر · مرفوض · متروك.

## مستويات التدخّل

| المستوى | ما معناه | أثر الدمج لاحقًا |
|---|---|---|
| ١ | ملفات جديدة لا يقرأها كودهم | صفر — لا تعارض |
| ٢ | إعداد أو متغيّر بيئة | صغير |
| ٣ | تعديل ملف من ملفاتهم | متوسط — تعارض محتمل |
| ٤ | تعديل منطق أساسي | كبير — يُفضَّل طلبه منهم (upstream) |

القاعدة: اختر **أقل مستوى** يجيب الحاجة.

## إضافة تعديل جديد

1. `git checkout custom/main`
2. عدّل الملفات، ثم `git add` لها فقط.
3. أنشئ `docs/our-changes/NNNN-<name>.md` بالقالب أدناه، واملأه.
4. أضف سطرًا في الجدول أعلاه.
5. `git add docs/our-changes/NNNN-<name>.md`
6. صدّر الـpatch من المرحّل:
   `git diff --cached > docs/our-changes/patches/NNNN-<name>.patch`
7. `git add docs/our-changes/patches/`
8. `git commit -m "<type>: <what>"`
9. تحقّق: `git log --oneline -1` و `git status` نظيف.

## عند وصول تحديث من المطوّرين

```
git fetch origin
git log --oneline HEAD..origin/main
git rebase origin/main
```

إن تعارض ملف: نفتح التعديل المسؤول من الجدول، ونعيد تطبيق أثره على النسخة الجديدة، ثم نُحدّث الوصف.

## القالب

```markdown
# NNNN — الاسم

- **التاريخ:**
- **مستوى التدخّل:**
- **الحالة:**

## ماذا يتغيّر
## لماذا
## الملفات
## كيف اختبرناه
## كيف نتراجع
## أثر الدمج مع تحديثات المطوّرين
```
| 0036 | كل مستخدم جديد يبدأ برئيسه وفريق التنظيم تلقائيًا | ٣ — كود جديد + سطر في مسار إنشاء المساحة | `packages/db/src/bots/chief-office.*` · `chief-constitution.ts` · `account/bootstrap-user.ts` | مُطبَّق ومُختبَر حيًا | 2026-12-06 |
| 0037 | خانة Protocol ومدخل Anthropic-compatible في شاشة ربط النموذج | ٣ — تعديل ملفَّي واجهة | `apps/web/src/pages/onboarding/use-onboarding-model.ts` · `model-step.tsx` | مُطبَّق ومُختبَر حيًّا | 2026-12-06 |
| 0044 | فتح كل خصائص الحوكمة مع إبقائها متوافقة (توظيف، أدوار، دليل، مخبران) | ٢ — إعدادات بلا كود | `config/roles.yaml` · `docker-compose.local.yml` | مُطبَّق ومُختبَر حيًّا | 2026-12-10 |
| 0045 | منع بوت ميت عند التعيين: فحص اسم الدور، ونقل الـ18 جدولًا، ومرافئ النشر، واشتقاق الدور من التعيين | ٣ — كود + اختبارات | `run-tools-hire.ts` · `transfer-tables.ts` · `infra/compose/docker-compose*.yml` | مُطبَّق ومُختبَر (الاختبارات وحدها) | 2026-12-10 |
| 0046 | إصلاحات تجربة جاك: سلسلة العمل، الدليل من التعليق، ومنع الرئيس من تذكرة نفسه | ٣ — كود + اختبارات | `ticket-tools.ts` · `run-tools-hire.ts` · `docs/our-changes/0046-jack-trial-fixes.md` | مُطبَّق ومُختبَر حيًّا | 2026-12-10 |
| 0047 | التنظيم يُدير نفسه: أدوات التعيين، منح الرئيس، قراءة المواقع، أقسام الفرق، والتذاكر | ٣ — كود + اختبارات | `docs/our-changes/0047-org-runs-itself.md` · `run-tools-hire.ts` · `ticket-tools.ts` · `team-section.ts` · الدستور | مُطبَّق ومُختبَر حيًّا | 2026-12-11 |
| 0048 | الدليل صار حقيقيًا: إغلاق ثغرات تدقيق 0047 + فرض الدليل وإظهار البورد في ستوك | ٣ — كود + إعداد | `docs/our-changes/0048-evidence-and-audit-fixes.md` · `run-tool-gate.ts` · `run-tools-hire.ts` · `ticket-tools.ts` · `infra/compose/docker-compose*.yml` | مُطبَّق ومُختبَر حيًّا على ستوك | 2026-12-11 |
