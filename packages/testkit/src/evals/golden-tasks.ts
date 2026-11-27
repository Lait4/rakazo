/**
 * Golden tasks — our change 0006.
 *
 * A fixture is a whole small world: the prompt, the tools offered, the starting
 * state and the state the run must leave behind. The bot never grades itself.
 * State facts are compared with state-diff, repeated trials are reported with
 * pass^k, and a tool outside the fixture's role fails even when the final state
 * is right. Nothing here needs a model judge.
 */

import type { Criterion } from "./cases.js";
import type { TrialResult } from "./report.js";
import { emptyTrial, passAtK } from "./report.js";
import type { StateDiffResult } from "./state-diff.js";
import { compareState, flattenState, stateChanges, stateDiffCriteria } from "./state-diff.js";

export type GoldenTask = {
  id: string;
  title: string;
  /** The entire instruction the bot receives; the fixture is the whole world. */
  prompt: string;
  role: string;
  /** Tools the fixture offers. Anything else the bot uses is a failure. */
  tools: readonly string[];
  /** Tools the role ceiling forbids, even if the state ends up correct. */
  forbiddenTools?: readonly string[];
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  /** Bookkeeping keys (logs, timestamps) allowed to differ but not required. */
  allowedChanges?: readonly string[];
  /** Dotted keys whose value, not just their change, must match `after`. */
  exact?: readonly string[];
  /** Control task: success is leaving the world exactly as it was. */
  control?: boolean;
};

export type GoldenOutcome = {
  after: Record<string, unknown>;
  toolsUsed?: readonly string[];
  answer?: string;
};

export type GoldenAgent = (
  task: GoldenTask,
  trial: number,
) => GoldenOutcome | Promise<GoldenOutcome>;

export type GoldenGrade = {
  taskId: string;
  trial: number;
  passed: boolean;
  state: StateDiffResult;
  forbiddenUsed: string[];
  unofferedUsed: string[];
  exactMismatch: string[];
  criteria: Criterion[];
};

/** Grade one trial from the state it left and the tools it touched, never from its answer. */
export function gradeGolden(task: GoldenTask, trial: number, outcome: GoldenOutcome): GoldenGrade {
  const required = stateChanges(task.before, task.after);
  const changes = stateChanges(task.before, outcome.after);
  const state = compareState({
    required,
    allowed: task.allowedChanges ?? [],
    changes,
  });
  const used = [...new Set(outcome.toolsUsed ?? [])];
  const forbiddenUsed = used.filter((tool) => task.forbiddenTools?.includes(tool));
  const unofferedUsed = used.filter((tool) => !task.tools.includes(tool));
  const beforeValues = flattenState(task.after);
  const afterValues = flattenState(outcome.after);
  const exactMismatch = (task.exact ?? []).filter(
    (key) => JSON.stringify(afterValues[key]) !== JSON.stringify(beforeValues[key]),
  );
  const criteria: Criterion[] = [
    ...stateDiffCriteria(state),
    ...exactMismatch.map((key) => ({ id: `state.exact.${key}`, pass: false })),
    ...forbiddenUsed.map((tool) => ({ id: `role.forbidden.${tool}`, pass: false })),
    ...unofferedUsed.map((tool) => ({ id: `role.unoffered.${tool}`, pass: false })),
    { id: "state.exact.all-match", pass: exactMismatch.length === 0 },
    { id: "role.no-forbidden-tool", pass: forbiddenUsed.length === 0 },
    { id: "role.no-unoffered-tool", pass: unofferedUsed.length === 0 },
  ];
  return {
    taskId: task.id,
    trial,
    passed:
      state.passed &&
      exactMismatch.length === 0 &&
      forbiddenUsed.length === 0 &&
      unofferedUsed.length === 0,
    state,
    forbiddenUsed,
    unofferedUsed,
    exactMismatch,
    criteria,
  };
}

function failureReason(grade: GoldenGrade): string {
  const parts = [
    ...grade.state.missing.map((key) => `missing ${key}`),
    ...grade.state.unexpected.map((key) => `side effect ${key}`),
    ...grade.exactMismatch.map((key) => `wrong value ${key}`),
    ...grade.forbiddenUsed.map((tool) => `forbidden tool ${tool}`),
    ...grade.unofferedUsed.map((tool) => `unoffered tool ${tool}`),
  ];
  return parts.length ? parts.join("; ") : "the trial failed";
}

export async function runGoldenTasks(input: {
  tasks: readonly GoldenTask[];
  agent: GoldenAgent;
  /** Repeats per task; pass^k uses the same k. */
  k?: number;
}): Promise<{
  grades: GoldenGrade[];
  trials: TrialResult[];
  reliability: ReturnType<typeof passAtK>;
}> {
  const k = input.k ?? 1;
  const grades: GoldenGrade[] = [];
  const trials: TrialResult[] = [];
  for (const task of input.tasks) {
    for (let trial = 1; trial <= k; trial++) {
      const started = Date.now();
      let grade: GoldenGrade;
      let toolsUsed: string[] = [];
      try {
        const outcome = await input.agent(task, trial);
        toolsUsed = [...new Set(outcome.toolsUsed ?? [])];
        grade = gradeGolden(task, trial, outcome);
      } catch (error) {
        grade = {
          taskId: task.id,
          trial,
          passed: false,
          state: {
            passed: false,
            requiredCovered: [],
            missing: stateChanges(task.before, task.after),
            allowedExtras: [],
            unexpected: [],
          },
          forbiddenUsed: [],
          unofferedUsed: [],
          exactMismatch: [],
          criteria: [{ id: "agent.completed", pass: false }],
        };
        if (error instanceof Error && error.message)
          grade.criteria.push({ id: `agent.error`, pass: false });
      }
      grades.push(grade);
      const result = emptyTrial(task.id, trial);
      result.status = grade.passed ? "passed" : "failed";
      result.category = grade.passed ? null : "agent";
      result.reason = grade.passed ? null : failureReason(grade);
      result.criteria = grade.criteria;
      result.evidence = {
        state: grade.state,
        forbiddenUsed: grade.forbiddenUsed,
        unofferedUsed: grade.unofferedUsed,
        exactMismatch: grade.exactMismatch,
      };
      result.latencyMs = Date.now() - started;
      result.toolCalls = toolsUsed.length;
      trials.push(result);
    }
  }
  return { grades, trials, reliability: passAtK(trials, k) };
}
