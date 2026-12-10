import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { WAITING_ON_USER_RUN_STATUSES } from "@rakazo/core";
import { Hourglass } from "lucide-react";
import { useState } from "react";

/** Chats where a bot stopped on a card for the owner: an approval, an answer, a takeover. */
export function waitingOnOwner(bots: readonly Bot[]): Bot[] {
  return bots.filter(
    (bot) =>
      !bot.archivedAt &&
      bot.threadStatus !== undefined &&
      WAITING_ON_USER_RUN_STATUSES.some((status) => status === bot.threadStatus),
  );
}

/**
 * The owner watches one chat, so a member bot's pending card is otherwise invisible. This lists
 * every chat that is stopped on him, and opens it in one tap. Sorting the roster is left alone.
 */
export function WaitingForYou({
  bots,
  navigate,
  mini = false,
}: {
  bots: readonly Bot[];
  navigate: (path: string) => void;
  mini?: boolean;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const waiting = waitingOnOwner(bots);
  if (waiting.length === 0) return null;
  if (mini) {
    return (
      <span
        data-testid="waiting-for-you-count"
        aria-label={t`${waiting.length} waiting for you`}
        className="mx-auto my-1 flex size-2 rounded-full bg-amber-500"
      />
    );
  }
  const shown = open ? waiting : waiting.slice(0, 1);
  return (
    <section
      data-testid="waiting-for-you"
      aria-label={t`Waiting for you`}
      className="mb-1 rounded-xl border border-amber-500/40 bg-amber-500/10 px-2 py-1.5"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-start text-xs font-medium text-amber-900 hover:bg-amber-500/10 dark:text-amber-200"
      >
        <Hourglass size={14} strokeWidth={1.8} aria-hidden="true" className="shrink-0" />
        <span>
          {waiting.length === 1
            ? t`1 bot waiting for you`
            : t`${waiting.length} bots waiting for you`}
        </span>
      </button>
      <ul className="mt-0.5">
        {shown.map((bot) => (
          <li key={bot.id}>
            <button
              type="button"
              data-testid="waiting-for-you-open"
              onClick={() => navigate(`/app/${bot.id}`)}
              className="flex w-full items-center gap-1.5 truncate rounded-md px-1 py-0.5 text-start text-xs text-amber-900/90 hover:bg-amber-500/10 dark:text-amber-200/90"
            >
              <span className="truncate">{bot.name}</span>
              <span className="shrink-0 opacity-70">{t`needs an answer`}</span>
            </button>
          </li>
        ))}
        {!open && waiting.length > 1 ? (
          <li>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="w-full rounded-md px-1 py-0.5 text-start text-xs text-amber-900/70 hover:bg-amber-500/10 dark:text-amber-200/70"
            >
              {t`show all`}
            </button>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
