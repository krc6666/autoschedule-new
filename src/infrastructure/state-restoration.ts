import { isLatePriorityKind } from "../domain/reviews/late-priority-policy";
import { normalizeFlightPlanConfirmations } from "../domain/flights/flight-plan-review";
import {
  validateFlightIdentities,
  validateFlightIdentityReferences,
} from "../domain/flights/flight-identities";
import { groupFlightReferenceNumbers } from "../domain/flights/group-flight-references";
import type { FlightIdentity } from "../model";
import { normalizeFlightSeasonOverrides } from "../domain/flights/configured-flight-positions";
import { normalizeSupervisorAssignments } from "../domain/assignments/schedule-adjustment";
import { restoreManualCountEvidence } from "./manual-count-evidence";
import { normalizeFlightLeaderCoverageHistory } from "../domain/rules/flight-leader-coverage";
import { normalizeScheduleSettings } from "../domain/rules/schedule-settings";
import { removeUnavailableStaffAssignments } from "../domain/kernel/schedule-state";
import {
  BUILTIN_STAFF_STATUSES,
  normalizeLeaveTypes,
} from "../domain/staff-status";
import { normalizeAttendanceIntervals } from "../domain/statistics/attendance-intervals";
import { normalizeHalfRestSelections } from "../domain/records/half-rest-selections";
import type {
  AppState,
  Assignment,
  DutyRosterOverride,
  Flight,
  FlightTemplate,
  GroupWorkspace,
  HistoryRecord,
  LatePriorityFrequencyAdjustment,
  OrdinaryPriorityFrequencyAdjustment,
  PositionRule,
  ScheduleSettings,
  SharedScheduleData,
  Staff,
  WeeklyFlightPlanEntry,
} from "../model";
import {
  SCHEDULING_RULES,
  type SchedulingDecision,
  type SchedulingDecisionOutcome,
  type SchedulingRuleId,
} from "../domain/rules/schedule-rule-contract";
import { orderPositionRules } from "../utils";
import {
  normalizeLatePriorityFlightNumber,
  normalizeLatePriorityPositionReference,
} from "../domain/reviews/late-priority-policy";
import { latePriorityFlightScopeCandidates } from "../domain/statistics/late-priority-flight-scope";
import {
  createEmptyWeeklyFlightPlans,
  replaceWeeklyFlightPlan,
} from "../domain/flights/weekly-flight-plan";
import { mergeLatePriorityFrequencyAdjustments } from "../domain/statistics/late-priority-frequency-adjustment";
import { mergeOrdinaryPriorityFrequencyAdjustments } from "../domain/statistics/ordinary-priority-frequency-adjustment";
import {
  isPriorityRotationPosition,
  normalizeOrdinaryPriorityPositions,
} from "../domain/reviews/position-rotation-policy";
import { airlineCode } from "../domain/rules/airline-rotation";
import { scheduleRuleFingerprint } from "../domain/rules/schedule-rule-fingerprint";
import { normalizeTime } from "../domain/shared/time";
import { migrateLegacySupervisorFillConfiguration } from "../domain/coverage/supervisor-fill-configuration";
import { clearActiveSchedule } from "../domain/kernel/schedule-lifecycle";
import {
  addMissingRuleFlightTemplates,
  addMissingTemplatePositionRules,
} from "../domain/flights/template-position-rules";

type PersistedSettings = Partial<ScheduleSettings>;
type PersistedAppState = Record<string, unknown> & {
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
};

function restoreLatePriorityFrequencyAdjustments(
  value: unknown
): LatePriorityFrequencyAdjustment[] {
  if (!Array.isArray(value)) return [];
  return mergeLatePriorityFrequencyAdjustments(
    value
      .flatMap((item): LatePriorityFrequencyAdjustment[] => {
        if (
          !isRecord(item) ||
          !/^\d{4}-\d{2}$/.test(String(item.month)) ||
          typeof item.staffId !== "string" ||
          typeof item.flightNo !== "string" ||
          !isLatePriorityKind(String(item.kind)) ||
          typeof item.delta !== "number" ||
          !Number.isFinite(item.delta)
        )
          return [];
        return [
          {
            month: String(item.month),
            staffId: item.staffId,
            flightNo: normalizeLatePriorityFlightNumber(item.flightNo),
            kind: item.kind as LatePriorityFrequencyAdjustment["kind"],
            delta: Math.trunc(item.delta),
            resetBaseline:
              typeof item.resetBaseline === "number" &&
              Number.isFinite(item.resetBaseline) &&
              item.resetBaseline > 0
                ? Math.trunc(item.resetBaseline)
                : undefined,
          },
        ];
      })
      .filter((item) => item.delta !== 0 || (item.resetBaseline ?? 0) > 0)
  );
}

