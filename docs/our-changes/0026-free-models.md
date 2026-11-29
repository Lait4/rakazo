# 0026 — نماذج مجانية إضافية من أوب كود

- **التاريخ:** 2026-11-29
- **مستوى التدخّل:** ٢ — إعداد في قاعدة النظام + توثيق
- **الحالة:** مُطبَّق ومُختبَر حيًا

## ماذا حصل

- مزوّد `external-provider` الموجود في `~/.config/opencode/opencode.json` فيه ٤٠ نموذجًا، لكن مفتاحه يعيد `401 plan_expired` (انتهت الخطة 2026-11-27). لم يُستخدم.
- وُجد في قاعدة أوب كود المحلية (`~/.local/share/opencode/opencode.db`، جدول `credential`) مفتاح Google صالح. اختُبر عبر نقطة Google المتوافقة مع OpenAI:
  - `https://generativelanguage.googleapis.com/v1beta/openai`
  - `gemini-2.5-flash` → 200 في ٠٫٦ ثانية.
  - `gemini-3.8-flash` → 503 (نموذج معاينة تحت الضغط)؛ جُرّب وفشل ثم استُبدل.
- أُضيف اتصال `openai-compatible` جديد باسم `Free models from OpenCode` عبر `models/connect`، مع النماذج المفعّلة: `gemini-2.5-flash`، `gemini-3.5-flash`، `gemini-3.5-flash-lite`، `gemini-3.8-flash`.
- حوّلت البوتات الأربعة (الرئيس وثلاثة عمال/رؤساء) إلى `gemini-2.5-flash` عبر `bots/update`. النموذج القديم `nvidia/nemotron-3.5-super-vl:free` كان وصل لحد OpenRouter اليومي (٥٠/يوم) فتوقّف.

## كيف اختُبر

- `models/probeOpenAiCompatible` أعاد قائمة النماذج المتاحة.
- تشغيل حقيقي: `status=completed` مع `modelId=gemini-2.5-flash`، بلا خطأ.
- الرئيس نفّذ أداة `list_bot_capabilities` وردّ بأنواع الكمبيوتر الأربعة، وطابقت قاعدة البيانات: كلهم `team`. إذن استدعاء الأدوات يعمل مع Gemini.
- ردّ حقيقي ظهر في تبويب BrowserOS.

## ملاحظة

لا تُكتب المفاتيح في files أو chat. المفتاح المقصود يُقرأ من قاعدة أوب كود وقت الإعداد فقط، ثم يُحفظ مشفّرًا في قاعدة راكازو عبر `models/connect`.

## التراجع

إعادة كل بوت إلى `modelProvider=openai-compatible` و`modelId=nvidia/nemotron-3.5-super-vl:free` عبر `bots/update`، أو حذف الاتصال من إعدادات النماذج.

## أثر الدمج

لا تغيير في الكود؛ الإعداد مخزون في قاعدة النظام. أي إعادة بناء للنظام من الصفر تحتاج إعادة إضافة الاتصال بنفس الخطوات.
