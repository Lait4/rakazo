import { createHash } from "node:crypto";
import type { TicketStatus } from "@rakazo/contracts";
import {
  CommentTicketInput,
  CreateTicketInput,
  isTicketCompletedStatus,
  TICKET_TITLE_MAX_LENGTH,
  TicketStatusSchema,
  UpdateTicketInput,
} from "@rakazo/contracts";
import { sliceWellFormed } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  allocateTicketNumber,
  ensureBoard,
  findTicket,
  listTicketComments,
  toTicketCommentDto,
  toTicketDto,
} from "@rakazo/db";
import { TOOL_RESULT_TEXT_LIMIT } from "../runtime/pi/pi-runtime-limits.js";
import type { TicketChangeNotifier } from "./ticket-changes.js";

type TicketToolDeps = {
  prisma: PrismaClient;
  onTicketChange?: TicketChangeNotifier;
};

function ticketInputError(error: { issues: Array<{ path: PropertyKey[]; message: string }> }) {
  return error.issues
    .map(({ path, message }) => {
      const field =
        path[0] === "assigneeBotId" ? "ownerBotId" : path[0] === "ticketId" ? "id" : path.join(".");
      return field ? `${field}: ${message}` : message;
    })
    .join("; ");
}

const STATUS_ERROR = `status must be one of ${TicketStatusSchema.options.join(", ")}.`;
function coerceInputStatus(value: string) {
  const parsed = TicketStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
/**
 * An assignee must be one of the acting user's own bots, as the HTTP API
 * requires through `repos.getBot`. Assigning wakes the bot, which runs as its
 * owner, so another member's bot in the same space is not a valid target.
 */
async function ownBotInSpace(
  deps: TicketToolDeps,
  input: { spaceId: string; userId: string },
  botId: string,
) {
  return Boolean(
    await deps.prisma.bot.findFirst({
      where: { id: botId, spaceId: input.spaceId, userId: input.userId, archivedAt: null },
      select: { id: true },
    }),
  );
}
/**
 * Our change (0046): a ticket wakes its assignee, so opening one on a bot is talking to it.
 * The chain is the product's own rule, not a deployment option: the chief hands work to a lead,
 * a lead hands it to its own team, and nobody walks around the lead. A bot with no team has no
 * lead to go through, so the chief reaches it directly.
 */
async function chainRefusal(
  deps: TicketToolDeps,
  input: { spaceId: string; botId?: string },
  assigneeBotId: string,
  currentAssigneeBotId?: string | null,
): Promise<string | null> {
  if (!input.botId) return null;
  const assigningToSelf = input.botId === assigneeBotId;
  const rows = await deps.prisma.bot.findMany({
    where: {
      id: { in: [input.botId, assigneeBotId] },
      spaceId: input.spaceId,
      archivedAt: null,
    },
    select: { id: true, isChief: true, isTeamLead: true, teamId: true },
  });
  const actor = rows.find((row) => row.id === input.botId);
  const target = rows.find((row) => row.id === assigneeBotId);
  if (!actor || !target) return "Unknown bot.";
  // Our change (0047): the chief opened its investigation ticket on itself, then reviewed its own
  // work. A chief keeps no ticket: an obstacle goes to the lead who should investigate it.
  if (assigningToSelf) {
    if (actor.isChief)
      return "The chief does not take assigned work. Open it on the lead who should investigate it.";
    // Our change (0047): opening work on yourself is a note, but taking a ticket that belongs to
    // someone else is a move between bots and goes through the lead.
    const free =
      currentAssigneeBotId === undefined ||
      currentAssigneeBotId === null ||
      currentAssigneeBotId === actor.id;
    if (free) return null;
    return "Only a team lead or the chief moves a ticket between bots.";
  }
  if (actor.isChief) {
    if (target.isChief) return "The chief does not take assigned work.";
    if (target.isTeamLead || !target.teamId) return null;
    return "The chief gives work to a team lead, not to a worker. Open it on the lead, who distributes it inside the team.";
  }
  if (actor.isTeamLead && actor.teamId) {
    if (target.teamId === actor.teamId && !target.isTeamLead) return null;
    return "A team lead assigns work to its own team only.";
  }
  return "Only a team lead or the chief assigns work to another bot.";
}

const LIST_TICKETS_LIMIT = 50;
const LIST_DESCRIPTION_CHARS = 200;

/**
 * The page key is the ticket's `createdAt` with `id` as the tiebreaker, because
 * both never change. A key on `updatedAt` would move a ticket that is edited
 * while a bot pages the board: the ticket would end up above the saved cursor
 * and no later page could return it. A stable key keeps the scan complete.
 */
function encodeTicketListCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`, "utf8").toString("base64url");
}

function decodeTicketListCursor(
  cursor: string,
): { createdAt: Date; id: string } | { error: string } {
  let raw: string;
  try {
    raw = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    return { error: "cursor is invalid." };
  }
  const split = raw.indexOf("|");
  if (split <= 0) return { error: "cursor is invalid." };
  const createdAt = new Date(raw.slice(0, split));
  const id = raw.slice(split + 1);
  if (Number.isNaN(createdAt.getTime()) || !id) return { error: "cursor is invalid." };
  return { createdAt, id };
}

function truncateText(value: string, maxChars: number) {
  if (value.length <= maxChars) return value;
  return `${sliceWellFormed(value, maxChars - 1)}…`;
}

function truncateDescription(value: string | null | undefined) {
  if (!value) return value;
  return truncateText(value, LIST_DESCRIPTION_CHARS);
}

/**
 * A list is for scanning and updating tickets; board, space, and creator
 * metadata and full descriptions live in `ticket_get` so each page fits the
 * tool result limit.
 */
function toTicketListItem(
  row: Parameters<typeof toTicketDto>[0],
  ticketPrefix: string,
  useIdRef = false,
) {
  const dto = toTicketDto(row, ticketPrefix);
  return {
    id: dto.id,
    ref: useIdRef ? dto.id : dto.ref,
    title: truncateText(dto.title, TICKET_TITLE_MAX_LENGTH),
    description: truncateDescription(dto.description),
    status: dto.status,
    priority: dto.priority,
    assigneeBotId: dto.assigneeBotId,
    updatedAt: dto.updatedAt,
    ...(dto.archivedAt ? { archivedAt: dto.archivedAt } : {}),
  };
}

/** The evidence floor a verifier can check without trusting the model that wrote it. */
export const EVIDENCE_MIN_CHARS = 24;
const EVIDENCE_ARTIFACT_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  { pattern: /https?:\/\/\S+/i, label: "a link" },
  {
    // A path is a path even without an extension: /home/ubuntu/note is checkable too.
    pattern: /(?:^|\s)(?:\/|\.{1,2}\/)[\w.-]+(?:\/[\w.-]+)*/,
    label: "a file path",
  },
  {
    pattern: /\b[\w-]+\.(?:png|jpe?g|gif|webp|pdf|md|txt|csv|json|log|zip|mp4|mp3|docx?|xlsx?)\b/i,
    label: "a file name",
  },
  {
    pattern:
      /\b(?:exit(?:\s+code)?\s*[:=]?\s*0|tests?\s+passed|all\s+tests\s+pass|pytest|vitest|jest|go\s+test|cargo\s+test|npm\s+test|pnpm\s+test)\b/i,
    label: "a test result",
  },
  {
    pattern: /\b(?:commit|sha)\s*[:=]?\s*[0-9a-f]{7,40}\b/i,
    label: "a commit",
  },
];

export function evidenceHash(evidence: string): string {
  return createHash("sha256").update(evidence.trim(), "utf8").digest("hex");
}

/** A worker usually writes its proof as a comment line, not into the ticket field. */
const EVIDENCE_LINE = /^[\s>*_]*evidence[\s*_]*[:：][\s*_]*(.+)$/im;

export function evidenceFromComment(body: string): string | null {
  const value = EVIDENCE_LINE.exec(body)?.[1]?.trim();
  if (!value || /^\(?none\)?$/i.test(value)) return null;
  return value.replace(/[\s*_]+$/, "").slice(0, 2000);
}

/**
 * The last evidence line the assignee itself wrote on the ticket. Read so a ticket whose field is
 * empty is not called "no evidence" while the worker's proof sits in a comment above it.
 */
export async function latestWorkerEvidence(
  prisma: Pick<PrismaClient, "ticketComment">,
  ticket: { id: string; assigneeBotId: string | null },
): Promise<string | null> {
  if (!ticket.assigneeBotId) return null;
  const comments = await prisma.ticketComment.findMany({
    where: { ticketId: ticket.id, authorBotId: ticket.assigneeBotId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { body: true },
    take: 20,
  });
  for (const comment of comments) {
    const evidence = evidenceFromComment(comment.body);
    if (evidence) return evidence;
  }
  return null;
}

export type EvidenceAssessment = {
  verdict: "pass" | "fail";
  reasons: string[];
};

/**
 * Deterministic review of a ticket's evidence. It cannot prove the work happened; it proves the
 * claim carries something another person can open and check. The chief reads that artifact.
 */
export function assessEvidence(evidence: string | null | undefined): EvidenceAssessment {
  const text = evidence?.trim() ?? "";
  if (!text) return { verdict: "fail", reasons: ["no_evidence: the ticket has no evidence"] };
  if (text.length < EVIDENCE_MIN_CHARS)
    return {
      verdict: "fail",
      reasons: [`too_short: ${text.length} characters; at least ${EVIDENCE_MIN_CHARS} are needed`],
    };
  const found = EVIDENCE_ARTIFACT_PATTERNS.filter(({ pattern }) => pattern.test(text));
  if (found.length === 0)
    return {
      verdict: "fail",
      reasons: ["no_artifact: evidence names no link, file, test result, or commit"],
    };
  return {
    verdict: "pass",
    reasons: [`has_artifact: ${found.map(({ label }) => label).join(", ")}`],
  };
}

export type TicketReviewResult =
  | { error: string }
  | {
      ok: true;
      reviewId: string;
      verdict: "pass" | "fail";
      reasons: string[];
      ticket: ReturnType<typeof toTicketDto>;
    };

/**
 * The chief (or another bot that did not do the work) checks a ticket's evidence. A pass closes
 * the ticket; a fail sends it back to `doing` with the reasons as a comment.
 */
export async function reviewTicketWork(
  deps: TicketToolDeps,
  input: {
    spaceId: string;
    userId: string;
    reviewerBotId: string;
    reviewerIsChief: boolean;
    ref: string;
    note?: string;
  },
): Promise<TicketReviewResult> {
  if (!input.reviewerIsChief)
    return { error: "Only the chief can review work. Ask the chief to review this ticket." };
  const ref = input.ref.trim();
  if (!ref) return { error: "ref is required." };
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const ticket =
    (await findTicket(deps.prisma, input.spaceId, board, { ref })) ??
    (await findTicket(deps.prisma, input.spaceId, board, { id: ref }));
  if (!ticket) return { error: `Ticket ${ref} not found.` };
  if (ticket.status === "done" || ticket.status === "closed")
    return { error: `Ticket ${ref} is already ${ticket.status}.` };
  if (ticket.assigneeBotId === input.reviewerBotId)
    return { error: "You cannot review your own work." };
  if (!ticket.assigneeBotId)
    return { error: "The ticket has no assignee, so there is no worker's evidence to review." };

  const evidence = (ticket.evidence?.trim() ? ticket.evidence : await latestWorkerEvidence(deps.prisma, ticket)) ?? "";
  const assessment = assessEvidence(evidence);
  const note = input.note?.trim();
  const review = await deps.prisma.ticketReview.create({
    data: {
      spaceId: input.spaceId,
      ticketId: ticket.id,
      reviewerBotId: input.reviewerBotId,
      assigneeBotId: ticket.assigneeBotId,
      verdict: assessment.verdict,
      reasons: assessment.reasons,
      evidenceHash: evidenceHash(evidence),
    },
  });
  const comment = [
    `Review: ${assessment.verdict.toUpperCase()}`,
    ...assessment.reasons.map((reason) => `- ${reason}`),
    note ? `Note: ${note}` : "",
    evidence ? `Evidence: ${sliceWellFormed(evidence, 600)}` : "Evidence: (none)",
  ]
    .filter(Boolean)
    .join("\n");
  await commentTicket(deps, {
    spaceId: input.spaceId,
    botId: input.reviewerBotId,
    userId: input.userId,
    id: ticket.id,
    body: comment,
  });

  // A pass closes the ticket; a fail returns it to the worker with the reasons above.
  const nextStatus = assessment.verdict === "pass" ? "done" : "doing";
  const updated = await updateTicket(deps, {
    spaceId: input.spaceId,
    botId: input.reviewerBotId,
    userId: input.userId,
    id: ticket.id,
    status: nextStatus,
    ...(assessment.verdict === "pass" && evidence ? { evidence } : {}),
  });
  if ("error" in updated) return { error: updated.error ?? "Ticket update failed." };
  if (!updated.ticket) return { error: "Ticket update failed." };
  return {
    ok: true,
    reviewId: review.id,
    verdict: assessment.verdict,
    reasons: assessment.reasons,
    ticket: updated.ticket,
  };
}

export async function listBoardTickets(
  deps: TicketToolDeps,
  input: {
    spaceId: string;
    status?: string;
    archived?: boolean;
    assigneeBotId?: string;
    cursor?: string;
  },
) {
  let status: TicketStatus | undefined;
  if (input.status !== undefined) {
    status = coerceInputStatus(input.status);
    if (!status) return { error: STATUS_ERROR };
  }
  const cursor = input.cursor?.trim();
  let pageCursor: { createdAt: Date; id: string } | undefined;
  if (cursor) {
    const decoded = decodeTicketListCursor(cursor);
    if ("error" in decoded) return decoded;
    pageCursor = decoded;
  }
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const rows = await deps.prisma.ticket.findMany({
    where: {
      spaceId: input.spaceId,
      boardId: board.id,
      archivedAt: input.archived ? { not: null } : null,
      // Closed tickets are history, so omit them from the default board listing.
      ...(status ? { status } : input.archived ? {} : { status: { not: "closed" } }),
      ...(input.assigneeBotId ? { assigneeBotId: input.assigneeBotId } : {}),
      ...(pageCursor
        ? {
            OR: [
              { createdAt: { lt: pageCursor.createdAt } },
              { createdAt: pageCursor.createdAt, id: { lt: pageCursor.id } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: LIST_TICKETS_LIMIT + 1,
  });
  const tickets: ReturnType<typeof toTicketListItem>[] = [];
  let serializedTicketsLength = 0;
  let nextCursor: string | undefined;
  let useIdRef = false;
  const pageLimit = Math.min(rows.length, LIST_TICKETS_LIMIT);
  for (let index = 0; index < pageLimit; index += 1) {
    const row = rows[index]!;
    let item = toTicketListItem(row, board.ticketPrefix, useIdRef);
    let length = serializedTicketsLength + JSON.stringify(item).length + Number(tickets.length > 0);
    // Reserve space for nextCursor whenever another row remains after this one,
    // including when the result budget itself ends the page early.
    const cursorAfter = rows.length > index + 1 ? encodeTicketListCursor(row) : undefined;
    const envelopeLength = JSON.stringify(
      cursorAfter ? { tickets: [], nextCursor: cursorAfter } : { tickets: [] },
    ).length;
    if (length + envelopeLength > TOOL_RESULT_TEXT_LIMIT) {
      if (tickets.length > 0) break;
      // An imported board can store an unbounded ticketPrefix; fall back to id,
      // which ticket_get accepts, so even the first row stays within the budget.
      useIdRef = true;
      item = { ...item, ref: item.id };
      length = JSON.stringify(item).length;
    }
    tickets.push(item);
    serializedTicketsLength = length;
    nextCursor = cursorAfter;
  }
  return {
    tickets,
    ...(nextCursor ? { nextCursor } : {}),
  };
}

export async function getTicket(deps: TicketToolDeps, input: { spaceId: string; ref: string }) {
  const ref = input.ref.trim();
  if (!ref) return { error: "ref is required." };
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const row =
    (await findTicket(deps.prisma, input.spaceId, board, { ref })) ??
    (await findTicket(deps.prisma, input.spaceId, board, { id: ref }));
  if (!row) return { error: `Ticket ${ref} not found.` };
  const [comments, reviews] = await Promise.all([
    listTicketComments(deps.prisma, input.spaceId, row.id),
    deps.prisma.ticketReview.findMany({
      where: { ticketId: row.id },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        reviewerBotId: true,
        assigneeBotId: true,
        verdict: true,
        reasons: true,
        evidenceHash: true,
        createdAt: true,
      },
    }),
  ]);
  return {
    ticket: toTicketDto(row, board.ticketPrefix),
    comments: comments.map(toTicketCommentDto),
    reviews,
  };
}

export async function createTicket(
  deps: TicketToolDeps,
  input: {
    spaceId: string;
    botId?: string;
    userId: string;
    title: string;
    description?: string;
    priority?: string;
    ownerBotId?: string;
  },
) {
  const parsed = CreateTicketInput.safeParse({
    ...input,
    assigneeBotId: input.ownerBotId ?? input.botId,
  });
  if (!parsed.success) return { error: ticketInputError(parsed.error) };
  const data = parsed.data;
  if (!(await ownBotInSpace(deps, input, data.assigneeBotId))) return { error: "Unknown bot." };
  const chainError = await chainRefusal(deps, input, data.assigneeBotId);
  if (chainError) return { error: chainError };
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const row = await deps.prisma.$transaction(async (tx) => {
    const number = await allocateTicketNumber(tx, board.id);
    return tx.ticket.create({
      data: {
        boardId: board.id,
        spaceId: input.spaceId,
        number,
        title: data.title,
        description: data.description ?? null,
        priority: data.priority,
        assigneeBotId: data.assigneeBotId,
        createdByBotId: input.botId ?? null,
        createdByUserId: input.userId,
      },
    });
  });
  await deps.onTicketChange?.({
    spaceId: input.spaceId,
    boardId: board.id,
    ticketId: row.id,
    assigneeBotId: row.assigneeBotId,
    wakeAssignee: row.assigneeBotId !== input.botId,
  });
  return { ticket: toTicketDto(row, board.ticketPrefix) };
}

export async function updateTicket(
  deps: TicketToolDeps,
  input: {
    spaceId: string;
    botId?: string;
    userId: string;
    id: string;
    title?: string;
    description?: string | null;
    evidence?: string | null;
    priority?: string | null;
    status?: string;
    archived?: boolean;
    ownerBotId?: string;
  },
) {
  const parsed = UpdateTicketInput.safeParse({ ...input, assigneeBotId: input.ownerBotId });
  if (!parsed.success) return { error: ticketInputError(parsed.error) };
  const data = parsed.data;
  if (data.assigneeBotId && !(await ownBotInSpace(deps, input, data.assigneeBotId)))
    return { error: "Unknown bot." };
  if (data.assigneeBotId) {
    const takingOver = await deps.prisma.ticket.findFirst({
      where: { id: data.id, spaceId: input.spaceId },
      select: { assigneeBotId: true },
    });
    const chainError = await chainRefusal(
      deps,
      input,
      data.assigneeBotId,
      takingOver?.assigneeBotId,
    );
    if (chainError) return { error: chainError };
  }
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const result = await deps.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM tickets WHERE id = ${data.id} AND "spaceId" = ${input.spaceId} FOR UPDATE`;
    const current = await tx.ticket.findFirst({
      where: { id: data.id, spaceId: input.spaceId, boardId: board.id },
    });
    if (!current) return null;
    // Our change (0012): a claim of "done" needs evidence. Off by default so existing
    // board behaviour is untouched; enforce refuses the transition and keeps the row.
    if (
      (process.env.RAKAZO_EVIDENCE_MODE ?? "off") === "enforce" &&
      data.status === "done" &&
      !data.evidence &&
      !current.evidence
    )
      return {
        evidenceError:
          "A ticket cannot be done without evidence. Pass evidence with a link, file or test result.",
      };
    // Our change (0026): a bot cannot close a ticket on its own word. The latest verdict must be
    // a pass by another bot on the same evidence. A human closing from the board has no botId
    // and is not gated.
    if (
      (process.env.RAKAZO_EVIDENCE_MODE ?? "off") === "enforce" &&
      data.status === "done" &&
      input.botId
    ) {
      const evidence = data.evidence ?? current.evidence ?? "";
      const latest = await tx.ticketReview.findFirst({
        where: { ticketId: current.id },
        orderBy: { createdAt: "desc" },
      });
      if (
        !latest ||
        latest.verdict !== "pass" ||
        latest.evidenceHash !== evidenceHash(evidence) ||
        latest.reviewerBotId === current.assigneeBotId
      )
        return {
          reviewError:
            "A bot cannot mark a ticket done without a passing review by another bot on the current evidence. Call review_work with the ticket reference.",
        };
    }
    const row = await tx.ticket.update({
      where: { id: current.id },
      data: {
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.evidence !== undefined ? { evidence: data.evidence } : {}),
        ...(data.priority !== undefined ? { priority: data.priority ?? "normal" } : {}),
        ...(data.assigneeBotId !== undefined ? { assigneeBotId: data.assigneeBotId } : {}),
        ...(data.archived !== undefined
          ? { archivedAt: data.archived ? (current.archivedAt ?? new Date()) : null }
          : {}),
        ...(data.status !== undefined
          ? {
              status: data.status,
              completedAt: isTicketCompletedStatus(data.status)
                ? (current.completedAt ?? new Date())
                : null,
            }
          : {}),
      },
    });
    const reassigned = row.assigneeBotId !== current.assigneeBotId;
    const restored = current.archivedAt !== null && row.archivedAt === null;
    return {
      row,
      wakeAssignee:
        !row.archivedAt && (reassigned || restored) && row.assigneeBotId !== input.botId,
    };
  });
  if (!result) return { error: "Ticket not found." };
  if ("evidenceError" in result) return { error: result.evidenceError };
  if ("reviewError" in result) return { error: result.reviewError };
  await deps.onTicketChange?.({
    spaceId: input.spaceId,
    boardId: board.id,
    ticketId: result.row.id,
    assigneeBotId: result.row.assigneeBotId,
    wakeAssignee: result.wakeAssignee,
  });
  return { ticket: toTicketDto(result.row, board.ticketPrefix) };
}

