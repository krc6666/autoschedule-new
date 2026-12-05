import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SolverProblem } from "../../src/domain/solver/solver-port";

const native = vi.hoisted(() => ({
  clockMs: 0,
  startupMs: 15,
  results: [] as Array<{ status: "optimal" | "timelimit"; elapsedMs: number }>,
  instances: [] as Array<{
    setParam: ReturnType<typeof vi.fn>;
    free: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("@autoschedule/highs-ts", () => ({
  HiGHS: {
    create: vi.fn(async () => {
      native.clockMs += native.startupMs;
      const instance = {
        passModel: vi.fn(),
        addRows: vi.fn(),
        setSolutionValues: vi.fn(),
        zeroAllClocks: vi.fn(),
        setParam: vi.fn(),
        passLinearObjectives: vi.fn(),
        clearLinearObjectives: vi.fn(),
        free: vi.fn(),
        getSolutionValues: vi.fn(() => Float64Array.from([1, 0, 0])),
        solve: vi.fn(async () => {
          const next = native.results.shift()!;
          native.clockMs += next.elapsedMs;
          return { status: next.status, solutionStatus: "feasible", mipGap: 0 };
        }),
      };
      native.instances.push(instance);
      return instance;
    }),
  },
}));

import { HighsSolver } from "../../src/infrastructure/solver/highs-solver";

beforeEach(() => {
  native.clockMs = 0;
  native.startupMs = 15;
  native.results.length = 0;
  native.instances.length = 0;
  vi.spyOn(performance, "now").mockImplementation(() => native.clockMs);
  vi.spyOn(Date, "now").mockImplementation(() => 1_000 + native.clockMs);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function problem(): SolverProblem {
  return {
    strategy: "native-lexicographic",
    variables: [
      { id: "private-person-choice" },
      { id: "second" },
      { id: "third" },
    ],
    constraints: [
      {
        id: "private-config-row",
        terms: [{ variableId: "private-person-choice", coefficient: 1 }],
        lowerBound: 0,
      },
    ],
    objectives: [
      {
        id: "coverage",
        direction: "maximize",
        terms: [{ variableId: "private-person-choice", coefficient: 1 }],
      },
      {
        id: "fairness",
        direction: "maximize",
        terms: [{ variableId: "second", coefficient: 1 }],
      },
    ],
    timeoutMs: 100,
  };
}

function trace(diagnostic: string | undefined) {
  expect(diagnostic).toContain("求解诊断：");
  return JSON.parse(diagnostic!.split("求解诊断：")[1]!) as {
    budgetMs: number;
    elapsedMs: number;
    initializationMs: number;
    variables: number;
    constraints: number;
    objectives: number;
    completedObjectives: number;
    completedRequiredObjectives: number;
    stoppedAtObjective: { index: number; id: string };
    objectiveTimings: Array<{
      index: number;
      id: string;
      elapsedMs: number;
      status: string;
    }>;
  };
}

it("records the exact required timeout target and per-objective elapsed time without model contents", async () => {
  native.results.push(
    { status: "optimal", elapsedMs: 10 },
    { status: "timelimit", elapsedMs: 75 }
  );
  const result = await new HighsSolver().solve(problem());
  expect(result.termination).toBe("timed-out");
  expect(result.selectedVariableIds.size).toBe(0);
  expect(trace(result.diagnostic)).toMatchObject({
    budgetMs: 100,
    elapsedMs: 100,
    initializationMs: 15,
    variables: 3,
    constraints: 1,
    objectives: 2,
    completedObjectives: 1,
    completedRequiredObjectives: 1,
    stoppedAtObjective: { index: 2, id: "fairness" },
    objectiveTimings: [
      { index: 1, id: "coverage", elapsedMs: 10, status: "optimal" },
      { index: 2, id: "fairness", elapsedMs: 75, status: "timelimit" },
    ],
  });
  expect(result.diagnostic).not.toMatch(
    /private-person-choice|private-config-row/
  );
  expect(
    native.instances[0]!.setParam.mock.calls.filter(
      ([key]) => key === "time_limit"
    )
  ).toEqual([
    ["time_limit", 0.085],
    ["time_limit", 0.075],
  ]);
  expect(native.instances[0]!.free).toHaveBeenCalledOnce();
});

it("reports a target not started after the shared deadline is exhausted", async () => {
  native.results.push({ status: "optimal", elapsedMs: 85 });
  const result = await new HighsSolver().solve(problem());
  expect(result.termination).toBe("timed-out");
  expect(trace(result.diagnostic)).toMatchObject({
    completedObjectives: 1,
    stoppedAtObjective: { index: 2, id: "fairness" },
    objectiveTimings: [
      { id: "coverage", status: "optimal", elapsedMs: 85 },
      { id: "fairness", status: "not-started", elapsedMs: 0 },
    ],
  });
});

it("distinguishes conditional skips and bound-proven completion from actual solves", async () => {
  const input = problem();
  input.objectives = [
    input.objectives[0],
    {
      id: "conditional",
      direction: "maximize",
      terms: [{ variableId: "second", coefficient: 1 }],
      solveOnlyWhen: { objectiveId: "coverage", equals: 0 },
    },
    {
      id: "bound",
      direction: "minimize",
      terms: [{ variableId: "second", coefficient: 1 }],
    },
    input.objectives[1]!,
  ];
  native.results.push(
    { status: "optimal", elapsedMs: 10 },
    { status: "timelimit", elapsedMs: 75 }
  );
  const result = await new HighsSolver().solve(input);
  expect(trace(result.diagnostic)).toMatchObject({
    completedObjectives: 2,
    completedRequiredObjectives: 2,
    stoppedAtObjective: { index: 4, id: "fairness" },
    objectiveTimings: [
      { id: "coverage", status: "optimal", elapsedMs: 10 },
      { id: "conditional", status: "condition-skipped", elapsedMs: 0 },
      { id: "bound", status: "bound-optimal", elapsedMs: 0 },
      { id: "fairness", status: "timelimit", elapsedMs: 75 },
    ],
  });
});

it("isolates timing across repeated runs on the same adapter", async () => {
  const solver = new HighsSolver();
  native.results.push({ status: "timelimit", elapsedMs: 85 });
  const first = await solver.solve(problem());
  native.results.push({ status: "timelimit", elapsedMs: 20 });
  const second = await solver.solve(problem());
  expect(trace(first.diagnostic).elapsedMs).toBe(100);
  expect(trace(second.diagnostic)).toMatchObject({
    elapsedMs: 35,
    completedObjectives: 0,
  });
  expect(trace(second.diagnostic).objectiveTimings).toHaveLength(1);
});

it("reports slow solver initialization before any objective is solved", async () => {
  native.startupMs = 120;
  const result = await new HighsSolver().solve(problem());
  expect(result.termination).toBe("timed-out");
  expect(trace(result.diagnostic)).toMatchObject({
    initializationMs: 120,
    elapsedMs: 120,
    completedObjectives: 0,
    stoppedAtObjective: { index: 1, id: "coverage" },
    objectiveTimings: [{ status: "not-started", elapsedMs: 0 }],
  });
  expect(native.instances[0]!.setParam).not.toHaveBeenCalled();
});

it("carries actual adapter diagnostics through the real kernel and worker error boundary", async () => {
  const { createSchedulingScenario } =
    await import("../helpers/scheduling-scenario");
  const { presentScheduleFailure } =
    await import("../../src/app/schedule-failure-presentation");
  const worker = {
    onmessage: null as ((event: MessageEvent) => Promise<void>) | null,
    postMessage: vi.fn(),
  };
  vi.stubGlobal("self", worker);
  await import("../../src/schedule.worker");
  native.results.push({ status: "timelimit", elapsedMs: 149_985 });
  await worker.onmessage!(
    new MessageEvent("message", {
      data: {
        state: createSchedulingScenario(),
        date: "2026-12-09",
        preferences: { halfRestStaffIds: [] },
      },
    })
  );
  const message = worker.postMessage.mock.calls
    .map(([message]) => message)
    .find((message) => message.type === "error");
  expect(message).toBeDefined();
  const presented = presentScheduleFailure(
    new Error(`Worker 运行失败：${message.message}`)
  );
  expect(presented.details.code).toBe("calculation-timeout");
  expect(message.message).toContain("模型生成耗时：");
  expect(trace(message.message)).toMatchObject({
    elapsedMs: 150_000,
    completedObjectives: 0,
    stoppedAtObjective: { index: 1 },
    objectiveTimings: [{ status: "timelimit", elapsedMs: 149_985 }],
  });
  expect(JSON.stringify(presented.details.diagnosticMessages)).toContain(
    "求解诊断："
  );
  expect(presented.summary).toBe("计算时间太长，尚未完成排班");
});
