import {
  TICKET_COMMENT_MAX_LENGTH,
  TICKET_DESCRIPTION_MAX_LENGTH,
  TICKET_TITLE_MAX_LENGTH,
} from "@rakazo/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOOL_RESULT_TEXT_LIMIT } from "../runtime/pi/pi-runtime-limits.js";
import {
  assessEvidence,
  commentTicket,
  createTicket,
  evidenceHash,
  getTicket,
  listBoardTickets,
  reviewTicketWork,
  updateTicket,
} from "./ticket-tools.js";

const NOW = new Date("2026-01-01T00:00:00.000Z");

function board(overrides: Record<string, unknown> = {}) {
  return {
    id: "board-1",
    spaceId: "ws",
    name: "Personal",
    ticketPrefix: "RAK",
    nextNumber: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function boardSpace() {
  const row = board();
  return {
    board: {
      findUnique: vi.fn(async () => row),
      createMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(async () => row),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...row, ...data })),
    },
    space: { findUnique: vi.fn(async () => ({ name: "Personal" })) },
  };
}

function ticket(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    boardId: "board-1",
    spaceId: "ws",
    number: 1,
    title: "Ticket",
    description: null,
    status: "todo",
    priority: null,
    assigneeBotId: "bot-1",
    createdByBotId: null,
    createdByUserId: null,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: null,
    archivedAt: null,
    ...overrides,
  };
}

