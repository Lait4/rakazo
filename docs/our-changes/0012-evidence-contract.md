# 0012 — عقد الدليل

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملفاتهم + migration
- **الحالة:** مُختبَر

## ماذا يتغيّر

- حقل `evidence` على التذكرة.
- مع `RAKAZO_EVIDENCE_MODE=enforce` لا يمكن نقل تذكرة إلى `done` بلا دليل — رابط، ملف، أو نتيجة اختبار. الافتراضي `off` يحفظ السلوك الأصلي.
- `updateTicket` يقبل `evidence` ويخزّنها، ويرفض الانتقال مع سبب مكتوب.

## لماذا

المبدأ: «لا تم بلا دليل، بل NOT OBSERVED». كلمة الموظف «خلصت» ليست حالة قابلة للفحص؛ الرابط أو نتيجة الاختبار هي الحالة. البحث المرجعي في `chief-strength-research.md` سجّل انخفاض الفشل الكاذب من ٢٢٫٨٪ إلى ٠٫٨٪ عند استخدام عقد دليل.

## الملفات

- `packages/db/prisma/schema.prisma` — حقل `evidence`
- `packages/db/prisma/migrations/20261128030000_ticket_evidence/migration.sql`
- `packages/contracts/src/artifacts/board.ts` — حقل `evidence` في `UpdateTicketInput`
- `packages/adapters/src/tasks/ticket-tools.ts` — الفحص قبل الانتقال إلى `done`
- `packages/adapters/src/tasks/ticket-tools.test.ts` — ٣ اختبارات جديدة
- `docs/our-changes/0012-evidence-contract.md` (هذا الملف)

## كيف اختبرناه

- `prisma validate` · `db:generate` · `check` لـcontracts وdb وadapters — ناجحة
- `ticket-tools.test.ts` — **٣٤/٣٤**، منها ٣ للدليل
- `packages/adapters/src/tasks` كاملة — **٧١/٧١**
- contracts كاملة — **١٢٣٤/١٢٣٤**

**ما لم يُختبر:** لم يُفعّل الوضع `enforce` على قاعدة حية، ولم يُربط الدليل بمحقّق مستقل بعد.

## كيف نتراجع

`RAKAZO_EVIDENCE_MODE=off` يعيد السلوك فورًا، أو `git revert <commit>`.

## أثر الدمج مع تحديثات المطوّرين

متوسط: تعديل على `ticket-tools.ts` و`board.ts` و`schema.prisma` — ثلاث نقاط تعارض محتملة مع تحديثهم.
