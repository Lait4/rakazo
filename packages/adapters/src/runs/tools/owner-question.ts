/**
 * Our change (0041): the decision to ask the owner is made in code, not by the model.
 *
 * The research is blunt about why: knowing *when* to ask is a model shortcoming, not a task
 * detail, so a prompt cannot be trusted to enforce it (HiL-Bench, arXiv:2604.09408). This module
 * is the deterministic half — it says who may ask the owner, which question types belong to the
 * owner alone, and whether a question carries the seven fields that make it a decision the owner
 * can actually make. The gate calls it before a card can exist.
 *
 * Two limits, both learned from the same source:
 * - A worker in a team does not ask the owner. The chain is worker → lead → chief, so a worker's
 *   question is refused with the route to use instead (message-hierarchy's rule, applied to the
 *   owner's attention rather than to bot messages).
 * - A question without a recommendation, a deadline and a safe default is a question that
 *   consumes attention and returns none. It is refused with the list of what is missing.
 */

import {
  PREFERENCE_ACT_CONFIDENCE,
  PREFERENCE_FRESH_DAYS,
  PREFERENCE_KNOWN_CONFIDENCE,
} from "@rakazo/core";

/** Why this belongs to the owner: the six triggers, each answerable by the owner alone. */
export const OWNER_ASK_TRIGGERS = [
  {
    id: "irreversible",
    label: "فعل غير قابل للرجوع أو عالي القيمة (حذف، دفع، نشر، عقد، إعداد أمني)",
    test: /irreversible|غير قابل للرجوع|حذف|delete|دفع|pay|نشر|publish|عقد|contract|أمني|security/i,
  },
  {
    id: "owner_fact",
    label: "معلومة يملكها المالك وحده (تفضيل، شعار، عميل، سقف إنفاق، مكان مفتاح)",
    test: /owner_fact|تفضيل|prefer|شعار|logo|سقف|budget|حد الإنفاق|مفتاح|key|عميل|client|اسم|name/i,
  },
  {
    id: "conflict",
    label: "تعارض مصادر أو فشل تحقق (مصدران مختلفان، فشل مرتين، لا دليل كافٍ)",
    test: /conflict|تعارض|فشل|fail|لا دليل|no evidence|مصدران|two sources|متناقض|contradict/i,
  },
  {
    id: "owner_category",
    label: "فئة محفوظة للمالك بالدستور (تغيير الدستور، تعيين قائد، إنفاق كبير، علاقة خارجية، هوية العلامة)",
    test: /owner_category|الدستور|constitution|تعيين قائد|appoint.*chief|إنفاق كبير|large spend|هوية العلامة|brand|علاقة خارجية/i,
  },
  {
    id: "explicit",
    label: "طلب صريح من المالك أن لا يُقرَّر شيء بدونه",
    test: /explicit|طلب صريح|لا تقرر بدوني|اسألني|ask me before|بدوني/i,
  },
  {
    id: "stuck",
    label: "حلقة بلا تقدم (تجاوز حد المحاولات، تكرار الخطأ، وقت وتكلفة بلا نتيجة)",
    test: /stuck|حلقة|بلا تقدم|no progress|تجاوز|exceeded|تكرر|repeat|بلا نتيجة/i,
  },
] as const;

export type OwnerAskTrigger = (typeof OWNER_ASK_TRIGGERS)[number]["id"];

/** The seven fields of a decision package, with the labels a question may carry them under. */
export const OWNER_ASK_FIELDS = [
  {
    id: "happened",
    label: "ماذا حدث الآن",
    test: /ماذا حدث|what happened|الحالة الآن|الوضع الآن|ما يجري/i,
  },
  {
    id: "tried",
    label: "ما جُرّب من دليل وما لم يُجرَّب",
    test: /ما جرّبت|ما جُرّب|what I tried|جرّبت|tried|فحصت|checked|اختبرت|tested/i,
  },
  {
    id: "whyOwner",
    label: "لماذا السؤال للمالك (نوع الغموض)",
    test: /لماذا أسألك|لماذا السؤال|why you|why the owner|نوع الغموض/i,
  },
  {
    id: "recommendation",
    label: "توصية الرئيس",
    test: /توصيتي|توصية|my recommendation|recommendation|أرجّح|I recommend/i,
  },
  {
    id: "deadline",
    label: "المهلة والافتراضي عند الصمت",
    test: /المهلة|deadline|إن لم ترد|if you don't answer|الافتراضي|default|خلال \d+|within \d+/i,
  },
  {
    id: "reversibility",
    label: "الرجوع وأسوأ حالة",
    test: /الرجوع|rollback|تراجع|reversible|أسوأ حالة|worst case|العواقب|consequences/i,
  },
] as const;

