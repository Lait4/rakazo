import { describe, expect, it } from "vitest";
import {
  OWNER_ASK_TRIGGERS,
  blockedQuestionRefusal,
  checkOwnerAsk,
  readPreferenceTag,
  knownPreferenceRefusal,
  ownerAskMode,
  ownerAskRefusal,
  teamMemberAskRefusal,
} from "./owner-question.js";

const full = {
  question: "أي سعر أنشر في الصفحة الجديدة؟",
  options: ["السعر الحالي", "سعر تجريبي 30 يومًا", "تأجيل"],
  detail: [
    "ماذا حدث: الصفحة جاهزة ومختبرة، ولا أنشرها قبل قرارك.",
    "ما جرّبت: راجعت النص، واختبرت الروابط، وقارنت بالصفحة القديمة.",
    "لماذا أسألك: السعر تفضيل يملكه المالك وحده، وليس قرارًا تقنيًا.",
    "توصيتي: الخيار الثاني، لأنه قابل للرجوع ويعطي بيانات.",
    "المهلة: 24 ساعة. إن لم ترد فالافتراضي التأجيل.",
    "الرجوع: يمكن سحب الصفحة خلال دقائق؛ أسوأ حالة سعر معلن ليوم واحد.",
  ].join("\n"),
};

describe("the owner's question, decided in code", () => {
  it("accepts a complete decision package", () => {
    expect(checkOwnerAsk(full)).toEqual({ missing: [], trigger: "owner_fact" });
  });

  it("names every missing field, not just the first", () => {
    const verdict = checkOwnerAsk({
      question: "هل أكمل؟",
      options: ["نعم", "لا"],
      detail: "أكملت نصف العمل.",
    });
    expect(verdict.missing).toEqual([
      "happened",
      "tried",
      "whyOwner",
      "recommendation",
      "deadline",
      "reversibility",
    ]);
  });

  it("refuses a question with no options, even when the detail is complete", () => {
    expect(checkOwnerAsk({ ...full, options: [] }).missing).toEqual(["options"]);
    expect(checkOwnerAsk({ ...full, options: ["واحد"] }).missing).toEqual(["options"]);
  });

  it("refuses a plain yes/no question that carries no evidence", () => {
    const verdict = checkOwnerAsk({ question: "أكمل؟", options: ["نعم", "لا"], detail: "" });
    expect(verdict.missing).toContain("tried");
    expect(verdict.missing).toContain("whyOwner");
  });

  it("reads each of the six triggers", () => {
    const cases: Array<[string, string]> = [
      ["حذف", "irreversible"],
      ["budget", "owner_fact"],
      ["تعارض مصدران", "conflict"],
      ["الدستور", "owner_category"],
      ["طلب صريح", "explicit"],
      ["حلقة بلا تقدم", "stuck"],
    ];
    for (const [line, trigger] of cases) {
      const detail = full.detail.replace(
        "لماذا أسألك: السعر تفضيل يملكه المالك وحده، وليس قرارًا تقنيًا.",
        `لماذا أسألك: ${line}.`,
      );
      expect(checkOwnerAsk({ ...full, detail }).trigger).toBe(trigger);
    }
    expect(OWNER_ASK_TRIGGERS).toHaveLength(6);
  });

  it("reads the trigger ids the refusal itself lists", () => {
    // The refusal tells the model to name the gap "irreversible, owner_fact, …"; a card that
    // writes exactly that name must pass, or the gate rejects the instructions it printed.
    for (const trigger of OWNER_ASK_TRIGGERS) {
      const detail = full.detail.replace(
        "لماذا أسألك: السعر تفضيل يملكه المالك وحده، وليس قرارًا تقنيًا.",
        `لماذا أسألك (نوع الغموض): ${trigger.id}`,
      );
      expect(checkOwnerAsk({ ...full, detail })).toEqual({ missing: [], trigger: trigger.id });
    }
  });

  it("keeps reading the trigger when the model wraps the reason onto the next line", () => {
    const detail = full.detail.replace(
      "لماذا أسألك: السعر تفضيل يملكه المالك وحده، وليس قرارًا تقنيًا.",
      "لماذا أسألك (نوع الغموض): owner_fact\nالسعر اختيار يملكه المالك، ولا أعلنه بلا إذنه.",
    );
    expect(checkOwnerAsk({ ...full, detail })).toEqual({ missing: [], trigger: "owner_fact" });
  });

  it("reads a preference tag in either shape and refuses a broken one", () => {
    expect(readPreferenceTag(undefined)).toEqual({ kind: "absent" });
    expect(readPreferenceTag({ domain: "site", key: "tld" })).toEqual({
      kind: "ok",
      preference: { domain: "site", key: "tld" },
    });
    // A weaker model sends the tag as text instead of an object.
    expect(readPreferenceTag('{"domain":"site","key":"tld"}')).toEqual({
      kind: "ok",
      preference: { domain: "site", key: "tld" },
    });
    expect(readPreferenceTag({ domain: "site" })).toEqual({ kind: "invalid" });
    expect(readPreferenceTag("site/tld")).toEqual({ kind: "invalid" });
    expect(readPreferenceTag("")).toEqual({ kind: "absent" });
  });

  it("treats a why-owner line with no trigger as missing", () => {
    const detail = full.detail.replace(
      "السعر تفضيل يملكه المالك وحده، وليس قرارًا تقنيًا.",
      "لأنني أريد رأيك فقط.",
    );
    expect(checkOwnerAsk({ ...full, detail }).missing).toContain("whyOwner");
  });

  it("writes the refusal so the model can fix it in one pass", () => {
    const text = ownerAskRefusal(["recommendation", "deadline", "options"]);
    expect(text).toContain("- توصية الرئيس");
    expect(text).toContain("- المهلة والافتراضي عند الصمت");
    expect(text).toContain("- خياران إلى أربعة خيارات");
    expect(text).toContain("irreversible:");
    expect(text).toContain("Nothing was sent.");
  });

  it("sends a team member to its lead instead of the owner", () => {
    const text = teamMemberAskRefusal("باحث-التنظيم");
    expect(text).toContain("Only the chief asks the owner");
    expect(text).toContain("request_to_lead");
    expect(text).toContain("Nothing was sent.");
  });

  it("answers a tagged repeat from the record instead of asking the owner again", () => {
    const now = Date.parse("2026-12-09T00:00:00Z");
    const refusal = knownPreferenceRefusal(
      { preference: { domain: "brand", key: "domain" }, trigger: "owner_fact" },
      [
        {
          domain: "brand",
          key: "domain",
          value: "rakazo.sa",
          confidence: 4,
          evidenceCount: 3,
          lastEvidenceAt: new Date(now - 2 * 24 * 60 * 60 * 1000),
        },
      ],
      now,
    );
    expect(refusal).toContain('"rakazo.sa"');
    expect(refusal).toContain("confidence 4/5 from 3 answer(s)");
    expect(refusal).toContain("Use it as his answer");
    expect(refusal).toContain("Nothing was sent.");
  });

  it("answers an irreversible repeat once the owner has confirmed it four times", () => {
    // A chief that labels every preference question irreversible would ask forever; four
    // confirmations of the same value are the owner's standing choice and answer the repeat.
    const now = Date.parse("2026-12-09T00:00:00Z");
    const facts = [
      {
        domain: "brand",
        key: "domain",
        value: "rakazo.sa",
        confidence: 4,
        evidenceCount: 3,
        lastEvidenceAt: new Date(now),
      },
    ];
    expect(
      knownPreferenceRefusal(
        { preference: { domain: "brand", key: "domain" }, trigger: "irreversible" },
        facts,
        now,
      ),
    ).toContain('"rakazo.sa"');
  });

  it("still asks the owner what only he can decide", () => {
    const now = Date.parse("2026-12-09T00:00:00Z");
    const facts = [
      {
        domain: "brand",
        key: "domain",
        value: "rakazo.sa",
        confidence: 5,
        evidenceCount: 9,
        lastEvidenceAt: new Date(now),
      },
    ];
    expect(
      knownPreferenceRefusal(
        { preference: { domain: "brand", key: "domain" }, trigger: "owner_category" },
        facts,
        now,
      ),
    ).toBeUndefined();
    expect(
      knownPreferenceRefusal(
        { preference: { domain: "brand", key: "domain" }, trigger: "explicit" },
        facts,
        now,
      ),
    ).toBeUndefined();
  });

  it("keeps asking when the evidence is thin, old, or absent", () => {
    const now = Date.parse("2026-12-09T00:00:00Z");
    const row = {
      domain: "brand",
      key: "domain",
      value: "rakazo.sa",
      confidence: 2,
      evidenceCount: 1,
      lastEvidenceAt: new Date(now),
    };
    expect(
      knownPreferenceRefusal({ preference: { domain: "brand", key: "domain" } }, [row], now),
    ).toBeUndefined();
    expect(
      knownPreferenceRefusal({ preference: { domain: "brand", key: "domain" } }, [
        {
          ...row,
          confidence: 5,
          lastEvidenceAt: new Date(now - 181 * 24 * 60 * 60 * 1000),
        },
      ], now),
    ).toBeUndefined();
    expect(
      knownPreferenceRefusal({ preference: { domain: "brand", key: "logo" } }, [row], now),
    ).toBeUndefined();
    expect(knownPreferenceRefusal({ preference: { domain: "brand", key: "domain" } }, [], now)).toBeUndefined();
    expect(knownPreferenceRefusal({}, [row], now)).toBeUndefined();
  });

  it("defaults to enforce and can be turned off for a rollback", () => {
    const previous = process.env.RAKAZO_ASK_MODE;
    try {
      delete process.env.RAKAZO_ASK_MODE;
      expect(ownerAskMode()).toBe("enforce");
      process.env.RAKAZO_ASK_MODE = "audit";
      expect(ownerAskMode()).toBe("audit");
      process.env.RAKAZO_ASK_MODE = "off";
      expect(ownerAskMode()).toBe("off");
      process.env.RAKAZO_ASK_MODE = "nonsense";
      expect(ownerAskMode()).toBe("enforce");
    } finally {
      if (previous === undefined) delete process.env.RAKAZO_ASK_MODE;
      else process.env.RAKAZO_ASK_MODE = previous;
    }
  });
});