function restoreOrdinaryPriorityFrequencyAdjustments(
  value: unknown
): OrdinaryPriorityFrequencyAdjustment[] {
  if (!Array.isArray(value)) return [];
  return mergeOrdinaryPriorityFrequencyAdjustments(
    value.flatMap((item): OrdinaryPriorityFrequencyAdjustment[] => {
      if (
        !isRecord(item) ||
        !/^\d{4}-\d{2}$/.test(String(item.month)) ||
        typeof item.staffId !== "string" ||
        typeof item.airlineCode !== "string" ||
        typeof item.position !== "string" ||
        typeof item.delta !== "number" ||
        !Number.isFinite(item.delta)
      )
        return [];
      return [
        {
          month: String(item.month),
          staffId: item.staffId,
          airlineCode: item.airlineCode,
          position: item.position,
          delta: Math.trunc(item.delta),
          resetBaseline:
            typeof item.resetBaseline === "number" &&
            Number.isFinite(item.resetBaseline) &&
            item.resetBaseline > 0
              ? Math.trunc(item.resetBaseline)
              : undefined,
        },
      ];
    })
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isPersistedState(value: unknown): value is PersistedAppState {
  if (!isRecord(value)) return false;
  return (
    value.version === 1 ||
    value.version === 2 ||
    value.version === 3 ||
    value.version === 4 ||
    value.version === 5 ||
    value.version === 6 ||
    value.version === 7 ||
    value.version === 8 ||
    value.version === 9 ||
    value.version === 10 ||
    value.version === 11 ||
    value.version === 12
  );
}

function restoredCollection<T>(
  value: unknown,
  fallback: T[],
  restore: (items: unknown[]) => T[]
): T[] {
  return Array.isArray(value) ? restore(value) : fallback;
}

function migrateSettings(
  value: unknown,
  version: number,
  fallback: ScheduleSettings,
  positionRules: readonly PositionRule[]
): ScheduleSettings {
  const persistedSettings = isRecord(value) ? (value as PersistedSettings) : {};
  const migrated = { ...fallback, ...persistedSettings };
  if (version < 7 && Array.isArray(migrated.crossFlightPriorityPolicies)) {
    migrated.crossFlightPriorityPolicies =
      migrated.crossFlightPriorityPolicies.map((item) => {
        const record: Record<string, unknown> = isRecord(item) ? item : {};
        return {
          id: String(record.id ?? ""),
          enabled: record.enabled !== false,
          flightNo: String(record.flightNo ?? ""),
          staffIds: [],
        };
      });
  }
  Reflect.deleteProperty(migrated, "highLoadTransitionMode");
  Reflect.deleteProperty(migrated, "rollingLoadMode");
  Reflect.deleteProperty(migrated, "lateShiftRecoveryMode");
  Reflect.deleteProperty(migrated, "nextDayLateMaxFatigue");
  if (version < 3 && Array.isArray(migrated.dutyPositionPriorities)) {
    migrated.dutyPositionPriorities = migrated.dutyPositionPriorities.map(
      (item) =>
        String(item.flightNo ?? "")
          .trim()
          .toUpperCase() === "TR121" &&
        String(item.positionKeyword ?? "").trim() === "一号"
          ? { ...item, id: "duty-priority-tr121-h02", positionKeyword: "H02" }
          : item
    );
  }
  if (version < 4) {
    migrated.latePriorityFlightNumbers =
      latePriorityFlightScopeCandidates(positionRules);
  }
  if (version < 8) {
    migrated.ordinaryPriorityPositions = normalizeOrdinaryPriorityPositions(
      positionRules.filter(isPriorityRotationPosition).map((rule) => ({
        airlineCode: airlineCode(rule.flightNo),
        position: rule.name.trim(),
      }))
    );
  }
  return normalizeScheduleSettings(migrated, fallback);
}

const STAFF_STATUSES = new Set<Staff["status"]>(BUILTIN_STAFF_STATUSES);

function restoreLeaveTypes(
  value: unknown,
  staff: readonly Staff[],
  issues: StateRestorationIssue[]
): AppState["leaveTypes"] {
  const types = normalizeLeaveTypes(value);
  if (
    value !== undefined &&
    (!Array.isArray(value) || types.length !== value.length)
  )
    issues.push({
      collection: "leaveTypes",
      reason: "部分休假类别数据无效，未恢复这些类别；原人员休假限制保留",
    });
  const ids = new Set(types.map((item) => item.id));
  for (const person of staff) {
    if (person.leaveTypeId && !ids.has(person.leaveTypeId))
      issues.push({
        collection: "staff",
        reason: "人员引用的休假类别缺失，已保留人员及休假限制，请重新选择类别",
      });
  }
  return types;
}

function restoreStaff(value: unknown[]): Staff[] {
  return value.flatMap((item): Staff[] => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.nightShift !== "boolean" ||
      !STAFF_STATUSES.has(item.status as Staff["status"]) ||
      typeof item.remark !== "string"
    )
      return [];
    const staffType = item.staffType === "行政支援" ? "行政支援" : "常规";
    return [
      {
        id: item.id,
        name: item.name,
        staffType,
        teamLeader: staffType === "行政支援" ? false : Boolean(item.teamLeader),
        flightLeaderQualified: item.flightLeaderQualified === true,
        cxPreflightQualified:
          staffType === "行政支援" ? false : Boolean(item.cxPreflightQualified),
        dutyQualified:
          staffType === "行政支援" ? false : item.dutyQualified !== false,
        standbyQualified:
          staffType === "行政支援" ? false : item.standbyQualified !== false,
        nightShift: item.nightShift,
        status:
          typeof item.leaveTypeId === "string" && item.leaveTypeId
            ? "休假"
            : (item.status as Staff["status"]),
        ...(typeof item.leaveTypeId === "string" && item.leaveTypeId
          ? { leaveTypeId: item.leaveTypeId }
          : {}),
        remark: item.remark,
      },
    ];
  });
}

