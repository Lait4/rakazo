# 0019 — دفتر الدروس بلا ذاكرة ثانية

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملفين + ملف جديد
- **الحالة:** مُختبَر

## ماذا يتغيّر

`skill_update` يقبل `lesson` و`evidence`. الدرس لا يُكتب إلا مع دليل، ويُضاف كسطر قصير مؤرخ داخل الـSkill نفسه — لا ذاكرة ثانية ولا مسار موازٍ.

## لماذا

الدرس يجب أن يعيش حيث يُقرأ العمل. إلزام الدليل يمنع تحويل الدفتر إلى كلام غير متحقق.

## الملفات

- `packages/adapters/src/tools/lesson-journal.ts` (جديد)
- `packages/adapters/src/tools/lesson-journal.test.ts` (جديد) — ٣ اختبارات
- `packages/adapters/src/tools/skill-tools.ts` — بوابة الدليل والإضافة
- `packages/adapters/src/tools/skill-tools.test.ts` — اختبار تكامل
- `packages/adapters/src/tools/builtin-fleet.tool-definition.ts` — حقلان جديدان
- `docs/our-changes/0019-lesson-journal.md` (هذا الملف)

## كيف اختبرناه

- `pnpm --filter @rakazo/adapters check` — ناجح
- `lesson-journal` + `skill-tools` — **٢١/٢١**
- `builtin-tool-bridge.test.ts` — **٩/٩**

**ما لم يُختبر:** لم يُربط الدرس تلقائيًا بنهاية مهمة متحقق منها؛ البوت يختار وقت كتابته.

## كيف نتراجع

`git revert <commit>`.

## أثر الدمج مع تحديثات المطوّرين

متوسط: `skill-tools.ts` و`builtin-fleet.tool-definition.ts`.
