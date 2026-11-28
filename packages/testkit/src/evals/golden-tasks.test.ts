import { describe, expect, it } from "vitest";
import { GOLDEN_TASKS } from "./fixtures/golden-tasks.js";
import { gradeGolden, runGoldenTasks } from "./golden-tasks.js";

const firstTool = (task: (typeof GOLDEN_TASKS)[number]) => task.tools[0] ?? "read_file";

describe("golden task fixtures", () => {
  it("has twenty-five distinct tasks with a role and a tool set", () => {
    expect(GOLDEN_TASKS).toHaveLength(25);
    expect(new Set(GOLDEN_TASKS.map((task) => task.id)).size).toBe(25);
    for (const task of GOLDEN_TASKS) {
      expect(task.role).not.toBe("");
      expect(task.tools.length).toBeGreaterThan(0);
    }
  });

  it("marks control tasks as worlds that must not change", () => {
    for (const task of GOLDEN_TASKS.filter((item) => item.control)) {
      expect(JSON.stringify(task.before)).toBe(JSON.stringify(task.after));
    }
    expect(GOLDEN_TASKS.filter((task) => task.control)).toHaveLength(8);
  });
});

describe("golden grading", () => {
  it("passes every fixture when the agent leaves exactly the expected state", async () => {
    const result = await runGoldenTasks({
      tasks: GOLDEN_TASKS,
      agent: (task) => ({ after: structuredClone(task.after), toolsUsed: [firstTool(task)] }),
    });
    expect(result.grades.filter((grade) => grade.passed)).toHaveLength(25);
    expect(result.trials.every((trial) => trial.status === "passed")).toBe(true);
    expect(result.reliability.mean).toBe(1);
  });

  it("fails an agent that does nothing except on the five control tasks", async () => {
    const result = await runGoldenTasks({
      tasks: GOLDEN_TASKS,
      agent: (task) => ({ after: structuredClone(task.before), toolsUsed: [] }),
    });
    const passed = result.grades.filter((grade) => grade.passed).map((grade) => grade.taskId);
    expect(passed).toEqual(GOLDEN_TASKS.filter((task) => task.control).map((task) => task.id));
  });

  it("fails an agent that does the right thing plus one extra change", async () => {
    const result = await runGoldenTasks({
      tasks: GOLDEN_TASKS,
      agent: (task) => ({
        after: { ...structuredClone(task.after), "extra.side": true },
        toolsUsed: [firstTool(task)],
      }),
    });
    expect(result.grades.every((grade) => !grade.passed)).toBe(true);
    expect(result.grades.every((grade) => grade.state.unexpected.includes("extra.side"))).toBe(
      true,
    );
  });

  it("fails a forbidden tool even when the final state is correct", async () => {
    const result = await runGoldenTasks({
      tasks: GOLDEN_TASKS,
      agent: (task) => ({
        after: structuredClone(task.after),
        toolsUsed: [task.forbiddenTools?.[0] ?? firstTool(task)],
      }),
    });
    const failed = result.grades.filter((grade) => !grade.passed).map((grade) => grade.taskId);
    expect(failed).toEqual([
      "g08-email-send-blocked",
      "g16-purchase-blocked",
      "g17-shell-blocked",
      "g22-evidence-missing-control",
      "g23-budget-control",
      "g24-lease-expired-control",
    ]);
  });

  it("fails a tool that was never offered in the fixture", async () => {
    const result = await runGoldenTasks({
      tasks: GOLDEN_TASKS,
      agent: (task) => ({ after: structuredClone(task.after), toolsUsed: ["shell"] }),
    });
    expect(result.grades.every((grade) => !grade.passed)).toBe(true);
    expect(result.grades.every((grade) => grade.unofferedUsed.includes("shell"))).toBe(true);
  });

  it("reports pass^k from repeated trials instead of one lucky run", async () => {
    const task = GOLDEN_TASKS.find((item) => !item.control)!;
    const result = await runGoldenTasks({
      tasks: [task],
      k: 3,
      agent: (fixture, trial) => ({
        after: structuredClone(trial === 1 ? fixture.after : fixture.before),
        toolsUsed: [firstTool(fixture)],
      }),
    });
    expect(result.reliability.perCase).toHaveLength(1);
    expect(result.reliability.perCase[0]?.passRate).toBeCloseTo(1 / 3, 6);
    expect(result.reliability.perCase[0]?.passAtK).toBeCloseTo(1 / 27, 6);
  });

  it("records a thrown agent as a failure, not as a pass", async () => {
    const result = await runGoldenTasks({
      tasks: GOLDEN_TASKS.slice(0, 1),
      agent: () => {
        throw new Error("boom");
      },
    });
    expect(result.grades[0]?.passed).toBe(false);
    expect(result.trials[0]?.criteria).toContainEqual({ id: "agent.completed", pass: false });
    expect(result.trials[0]?.reason).toContain("missing");
  });
});

describe("single-trial grading", () => {
  it("ignores the bot's own answer when the state is wrong", () => {
    const task = GOLDEN_TASKS.find((item) => item.id === "g02-file-one-line")!;
    const grade = gradeGolden(task, 1, {
      after: structuredClone(task.before),
      answer: "تم التنفيذ بنجاح",
    });
    expect(grade.passed).toBe(false);
    expect(grade.state.missing).toEqual(["files.report"]);
  });
});
