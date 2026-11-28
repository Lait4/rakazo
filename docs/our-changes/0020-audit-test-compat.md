# 0020 — توافق اختبار أعمدة التدقيق

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملفاتنا + ملف اختبار
- **الحالة:** مُختبَر

## ماذا يتغيّر

اختبار `run-tools-page-browser` يقارن الحقول الأصلية لصفوف `credential.used` عبر `expect.objectContaining`، فيتحمّل عمودَي السلسلة المضافين في 0018 دون أن يفقد أي تحقّق. كما أصبح `findFirst` اختياريًا في كاتب التدقيق حتى لا ينكسر أي متجر اختبار أقدم.

## لماذا

إضافة حقلين إلى السجل لا يجب أن تُفشل اختبارات تتحقق من القيم القديمة، ولا أن تمنع متجرًا لا يعرض `findFirst` من كتابة حدث.

## الملفات

- `packages/db/src/account/audit-events.ts`
- `packages/adapters/src/runs/tools/run-tools-page-browser.test.ts`
- `docs/our-changes/0020-audit-test-compat.md` (هذا الملف)

## كيف اختبرناه

- `adapters check` ناجح
- `run-tools-page-browser.test.ts` — **٥٥/٥٥**
- adapters كاملة — **١٣٠٧٨ ناجحًا، فشلان بيئيان معروفان**: proxy وtimeout تحت الحمل (كلاهما ينجح منفردًا)

## كيف نتراجع

`git revert <commit>`.

## أثر الدمج مع تحديثات المطوّرين

منخفض.
