import type { Assignment } from "../../model";
import type { AssignmentTask } from "../flights/schedule-tasks";
import type { LexicographicObjective } from "../solver/solver-port";

export const TEMPORARY_DESIGNATION_RULE_ID = "temporary-designation";
export interface TemporaryDesignation {
  flightId: string;
  positionRuleId: string;
  staffId: string;
}
export interface DatedTemporaryDesignations {
  date: string;
  assignments: readonly TemporaryDesignation[];
}
export function normalizeTemporaryDesignations(
  input?: DatedTemporaryDesignations
): DatedTemporaryDesignations | undefined {
  if (!input) return undefined;
  const unique = new Map<string, TemporaryDesignation>();
  for (const item of input.assignments) {
    const value = {
      flightId: item.flightId.trim(),
      positionRuleId: item.positionRuleId.trim(),
      staffId: item.staffId.trim(),
    };
    if (!value.flightId || !value.positionRuleId || !value.staffId)
      throw new Error("临时指定必须选择航班、岗位和人员");
    const key = JSON.stringify([value.flightId, value.positionRuleId]);
    if (unique.has(key) && unique.get(key)!.staffId !== value.staffId)
      throw new Error("同一个岗位不能同时指定两个人");
    unique.set(key, value);
  }
  return { date: input.date, assignments: [...unique.values()] };
}
export function designatedStaffId(
  requests: readonly TemporaryDesignation[],
  task: AssignmentTask
): string | undefined {
  return requests.find(
    (r) => r.flightId === task.flight.id && r.positionRuleId === task.rule.id
  )?.staffId;
}
export function matchesTemporaryDesignation(
  request: TemporaryDesignation,
  row: Assignment
): boolean {
  return (
    row.flightId === request.flightId &&
    row.positionRuleId === request.positionRuleId &&
    row.staffId === request.staffId &&
    row.status === "assigned"
  );
}
export function fulfilledTemporaryDesignations(
  requests: readonly TemporaryDesignation[],
  assignments: readonly Assignment[]
): TemporaryDesignation[] {
  return requests.filter((r) =>
    assignments.some((a) => matchesTemporaryDesignation(r, a))
  );
}
export function temporaryDesignationObjectives(
  requests: readonly TemporaryDesignation[],
  choices: readonly {
    id: string;
    task: AssignmentTask;
    person: { id: string };
  }[]
): LexicographicObjective[] {
  if (!requests.length) return [];
  return [
    {
      id: TEMPORARY_DESIGNATION_RULE_ID,
      direction: "maximize",
      terms: choices
        .filter((c) => designatedStaffId(requests, c.task) === c.person.id)
        .map((c) => ({ variableId: c.id, coefficient: 1 })),
    },
  ];
}
export function temporaryDesignationViolations(
  preserved: readonly TemporaryDesignation[],
  assignments: readonly Assignment[]
): string[] {
  return preserved
    .filter(
      (r) =>
        assignments.filter((a) => matchesTemporaryDesignation(r, a)).length !==
        1
    )
    .map(() => "后续调整改变了已落实的当天临时指定，保留调整前的安排");
}