function restoreFlights(value: unknown[]): Flight[] {
  return value.flatMap((item): Flight[] => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.flightNo !== "string" ||
      typeof item.startTime !== "string" ||
      typeof item.endTime !== "string" ||
      typeof item.bookedPassengers !== "number" ||
      !Number.isFinite(item.bookedPassengers) ||
      !Array.isArray(item.positions) ||
      !item.positions.every((position) => typeof position === "string") ||
      typeof item.remark !== "string"
    )
      return [];
    return [
      {
        id: item.id,
        flightNo: item.flightNo,
        startTime: item.startTime,
        endTime: item.endTime,
        bookedPassengers: item.bookedPassengers,
        positions: item.positions,
        remark: item.remark,
      },
    ];
  });
}

function restoreTemplates(value: unknown[]): FlightTemplate[] {
  return value.flatMap((item): FlightTemplate[] => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.flightNo !== "string" ||
      typeof item.startTime !== "string" ||
      typeof item.endTime !== "string" ||
      !Array.isArray(item.positions) ||
      !item.positions.every((position) => typeof position === "string") ||
      typeof item.remark !== "string"
    )
      return [];
    return [
      {
        id: item.id,
        flightNo: item.flightNo,
        startTime: item.startTime,
        endTime: item.endTime,
        positions: item.positions,
        remark: item.remark,
      },
    ];
  });
}

function restoreWeeklyFlightPlans(value: unknown): WeeklyFlightPlanEntry[] {
  if (!Array.isArray(value)) return createEmptyWeeklyFlightPlans();
  return value.reduce<WeeklyFlightPlanEntry[]>((plans, item) => {
    if (
      !isRecord(item) ||
      !Number.isInteger(item.weekday) ||
      Number(item.weekday) < 1 ||
      Number(item.weekday) > 7 ||
      !Array.isArray(item.flightNos) ||
      !item.flightNos.every((flightNo) => typeof flightNo === "string")
    )
      return plans;
    return replaceWeeklyFlightPlan(
      plans,
      Number(item.weekday) as WeeklyFlightPlanEntry["weekday"],
      item.flightNos as string[]
    );
  }, createEmptyWeeklyFlightPlans());
}

type PersistedPositionCategory = PositionRule["category"] | "督导" | "督导补位";
const POSITION_CATEGORIES = new Set<PersistedPositionCategory>([
  "常规",
  "引导",
  "机动督导",
  "督导补位",
  "督导",
  "分流",
  "行政支援",
]);

function restorePositionRules(
  value: unknown[],
  resetMobileSupervisors: boolean
): PositionRule[] {
  const restored = value.flatMap((item): PositionRule[] => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.flightNo !== "string" ||
      typeof item.name !== "string" ||
      !POSITION_CATEGORIES.has(item.category as PersistedPositionCategory) ||
      typeof item.remark !== "string" ||
      !Array.isArray(item.qualifiedStaffIds) ||
      !item.qualifiedStaffIds.every((staffId) => typeof staffId === "string") ||
      typeof item.fatiguePoints !== "number" ||
      !Number.isFinite(item.fatiguePoints)
    )
      return [];
    const persistedCategory = item.category as PersistedPositionCategory;
    const category =
      persistedCategory === "督导补位" ||
      persistedCategory === "督导" ||
      (resetMobileSupervisors && persistedCategory === "机动督导")
        ? ("常规" as const)
        : persistedCategory;
    const coverageRole =
      persistedCategory === "督导补位" ||
      item.coverageRole === "supervisor-fill"
        ? ("supervisor-fill" as const)
        : ("none" as const);
    return [
      {
        id: item.id,
        flightNo: item.flightNo,
        name: item.name,
        category,
        coverageRole,
        remark: item.remark,
        qualifiedStaffIds: item.qualifiedStaffIds,
        manual: persistedCategory === "督导补位" ? false : Boolean(item.manual),
        fatiguePoints: item.fatiguePoints,
        minPassengers: Number(item.minPassengers) || 0,
        earlyReleaseMinutes: Number(item.earlyReleaseMinutes) || 0,
      },
    ];
  });
  return orderPositionRules(restored);
}

