# 0048 — الدليل صار حقيقيًا: إغلاق ثغرات تدقيق 0047

- **التاريخ:** 2026-12-11
- **مستوى التدخّل:** ٣ — تعديل ملفاتنا (قاعدة، أدوات، دستور) + سطران في إعداد النشر
- **الحالة:** مُطبَّق ومُختبَر حيًّا على تركيب ستوك

## ماذا يتغيّر

1. **المال لا يُكتب بمنحة الرئيس.** `grant_action` كان يفحص `bypassApproval` وحده، وهو المسار الآمن أصلًا؛ المسار المباشر كان يكتب منحة `source: "owner"` بلا بطاقة. الفحص صار على موافقة المالك التي جاءت مع النداء (`nextApprovedTool`).
2. **قاعدة المالك «اسأل دائمًا» لا تُلغى** باستثناء الرئيس/القائد: القرار لا يُحوَّل إلى «اسمح» إذا كان مصدره `require_approval`.
3. **الكود يجتاز فحص الأنواع:** استعلام `set_bot_tools` صار يجلب `isTeamLead`، فإصلاح «القائد يحتفظ بأدوات دورته» لم يبقَ كودًا ميتًا (كان TS2339).
4. **قائد سابق يُنزع:** `assign_bot_to_team` يضيف أدوات الدور إلى `disabledBuiltinTools` في نفس كتابة التنزيل، فلا يحتفظ رئيس سابق بالجدولة.
5. **عامل لا يأخذ تذكرة غيره:** `chainRefusal` يقرأ المالك الحالي قبل السماح بالتعيين إلى النفس؛ النقل بين البوتات يمرّ بالقائد.
6. **نسخة احتياطية ليست مراجعًا:** `checkerConfigured` لا يصير صحيحًا بالنسخ الاحتياطية وحدها بلا نموذج أساسي؛ كانت تعني «لا بطاقة ولا مراجعة».
7. **`ticket_update` يحمل الدليل:** الحقل أُضيف إلى مخطط الأداة وإلى المعالج، فلم يعد يُسقط بصمت.
8. **الدليل مفروض في ستوك:** `RAKAZO_EVIDENCE_MODE` صار `enforce` افتراضيًا في ملفات compose الثلاثة؛ لا تذكرة تُغلق بلا مراجعة ناجحة على دليلها.
9. **البورد ظاهر في ستوك:** `TICKET_BOARD_ENABLED` صار `true` افتراضيًا؛ الرئيس والفرق يعملون على تذاكر يراها المالك.
10. **الدستور يطابق الكود:** منح الأدوات بـ`set_bot_tools` لا `update_bot`، وخطوة التصعيد تنشئ فريق-التنظيم أولًا إن غاب.

## لماذا

جاءت من تدقيق مستقل لسلسلة 0047 (`Shared/stock-audit.md`) ومن اختبار السلسلة الحي (`Shared/chain-live.md`): ثغرة منحة مالية بلا بطاقة، وكود لا يفحص، وتذكرة تُغلق بلا مراجعة، وحقل دليل يُسقطه المخطط.

## الملفات

- `packages/adapters/src/runs/tools/run-tool-gate.ts` — استثناء «اسأل دائمًا»، و`checkerConfigured`.
- `packages/adapters/src/runs/tools/run-tools-hire.ts` — المال، وأدوات القائد بعد التنزيل.
- `packages/adapters/src/tasks/ticket-tools.ts` — أخذ تذكرة الغير.
- `packages/adapters/src/tools/builtin-work.tool-definition.ts` و`run-tools-tasks.ts` — حقل `evidence`.
- `config/chief-constitution.md` و`packages/db/src/bots/chief-constitution.ts` — Drift.
- `infra/compose/docker-compose{,.prod,.images}.yml` — `RAKAZO_EVIDENCE_MODE=enforce` و`TICKET_BOARD_ENABLED=true`.

## كيف اختبرناه

- `ticket-tools.test.ts` + `run-tools-hire.test.ts` + `pi-runtime-tool-schema.test.ts` = **166 ناجح، 0 فاشل**.
- `chief-office.test.ts` = 4 ناجح (تطابق الدستور).
- `tsc --noEmit -p packages/adapters` بلا أخطاء جديدة (بقي خطآن قديمان في `stripe-invoice-refund.ts`).
- حيًّا على `/home/ubuntu/stock` بصورتنا `0047n`: فتحنا RAK-1 على قائد-التنظيم؛ حاول الإغلاق قبل الدليل فرُفض بـ«A ticket cannot be done without evidence»، ثم كتب الدليل في حقل `evidence` (ملف + sha256)، ثم راجعها الرئيس بـ`review_work` فأعطى `pass / has_artifact` وأغلقت `done` في 14:03:26Z.
- الحيوية أثبتت أيضًا أن حقل `evidence` يصل من الأداة إلى القاعدة، وأن الإغلاق يحتاج مراجعًا آخر لا صاحب التذكرة.

## كيف نتراجع

`git revert` لكوميتَي `b12d46b` و`833aceb` (أو للأخير وحده إذا أردت إخفاء البورد فقط)، وإعادة بناء الصورة. لا هجرة ولا تغيير مخطط.

## أثر الدمج مع تحديثات المطوّرين

تعديلات في ملفات مشتركة (`run-tool-gate.ts`، `run-tools-hire.ts`، `ticket-tools.ts`، compose). عند الدمج: أعد تطبيق نفس الفحوص الخمسة، وتأكد أن `RAKAZO_EVIDENCE_MODE` و`TICKET_BOARD_ENABLED` بقيا في compose.