export type OwnerAskField = (typeof OWNER_ASK_FIELDS)[number]["id"];

export type OwnerAskMode = "off" | "audit" | "enforce";

/** The switch that turns this policy off without a rebuild, for a rollback. */
export function ownerAskMode(): OwnerAskMode {
  const raw = (process.env.RAKAZO_ASK_MODE ?? "enforce").trim().toLowerCase();
  return raw === "off" || raw === "audit" ? raw : "enforce";
}

export type OwnerAskVerdict = {
  /** Missing package fields, in the order the card should read them. */
  missing: Array<OwnerAskField | "options">;
  /** The trigger the question declares, when it names exactly one. */
  trigger?: OwnerAskTrigger;
};

/** Which of the seven fields the question carries, read from its question and detail. */
export function checkOwnerAsk(args: {
  question?: unknown;
  detail?: unknown;
  options?: unknown;
}): OwnerAskVerdict {
  const question = typeof args.question === "string" ? args.question : "";
  const detail = typeof args.detail === "string" ? args.detail : "";
  const text = `${question}\n${detail}`;
  const missing: Array<OwnerAskField | "options"> = OWNER_ASK_FIELDS.filter(
    (field) => !field.test.test(text),
  ).map((field) => field.id);
  // The trigger is read from the "why you" field alone. Read from the whole card it would match
  // any word that merely appears there ("نشر" in a freer sentence), and the owner could not tell
  // a preference from a permission. A model that wraps a long reason leaves the trigger on a
  // following line, so the field keeps its own lines until the next field's label.
  const lines = text.split("\n");
  const whyIndex = lines.findIndex((line) =>
    /لماذا أسألك|لماذا السؤال|why you|why the owner|نوع الغموض/i.test(line),
  );
  const startsAnotherField = (line: string) =>
    /^\s*(?:[-•*]\s*)?(?:ماذا حدث|ما جرّبت|ما جُرّب|توصيتي|توصية|المهلة|الرجوع|what happened|what I tried|my recommendation|recommendation|deadline|rollback)\b/i.test(
      line,
    );
  const whyLine =
    whyIndex < 0
      ? undefined
      : (() => {
          const kept = [lines[whyIndex]!];
          for (const line of lines.slice(whyIndex + 1)) {
            if (kept.length > 3 || startsAnotherField(line)) break;
            if (line.trim()) kept.push(line);
          }
          return kept.join("\n");
        })();
  const trigger = whyLine
    ? OWNER_ASK_TRIGGERS.find((candidate) => candidate.test.test(whyLine))?.id
    : undefined;
  // A "why the owner" line that names no trigger is the same as no line at all.
  if (!trigger && !missing.includes("whyOwner")) missing.push("whyOwner");
  const options = Array.isArray(args.options) ? args.options.length : 0;
  return { missing: options >= 2 ? missing : [...missing, "options"], trigger };
}

/** What the model reads back: every missing field, named, with the trigger list it must choose from. */export function ownerAskRefusal(missing: readonly string[]): string {
  const names: Record<string, string> = Object.fromEntries(
    [...OWNER_ASK_FIELDS, { id: "options", label: "خياران إلى أربعة خيارات" }].map((field) => [
      field.id,
      field.label,
    ]),
  );
  const listed = missing.map((id) => `- ${names[id] ?? id}`).join("\n");
  const triggers = OWNER_ASK_TRIGGERS.map((trigger) => `- ${trigger.id}: ${trigger.label}`).join(
    "\n",
  );
  return (
    "The owner's question is incomplete, so no card was made. A question is a decision the " +
    "owner can take: it needs every field below, inside detail, with its label.\n" +
    `Missing:\n${listed}\n` +
    `Name the kind of gap in "لماذا أسألك" with one of these:\n${triggers}\n` +
    "Do the research first when the gap is information the run can find; ask only when the gap " +
    "is authority, a preference, a secret or a reserved decision. Nothing was sent."
  );
}

/** The preference tag an owner question may carry: a repeatable answer the ledger keeps. */
export type PreferenceTagRead =
  | { kind: "absent" }
  | { kind: "ok"; preference: { domain: string; key: string } }
  | { kind: "invalid" };

/**
 * Read the tag the same way whatever shape the model sends it in. A weaker model sometimes passes
 * the tag as JSON text, or leaves a field out; both are read here so the owner's answer is not
 * silently lost, and an unusable tag is refused instead of dropped.
 */