function restoreHistory(value: unknown[]): HistoryRecord[] {
  return value.flatMap((item): HistoryRecord[] => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.date !== "string" ||
      typeof item.flightNo !== "string" ||
      typeof item.position !== "string" ||
      typeof item.staffId !== "string" ||
      typeof item.staffName !== "string" ||
      typeof item.startTime !== "string" ||
      typeof item.endTime !== "string" ||
      typeof item.workHours !== "number" ||
      !Number.isFinite(item.workHours) ||
      typeof item.fatiguePoints !== "number" ||
      !Number.isFinite(item.fatiguePoints) ||
      typeof item.remark !== "string"
    )
      return [];
    const historyCoverage =
      item.historyCoverage === "complete" ||
      item.historyCoverage === "late-priority-only"
        ? item.historyCoverage
        : undefined;
    const flightCutoffTime =
      typeof item.flightCutoffTime === "string"
        ? normalizeTime(item.flightCutoffTime)
        : "";
    const flightStartTime =
      typeof item.flightStartTime === "string"
        ? normalizeTime(item.flightStartTime)
        : "";
    const attendanceIntervals = normalizeAttendanceIntervals(
      item.attendanceIntervals
    );
    return [
      {
        id: item.id,
        date: item.date,
        flightNo: item.flightNo,
        position: item.position,
        staffId: item.staffId,
        staffName: item.staffName,
        startTime: item.startTime,
        endTime: item.endTime,
        ...(flightCutoffTime ? { flightCutoffTime } : {}),
        ...(flightStartTime ? { flightStartTime } : {}),
        ...(attendanceIntervals ? { attendanceIntervals } : {}),
        workHours: item.workHours,
        fatiguePoints: item.fatiguePoints,
        remark: item.remark,
        ...(historyCoverage ? { historyCoverage } : {}),
        ...(item.teamLeaderGapFill === true
          ? { teamLeaderGapFill: true as const }
          : {}),
        ...(item.guideMode === "independent"
          ? { guideMode: "independent" as const }
          : {}),
        ...(item.manualGuideReuse === true
          ? { manualGuideReuse: true as const }
          : {}),
        ...restoreManualCountEvidence(item),
      },
    ];
  });
}

function migrateLegacyHistoryMetadata(
  history: HistoryRecord[],
  positionRules: readonly PositionRule[]
): HistoryRecord[] {
  return history.map((record) => {
    if (!record.id.startsWith("legacy-history-")) return record;
    const rule = positionRules.find(
      (candidate) =>
        normalizeLatePriorityFlightNumber(candidate.flightNo) ===
          normalizeLatePriorityFlightNumber(record.flightNo) &&
        normalizeLatePriorityPositionReference(candidate.name) ===
          normalizeLatePriorityPositionReference(record.position)
    );
    return {
      ...record,
      historyCoverage: "late-priority-only" as const,
      ...(rule
        ? {
            remark: rule.remark,
            fatiguePoints: rule.fatiguePoints,
          }
        : {}),
    };
  });
}

const SCHEDULING_DECISION_OUTCOMES = new Set<SchedulingDecisionOutcome>([
  "selected",
  "blocked",
  "fallback",
  "preserved",
]);
const SCHEDULING_RULE_BY_ID = new Map(
  SCHEDULING_RULES.map((definition) => [definition.id, definition])
);

function validDecision(value: unknown): value is SchedulingDecision {
  if (
    !isRecord(value) ||
    typeof value.ruleId !== "string" ||
    typeof value.message !== "string"
  )
    return false;
  const definition = SCHEDULING_RULE_BY_ID.get(
    value.ruleId as SchedulingRuleId
  );
  return Boolean(
    definition &&
    value.stage === definition.stage &&
    SCHEDULING_DECISION_OUTCOMES.has(value.outcome as SchedulingDecisionOutcome)
  );
}

const ASSIGNMENT_STATUSES = new Set<Assignment["status"]>([
  "assigned",
  "unfilled",
  "manual",
]);

export interface StateRestorationIssue {
  readonly collection: string;
  readonly index?: number;
  readonly reason: string;
}

export interface StateRestorationReport {
  readonly issues: readonly StateRestorationIssue[];
}

let lastRestorationReport: StateRestorationReport = { issues: [] };

export function getLastRestorationReport(): StateRestorationReport {
  return lastRestorationReport;
}

export function clearLastRestorationReport(): void {
  lastRestorationReport = { issues: [] };
}

export function recordRestorationIssue(reason: string): void {
  lastRestorationReport = {
    issues: [...lastRestorationReport.issues, { collection: "state", reason }],
  };
}

