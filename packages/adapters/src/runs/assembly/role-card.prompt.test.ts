import { describe, expect, it } from "vitest";
import { shouldDistributeIntake } from "../../tasks/intake-distribution.js";
import { formatRoleCard } from "./role-card.prompt.js";

describe("role card (0054)", () => {
  it("tells a worker with nothing on its desk that this is not a fault", () => {
    const card = formatRoleCard({
      name: "باحث",
      role: "worker",
      teamName: "فريق-التنظيم",
      leadName: "قائد-التنظيم",
      botsBelow: 0,
      assigned: [],
      assignedOpen: 0,
      lastDelivered: null,
      sorting: null,
    });
    expect(card).toContain("You are باحث, worker in فريق-التنظيم");
    expect(card).toContain("Above you: قائد-التنظيم");
    expect(card).toContain("On your desk now: nothing.");
    expect(card).toContain("Nothing is recorded as delivered by you yet.");
    expect(card).toContain("not a reason to invent a task");
  });

  it("shows a lead the queue it is accountable for", () => {
    const card = formatRoleCard({
      name: "قائد",
      role: "lead",
      teamName: "فريق-التنظيم",
      leadName: "الرئيس",
      botsBelow: 8,
      assigned: [{ ref: "RKZ-7", title: "وزّع المدخل", status: "todo", waiting: "2d" }],
      assignedOpen: 1,
      lastDelivered: "RKZ-3 «تقرير» at 2026-01-02",
      sorting: { teamSize: 4, withTicket: 0, worked24h: 0, oldestWaiting: "2d" },
    });
    expect(card).toContain("Below you: 8 bots of your team.");
    expect(card).toContain("Your team: 4 bots. With a ticket on their desk right now: 0");
    expect(card).toContain("is not moving down");
    expect(card).toContain("Your next call is assign_work");
    expect(card).toContain("On your desk now (1 open): RKZ-7 «وزّع المدخل» todo, waiting 2d.");
    expect(card).toContain("Your job is the queue");
  });

  it("gives the chief the duty to make others work, not to work", () => {
    const card = formatRoleCard({
      name: "الرئيس",
      role: "chief",
      teamName: null,
      leadName: null,
      botsBelow: 0,
      assigned: [],
      assignedOpen: 0,
      lastDelivered: null,
      sorting: null,
    });
    expect(card).toContain("chief of this space");
    expect(card).toContain("Your job is that the others work, not that the work gets done.");
  });
});

describe("intake distribution (0054)", () => {
  it("fires only when the owner has spoken, a lead exists, and no ticket was opened", () => {
    expect(shouldDistributeIntake({ openTickets: 0, leadBotId: "lead", ownerText: "مرحبا" })).toBe(
      true,
    );
    expect(shouldDistributeIntake({ openTickets: 1, leadBotId: "lead", ownerText: "مرحبا" })).toBe(
      false,
    );
    expect(shouldDistributeIntake({ openTickets: 0, leadBotId: null, ownerText: "مرحبا" })).toBe(
      false,
    );
    expect(shouldDistributeIntake({ openTickets: 0, leadBotId: "lead", ownerText: "   " })).toBe(
      false,
    );
  });
});
