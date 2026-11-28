# 0022 — إصلاح سياق قاعدة بيانات النبضة

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملف من ملفاتنا
- **الحالة:** مُختبَر على النشر الحيّ

## المشكلة

بعد نشر 0003/0015 ظهر في سجل API: `Run.findFirst ran outside runAsTenant/runAsSystem` و`UsageRecord.groupBy ran outside...` عند كل نداء `/heartbeat`. المسار عام بلا مستأجر، وامتداد أمان الصفوف في Prisma يرفض أي استعلام بلا سياق. النبضة كانت تُجيب ٢٠٠ ببيانات ناقصة وتكتب أخطاء.

## الإصلاح

كل قراءات النبضة (`lastCompletedRun`, `lastModelUses`, `runningRuns`) صارت داخل `runAsSystem` — نفس الآلية التي تستخدمها بقية الأكواد لقراءات النظام.

## الملفات

- `apps/api/src/http/heartbeat.ts`
- `docs/our-changes/0022-heartbeat-tenant-fix.md` (هذا الملف)

## كيف اختبرناه

- `pnpm --filter @rakazo/api check` — ناجح
- `heartbeat.test.ts` — **٢/٢**
- بعد إعادة البناء: `/heartbeat` يعيد `db:true`, `roleMode:"audit"`, `roleBots:2`, وسجل API بلا أخطاء سياق.

## كيف نتراجع

`git revert <commit>`.