// An evidence-mode stub must not leak into a later test that closes a ticket.
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ticket tools", () => {
  it("lists tickets strictly within the space and board", async () => {
    const findMany = vi.fn(async () => [ticket({ number: 1, status: "doing" })]);
    const prisma = {
      ...boardSpace(),
      ticket: { findMany },
    };

    const result = await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
      status: "doing",
    });

    expect(findMany).toHaveBeenCalledWith({
      where: { spaceId: "ws", boardId: "board-1", archivedAt: null, status: "doing" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 51,
    });
    expect(result).toEqual({ tickets: [expect.objectContaining({ ref: "RAK-1" })] });
  });

  it("leaves closed tickets out of an unfiltered list and shortens descriptions", async () => {
    const findMany = vi.fn(async () => [ticket({ number: 2, description: "x".repeat(500) })]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const result = await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId: "ws", boardId: "board-1", archivedAt: null, status: { not: "closed" } },
        take: 51,
      }),
    );
    const listed = (result as { tickets: { description: string }[] }).tickets[0]!;
    expect(listed.description).toHaveLength(200);
    expect(listed.description.endsWith("…")).toBe(true);
  });

  it("does not split an emoji when it shortens a description", async () => {
    const description = `${"x".repeat(198)}😀tail`;
    const findMany = vi.fn(async () => [ticket({ number: 2, description })]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const result = await listBoardTickets({ prisma, ticketBoardEnabled: true } as never, {
      spaceId: "ws",
    });

    const listed = (result as { tickets: { description: string }[] }).tickets[0]!;
    expect(listed.description).toBe(`${"x".repeat(198)}…`);
  });

  it("can list archived tickets regardless of whether their status is closed", async () => {
    const findMany = vi.fn(async () => [ticket({ status: "closed", archivedAt: NOW })]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    await expect(
      listBoardTickets({ prisma } as never, { spaceId: "ws", archived: true }),
    ).resolves.toEqual({
      tickets: [expect.objectContaining({ status: "closed", archivedAt: NOW.toISOString() })],
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId: "ws", boardId: "board-1", archivedAt: { not: null } },
      }),
    );
  });

  it("pages older tickets with a cursor and rejects a bad one", async () => {
    const rows = Array.from({ length: 51 }, (_, index) =>
      ticket({
        id: `t${String(index).padStart(2, "0")}`,
        number: index + 1,
        createdAt: new Date(NOW.getTime() - index * 1000),
      }),
    );
    const findMany = vi.fn(async (_query: unknown) => rows);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const first = await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
    });
    expect(first).toEqual({
      tickets: expect.any(Array),
      nextCursor: expect.any(String),
    });
    const page = first as { tickets: { id: string }[]; nextCursor: string };
    expect(page.tickets).toHaveLength(50);
    expect(page.tickets[49]?.id).toBe("t49");

    await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
      cursor: page.nextCursor,
    });
    expect(findMany.mock.calls[1]?.[0]).toEqual({
      where: {
        spaceId: "ws",
        boardId: "board-1",
        archivedAt: null,
        status: { not: "closed" },
        OR: [
          { createdAt: { lt: rows[49]!.createdAt } },
          { createdAt: rows[49]!.createdAt, id: { lt: "t49" } },
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 51,
    });

    const invalid = await listBoardTickets({ prisma } as never, {
      spaceId: "ws",
      cursor: "not-a-cursor",
    });
    expect(invalid).toEqual({ error: "cursor is invalid." });
  });

  it("returns compact rows for scanning and omits board, space, and creator detail fields", async () => {
    const findMany = vi.fn(async () => [
      ticket({
        id: "t1",
        number: 1,
        title: "Ship release",
        description: "Short note",
        priority: "high",
        createdByBotId: "bot-creator",
        createdByUserId: "user-1",
        completedAt: NOW,
      }),
    ]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const result = await listBoardTickets({ prisma } as never, { spaceId: "ws" });

    expect(result).toEqual({
      tickets: [
        {
          id: "t1",
          ref: "RAK-1",
          title: "Ship release",
          description: "Short note",
          status: "todo",
          priority: "high",
          assigneeBotId: "bot-1",
          updatedAt: NOW.toISOString(),
        },
      ],
    });
  });

  it("keeps every page within the tool result limit and walks all tickets via nextCursor", async () => {
    const allRows = Array.from({ length: 60 }, (_, index) =>
      ticket({
        id: `cma_ticket_${String(index).padStart(14, "0")}`,
        boardId: "cma_board_000000000000001",
        spaceId: "cma_space_000000000000001",
        number: index + 1,
        title: `Ticket ${index + 1}: ${'"'.repeat(40)}`,
        description: `${'"'.repeat(180)} detail ${index + 1}`,
        assigneeBotId: "cma_bot_00000000000000001",
        createdByBotId: "cma_bot_00000000000000002",
        createdByUserId: "cma_user_0000000000000001",
        createdAt: new Date(NOW.getTime() - index * 1000),
        updatedAt: new Date(NOW.getTime() - index * 1000),
      }),
    );
    const findMany = vi.fn(
      async (query: {
        where: { OR?: [{ createdAt: { lt: Date } }, { createdAt: Date; id: { lt: string } }] };
        take: number;
      }) => {
        const filtered = query.where.OR
          ? allRows.filter((row) => {
              const cursorTime = query.where.OR![0].createdAt.lt.getTime();
              const cursorId = query.where.OR![1].id.lt;
              return (
                row.createdAt.getTime() < cursorTime ||
                (row.createdAt.getTime() === cursorTime && row.id < cursorId)
              );
            })
          : allRows;
        return filtered.slice(0, query.take);
      },
    );
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const seenIds: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = (await listBoardTickets({ prisma } as never, {
        spaceId: "ws",
        cursor,
      })) as { tickets: { id: string }[]; nextCursor?: string };
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
      expect(page.tickets.length).toBeGreaterThan(0);
      seenIds.push(...page.tickets.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages <= 20);

    expect(cursor).toBeUndefined();
    expect(pages).toBeGreaterThan(2);
    expect(seenIds).toEqual(allRows.map((row) => row.id));
  });

  it("shortens oversized legacy titles without splitting emojis so pages stay within budget", async () => {
    const oversizedTitle = `${"x".repeat(TICKET_TITLE_MAX_LENGTH - 2)}😀tail`;
    const findMany = vi.fn(async () => [
      ticket({ id: "t1", number: 1, title: oversizedTitle }),
      ticket({ id: "t2", number: 2, title: "Next", createdAt: new Date(NOW.getTime() - 1000) }),
    ]);
    const prisma = { ...boardSpace(), ticket: { findMany } };

    const result = (await listBoardTickets({ prisma } as never, { spaceId: "ws" })) as {
      tickets: { title: string }[];
    };

    expect(JSON.stringify(result).length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
    expect(result.tickets[0]?.title).toBe(`${"x".repeat(TICKET_TITLE_MAX_LENGTH - 2)}…`);
    expect(result.tickets).toHaveLength(2);
  });

  it("falls back to ticket id as ref when an imported board prefix exceeds the tool result limit", async () => {
    const oversizedBoard = board({ ticketPrefix: "A".repeat(TOOL_RESULT_TEXT_LIMIT) });
    const rows = Array.from({ length: 52 }, (_, index) =>
      ticket({
        id: `t${String(index).padStart(2, "0")}`,
        number: index + 1,
        title: `Ticket ${index + 1}`,
        createdAt: new Date(NOW.getTime() - index * 1000),
      }),
    );
    const prisma = {
      ...boardSpace(),
      board: {
        ...boardSpace().board,
        findUnique: vi.fn(async () => oversizedBoard),
      },
      ticket: { findMany: vi.fn(async () => rows.slice(0, 51)) },
    };

    const result = (await listBoardTickets({ prisma } as never, { spaceId: "ws" })) as {
      tickets: { id: string; ref: string }[];
      nextCursor?: string;
    };

    expect(JSON.stringify(result).length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
    expect(result.tickets).toHaveLength(50);
    expect(result.tickets[0]).toMatchObject({ id: "t00", ref: "t00" });
    expect(result.tickets[49]).toMatchObject({ id: "t49", ref: "t49" });
    expect(result.nextCursor).toEqual(expect.any(String));
  });
});

function mutationDeps(initial = ticket()) {
  let current = initial;
  // The review gate reads the latest verdict from the database, so a review written
  // through this fake must be visible to the next read, as it is in production.
  let latestReview: Record<string, unknown> | null = null;
  const recordReview = async ({ data }: { data: Record<string, unknown> }) => {
    latestReview = { id: "review-1", ...data };
    return latestReview;
  };
  const changes = vi.fn(async (_change: { wakeAssignee: boolean }) => {});
  const tx = {
    board: { update: vi.fn(async () => ({ nextNumber: 2 })) },
    ticket: {
      findFirst: vi.fn(async () => current),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        current = ticket(data);
        return current;
      }),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        current = { ...current, ...data };
        return current;
      }),
    },
    ticketComment: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: "comment-1",
        createdAt: NOW,
        updatedAt: NOW,
        authorBot: { name: "Planner" },
        authorUser: null,
        ...data,
      })),
    },
    ticketReview: {
      findFirst: vi.fn(async (): Promise<unknown> => latestReview),
      create: vi.fn(recordReview),
    },
    $queryRaw: vi.fn(async () => []),
  };
  const prisma = {
    ...boardSpace(),
    bot: {
      findFirst: vi.fn(async () => ({ id: "bot-2" })),
      // A lead and its own worker, so the chain check passes unless a test says otherwise.
      findMany: vi.fn(
        async ({ where }: { where?: { id?: { in?: string[] } } } = {}) =>
          (where?.id?.in ?? []).map((id, index) => ({
            id,
            isChief: false,
            isTeamLead: index === 0,
            teamId: "team-1" as string | null,
          })),
      ),
    },
    ticket: tx.ticket,
    ticketComment: { findMany: vi.fn(async () => []) },
    ticketReview: {
      // A lead and its own worker, so the chain check passes unless a test says otherwise.
      findMany: vi.fn(
        async ({ where }: { where?: { id?: { in?: string[] } } } = {}) =>
          (where?.id?.in ?? []).map((id, index) => ({
            id,
            isChief: false,
            isTeamLead: index === 0,
            teamId: "team-1" as string | null,
          })),
      ),
      create: vi.fn(recordReview),
    },
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  return {
    deps: { prisma, onTicketChange: changes } as never,
    prisma,
    tx,
    changes,
  };
}

