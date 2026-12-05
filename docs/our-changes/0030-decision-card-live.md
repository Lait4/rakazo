# 0030 — بطاقة القرار الستة: تحقق حيّ بعد إصلاح مزوّد النموذج

- **التاريخ:** 2026-12-02
- **مستوى التدخّل:** ٢ — إعداد (مفتاح + ربط مزوّد)
- **الحالة:** مُطبَّق ومُختبَر حيًا

## ماذا حصل

- تشغيلات الرئيس والقائد عند 16:10 فشلت بـ 429 `cache_only_cold` من deepseek-v4.1-flash-1017-free،
  والنسخ الاحتياطية فشلت (503/timeout).
- تبيّن أن `OPENROUTER_API_KEY` داخل api/worker فارغ، وأن مزوّد TokenRouter موجود أصلاً
  في قاعدة النظام باسم `OpenAI-compatible 2` (`https://api.tokenrouter.com/v1`) بمفتاح صالح.
- رُبط الرئيس والقائد بهذا المزوّد عبر `bots/update` (نفس النموذج، credential صالح).
- أُضيف `TOKENROUTER_API_KEY` من خزنة OpenBot إلى `.env` و`docker-compose.local.yml`
  وأُعيد تشغيل api/worker، دون كشف المفتاح في chat أو ملفات المستودع.

## الدليل الحيّ

- رسالة للرئيس: «قائد يطلب عاملين (بحث + كتابة) بصلاحية shell، طبّق البطاقة».
- التشغيل `cmx6ce2sh000007p4h1ghebj7` → `completed` (بعد أن كان `failed`).
- الرئيس نفّذ فعليًا: `list_chief_requests`، `list_fleet`، `message_user`، `shell`.
- الرد نصّيًا: **رفض الطلب كما هو** — عامل بحث واحد عند الحاجة، بلا shell، ولا بوت كتابة،
  مع البطاقة الستة كاملة وأفضل سبب للرفض، وفرّق بين «اختبار نصّي» وطلب `request_hire` حقيقي
  (`requests: []`)، وسجّل الحجّة في `log.md` (5807 بايت، md5 98864be8…).
- `/health` = 200، api/worker healthy.

## ما لم يتحقق

- لم يصل طلب `request_hire` حقيقي من قائد فريق، فالحكم كان على نصّ فقط.
- لم تُقَس تكلفة/زمن النموذج الجديد؛ أول رد استغرق ~85 ثانية.

## التراجع

إعادة `bots/update` بـ credential السابق `c7186d…` (OpenRouter free)، وإزالة سطر
`TOKENROUTER_API_KEY` من compose؛ النسخة قبل التعديل: `/tmp/opencode/rakazo-env-pretoken.bak`.
