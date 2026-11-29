# 0008 — هيكل الفريق في قاعدة البيانات

- **التاريخ:** 2026-11-28
- **مستوى التدخّل:** ٣ — تعديل ملف من ملفاتهم + migration جديد
- **الحالة:** مُختبَر

## ماذا يتغيّر

يُضاف جدول `teams` وثلاثة حقول على `bots`:

- `teams`: `id`, `spaceId`, `userId`, `name`, `leadBotId`, `createdByBotId`, `createdAt`, `archivedAt`
- `bots.teamId`: الفريق الذي ينتمي إليه البوت
- `bots.isTeamLead`: هل هو رئيس هذا الفريق
- `bots.appointedByBotId`: من عيّنه — الرئيس أو رئيس الفريق

لا يُغيَّر أي سلوك بعد. لا توجد أدوات جديدة، ولا بوابة جديدة، ولا تفعيل لأي وضع. هذه الخطوة تهيّئ المكان فقط حتى نكتب عليه قواعد التعيين في الخطوة ٢.

## لماذا

الطلب: رئيس واحد يعيّن رؤساء الفرق، ورؤساء الفرق يطلبون الموظفين، والرئيس وحده يعيّنهم. راكازو يملك أصلاً `parentBotId` وعلاقة الأبناء، لكنه لا يملك مفهوم «الفريق» ولا «رئيس الفريق» ولا «من عيّن مَن». نضيفها كبيانات قبل منطق، لأن المنطق يحتاج مكانًا يُكتب فيه ويُفحص.

## الملفات

- `packages/db/prisma/schema.prisma` — نماذج `Team` وعلاقاتها من `User` و`Space` و`Bot`
- `packages/db/prisma/migrations/20261128000000_team_structure/migration.sql` — جدول وفهارس ومفاتيح خارجية
- `docs/our-changes/0008-team-structure.md` (هذا الملف)

## كيف اختبرناه

- `pnpm --filter @rakazo/db exec prisma validate` — **المخطط صالح**
- `pnpm db:generate` — عميل Prisma وُلّد بنجاح
- `pnpm --filter @rakazo/db check` — ناجح
- `pnpm --filter @rakazo/api check` — ناجح
- `pnpm --filter @rakazo/adapters check` — ناجح
- `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script` — تطابق مخرجات Prisma مع الـmigration المكتوب يدويًا: اسم الجدول، الأعمدة، الفهارس، والمفاتيح الخارجية (`teams_spaceId_fkey`, `teams_userId_fkey`, `bots_teamId_fkey`)
- `pnpm checks` — **فشل ٩ من ٩٧** بسبب `SyntaxError: Invalid group` في `scripts/checks/ratchets/no-hedge-comments.mjs` تحت Node 22.23.5 بينما المشروع يطلب Node ^24.15. الملف فاشل قبل قراءة أي ملف من ملفاتنا، ولم نلمسه. أُبلِّغ عنه كفشل بيئي سابق لا كنجاح.

**ما لم يُختبر:** لم تُطبَّق الـmigration على قاعدة بيانات حية، ولم يُشغَّل راكازو بالهيكل الجديد، لأن هذا تغيير على نظام شغّال يحتاج قرار المالك.

## كيف نتراجع

`git revert <commit>` يحذف الحقول والجدول من المخطط ويحذف ملف الـmigration. لا توجد بيانات مستخدم هنا بعد، فلا فقدان.

## أثر الدمج مع تحديثات المطوّرين

متوسط: تعديل على `schema.prisma` قد يتعارض إن غيّروا نموذج `Bot` أو `User` أو `Space`. عند التعارض نعيد إضافة الحقول الثلاثة والعلاقات إلى نسختهم، ونُبقي الـmigration باسم جديد إذا لزم.
