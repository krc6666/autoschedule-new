import type { Assignment } from "../../model";
import type { ScheduleGenerationFacts } from "../shared/scheduling-facts";
import { activeFlightRules } from "../flights/schedule-position-rules";
import {
  shouldAutoAssign,
  type AssignmentTask,
} from "../flights/schedule-tasks";
import { diagnoseBaseAssignmentEligibility } from "../candidates/assignment-eligibility";
import { isAutomaticRegularStaff } from "../candidates/assignment-eligibility-facts";
import { evaluateAutomaticHardConstraints } from "../rules/built-in-rule-registry";
import {
  matchesTemporaryDesignation,
  type TemporaryDesignation,
} from "../rules/temporary-designations";

export function temporaryDesignationTasks(
  state: ScheduleGenerationFacts
): AssignmentTask[] {
  return state.flights.flatMap((flight) =>
    activeFlightRules(state, flight)
      .filter(
        (rule) =>
          rule.category !== "行政支援" &&
          shouldAutoAssign(
            flight,
            rule,
            state.settings.adminSupportEnabled,
            state
          )
      )
      .map((rule) => ({
        key: JSON.stringify([flight.id, rule.id]),
        flight,
        rule,
      }))
  );
}

export function temporaryDesignationCandidates(
  state: ScheduleGenerationFacts,
  task: AssignmentTask
) {
  return state.staff.filter(
    (person) =>
      isAutomaticRegularStaff(person) &&
      diagnoseBaseAssignmentEligibility(state, task.flight, task.rule, person)
        .eligible
  );
}

export function temporaryDesignationStatuses(
  state: ScheduleGenerationFacts,
  requests: readonly TemporaryDesignation[],
  assignments: readonly Assignment[]
) {
  const tasks = temporaryDesignationTasks(state);
  return requests.map((request) => {
    const task = tasks.find(
      (t) =>
        t.flight.id === request.flightId && t.rule.id === request.positionRuleId
    );
    const person = state.staff.find((p) => p.id === request.staffId);
    const fulfilled = assignments.some((a) =>
      matchesTemporaryDesignation(request, a)
    );
    const remaining = assignments.filter(
      (a) =>
        a.flightId !== request.flightId ||
        a.positionRuleId !== request.positionRuleId
    );
    const reasons = fulfilled
      ? []
      : !task
        ? ["当天岗位已删除或未启用，请重新选择"]
        : !person
          ? ["所选人员已不存在"]
          : evaluateAutomaticHardConstraints({
              state,
              assignments: remaining,
              flight: task.flight,
              rule: task.rule,
              person,
            }).violations.map((v) => `当前预览：${v.message}`);
    return {
      ...request,
      flightNo: task?.flight.flightNo ?? "原航班",
      position: task?.rule.name ?? "原岗位",
      staffName: person?.name ?? "原人员",
      fulfilled,
      reasons:
        fulfilled || reasons.length
          ? reasons
          : [
              "本次整体求解未落实该指定；仍须同时满足 KE166 特殊保障及其他硬限制。可调整指定后重新预览。",
            ],
    };
  });
}
