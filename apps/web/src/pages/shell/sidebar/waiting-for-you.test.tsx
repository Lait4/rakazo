// @vitest-environment jsdom
import type { Bot } from "@rakazo/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { WaitingForYou, waitingOnOwner } from "./waiting-for-you";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, i) => text + part + (values[i] ?? ""), ""),
  }),
}));

const bots = [
  bot({ id: "b1", name: "Researcher", threadStatus: "waiting_input" }),
  bot({ id: "b2", name: "Writer", threadStatus: "waiting_takeover" }),
  bot({ id: "b3", name: "Planner", threadStatus: "running" }),
  bot({ id: "b4", name: "Gone", threadStatus: "waiting_input", archivedAt: "2026-01-01" }),
  bot({ id: "b5", name: "Idle" }),
] as unknown as Bot[];

function bot(overrides: Record<string, unknown>) {
  return { id: "b", name: "Bot", archivedAt: null, ...overrides };
}

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

function mount(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(node));
  return host;
}

it("counts only the chats stopped on the owner", () => {
  expect(waitingOnOwner(bots).map((value) => value.id)).toEqual(["b1", "b2"]);
});

it("says nothing when no chat is waiting", () => {
  const rendered = mount(<WaitingForYou bots={[bots[2]!, bots[4]!]} navigate={() => {}} />);
  expect(rendered.textContent).toBe("");
});

it("names the bot and opens its chat in one tap", () => {
  const opened: string[] = [];
  const rendered = mount(<WaitingForYou bots={bots} navigate={(path) => opened.push(path)} />);
  expect(rendered.textContent).toContain("2 bots waiting for you");
  expect(rendered.textContent).toContain("Researcher");
  expect(rendered.textContent).not.toContain("Writer");
  const showAll = [...rendered.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("show all"),
  );
  act(() => showAll?.click());
  expect(rendered.textContent).toContain("Writer");
  const open = [...rendered.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Writer"),
  );
  act(() => open?.click());
  expect(opened).toEqual(["/app/b2"]);
});

it("marks the collapsed rail with a dot", () => {
  const rendered = mount(<WaitingForYou bots={bots} mini navigate={() => {}} />);
  expect(rendered.querySelector('[data-testid="waiting-for-you-count"]')).not.toBeNull();
});
