import type { SolverTermination } from "./solver-port";

export interface DailyScheduleFailureTiming {
  timeoutMs: number;
  remainingMs: number;
  diagnostic?: string;
}

export function dailyScheduleFailureMessage(
  termination: SolverTermination,
  diagnostics: readonly string[] = [],
  timing?: DailyScheduleFailureTiming
): string {
  if (termination === "timed-out")
    return [
      "当天排班计算超过允许时间（最长5分钟），请重试",
      ...diagnostics,
      ...(timing
        ? [
            `模型生成耗时：${Math.max(0, timing.timeoutMs - timing.remainingMs)}毫秒`,
            `整体模型预算：${timing.timeoutMs}毫秒`,
            ...(timing.remainingMs <= 0
              ? ["停止阶段：生成计算模型；求解器尚未启动"]
              : []),
            ...(timing.diagnostic ? [timing.diagnostic] : []),
          ]
        : []),
    ].join("\n");
  if (termination === "infeasible" && diagnostics.length)
    return `当天无法生成完整班表。${diagnostics.join(" ")}`;
  if (termination === "infeasible")
    return "当天无法生成完整班表，请检查人员状态、岗位资质、夜班能力、时间冲突和工时上限";
  return "当天排班计算未完成，请重试";
}
