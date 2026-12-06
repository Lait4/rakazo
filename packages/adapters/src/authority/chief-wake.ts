/**
 * The chief moves on events, not on a clock. When something happens that only the chief can act
 * on, its pulse routine is pulled forward to now and the job is enqueued immediately; the
 * periodic tick stays as a net for what nobody reported.
 */

export type WakeReason =
  | "worker_request"
  | "run_failed"
  | "run_stuck"
  | "ticket_opened"
  | "hire_requested"
  | "permission_requested";

export type WakeDb = {
  routine: {
    findMany: (args: unknown) => Promise<Array<{ id: string; nextRunAt: Date | null }>>;
    update: (args: unknown) => Promise<unknown>;
  };
};

export type WakeResult = { woken: string[]; reason: WakeReason };

const WAKE_SLACK_MS = 60_000;

/**
 * Pulls every active chief pulse forward. A routine already due within a minute is left alone,
 * so a burst of events costs one wake, not one per event.
 */
export async function wakeChiefOnEvent(
  db: WakeDb,
  jobs:
    | { enqueue: (job: never) => Promise<unknown> }
    | { enqueue: (job: unknown) => Promise<unknown> },
  input: {
    spaceId: string;
    reason: WakeReason;
    now: Date;
    enqueueJob: (routineId: string, at: Date) => unknown;
  },
): Promise<WakeResult> {
  const routines = await db.routine.findMany({
    where: {
      spaceId: input.spaceId,
      active: true,
      pulse: true,
      bot: { isChief: true, archivedAt: null },
    },
    select: { id: true, nextRunAt: true },
  });
  const woken: string[] = [];
  for (const routine of routines) {
    if (routine.nextRunAt && routine.nextRunAt.getTime() - input.now.getTime() <= WAKE_SLACK_MS)
      continue;
    await db.routine.update({
      where: { id: routine.id },
      data: { nextRunAt: input.now },
    });
    await (jobs.enqueue as (job: unknown) => Promise<unknown>)(
      input.enqueueJob(routine.id, input.now),
    );
    woken.push(routine.id);
  }
  return { woken, reason: input.reason };
}
