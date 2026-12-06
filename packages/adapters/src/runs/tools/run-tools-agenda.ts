import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";

/**
 * The chief's agenda: its own durable list of what is open. It is written only by the chief and
 * read back at every wake, so a decision outlives the turn that made it and the next turn starts
 * from the company's real state instead of re-deciding what to care about.
 *
 * `reopenAt` is the only thing that wakes the chief from here. An item without it goes quiet,
 * which keeps a forgotten row from spending a turn every pulse.
 */
function text(value: unknown, fallback = ""): string {
  return String(value ?? fallback).trim();
}

function at(value: unknown): Date | null {
  const raw = text(value);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function level(value: unknown): number {
  const number = Math.round(Number(value ?? 3));
  return Number.isFinite(number) ? Math.min(5, Math.max(1, number)) : 3;
}

function chiefOnly(bot: { isChief: boolean }): string | null {
  return bot.isChief ? null : "Only the chief keeps an agenda.";
}

async function agendaAdd(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const denied = chiefOnly(bot);
  if (denied) return call.finish({ error: denied });
  const title = text(call.args.title);
  if (title.length < 3) return call.finish({ error: "title must be at least 3 characters." });

  const created = await deps.prisma.chiefAgendaItem.create({
    data: {
      spaceId: run.spaceId,
      botId: bot.id,
      title: title.slice(0, 200),
      why: text(call.args.why).slice(0, 1000),
      source: text(call.args.source).slice(0, 500),
      impact: level(call.args.impact),
      cost: level(call.args.cost),
      reopenAt: at(call.args.reopen_at),
    },
    select: { id: true, title: true, reopenAt: true },
  });
  return call.finish({
    id: created.id,
    title: created.title,
    reopenAt: created.reopenAt,
    note: "Kept. Set reopen_at to be woken about it.",
  });
}

async function agendaList(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const denied = chiefOnly(bot);
  if (denied) return call.finish({ error: denied });
  const status = text(call.args.status, "open");
  const rows = await deps.prisma.chiefAgendaItem.findMany({
    where: {
      spaceId: run.spaceId,
      botId: bot.id,
      ...(status === "all" ? {} : { status }),
    },
    orderBy: [{ impact: "desc" }, { reopenAt: "asc" }, { updatedAt: "asc" }],
    take: 50,
    select: {
      id: true,
      title: true,
      why: true,
      impact: true,
      cost: true,
      status: true,
      source: true,
      note: true,
      reopenAt: true,
      updatedAt: true,
    },
  });
  return call.finish({
    status,
    count: rows.length,
    items: rows.map((row) => ({
      ...row,
      why: row.why.slice(0, 300),
      note: row.note?.slice(0, 300) ?? null,
    })),
  });
}

async function agendaUpdate(ctx: RunContext, call: ToolCall) {
  const { deps, run, bot } = ctx;
  const denied = chiefOnly(bot);
  if (denied) return call.finish({ error: denied });
  const id = text(call.args.id);
  const existing = await deps.prisma.chiefAgendaItem.findFirst({
    where: { id, spaceId: run.spaceId, botId: bot.id },
    select: { id: true },
  });
  if (!existing) return call.finish({ error: "Unknown agenda item." });

  const status = text(call.args.status);
  const note = text(call.args.note);
  if (status && !["open", "done", "dropped"].includes(status))
    return call.finish({ error: "status must be open, done, or dropped." });
  if (status === "done" && note.length < 3)
    return call.finish({
      error: "Done needs a note: what happened, with a link, file, or result.",
    });

  const updated = await deps.prisma.chiefAgendaItem.update({
    where: { id },
    data: {
      ...(status ? { status } : {}),
      ...(note ? { note: note.slice(0, 2000) } : {}),
      ...(call.args.reopen_at === undefined ? {} : { reopenAt: at(call.args.reopen_at) }),
      ...(status && status !== "open" ? { closedAt: new Date(), reopenAt: null } : {}),
      ...(status === "open" && note ? { closedAt: null } : {}),
    },
    select: { id: true, status: true, reopenAt: true, note: true },
  });
  return call.finish({ id: updated.id, status: updated.status, reopenAt: updated.reopenAt });
}

export const agendaTools: ToolHandlers = {
  agenda_add: agendaAdd,
  agenda_list: agendaList,
  agenda_update: agendaUpdate,
};