describe("ticket mutations", () => {
  it("archives and restores a ticket without changing its status or reference", async () => {
    const { deps } = mutationDeps();
    const input = { spaceId: "ws", userId: "user-1", id: "t1" };
    const archived = await updateTicket(deps, { ...input, archived: true });
    expect(archived).toHaveProperty("ticket.archivedAt", expect.any(String));
    await expect(updateTicket(deps, { ...input, archived: false })).resolves.toEqual({
      ticket: expect.objectContaining({ ref: "RAK-1", status: "todo", archivedAt: null }),
    });
  });

  it("wakes the existing assignee once when an archived ticket is restored", async () => {
    const { deps, changes } = mutationDeps(ticket({ archivedAt: NOW }));
    const restore = { spaceId: "ws", userId: "user-1", id: "t1", archived: false };

    await updateTicket(deps, restore);
    await updateTicket(deps, restore);

    expect(changes).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ assigneeBotId: "bot-1", wakeAssignee: true }),
    );
    expect(changes).toHaveBeenNthCalledWith(2, expect.objectContaining({ wakeAssignee: false }));
  });

  it.each([
    ["create", "title", TICKET_TITLE_MAX_LENGTH],
    ["create", "description", TICKET_DESCRIPTION_MAX_LENGTH],
    ["update", "title", TICKET_TITLE_MAX_LENGTH],
    ["update", "description", TICKET_DESCRIPTION_MAX_LENGTH],
    ["comment", "body", TICKET_COMMENT_MAX_LENGTH],
  ] as const)(
    "explains an oversized %s %s before database access",
    async (operation, field, limit) => {
      const s = mutationDeps();
      const value = "x".repeat(limit + 1);
      const input = { spaceId: "ws", userId: "user-1", botId: "bot-1", id: "t1" };
      const result =
        operation === "create"
          ? await createTicket(s.deps, { ...input, title: "Ship", [field]: value })
          : operation === "update"
            ? await updateTicket(s.deps, { ...input, [field]: value })
            : await commentTicket(s.deps, { ...input, body: value });

      expect(result).toHaveProperty("error", expect.stringContaining(field));
      expect(result).toHaveProperty("error", expect.stringContaining(String(limit)));
      expect(result).toHaveProperty("error", expect.not.stringContaining(value));
      expect(s.prisma.board.findUnique).not.toHaveBeenCalled();
      expect(s.prisma.bot.findFirst).not.toHaveBeenCalled();
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
      expect(s.changes).not.toHaveBeenCalled();
    },
  );

  it("preserves complete values at the existing length limits", async () => {
    const s = mutationDeps();
    const title = "x".repeat(TICKET_TITLE_MAX_LENGTH);
    const description = "x".repeat(TICKET_DESCRIPTION_MAX_LENGTH);
    const body = "x".repeat(TICKET_COMMENT_MAX_LENGTH);
    const input = { spaceId: "ws", userId: "user-1", botId: "bot-1", id: "t1" };

    await expect(
      createTicket(s.deps, { ...input, title: ` ${title} `, description }),
    ).resolves.toHaveProperty("ticket.title", title);
    expect(s.tx.ticket.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ title, description }) }),
    );
    await expect(
      updateTicket(s.deps, { ...input, title: ` ${title} `, description }),
    ).resolves.toHaveProperty("ticket.description", description);
    expect(s.tx.ticket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ title, description }) }),
    );
    await expect(commentTicket(s.deps, { ...input, body: ` ${body} ` })).resolves.toHaveProperty(
      "comment.body",
      body,
    );
    expect(s.tx.ticketComment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ body }) }),
    );
  });

  it.each([
    ["title", " "],
    ["priority", "invalid-marker"],
    ["status", "invalid-marker"],
  ])("keeps invalid %s updates rejected with field-level feedback", async (field, value) => {
    const s = mutationDeps();
    const result = await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      [field]: value,
    });
    expect(result).toHaveProperty("error", expect.stringContaining(field));
    expect(result).toHaveProperty("error", expect.not.stringContaining("invalid-marker"));
    expect(s.prisma.board.findUnique).not.toHaveBeenCalled();
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.changes).not.toHaveBeenCalled();
  });

  it("uses public parameter names and keeps blank comments rejected", async () => {
    const s = mutationDeps();
    await expect(
      createTicket(s.deps, { spaceId: "ws", userId: "user-1", title: "Ship" }),
    ).resolves.toHaveProperty("error", expect.stringContaining("ownerBotId"));
    const result = await commentTicket(s.deps, { spaceId: "ws", id: "", body: " " });
    expect(result).toHaveProperty("error", expect.stringContaining("id:"));
    expect(result).toHaveProperty("error", expect.stringContaining("body:"));
    expect(result).toHaveProperty("error", expect.not.stringContaining("ticketId"));
    expect(s.prisma.board.findUnique).not.toHaveBeenCalled();
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.changes).not.toHaveBeenCalled();
  });

  it("allocates a number and wakes the assigned bot once", async () => {
    const s = mutationDeps();
    const result = await createTicket(s.deps, {
      spaceId: "ws",
      botId: "bot-1",
      userId: "user-1",
      title: "  Ship  ",
      ownerBotId: "bot-2",
    });
    expect(result).toEqual({
      ticket: expect.objectContaining({ ref: "RAK-1", title: "Ship", assigneeBotId: "bot-2" }),
    });
    expect(s.tx.board.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { nextNumber: { increment: 1 } } }),
    );
    expect(s.changes).toHaveBeenCalledOnce();
    expect(s.changes).toHaveBeenCalledWith(expect.objectContaining({ wakeAssignee: true }));
  });
  it("wakes on an actual reassignment once, and never on status edits or repeated assignment", async () => {
    const s = mutationDeps();
    await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      ownerBotId: "bot-2",
      status: "doing",
    });
    expect(s.changes).toHaveBeenCalledWith(
      expect.objectContaining({ wakeAssignee: true, assigneeBotId: "bot-2" }),
    );
    await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      ownerBotId: "bot-2",
      status: "done",
    });
    expect(
      s.changes.mock.calls.map(([value]) => (value as { wakeAssignee: boolean }).wakeAssignee),
    ).toEqual([true, false]);
    expect(s.tx.ticket.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "done", completedAt: expect.any(Date) }),
      }),
    );
  });
  it("does not wake a bot creating a ticket on itself", async () => {
    const s = mutationDeps();
    await createTicket(s.deps, { spaceId: "ws", userId: "user-1", botId: "bot-1", title: "Ship" });
    expect(s.changes.mock.calls.map(([value]) => value.wakeAssignee)).toEqual([false]);
  });
  // Our change (0047): a bot taking another bot's ticket is a move between bots, so it goes
  // through the lead even when the caller names itself as the owner.
  it("refuses a bot taking a ticket that belongs to another bot", async () => {
    const s = mutationDeps();
    await createTicket(s.deps, { spaceId: "ws", userId: "user-1", botId: "bot-1", title: "Ship" });
    const taken = await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      id: "t1",
      ownerBotId: "bot-2",
      botId: "bot-2",
    });
    expect(taken).toHaveProperty("error", "Only a team lead or the chief moves a ticket between bots.");
    expect(s.changes.mock.calls.map(([value]) => value.wakeAssignee)).toEqual([false]);
  });
  it("comments without waking the owner", async () => {
    const s = mutationDeps();
    const result = await commentTicket(s.deps, {
      spaceId: "ws",
      botId: "bot-1",
      id: "t1",
      body: " Ready ",
    });
    expect(result).toHaveProperty("comment.authorName", "Planner");
    expect(s.tx.ticketComment.create).toHaveBeenCalledWith({
      include: { authorBot: { select: { name: true } }, authorUser: { select: { name: true } } },
      data: expect.objectContaining({ body: "Ready", ticketId: "t1" }),
    });
    expect(s.changes).toHaveBeenCalledWith(expect.objectContaining({ wakeAssignee: false }));
  });
  it("keeps the worker's Evidence line as the ticket's evidence (0046)", async () => {
    const s = mutationDeps();
    await commentTicket(s.deps, {
      spaceId: "ws",
      botId: "bot-1",
      id: "t1",
      body: "خلصت الشغلة.\n\nEvidence: shared/pricing/copy-final.md (12862 بايت)",
    });
    expect(s.tx.ticket.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: expect.objectContaining({ evidence: "shared/pricing/copy-final.md (12862 بايت)" }),
    });
  });

  it("ignores an Evidence line from a bot that is not the assignee (0046)", async () => {
    const s = mutationDeps();
    await commentTicket(s.deps, {
      spaceId: "ws",
      botId: "bot-2",
      id: "t1",
      body: "Review: FAIL\n- no_evidence: the ticket has no evidence\nEvidence: (none)",
    });
    expect(s.tx.ticket.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { updatedAt: expect.any(Date) },
    });
  });

  it("reads tickets with their comments", async () => {
    const s = mutationDeps();
    await expect(getTicket(s.deps, { spaceId: "ws", ref: "RAK-1" })).resolves.toEqual({
      ticket: expect.objectContaining({ ref: "RAK-1" }),
      comments: [],
      reviews: [],
    });
    expect(s.prisma.ticket.findFirst).toHaveBeenCalledWith({
      where: { number: 1, spaceId: "ws", boardId: "board-1" },
    });
  });
  it("only assigns the acting user's own bots", async () => {
    const s = mutationDeps();
    s.prisma.bot.findFirst.mockResolvedValue(null as never);
    await expect(
      createTicket(s.deps, {
        spaceId: "ws",
        botId: "bot-1",
        userId: "user-1",
        title: "Ship",
        ownerBotId: "other-members-bot",
      }),
    ).resolves.toEqual({ error: "Unknown bot." });
    await expect(
      updateTicket(s.deps, {
        spaceId: "ws",
        userId: "user-1",
        id: "t1",
        ownerBotId: "other-members-bot",
      }),
    ).resolves.toEqual({ error: "Unknown bot." });
    for (const [query] of s.prisma.bot.findFirst.mock.calls as unknown as [unknown][]) {
      expect(query).toEqual({
        where: { id: "other-members-bot", spaceId: "ws", userId: "user-1", archivedAt: null },
        select: { id: true },
      });
    }
    expect(s.prisma.bot.findFirst).toHaveBeenCalledTimes(2);
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.changes).not.toHaveBeenCalled();
  });
  it("rejects invalid input and foreign owners before a write", async () => {
    const s = mutationDeps();
    await expect(
      createTicket(s.deps, { spaceId: "ws", userId: "user-1", botId: "bot-1", title: " " }),
    ).resolves.toHaveProperty("error");
    s.prisma.bot.findFirst.mockResolvedValueOnce(null as never);
    await expect(
      updateTicket(s.deps, { spaceId: "ws", userId: "user-1", id: "t1", ownerBotId: "foreign" }),
    ).resolves.toHaveProperty("error");
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("assigning a ticket follows the chain (0046)", () => {
  const chief = { id: "chief", isChief: true, isTeamLead: false, teamId: null };
  const lead = { id: "lead", isChief: false, isTeamLead: true, teamId: "team-1" };
  const worker = { id: "worker", isChief: false, isTeamLead: false, teamId: "team-1" };
  const otherWorker = { id: "other", isChief: false, isTeamLead: false, teamId: "team-2" };

  async function createOn(
    rows: Array<{ id: string; isChief: boolean; isTeamLead: boolean; teamId: string | null }>,
    botId: string,
    ownerBotId: string,
  ) {
    const s = mutationDeps();
    s.prisma.bot.findMany.mockResolvedValue(rows);
    const result = await createTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      botId,
      ownerBotId,
      title: "Ship",
    });
    return { result, s };
  }

  it("refuses the chief opening a worker's ticket", async () => {
    vi.stubEnv("RAKAZO_HIERARCHY_MODE", "enforce");
    const { result, s } = await createOn([chief, worker], "chief", "worker");
    expect(result).toHaveProperty("error", expect.stringContaining("team lead"));
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.changes).not.toHaveBeenCalled();
  });

  it("lets the chief open it on the lead, and a lead on its own worker", async () => {
    vi.stubEnv("RAKAZO_HIERARCHY_MODE", "enforce");
    const onLead = await createOn([chief, lead], "chief", "lead");
    expect(onLead.result).toHaveProperty("ticket.ref");
    const onWorker = await createOn([lead, worker], "lead", "worker");
    expect(onWorker.result).toHaveProperty("ticket.ref");
  });

  it("refuses a lead reaching another team's worker", async () => {
    vi.stubEnv("RAKAZO_HIERARCHY_MODE", "enforce");
    const { result } = await createOn([lead, otherWorker], "lead", "other");
    expect(result).toHaveProperty("error", expect.stringContaining("own team"));
  });

  it("holds even with no hierarchy mode set", async () => {
    const { result } = await createOn([chief, worker], "chief", "worker");
    expect(result).toHaveProperty("error", expect.stringContaining("team lead"));
  });

  it("lets the chief reach a bot that has no team and therefore no lead", async () => {
    const caretaker = { id: "caretaker", isChief: false, isTeamLead: false, teamId: null };
    const { result } = await createOn([chief, caretaker], "chief", "caretaker");
    expect(result).toHaveProperty("ticket.ref");
  });

  it("refuses a reassignment that walks around the lead", async () => {
    vi.stubEnv("RAKAZO_HIERARCHY_MODE", "enforce");
    const s = mutationDeps();
    s.prisma.bot.findMany.mockResolvedValue([chief, worker]);
    const result = await updateTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      botId: "chief",
      id: "t1",
      ownerBotId: "worker",
    });
    expect(result).toHaveProperty("error", expect.stringContaining("team lead"));
  });
});

