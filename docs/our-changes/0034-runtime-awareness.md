# 0034 — وعي الرئيس بنظامه لحظة بلحظة

## المشكلة

`company_state` كان يعدّ الفرق والبوتات والتذاكر، لكنه لا يعرف: أي بوت يشتغل الآن، أيّها عالق،
أي أداة تفشل، أين يزدحم الطابور، ولا إلى أين تمشي الكلفة. ولا يعرف أن يتوقّع، ولا أن يجرّب
تغييرًا قبل أمره، ولا أن يحاسب نفسه إذا أخطأ توقّعه.

## ما صار (كلّه قراءة، لا كتابة)

### ١) النموذج الحيّ — `packages/adapters/src/awareness/runtime-model.ts`
`loadRuntimeModel` يقرأ في مرور واحد: البوتات، الفرق، التذاكر، التشغيلات (٧ أيام)، الطلبات
المعلّقة، الكلفة اليومية، أحداث الأدوات (٢٤ ساعة)، وسقف الصرف اليومي.
- لكل بوت: دور، فرقة، **حالته** (`running` / `stuck` بعد ٤٥ دقيقة / `ready` / `quiet` /
  `unobserved`)، آخر ظهور بالدقائق، مدة التشغيل، عدد التشغيلات، الفاشلة، نسبة النجاح.
- طوابير: عدد التذاكر وأقدم انتظار، تشغيلات جارية وأقدمها، طلبات معلّقة وأقدمها.
- كلفة: اليوم، السقف، عدد التشغيلات، **والانتهاء المتوقع لليوم** من الوتيرة المقاسة.
- أدوات: نداءات، فشل، نسبة نجاح، متوسط الزمن — من أحداث `agent.tool.completed` (مفكوكة
  التشفير عبر امتداد قاعدة البيانات نفسه).
- **`unobserved`**: كل ما لا يقيسه النظام مذكور باسمه، فلا يُقرأ الفراغ على أنه هدوء.

### ٢) التوقّع — `forecastRuntime`
خمس إشارات، كل واحدة بأرقامها: طابور لا يُصرَّف (أقدم انتظار ≥ ١٨٠ دقيقة)، كلفة ستتجاوز السقف
(مع مقدار التجاوز)، تشغيل عالق، بوت فشل نصف تشغيلاته أو أكثر، أداة تفشل ٤٠٪ أو أكثر.
بلا رقم لا تُخرج تحذيرًا.

### ٣) المحاكاة قبل الأمر — `simulateChange`
تغيير مقترح (`add_team` / `add_bot` / `share_tool`) يُحسب على الأرقام الحالية: أثر الكلفة،
ازدحام الأداة لكل بوت، وتحذيرات السقف وحدّ ٤ عمّال وحدّ ٢٠ فرقة. ما لا يمكن حسابه يُقال
عنه **unknown** ولا يُخمَّن.

### ٤) محاسبة النموذج — `calibrationOf`
يقارن ما توقّعه النموذج بما قيس فعلًا، ويعطي حكمًا: `trusted` / `loose` / `wrong`، ومعه
التصحيح: خطأ أكبر من ضعف التفاوت ⇒ **خفّض ثقة هذا النموذج وارجع لآخر لقطة طابقت الواقع**.

### ٥) الوصل بالرئيس والقادة
- `loadRuntimeBriefing` يُضاف إلى موجّه كل تشغيل للرئيس، ولقائد الفرقة بنسخة محصورة على فرقته.
- فشل القراءة لا يُسكت البلوك: يُكتب `Unobserved: … لا تعتبر النظام هادئًا`.
- أداة واحدة `system_state` (قراءة فقط) تُرجع اللقطة والتوقّع، ومع `simulate` تُرجع المحاكاة.

### ٦) سلوك الستوك
لا شيء يعتمد على هذه الأداة في العمل العادي؛ لا حظر، ولا تغيير قرار. الحالات الجديدة كلها
توصيف وقراءة.

## الاختبارات
`src/awareness/runtime-awareness.test.ts` — ١٤ اختبارًا: عتبات الحالة (٤٥ دقيقة عالق، ٢٤ ساعة
غير مُرصود)، ظهور `Unobserved`، طابور ٤٠٠ دقيقة، كلفة $1.5 تتوقع $3 مقابل سقف $2 (تجاوز
$1.0000)، بوت فشل ٤ من ٦، أثر إضافة فرقة، رفض التخمين بلا كلفة، ازدحام أداة ٤٠→١٦٠ نداء،
أداة غير مرصودة، وحُكم المعايرة في الحالات الثلاث.

## النشر
صورة `rakazo/app:local` = `7f05e25fba55`، والسابقة `rakazo/app:local-pre-awareness`.
`/health` = `{"ok":true}`، والحاويتان سليمتان، والوسمان `runtime_model` و`system_state` داخل
حزمة الـAPI (١٥ و٣ مرات).

## غير مُثبت
لم أُجرِ تشغيلًا حيًا للرئيس بعد النشر، فلم أرَ البلوك مطبوعًا في موجّه حقيقي. المُثبت:
الاختبارات، ووجود الشيفرة في الحزمة المنشورة. الناقص: لقطة من تشغيل فعلي.

## Follow-up: what the coherence audit changed (`e017aed11`, `93c9c` image)

- A lead's block matched bots by "has a team", so it listed every team. It now reads its own team's name and filters on that.
- The wiring had no test. `loadRuntimeBriefing` takes an injectable loader and forecast now, and three tests hold it: the chief sees every bot, a lead sees only its team, and a failed read still prints `Unobserved: … do not assume it is calm.`
- Live observation is still missing, and the reason is visible in the data: the chief's heartbeat is active and fires every 15 minutes, but `chiefPulse` only wakes the chief when there is new work, so no run was created since 3 December. A quiet tick spends nothing; that is by design, not a failure.
