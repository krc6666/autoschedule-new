import type {
  LexicographicObjective,
  SolverProblem,
} from "../../domain/solver/solver-port";

interface ObjectiveTiming {
  index: number;
  id: string;
  elapsedMs: number;
  status: string;
}

/** Per-run observations only. Never supplies deadlines or scheduling decisions. */
export function createSolverTimingDiagnostics(problem: SolverProblem) {
  const startedAt = performance.now();
  const objectiveTimings: ObjectiveTiming[] = [];
  let initializationMs = 0;
  let objectiveStartedAt = startedAt;
  let current: ObjectiveTiming | undefined;
  const elapsed = (since: number) =>
    Math.max(0, Math.round(performance.now() - since));

  return {
    initialized() {
      initializationMs = elapsed(startedAt);
    },
    startObjective(objective: LexicographicObjective, index: number) {
      objectiveStartedAt = performance.now();
      current = {
        index: index + 1,
        id: objective.id,
        elapsedMs: 0,
        status: "not-started",
      };
      objectiveTimings.push(current);
    },
    finishObjective(status: string) {
      if (!current) return;
      current.elapsedMs = elapsed(objectiveStartedAt);
      current.status = status;
    },
    report(message: string, completed: ReadonlyMap<string, number>) {
      const completedRequiredObjectives = problem.objectives.filter(
        (objective) =>
          objective.optimality !== "best-effort" && completed.has(objective.id)
      ).length;
      return `${message}\n求解诊断：${JSON.stringify({
        strategy: problem.strategy,
        budgetMs: problem.timeoutMs,
        elapsedMs: elapsed(startedAt),
        initializationMs,
        variables: problem.variables.length,
        constraints: problem.constraints.length,
        objectives: problem.objectives.length,
        completedObjectives: completed.size,
        completedRequiredObjectives,
        stoppedAtObjective: current && { index: current.index, id: current.id },
        objectiveTimings,
      })}`;
    },
  };
}
