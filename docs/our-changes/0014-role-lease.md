# 0014 — إجازة الصلاحية تنتهي تلقائيًا

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملفاتهم + ملفات جديدة + migration
- **الحالة:** مُختبَر

## ماذا يتغيّر

- جدول `role_leases`: البوت، الدور، التذكرة، من منح الإجازة، وموعد الانتهاء.
- `approve_hire` يمنح العامل إجازة محدودة (`RAKAZO_LEASE_HOURS`، افتراضي ٢٤ ساعة) باسم الرئيس.
- بوابة الأدوات ترفض أي نداء بعد انتهاء الإجازة، مع `RAKAZO_LEASE_MODE=enforce`. الافتراضي `off`.
- لا يوجد تمديد ذاتي: العامل لا يقدر على إنشاء أو تحديث إجازته.

## لماذا

الصلاحية المفتوحة تصبح سلطة دائمة. الإجازة المرتبطة بالدور والوقت تُبطل تلقائيًا، وتجعل المنح نفسه حدثًا مكتوبًا باسم صاحبه.

## الملفات

- `packages/db/prisma/schema.prisma` — نموذج `RoleLease`
- `packages/db/prisma/migrations/20261128040000_role_leases/migration.sql`
- `packages/adapters/src/runs/role-lease.ts` (جديد)
- `packages/adapters/src/runs/role-lease.test.ts` (جديد) — ٣ اختبارات
- `packages/adapters/src/runs/tools/run-tool-gate.ts` — فحص الإجازة قبل الموافقة
- `packages/adapters/src/runs/tools/run-tools-hire.ts` — منح الإجازة عند التعيين
- `docs/our-changes/0014-role-lease.md` (هذا الملف)

## كيف اختبرناه

- `prisma validate` · `db:generate` · `check` لـdb وadapters — ناجحة
- `role-lease.test.ts` + `run-tools-hire.test.ts` + `run-tool-gate.test.ts` — **٢٢/٢٢**
- `index` + `selection` + `executor` + بوابة التوظيف — **٢٠٥/٢٠٥**

**ما لم يُختبر:** لم تُطبَّق الـmigration على قاعدة حية، ولم تُختبر إعادة منح إجازة بعد انتهائها بواجهة مستخدم.

## كيف نتراجع

`RAKAZO_LEASE_MODE=off` يعيد السلوك فورًا، أو `git revert <commit>`.

## أثر الدمج مع تحديثات المطوّرين

متوسط: `run-tool-gate.ts` نقطة التعارض الأهم، مع `schema.prisma`.
