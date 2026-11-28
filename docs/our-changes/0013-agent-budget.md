# 0013 — ميزانية الوكيل قبل التفويض

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملفاتنا + ملف جديد
- **الحالة:** مُختبَر

## ماذا يتغيّر

- وحدة `agent-budget.ts` تقرأ سقفًا يوميًا للتشغيل (`RAKAZO_AGENT_RUN_USD`) وللبوت (`RAKAZO_AGENT_BOT_USD`) من `UsageRecord`.
- الفحص يتم **قبل** `run_subagent` و`approve_hire`، لا بعد بدء التفويض.
- بلا سقف: صفر استعلامات وسلوك أصلي كما كان. عند تجاوز السقف: رفض برقم المصروف والسقف.

## لماذا

السقف الذي يُفحص بعد الإنفاق لا يمنع شيئًا. `UsageRecord` موجود أصلًا ويحمل `botId` و`runId` و`costUsd`؛ الناقص كان السقف ونقطة الفحص قبل التفويض.

## الملفات

- `packages/adapters/src/runs/agent-budget.ts` (جديد)
- `packages/adapters/src/runs/agent-budget.test.ts` (جديد) — ٤ اختبارات
- `packages/adapters/src/runs/tools/run-tools-messaging.ts` — فحص قبل `run_subagent`
- `packages/adapters/src/runs/tools/run-tools-hire.ts` — فحص قبل `approve_hire`
- `docs/our-changes/0013-agent-budget.md` (هذا الملف)

## كيف اختبرناه

- `pnpm --filter @rakazo/adapters check` — ناجح
- `agent-budget.test.ts` + `run-tools-hire.test.ts` + `run-tools-messaging.test.ts` — **٣٥/٣٥**
- `index` + `run-tool-selection` + `executor` — **٢٠٣/٢٠٣**

**ما لم يُختبر:** لم يُثبَّت السقف قبل **كل** نداء موديل داخل دورة النموذج نفسها — أُضيف عند نقطتي التفويض وإنشاء العامل فقط. ولم تُشغّل بسقف فعلي على نظام حيّ.

## كيف نتراجع

حذف المتغيرين يعيد السلوك فورًا، أو `git revert <commit>`.

## أثر الدمج مع تحديثات المطوّرين

منخفض: تعديل على ملفين من ملفات الأدوات + ملف جديد مستقل.