function restoredAssignment(value: unknown): Assignment | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.flightId !== "string" ||
    typeof value.flightNo !== "string" ||
    !(
      value.positionRuleId === null || typeof value.positionRuleId === "string"
    ) ||
    typeof value.position !== "string" ||
    !(value.staffId === null || typeof value.staffId === "string") ||
    typeof value.staffName !== "string" ||
    typeof value.startTime !== "string" ||
    typeof value.endTime !== "string" ||
    typeof value.workHours !== "number" ||
    !Number.isFinite(value.workHours) ||
    typeof value.fatiguePoints !== "number" ||
    !Number.isFinite(value.fatiguePoints) ||
    typeof value.remark !== "string" ||
    !ASSIGNMENT_STATUSES.has(value.status as Assignment["status"])
  )
    return null;
  const assignment: Assignment = {
    id: value.id,
    flightId: value.flightId,
    flightNo: value.flightNo,
    positionRuleId: value.positionRuleId,
    position: value.position,
    staffId: value.staffId,
    staffName: value.staffName,
    startTime: value.startTime,
    endTime: value.endTime,
    workHours: value.workHours,
    fatiguePoints: value.fatiguePoints,
    remark: value.remark,
    manualRemark:
      typeof value.manualRemark === "string" ? value.manualRemark : "",
    status: value.status as Assignment["status"],
  };
  if (Array.isArray(value.systemNotes)) {
    assignment.systemNotes = value.systemNotes.map(String).filter(Boolean);
  }
  if (isRecord(value.vacancyEvidence)) {
    const reason = value.vacancyEvidence.reason;
    const blockers = value.vacancyEvidence.blockers;
    if (
      (reason === "daily-flight-count-balance" ||
        reason === "no-qualified-candidate") &&
      Array.isArray(blockers) &&
      blockers.every((item) => typeof item === "string")
    ) {
      assignment.vacancyEvidence = { reason, blockers: [...blockers] };
    }
  }
  if (Array.isArray(value.decisionTrace)) {
    assignment.decisionTrace = value.decisionTrace.filter(validDecision);
  }
  if (assignment.decisionTrace?.length && isRecord(value.decisionEvidence)) {
    const scheduleRunId = value.decisionEvidence.scheduleRunId;
    const ruleFingerprint = value.decisionEvidence.ruleFingerprint;
    if (
      typeof scheduleRunId === "string" &&
      typeof ruleFingerprint === "string"
    )
      assignment.decisionEvidence = { scheduleRunId, ruleFingerprint };
  }
  Object.assign(assignment, restoreManualCountEvidence(value));
  const supervisorSourceAssignmentId =
    typeof value.supervisorSourceAssignmentId === "string"
      ? value.supervisorSourceAssignmentId
      : typeof value.supervisorCoverSourceAssignmentId === "string"
        ? value.supervisorCoverSourceAssignmentId
        : undefined;
  if (supervisorSourceAssignmentId)
    assignment.supervisorSourceAssignmentId = supervisorSourceAssignmentId;
  if (typeof value.supervisorFillRuleId === "string")
    assignment.supervisorFillRuleId = value.supervisorFillRuleId;
  if (value.teamLeaderGapFill === true) assignment.teamLeaderGapFill = true;
  if (value.guideMode === "independent") assignment.guideMode = "independent";
  if (value.layoutGroup === "primary" || value.layoutGroup === "bottom")
    assignment.layoutGroup = value.layoutGroup;
  if (
    typeof value.layoutIndex === "number" &&
    Number.isFinite(value.layoutIndex)
  )
    assignment.layoutIndex = value.layoutIndex;
  return assignment;
}

function restoreAssignments(
  next: AppState,
  value: unknown[],
  issues: StateRestorationIssue[]
): Assignment[] {
  const administrativePositions = new Set(
    next.positionRules
      .filter((rule) => rule.category === "行政支援")
      .map((rule) => `${rule.flightNo}\u0000${rule.name.trim()}`)
  );
  return value.flatMap((raw, index) => {
    const assignment = restoredAssignment(raw);
    if (!assignment) {
      issues.push({
        collection: "assignments",
        index,
        reason: "字段缺失或类型无效",
      });
      return [];
    }
    if (assignment.layoutGroup) return [assignment];
    if (!assignment.positionRuleId) {
      issues.push({
        collection: "assignments",
        index,
        reason: "缺少岗位规则标识",
      });
      return [];
    }
    const rule = next.positionRules.find(
      (item) =>
        item.id === assignment.positionRuleId &&
        item.flightNo === assignment.flightNo
    );
    if (!rule) {
      issues.push({
        collection: "assignments",
        index,
        reason: "找不到对应的岗位规则",
      });
      return [];
    }
    if (!next.settings.adminSupportEnabled && rule.category === "行政支援") {
      issues.push({
        collection: "assignments",
        index,
        reason: "行政支援模式未启用",
      });
      return [];
    }
    if (
      next.settings.adminSupportEnabled &&
      rule.category !== "行政支援" &&
      administrativePositions.has(`${rule.flightNo}\u0000${rule.name.trim()}`)
    ) {
      issues.push({
        collection: "assignments",
        index,
        reason: "同名行政支援岗位替换了普通岗位",
      });
      return [];
    }
    return [assignment];
  });
}

function restoreDutyRosterOverrides(value: unknown[]): DutyRosterOverride[] {
  return value.flatMap((item): DutyRosterOverride[] => {
    if (!isRecord(item) || !/^\d{4}-\d{2}-\d{2}$/.test(String(item.date)))
      return [];
    const standbyStaffIds = Array.isArray(item.standbyStaffIds)
      ? item.standbyStaffIds
      : [];
    return [
      {
        date: String(item.date),
        cxPreflightStaffId: item.cxPreflightStaffId
          ? String(item.cxPreflightStaffId)
          : null,
        dutyStaffId: item.dutyStaffId ? String(item.dutyStaffId) : null,
        standbyStaffIds: [
          standbyStaffIds[0] ? String(standbyStaffIds[0]) : null,
          standbyStaffIds[1] ? String(standbyStaffIds[1]) : null,
        ],
      },
    ];
  });
}

function emptyGroupWorkspace(
  positionRules: readonly PositionRule[],
  settings: ScheduleSettings
): GroupWorkspace {
  return {
    flightSeasonOverrides: {},
    flightPlanConfirmations: [],
    halfRestSelections: [],
    leaveTypes: [],
    flights: [],
    staff: [],
    positionRules: structuredClone([...positionRules]),
    settings: structuredClone(settings),
    history: [],
    dutyRosterOverrides: [],
    latePriorityFrequencyAdjustments: [],
    ordinaryPriorityFrequencyAdjustments: [],
    assignments: [],
    activeScheduleDate: null,
    schedulePolicyStale: false,
  };
}

