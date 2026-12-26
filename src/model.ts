import type { SchedulingDecision } from "./domain/rules/schedule-rule-contract";
import type {
  AirlineMixPolicy,
  CrossWorkdayQualificationReservation,
  CrossFlightPriorityPolicy,
  DutyPositionPriority,
  LateShiftRecoveryPositionRule,
  MobileSupervisorCoverageRule,
  MobileSupervisorFillRule,
  NextWorkdayRecoveryTarget,
  PositionTransitionPolicy,
  SameFlightStaffExclusion,
  TeamLeaderGapFillPositionPolicy,
} from "./domain/rules/structured-policy-contract";
import type { LatePriorityFrequencyKind } from "./domain/reviews/late-priority-policy";

export type StaffStatus = "正常" | "病假" | "休假";
export type StaffStatusSelection = StaffStatus | `leave:${string}`;
export interface LeaveType {
  id: string;
  name: string;
  enabled: boolean;
}
export type StaffType = "常规" | "行政支援";

export interface Staff {
  id: string;
  name: string;
  staffType: StaffType;
  teamLeader: boolean;
  /** Missing in older data means false; this label grants no job qualification. */
  flightLeaderQualified?: boolean;
  cxPreflightQualified: boolean;
  dutyQualified: boolean;
  standbyQualified: boolean;
  nightShift: boolean;
  status: StaffStatus;
  leaveTypeId?: string;
  remark: string;
}

export interface Flight {
  id: string;
  flightNo: string;
  startTime: string;
  endTime: string;
  bookedPassengers: number;
  /** Transfer snapshot only; current-group positionRules own configured jobs. */
  positions: string[];
  remark: string;
}

export interface FlightTemplate extends Omit<
  Flight,
  "id" | "bookedPassengers"
> {
  id: string;
}

export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface WeeklyFlightPlanEntry {
  weekday: IsoWeekday;
  flightNos: string[];
}

export interface PositionRule {
  id: string;
  flightNo: string;
  name: string;
  category: "常规" | "引导" | "机动督导" | "分流" | "行政支援";
  /** Orthogonal coverage behavior; it does not replace the position category. */
  /** Legacy input only, consumed when migrating pre-v12 data/workbooks. */
  coverageRole?: "none" | "supervisor-fill";
  remark: string;
  qualifiedStaffIds: string[];
  manual: boolean;
  fatiguePoints: number;
  minPassengers: number;
  earlyReleaseMinutes: number;
}

export interface ManualCountEvidence {
  /** Explicit origin and layout of an archived, manually added position. */
  temporaryPosition?: {
    layoutGroup: "primary" | "bottom";
    layoutIndex?: number;
  };
  /** First occupant before a successful manual edit; display only, never workload. */
  countBaseline?: { staffId: string | null; staffName: string };
  manualOverrideWarnings?: Array<{ code: string; message: string }>;
  /** Uncombined remarks allow archive editing without duplicating old warnings. */
  assignmentRemarks?: { remark: string; manualRemark: string };
}

export interface GuideAssignmentEvidence {
  /** Explicit manual independent duty; absent means the original guide reuse. */
  guideMode?: "independent";
}

export interface HistoryRecord
  extends ManualCountEvidence, GuideAssignmentEvidence {
  id: string;
  date: string;
  flightNo: string;
  position: string;
  staffId: string;
  staffName: string;
  startTime: string;
  endTime: string;
  /** Original scheduled end of the source flight, before an early release. */
  flightCutoffTime?: string;
  flightStartTime?: string;
  /** Actual presence from reused roles, without adding workload history. */
  attendanceIntervals?: Array<{ startTime: string; endTime: string }>;
  workHours: number;
  fatiguePoints: number;
  remark: string;
  /** Whether this record represents a complete day or a scoped legacy import. */
  historyCoverage?: "complete" | "late-priority-only";
  /** True only for a team leader assignment confirmed through gap fill. */
  teamLeaderGapFill?: true;
  /** Manually selected same-flight guide reuse, retained for display only. */
  manualGuideReuse?: true;
}

export interface Assignment
  extends ManualCountEvidence, GuideAssignmentEvidence {
  id: string;
  flightId: string;
  flightNo: string;
  positionRuleId: string | null;
  position: string;
  staffId: string | null;
  staffName: string;
  startTime: string;
  endTime: string;
  workHours: number;
  fatiguePoints: number;
  remark: string;
  manualRemark: string;
  status: "assigned" | "unfilled" | "manual";
  systemNotes?: string[];
  vacancyEvidence?: {
    reason: "daily-flight-count-balance" | "no-qualified-candidate";
    blockers: string[];
  };
  decisionTrace?: SchedulingDecision[];
  /** Identifies the schedule run and rule snapshot behind decisionTrace. */
  decisionEvidence?: {
    scheduleRunId: string;
    ruleFingerprint: string;
  };
  supervisorSourceAssignmentId?: string;
  /** Structured relation used when a supervisor fills a configured target. */
  supervisorFillRuleId?: string;
  /** True only for a team leader assignment confirmed through gap fill. */
  teamLeaderGapFill?: true;
  layoutGroup?: "primary" | "bottom";
  layoutIndex?: number;
}