describe("blockedQuestionRefusal", () => {
  const now = Date.parse("2026-12-10T00:00:00Z");
  const ask = { preference: { domain: "site", key: "tld" }, trigger: "owner_fact" };

  it("refuses a question the owner said is not his", () => {
    const refusal = blockedQuestionRefusal(
      ask,
      [{ domain: "site", key: "tld", reason: "wrong", until: new Date(now + 30 * 86_400_000) }],
      now,
    );
    expect(refusal).toContain("not for him");
    expect(refusal).toContain("30 more day(s)");
    expect(refusal).toContain("Nothing was sent.");
  });

  it("refuses a question he only ignored, for the shorter window", () => {
    const refusal = blockedQuestionRefusal(
      ask,
      [{ domain: "site", key: "tld", reason: "ignored", until: new Date(now + 5 * 86_400_000) }],
      now,
    );
    expect(refusal).toContain("expired and he never answered");
  });

  it("lets a closed question pass once its window ends", () => {
    expect(
      blockedQuestionRefusal(
        ask,
        [{ domain: "site", key: "tld", reason: "wrong", until: new Date(now - 1) }],
        now,
      ),
    ).toBeUndefined();
  });

  it("leaves a different question in the same domain free", () => {
    expect(
      blockedQuestionRefusal(
        { preference: { domain: "site", key: "logo" } },
        [{ domain: "site", key: "tld", reason: "wrong", until: new Date(now + 86_400_000) }],
        now,
      ),
    ).toBeUndefined();
  });
});