function groupWorkspaceFromState(state: AppState): GroupWorkspace {
  return {
    flightSeasonOverrides: normalizeFlightSeasonOverrides(
      state.flightSeasonOverrides
    ),
    flightPlanConfirmations: normalizeFlightPlanConfirmations(
      state.flightPlanConfirmations
    ),
    halfRestSelections: structuredClone(state.halfRestSelections ?? []),
    ...(state.flightLeaderCoverageHistory === undefined
      ? {}
      : {
          flightLeaderCoverageHistory: normalizeFlightLeaderCoverageHistory(
            state.flightLeaderCoverageHistory
          ),
        }),
    leaveTypes: structuredClone(state.leaveTypes),
    flights: structuredClone(state.flights),
    staff: structuredClone(state.staff),
    positionRules: structuredClone(state.positionRules),
    settings: structuredClone(state.settings),
    history: structuredClone(state.history),
    dutyRosterOverrides: structuredClone(state.dutyRosterOverrides),
    latePriorityFrequencyAdjustments: structuredClone(
      state.latePriorityFrequencyAdjustments
    ),
    ordinaryPriorityFrequencyAdjustments: structuredClone(
      state.ordinaryPriorityFrequencyAdjustments
    ),
    assignments: structuredClone(state.assignments),
    activeScheduleDate: state.activeScheduleDate,
    schedulePolicyStale: state.schedulePolicyStale,
    scheduleRuleFingerprint: state.scheduleRuleFingerprint,
  };
}

function sharedScheduleDataFromState(state: AppState): SharedScheduleData {
  return {
    flightIdentities: structuredClone(state.shared.flightIdentities ?? []),
    flightIdentitySchemaVersion: 1,
    templates: structuredClone(state.templates),
    weeklyFlightPlans: structuredClone(state.weeklyFlightPlans),
  };
}

function restoreGroupWorkspace(
  value: unknown,
  fallback: GroupWorkspace,
  base: AppState,
  issues: StateRestorationIssue[],
  persistedVersion: number
): GroupWorkspace {
  if (!isRecord(value)) return structuredClone(fallback);
  const staff = restoredCollection(value.staff, fallback.staff, restoreStaff);
  const leaveTypes = restoreLeaveTypes(value.leaveTypes, staff, issues);
  const flights = restoredCollection(
    value.flights,
    fallback.flights,
    restoreFlights
  );
  const positionRules =
    persistedVersion >= 9 && Array.isArray(value.positionRules)
      ? restorePositionRules(value.positionRules, false)
      : structuredClone(fallback.positionRules);
  const settings =
    persistedVersion >= 9 && isRecord(value.settings)
      ? migrateSettings(
          value.settings,
          persistedVersion,
          fallback.settings,
          positionRules
        )
      : structuredClone(fallback.settings);
  if (persistedVersion < 12)
    migrateLegacySupervisorFillConfiguration(
      positionRules,
      settings.mobileSupervisorFillRules
    );
  else
    positionRules.forEach((position) => {
      delete position.coverageRole;
    });
  const history = migrateLegacyHistoryMetadata(
    restoredCollection(value.history, fallback.history, restoreHistory),
    positionRules
  );
  const workspaceState = {
    ...base,
    flightSeasonOverrides: normalizeFlightSeasonOverrides(
      value.flightSeasonOverrides
    ),
    leaveTypes,
    flights,
    staff,
    positionRules,
    settings,
    history,
    assignments: [],
  };
  const rawAssignments = Array.isArray(value.assignments)
    ? value.assignments
    : [];
  const assignments = restoreAssignments(
    workspaceState,
    rawAssignments,
    issues
  );
  const activeScheduleDate =
    value.activeScheduleDate === null ||
    typeof value.activeScheduleDate === "string"
      ? value.activeScheduleDate
      : fallback.activeScheduleDate;
  let schedulePolicyStale =
    typeof value.schedulePolicyStale === "boolean"
      ? value.schedulePolicyStale
      : fallback.schedulePolicyStale;
  let savedRuleFingerprint =
    typeof value.scheduleRuleFingerprint === "string"
      ? value.scheduleRuleFingerprint
      : undefined;
  if (assignments.length) {
    const currentFingerprint = scheduleRuleFingerprint(workspaceState);
    schedulePolicyStale =
      schedulePolicyStale ||
      !savedRuleFingerprint ||
      savedRuleFingerprint !== currentFingerprint;
  } else {
    savedRuleFingerprint = undefined;
  }
  return {
    leaveTypes,
    flightSeasonOverrides: normalizeFlightSeasonOverrides(
      value.flightSeasonOverrides
    ),
    flightPlanConfirmations: normalizeFlightPlanConfirmations(
      value.flightPlanConfirmations
    ),
    halfRestSelections: normalizeHalfRestSelections(value.halfRestSelections),
    ...(value.flightLeaderCoverageHistory === undefined
      ? {}
      : {
          flightLeaderCoverageHistory: normalizeFlightLeaderCoverageHistory(
            value.flightLeaderCoverageHistory
          ),
        }),
    flights,
    staff,
    positionRules,
    settings,
    history,
    dutyRosterOverrides: restoredCollection(
      value.dutyRosterOverrides,
      fallback.dutyRosterOverrides,
      restoreDutyRosterOverrides
    ),
    latePriorityFrequencyAdjustments: restoreLatePriorityFrequencyAdjustments(
      value.latePriorityFrequencyAdjustments
    ),
    ordinaryPriorityFrequencyAdjustments:
      restoreOrdinaryPriorityFrequencyAdjustments(
        value.ordinaryPriorityFrequencyAdjustments
      ),
    assignments,
    activeScheduleDate,
    schedulePolicyStale,
    scheduleRuleFingerprint: savedRuleFingerprint,
  };
}

