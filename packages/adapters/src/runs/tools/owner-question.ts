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

/** Why this belongs to the owner: the six triggers, each answerable by the owner alone. */
export const OWNER_ASK_TRIGGERS = [
  {
    id: "irreversible",
    label: "فعل غير قابل للرجوع أو عالي القيمة (حذف، دفع، نشر، عقد، إعداد أمني)",
    test: /غير قابل للرجوع|irreversible|حذف|delete|دفع|pay|نشر|publish|عقد|contract|أمني|security/i,
  },
  {
    id: "owner_fact",
    label: "معلومة يملكها المالك وحده (تفضيل، شعار، عميل، سقف إنفاق، مكان مفتاح)",
    test: /تفضيل|prefer|شعار|logo|سقف|budget|حد الإنفاق|مفتاح|key|عميل|client|اسم|name/i,
  },
  {
    id: "conflict",
    label: "تعارض مصادر أو فشل تحقق (مصدران مختلفان، فشل مرتين، لا دليل كافٍ)",
    test: /تعارض|conflict|فشل|fail|لا دليل|no evidence|مصدران|two sources|متناقض|contradict/i,
  },
  {
    id: "owner_category",
    label: "فئة محفوظة للمالك بالدستور (تغيير الدستور، تعيين قائد، إنفاق كبير، علاقة خارجية، هوية العلامة)",
    test: /الدستور|constitution|تعيين قائد|appoint.*chief|إنفاق كبير|large spend|هوية العلامة|brand|علاقة خارجية/i,
  },
  {
    id: "explicit",
    label: "طلب صريح من المالك أن لا يُقرَّر شيء بدونه",
    test: /طلب صريح|explicit|لا تقرر بدوني|اسألني|ask me before|بدوني/i,
  },
  {
    id: "stuck",
    label: "حلقة بلا تقدم (تجاوز حد المحاولات، تكرار الخطأ، وقت وتكلفة بلا نتيجة)",
    test: /حلقة|loop|بلا تقدم|no progress|تجاوز|exceeded|تكرر|repeat|بلا نتيجة|stuck/i,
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
  // The trigger is read from the "why you" line alone. Read from the whole card it would match
  // any word that merely appears there ("نشر" in a freer sentence), and the owner could not tell
  // a preference from a permission.
  const whyLine = text
    .split("\n")
    .find((line) => /لماذا أسألك|لماذا السؤال|why you|why the owner|نوع الغموض/i.test(line));
  const trigger = whyLine
    ? OWNER_ASK_TRIGGERS.find((candidate) => candidate.test.test(whyLine))?.id
    : undefined;
  // A "why the owner" line that names no trigger is the same as no line at all.
  if (!trigger && !missing.includes("whyOwner")) missing.push("whyOwner");
  const options = Array.isArray(args.options) ? args.options.length : 0;
  return { missing: options >= 2 ? missing : [...missing, "options"], trigger };
}

/** What the model reads back: every missing field, named, with the trigger list it must choose from. */
export function ownerAskRefusal(missing: readonly string[]): string {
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

/** A worker inside a team never asks the owner: the chain is worker → lead → chief. */
export function teamMemberAskRefusal(name: string): string {
  return (
    `Only the chief asks the owner, and ${name} is in a team. Raise what you need with ` +
    "request_to_lead; your lead carries it to the chief as one signed package, and the chief " +
    "decides whether the owner is asked. Nothing was sent."
  );
}