export async function commentTicket(
  deps: TicketToolDeps,
  input: {
    spaceId: string;
    botId?: string;
    userId?: string;
    id: string;
    body: string;
  },
) {
  const parsed = CommentTicketInput.safeParse({ ticketId: input.id, body: input.body });
  if (!parsed.success) return { error: ticketInputError(parsed.error) };
  const board = await ensureBoard(deps.prisma, input.spaceId);
  const ticket = await findTicket(deps.prisma, input.spaceId, board, { id: input.id });
  if (!ticket) return { error: "Ticket not found." };
  const row = await deps.prisma.$transaction(async (tx) => {
    const comment = await tx.ticketComment.create({
      include: { authorBot: { select: { name: true } }, authorUser: { select: { name: true } } },
      data: {
        ticketId: ticket.id,
        spaceId: input.spaceId,
        authorBotId: input.botId ?? null,
        authorUserId: input.userId ?? null,
        body: parsed.data.body,
      },
    });
    // Our change (0046): the worker's own "Evidence:" line becomes the ticket's evidence, so a
    // proof written as a comment is not reported later as "the ticket has no evidence".
    const adopted =
      input.botId && input.botId === ticket.assigneeBotId && !ticket.evidence?.trim()
        ? evidenceFromComment(parsed.data.body)
        : null;
    await tx.ticket.update({
      where: { id: ticket.id },
      data: adopted ? { evidence: adopted, updatedAt: new Date() } : { updatedAt: new Date() },
    });
    return comment;
  });
  await deps.onTicketChange?.({
    spaceId: input.spaceId,
    boardId: board.id,
    ticketId: ticket.id,
    assigneeBotId: ticket.assigneeBotId,
    wakeAssignee: false,
  });
  return { comment: toTicketCommentDto(row) };
}