function projectActiveGroup(next: AppState): void {
  const active = next.groups[next.activeGroupId];
  if (!active) {
    next.activeGroupId = "A";
    return projectActiveGroup(next);
  }
  next.flights = active.flights;
  next.staff = active.staff;
  next.flightPlanConfirmations = active.flightPlanConfirmations ?? [];
  next.flightSeasonOverrides = active.flightSeasonOverrides ?? {};
  next.halfRestSelections = active.halfRestSelections;
  if (active.flightLeaderCoverageHistory !== undefined)
    next.flightLeaderCoverageHistory = active.flightLeaderCoverageHistory;
  else delete next.flightLeaderCoverageHistory;
  next.leaveTypes = active.leaveTypes;
  next.positionRules = active.positionRules;
  next.settings = active.settings;
  next.history = active.history;
  next.dutyRosterOverrides = active.dutyRosterOverrides;
  next.latePriorityFrequencyAdjustments =
    active.latePriorityFrequencyAdjustments;
  next.ordinaryPriorityFrequencyAdjustments =
    active.ordinaryPriorityFrequencyAdjustments;
  next.assignments = active.assignments;
  next.activeScheduleDate = active.activeScheduleDate;
  next.schedulePolicyStale = active.schedulePolicyStale;
  next.scheduleRuleFingerprint = active.scheduleRuleFingerprint;
}