export interface DutyRosterOverride {
  date: string;
  cxPreflightStaffId: string | null;
  dutyStaffId: string | null;
  standbyStaffIds: [string | null, string | null];
}

export interface LatePriorityFrequencyAdjustment {
  month: string;
  staffId: string;
  flightNo: string;
  kind: LatePriorityFrequencyKind;
  delta: number;
  resetBaseline?: number;
}

export interface OrdinaryPriorityPosition {
  airlineCode: string;
  position: string;
}

export interface LatePriorityPosition {
  flightNo: string;
  position: string;
}

export type PriorityPositionRole =
  | "supervisor"
  | "number-one"
  | "declaration"
  | "delivery"
  | "charge-guide"
  | "separate";

export interface PriorityPositionRoleOverride {
  flightNo: string;
  position: string;
  role: PriorityPositionRole;
}

export interface OrdinaryPriorityFrequencyAdjustment {
  month: string;
  staffId: string;
  airlineCode: string;
  position: string;
  delta: number;
  resetBaseline?: number;
}

export interface ScheduleSettings {
  flightLeaderRequirements: Array<{ flightNo: string; minimum: number }>;
  flightLeaderCoverageEnabled: boolean;
  minimumFlightLeaders: number;
  airlineMixPolicies: AirlineMixPolicy[];
  sameFlightStaffExclusions: SameFlightStaffExclusion[];
  maxDailyHours: number;
  historyWindowDays: number;
  nightStart: string;
  nightEnd: string;
  consecutiveDayPenalty: number;
  adminSupportEnabled: boolean;
  highLoadProtectionEnabled: boolean;
  highLoadFatigueThreshold: number;
  highLoadRecoveryMinutes: number;
  remarkedPositionHighLoad: boolean;
  minimumRegularTransitionMinutes: number;
  positionTransitionPolicies: PositionTransitionPolicy[];
  rollingLoadProtectionEnabled: boolean;
  rollingLoadWindowMinutes: number;
  rollingLoadMaxFatigue: number;
  positionRotationEnabled: boolean;
  sameDayCrossFlightPriorityEnabled: boolean;
  dailyPrimaryPositionUniqueEnabled: boolean;
  ordinaryPriorityPositions: OrdinaryPriorityPosition[];
  tr121H02CooldownWorkdays: number;
  latePriorityFlightNumbers: string[];
  /** null preserves the old flight scope; an explicit list owns the exact jobs. */
  latePriorityPositions: LatePriorityPosition[] | null;
  /** Explicit statistical/rotation role; original remarks and recovery stay intact. */
  priorityPositionRoles: PriorityPositionRoleOverride[];
  /** Display scope only; null selects available MF/CX flights, [] clears it. */
  relaxedShiftFlightNumbers: string[] | null;
  lateShiftRecoveryEnabled: boolean;
  nextWorkdayRecoveryMode: "prefer" | "forbid";
  lateShiftEndTime: string;
  teamLeaderConcurrentSupervisionMaxOverlapMinutes: number;
  lateShiftRecoveryPositionRules: LateShiftRecoveryPositionRule[];
  nextWorkdayRecoveryTargets: NextWorkdayRecoveryTarget[];
  dutyFatiguePoints: number;
  dutyPositionPriorities: DutyPositionPriority[];
  mobileSupervisorCoverageRules: MobileSupervisorCoverageRule[];
  mobileSupervisorFillRules: MobileSupervisorFillRule[];
  crossWorkdayQualificationReservations: CrossWorkdayQualificationReservation[];
  crossFlightPriorityPolicies: CrossFlightPriorityPolicy[];
  teamLeaderGapFillPositionPolicies: TeamLeaderGapFillPositionPolicy[];
  earlyDepartureCutoffTime: string;
  earlyDepartureBalanceEnabled: boolean;
  /** Best-effort alternation of actual late-duty carriers across workdays. */
  lateAirlineRotationEnabled: boolean;
  earlyDepartureMaxDifference: number;
  afternoonRestBalanceEnabled: boolean;
  afternoonRestMaxDifference: number;
  morningStatsStartTime: string;
  morningStatsEndTime: string;
  afternoonRestStartTime: string;
  afternoonRestEndTime: string;
  eveningStatsStartTime: string;
  eveningStatsEndTime: string;
  workloadBalanceEnabled: boolean;
  dailyFlightCountBalanceExemptHalfRest: boolean;
  dailyFlightCountBalanceExemptTeamLeaders: boolean;
  maxWorkHoursDifference: number;
  maxTodayFatigueDifference: number;
}