describe("the chief keeps no assigned ticket (0047)", () => {
  const chief = { id: "chief", isChief: true, isTeamLead: false, teamId: null };
  const lead = { id: "lead", isChief: false, isTeamLead: true, teamId: "team-1" };

  it("refuses the chief opening the investigation on itself", async () => {
    const s = mutationDeps();
    s.prisma.bot.findMany.mockResolvedValue([chief]);
    const result = await createTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      botId: "chief",
      ownerBotId: "chief",
      title: "Investigate the obstacle",
    });
    expect(result).toHaveProperty("error", expect.stringContaining("does not take assigned work"));
  });

  it("lets a lead keep a ticket it opened on itself", async () => {
    const s = mutationDeps();
    s.prisma.bot.findMany.mockResolvedValue([lead]);
    const result = await createTicket(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      botId: "lead",
      ownerBotId: "lead",
      title: "My own checklist",
    });
    expect(result).toHaveProperty("ticket.ref");
  });
});

describe("evidence contract", () => {
  it("refuses done without evidence when enforced", async () => {
    vi.stubEnv("RAKAZO_EVIDENCE_MODE", "enforce");
    const s = mutationDeps();
    await expect(
      updateTicket(s.deps, { spaceId: "ws", userId: "user-1", id: "t1", status: "done" }),
    ).resolves.toEqual({
      error:
        "A ticket cannot be done without evidence. Pass evidence with a link, file or test result.",
    });
    expect(s.tx.ticket.update).not.toHaveBeenCalled();
    expect(s.changes).not.toHaveBeenCalled();
  });

  it("accepts done when evidence is supplied", async () => {
    vi.stubEnv("RAKAZO_EVIDENCE_MODE", "enforce");
    const s = mutationDeps();
    await expect(
      updateTicket(s.deps, {
        spaceId: "ws",
        userId: "user-1",
        id: "t1",
        status: "done",
        evidence: "https://example.com/test-result",
      }),
    ).resolves.toHaveProperty("ticket");
    expect(s.tx.ticket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "done",
          evidence: "https://example.com/test-result",
        }),
      }),
    );
  });

  it("keeps the original behaviour when evidence checking is off", async () => {
    vi.stubEnv("RAKAZO_EVIDENCE_MODE", "off");
    const s = mutationDeps();
    await expect(
      updateTicket(s.deps, { spaceId: "ws", userId: "user-1", id: "t1", status: "done" }),
    ).resolves.toHaveProperty("ticket");
  });

  it("refuses a bot's done without an independent passing review (0026)", async () => {
    vi.stubEnv("RAKAZO_EVIDENCE_MODE", "enforce");
    const s = mutationDeps();
    await expect(
      updateTicket(s.deps, {
        spaceId: "ws",
        userId: "user-1",
        botId: "bot-1",
        id: "t1",
        status: "done",
        evidence: "https://example.com/result",
      }),
    ).resolves.toHaveProperty("error", expect.stringContaining("review_work"));
    expect(s.tx.ticket.update).not.toHaveBeenCalled();
  });

  it("accepts a bot's done on a passing review of the same evidence (0026)", async () => {
    vi.stubEnv("RAKAZO_EVIDENCE_MODE", "enforce");
    const s = mutationDeps();
    const evidence = "https://example.com/result";
    s.tx.ticketReview.findFirst.mockResolvedValueOnce({
      verdict: "pass",
      reviewerBotId: "chief-1",
      evidenceHash: evidenceHash(evidence),
    });
    await expect(
      updateTicket(s.deps, {
        spaceId: "ws",
        userId: "user-1",
        botId: "bot-1",
        id: "t1",
        status: "done",
        evidence,
      }),
    ).resolves.toHaveProperty("ticket");
  });
});