export function restorePersistedState(
  value: unknown,
  fallback: AppState
): AppState | null {
  const issues: StateRestorationIssue[] = [];
  lastRestorationReport = { issues };
  if (!isPersistedState(value)) {
    issues.push({
      collection: "state",
      reason: "根对象缺失或版本不受支持",
    });
    return null;
  }
  const identities = isRecord(value.shared)
    ? value.shared.flightIdentities
    : undefined;
  if (
    isRecord(value.shared) &&
    value.shared.flightIdentitySchemaVersion !== undefined &&
    value.shared.flightIdentitySchemaVersion !== 1
  ) {
    issues.push({
      collection: "state",
      reason: "航班档案版本不受支持，未载入",
    });
    return null;
  }
  const identityErrors = validateFlightIdentities(identities ?? []);
  if (identityErrors.length) {
    issues.push({ collection: "state", reason: identityErrors.join("；") });
    return null;
  }
  const positionRules = restoredCollection(
    value.positionRules,
    fallback.positionRules,
    (items) => restorePositionRules(items, value.version === 1)
  );
  const restoredHistory = migrateLegacyHistoryMetadata(
    restoredCollection(value.history, fallback.history, restoreHistory),
    positionRules
  );
  const next: AppState = {
    version: 12,
    shared: {
      ...structuredClone(fallback.shared),
      flightIdentities: structuredClone(identities ?? []) as FlightIdentity[],
    },
    groups: structuredClone(fallback.groups),
    activeGroupId: "A",
    leaveTypes: [],
    staff: restoredCollection(value.staff, fallback.staff, restoreStaff),
    flights: restoredCollection(
      value.flights,
      fallback.flights,
      restoreFlights
    ),
    templates: restoredCollection(
      value.templates,
      fallback.templates,
      restoreTemplates
    ),
    weeklyFlightPlans:
      value.version < 5
        ? createEmptyWeeklyFlightPlans()
        : restoreWeeklyFlightPlans(value.weeklyFlightPlans),
    positionRules,
    history: restoredHistory,
    dutyRosterOverrides: restoredCollection(
      value.dutyRosterOverrides,
      fallback.dutyRosterOverrides,
      restoreDutyRosterOverrides
    ),
    latePriorityFrequencyAdjustments: restoreLatePriorityFrequencyAdjustments(
      value.latePriorityFrequencyAdjustments
    ),
    ordinaryPriorityFrequencyAdjustments:
      restoreOrdinaryPriorityFrequencyAdjustments(
        value.ordinaryPriorityFrequencyAdjustments
      ),
    assignments: [],
    flightSeasonOverrides: normalizeFlightSeasonOverrides(
      value.flightSeasonOverrides
    ),
    flightPlanConfirmations: normalizeFlightPlanConfirmations(
      value.flightPlanConfirmations
    ),
    halfRestSelections: normalizeHalfRestSelections(value.halfRestSelections),
    activeScheduleDate:
      value.activeScheduleDate === null ||
      typeof value.activeScheduleDate === "string"
        ? value.activeScheduleDate
        : fallback.activeScheduleDate,
    ...(value.flightLeaderCoverageHistory === undefined
      ? {}
      : {
          flightLeaderCoverageHistory: normalizeFlightLeaderCoverageHistory(
            value.flightLeaderCoverageHistory
          ),
        }),
    schedulePolicyStale:
      typeof value.schedulePolicyStale === "boolean"
        ? value.schedulePolicyStale
        : fallback.schedulePolicyStale,
    scheduleRuleFingerprint:
      typeof value.scheduleRuleFingerprint === "string"
        ? value.scheduleRuleFingerprint
        : undefined,
    settings: migrateSettings(
      value.settings,
      value.version,
      fallback.settings,
      positionRules
    ),
    updatedAt:
      typeof value.updatedAt === "string"
        ? value.updatedAt
        : fallback.updatedAt,
  };
  next.leaveTypes = restoreLeaveTypes(value.leaveTypes, next.staff, issues);
  if (value.version < 12)
    migrateLegacySupervisorFillConfiguration(
      next.positionRules,
      next.settings.mobileSupervisorFillRules
    );
  else
    next.positionRules.forEach((position) => {
      delete position.coverageRole;
    });
  try {
    const persistedAssignments = Array.isArray(value.assignments)
      ? value.assignments
      : fallback.assignments;
    const hadPersistedAssignments = persistedAssignments.length > 0;
    next.assignments = restoreAssignments(next, persistedAssignments, issues);
    const beforeUnavailableRemoval = next.assignments.length;
    removeUnavailableStaffAssignments(next);
    if (next.assignments.length < beforeUnavailableRemoval) {
      issues.push({
        collection: "assignments",
        reason: `${beforeUnavailableRemoval - next.assignments.length} 条记录因人员不可用未恢复`,
      });
    }
    normalizeSupervisorAssignments(next);
    if (hadPersistedAssignments && !next.assignments.length) {
      next.activeScheduleDate = null;
      next.schedulePolicyStale = false;
      next.scheduleRuleFingerprint = undefined;
    } else if (next.assignments.length) {
      const currentFingerprint = scheduleRuleFingerprint(next);
      next.schedulePolicyStale =
        next.schedulePolicyStale ||
        !next.scheduleRuleFingerprint ||
        next.scheduleRuleFingerprint !== currentFingerprint;
    }
  } catch (error) {
    issues.push({
      collection: "state",
      reason: `整体恢复失败：${error instanceof Error ? error.message : String(error)}`,
    });
    next.assignments = [];
    next.activeScheduleDate = null;
    next.schedulePolicyStale = false;
    next.scheduleRuleFingerprint = undefined;
  }
  if (!next.assignments.length) {
    next.scheduleRuleFingerprint = undefined;
  }
  next.shared = sharedScheduleDataFromState(next);
  if (value.version >= 6 && isRecord(value.groups)) {
    const persistedActiveGroup = value.activeGroupId === "B" ? "B" : "A";
    const legacyWorkspace = emptyGroupWorkspace(
      next.positionRules,
      next.settings
    );
    const groupA =
      persistedActiveGroup === "A"
        ? groupWorkspaceFromState(next)
        : restoreGroupWorkspace(
            value.groups.A,
            value.version >= 9 ? fallback.groups.A : legacyWorkspace,
            next,
            issues,
            value.version
          );
    const groupB = restoreGroupWorkspace(
      value.groups.B,
      value.version >= 9 ? fallback.groups.B : legacyWorkspace,
      next,
      issues,
      value.version
    );
    next.groups = { A: groupA, B: groupB };
    next.activeGroupId = persistedActiveGroup;
    projectActiveGroup(next);
  } else {
    next.groups = {
      A: groupWorkspaceFromState(next),
      B: emptyGroupWorkspace(next.positionRules, next.settings),
    };
    next.activeGroupId = "A";
  }
  if (value.version < 10) {
    let addedPositionRules = false;
    for (const groupId of ["A", "B"] as const) {
      const group = next.groups[groupId];
      const result = addMissingTemplatePositionRules(
        group.positionRules,
        next.templates
      );
      if (!result.added) continue;
      group.positionRules = result.rules;
      clearActiveSchedule(group);
      addedPositionRules = true;
    }
    if (addedPositionRules) projectActiveGroup(next);
  }
  if (value.version < 11) {
    const allPositionRules = [
      ...next.groups.A.positionRules,
      ...next.groups.B.positionRules,
    ];
    const result = addMissingRuleFlightTemplates(
      next.templates,
      allPositionRules,
      allPositionRules,
      [...next.flights, ...next.groups.A.flights, ...next.groups.B.flights]
    );
    if (result.added.length) {
      next.templates = result.templates;
      next.shared.templates = result.templates;
      let addedPositionRules = false;
      for (const groupId of ["A", "B"] as const) {
        const group = next.groups[groupId];
        const groupResult = addMissingTemplatePositionRules(
          group.positionRules,
          result.added
        );
        if (!groupResult.added) continue;
        group.positionRules = orderPositionRules(groupResult.rules);
        clearActiveSchedule(group);
        addedPositionRules = true;
      }
      if (addedPositionRules) projectActiveGroup(next);
    }
  }
  const referenceErrors = validateFlightIdentityReferences(next, [
    ...groupFlightReferenceNumbers([], next.settings),
    ...next.latePriorityFrequencyAdjustments.map((a) => a.flightNo),
    ...Object.values(next.groups).flatMap((group) => [
      ...groupFlightReferenceNumbers([], group.settings),
      ...group.latePriorityFrequencyAdjustments.map((a) => a.flightNo),
    ]),
  ]);
  if (referenceErrors.length) {
    issues.push({ collection: "state", reason: referenceErrors.join("；") });
    return null;
  }
  return next;
}
