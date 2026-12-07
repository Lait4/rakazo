# 0037 — خانتا Anthropic-compatible وProtocol في شاشة ربط النموذج

## ما تغيّر
1. صار في قائمة المزوّدين مدخل صريح اسمه **Anthropic-compatible**، بجانب **OpenAI-compatible**.
2. صار تحت خانة Server URL اختيار **Protocol** بثلاث قيم: Chat Completions، Responses، Anthropic Messages.
3. عنوان الخانة نفسها صار «Compatible server URL»، ومثال العنوان يتغيّر مع البروتوكول (`/v1` لـOpenAI، بلا `/v1` لـAnthropic).

## لماذا
المزوّد `openai-compatible` كان يدعم `anthropic-messages` في الكود، لكن الشاشة ما كانت تُظهر البروتوكول ولا تسمّي المسار الأنثروبي، فيظن المستخدم أنه غير مدعوم.

## الملفات
- `apps/web/src/pages/onboarding/use-onboarding-model.ts` — مدخل `Anthropic-compatible` يفتح النموذج المتوافق ويضبط `anthropic-messages`، وقيمة القائمة تعكس البروتوكول الحالي.
- `apps/web/src/pages/onboarding/model-step.tsx` — منتقي **Protocol** ومثال العنوان حسب البروتوكول.

## كيف اختبرناه
- `tsc` نظيف لـ`apps/web`.
- بعد البناء والنشر: القائمة تعرض `Anthropic-compatible` و`OpenAI-compatible`، واختيار الأول يفتح:
  `Compatible server URL` + `Protocol: Anthropic Messages` + `Model id` + زر Continue.
- حزمة الواجهة المنشورة تحتوي نص `Anthropic-compatible`.
- اختبارات `Onboarding.test.tsx` (٩) تفشل قبل هذا التعديل وبعده بنفس الخطأ (`useLingui hook was used without I18nProvider`) — بيئة، ليست من التعديل.

## كيف نتراجع
`git revert` للـcommit، أو `rakazo/app:local-pre-model-ui` (الصورة السابقة).