export function readPreferenceTag(raw: unknown): PreferenceTagRead {
  if (raw === undefined || raw === null) return { kind: "absent" };
  let body: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { kind: "absent" };
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      return { kind: "invalid" };
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { kind: "invalid" };
  const entry = body as { domain?: unknown; key?: unknown };
  const domain = typeof entry.domain === "string" ? entry.domain.trim() : "";
  const key = typeof entry.key === "string" ? entry.key.trim() : "";
  return domain && key ? { kind: "ok", preference: { domain, key } } : { kind: "invalid" };
}

/** One calibrated answer the chief already holds, as the ledger stores it. */export type OwnerPreferenceFact = {
  domain: string;
  key: string;
  value: string;
  confidence: number;
  evidenceCount: number;
  lastEvidenceAt: Date;
};

/**
 * Asking again what the owner already answered is not a question, it is forgetting. When the
 * card names a preference the ledger holds with enough evidence, the gate answers it from the
 * record instead of sending a card.
 *
 * A chief that calls every preference question "irreversible" would otherwise ask forever, so a
 * preference the owner has confirmed four times over answers the repeat whatever the label is.
 * The owner keeps the two decisions only he can take: a question he asked to be asked, and one
 * that changes his standing rules.
 */
export function knownPreferenceRefusal(
  ask: { preference?: { domain: string; key: string }; trigger?: string },
  preferences: readonly OwnerPreferenceFact[],
  now = Date.now(),
): string | undefined {
  if (!ask.preference) return undefined;
  if (ask.trigger === "owner_category" || ask.trigger === "explicit") return undefined;
  const row = preferences.find(
    (candidate) =>
      candidate.domain === ask.preference!.domain && candidate.key === ask.preference!.key,
  );
  if (!row) return undefined;
  // One answer is a guess; four is the owner's standing choice. Between them the label decides,
  // so a labelled irreversible step still reaches him.
  const needed =
    ask.trigger === "irreversible" ? PREFERENCE_KNOWN_CONFIDENCE : PREFERENCE_ACT_CONFIDENCE;
  if (row.confidence < needed) return undefined;
  const ageDays = (now - row.lastEvidenceAt.getTime()) / (24 * 60 * 60 * 1000);
  if (ageDays > PREFERENCE_FRESH_DAYS) return undefined;
  return (
    `You already hold the owner's answer for ${row.domain}/${row.key}: "${row.value}" ` +
    `(confidence ${row.confidence}/5 from ${row.evidenceCount} answer(s), last ` +
    `${Math.max(0, Math.round(ageDays))} day(s) ago). Use it as his answer and say the value and ` +
    "the confidence. A step that cannot be undone still needs his word on that step itself, not " +
    "on the preference. If the act is low-risk, reversible and inside that domain, do it and " +
    "report; otherwise say what waits. Nothing was sent."
  );
}

/** A boundary the owner set by turning a question down, as the gate reads it. */
export type OwnerQuestionBlockFact = {
  domain: string;
  key: string;
  reason: string;
  until: Date;
};

/**
 * A question the owner already turned down does not come back. He refused it once, so its cost is
 * paid; asking again pays it twice and teaches nothing. An expiry is a soft no with a shorter
 * window, so a card he merely ignored also stays quiet for a while. Both end, and a changed
 * question — another key in the same domain — is free to ask.
 */
export function blockedQuestionRefusal(
  ask: { preference?: { domain: string; key: string }; trigger?: string },
  blocks: readonly OwnerQuestionBlockFact[],
  now = Date.now(),
): string | undefined {
  if (!ask.preference) return undefined;
  const row = blocks.find(
    (candidate) =>
      candidate.domain === ask.preference!.domain &&
      candidate.key === ask.preference!.key &&
      candidate.until.getTime() > now,
  );
  if (!row) return undefined;
  const days = Math.max(1, Math.ceil((row.until.getTime() - now) / (24 * 60 * 60 * 1000)));
  const why =
    row.reason === "wrong"
      ? "he said this question is not for him"
      : "a card on it expired and he never answered";
  return (
    `The owner already closed this question (${row.domain}/${row.key}): ${why}. It stays ` +
    `closed for ${days} more day(s). Decide on the recorded answer if there is one, otherwise ` +
    "take the safe default you had and report it. Do not ask it again; another question is free. " +
    "Nothing was sent."
  );
}

/** A worker inside a team never asks the owner: the chain is worker → lead → chief. */
export function teamMemberAskRefusal(name: string): string {
  return (
    `Only the chief asks the owner, and ${name} is in a team. Raise what you need with ` +
    "request_to_lead; your lead carries it to the chief as one signed package, and the chief " +
    "decides whether the owner is asked. Nothing was sent."
  );
}