describe("evidence assessment (0026)", () => {
  it("rejects empty, short, and pointer-free evidence", () => {
    expect(assessEvidence(null).verdict).toBe("fail");
    expect(assessEvidence("short").reasons[0]).toContain("too_short");
    expect(
      assessEvidence("I believe the work is finished and looks fine to me").reasons[0],
    ).toContain("no_artifact");
  });

  it("passes evidence naming a link, a file, or a test result", () => {
    expect(assessEvidence("Report: https://example.com/full-run with all details").verdict).toBe(
      "pass",
    );
    expect(assessEvidence("Saved /local/path and checked it twice").verdict).toBe("pass");
    expect(assessEvidence("Ran pnpm test: all tests passed after the fix").verdict).toBe("pass");
  });

  it("hashes the evidence so new evidence needs a new review", () => {
    expect(evidenceHash(" a ")).toBe(evidenceHash("a"));
    expect(evidenceHash("a")).not.toBe(evidenceHash("b"));
  });
});

describe("review_work (0026)", () => {
  it("closes a ticket on a passing review of evidence with an artifact", async () => {
    const s = mutationDeps();
    const evidence = "Report: https://example.com/full-run with all details";
    s.tx.ticket.findFirst.mockResolvedValueOnce(ticket({ status: "review", evidence }));
    const result = await reviewTicketWork(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      reviewerBotId: "chief-1",
      reviewerIsChief: true,
      ref: "RAK-1",
    });
    expect(result).toMatchObject({ ok: true, verdict: "pass" });
    expect(s.prisma.ticketReview.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          verdict: "pass",
          reviewerBotId: "chief-1",
          evidenceHash: evidenceHash(evidence),
        }),
      }),
    );
    expect(s.tx.ticket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "done" }) }),
    );
  });

  it("returns a ticket to doing when the evidence has no artifact", async () => {
    const s = mutationDeps();
    s.tx.ticket.findFirst.mockResolvedValueOnce(
      ticket({ status: "review", evidence: "I believe it is finished and looks fine" }),
    );
    const result = await reviewTicketWork(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      reviewerBotId: "chief-1",
      reviewerIsChief: true,
      ref: "RAK-1",
    });
    expect(result).toMatchObject({ ok: true, verdict: "fail" });
    expect(s.tx.ticket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "doing" }) }),
    );
  });

  it("reads the assignee's evidence comment when the field is empty (0046)", async () => {
    const s = mutationDeps();
    const evidence = "shared/pricing/copy-final.md (12862 بايت، 179 سطرًا)";
    s.tx.ticket.findFirst.mockResolvedValueOnce(ticket({ status: "review", evidence: null }));
    s.prisma.ticketComment.findMany.mockResolvedValueOnce([
      { body: `خلصت.\n\nEvidence: ${evidence}` },
    ] as never);
    const result = await reviewTicketWork(s.deps, {
      spaceId: "ws",
      userId: "user-1",
      reviewerBotId: "chief-1",
      reviewerIsChief: true,
      ref: "RAK-1",
    });
    expect(result).toMatchObject({ ok: true, verdict: "pass" });
    expect(s.prisma.ticketComment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ticketId: "t1", authorBotId: "bot-1" } }),
    );
    expect(s.tx.ticket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "done", evidence }) }),
    );
  });

  it("does not let a bot review its own work", async () => {
    const s = mutationDeps();
    await expect(
      reviewTicketWork(s.deps, {
        spaceId: "ws",
        userId: "user-1",
        reviewerBotId: "bot-1",
        reviewerIsChief: false,
        ref: "RAK-1",
      }),
    ).resolves.toEqual({
      error: "Only the chief can review work. Ask the chief to review this ticket.",
    });
  });
});