export type ScheduleGroupId = "A" | "B";

/** A user's review of exact compared values, never a second flight catalogue. */
export interface FlightPlanConfirmation {
  kind: "new-flight" | "keep-current-time";
  flightNo: string;
  templateStartTime: string;
  templateEndTime: string;
  currentStartTime: string;
  currentEndTime: string;
}

/** Reusable flight planning facts shared by both groups. */
export interface FlightIdentity {
  /** Stable reference, independent of seasonal flight numbers. */
  id: string;
  displayName: string;
  aliases: Array<{
    flightNo: string;
    from?: string;
    until?: string;
    /** Explicit position version to inherit when this number has no own jobs. */
    positionSourceFlightNo?: string;
  }>;
}

export interface SharedScheduleData {
  /** Cloud write guard distinguishes a directory-aware client from old pages. */
  flightIdentitySchemaVersion?: 1;
  /** Missing in older workspaces; never infer relationships from similar names. */
  flightIdentities?: FlightIdentity[];
  templates: FlightTemplate[];
  weeklyFlightPlans: WeeklyFlightPlanEntry[];
}

export interface HalfRestSelection {
  date: string;
  modes: Record<
    string,
    import("./domain/shared/schedule-run-preferences").HalfRestMode
  >;
}

export interface FlightLeaderCoverageStatus {
  flightId: string;
  flightNo: string;
  required: number;
  actual: number;
}

/** Immutable counts at archive time; never inferred from today's personnel. */
export interface FlightLeaderCoverageHistory {
  date: string;
  flights: FlightLeaderCoverageStatus[];
}

/** Scheduling facts and configuration owned exclusively by one group. */
export interface GroupWorkspace {
  flightLeaderCoverageHistory?: FlightLeaderCoverageHistory[];
  /** Explicit seasonal choices; absent choices follow configured jobs. */
  flightSeasonOverrides?: Record<string, boolean>;
  flightPlanConfirmations?: FlightPlanConfirmation[];
  halfRestSelections: HalfRestSelection[];
  leaveTypes: LeaveType[];
  flights: Flight[];
  staff: Staff[];
  positionRules: PositionRule[];
  settings: ScheduleSettings;
  history: HistoryRecord[];
  dutyRosterOverrides: DutyRosterOverride[];
  latePriorityFrequencyAdjustments: LatePriorityFrequencyAdjustment[];
  ordinaryPriorityFrequencyAdjustments: OrdinaryPriorityFrequencyAdjustment[];
  assignments: Assignment[];
  activeScheduleDate: string | null;
  schedulePolicyStale: boolean;
  scheduleRuleFingerprint?: string;
}

export type GroupWorkspaces = Record<ScheduleGroupId, GroupWorkspace>;

export interface AppState {
  flightLeaderCoverageHistory?: FlightLeaderCoverageHistory[];
  flightSeasonOverrides?: Record<string, boolean>;
  flightPlanConfirmations?: FlightPlanConfirmation[];
  halfRestSelections: HalfRestSelection[];
  version: 12;
  /** Shared flight planning data and the two isolated group workspaces. */
  shared: SharedScheduleData;
  groups: GroupWorkspaces;
  activeGroupId: ScheduleGroupId;
  leaveTypes: LeaveType[];
  /**
   * Current-group projection consumed by existing scheduling and UI modules.
   * The store activates it from groups while templates and weekly plans stay shared.
   */
  staff: Staff[];
  flights: Flight[];
  templates: FlightTemplate[];
  weeklyFlightPlans: WeeklyFlightPlanEntry[];
  positionRules: PositionRule[];
  history: HistoryRecord[];
  dutyRosterOverrides: DutyRosterOverride[];
  latePriorityFrequencyAdjustments: LatePriorityFrequencyAdjustment[];
  ordinaryPriorityFrequencyAdjustments: OrdinaryPriorityFrequencyAdjustment[];
  assignments: Assignment[];
  activeScheduleDate: string | null;
  schedulePolicyStale: boolean;
  /** Fingerprint of the rule context used for the active generated schedule. */
  scheduleRuleFingerprint?: string;
  settings: ScheduleSettings;
  updatedAt: string;
}

export interface ScheduleResult {
  assignments: Assignment[];
  unfilledCount: number;
  warnings: string[];
  safetyCredential?: import("./domain/kernel/schedule-safety-credential").ScheduleSafetyCredential;
}

export type AppSection =
  | "overview"
  | "config"
  | "flights"
  | "schedule"
  | "policy"
  | "statistics"
  | "history"
  | "help";
