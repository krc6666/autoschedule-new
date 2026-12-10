import type { FlightPlanReviewSummary } from "../domain/flights/flight-plan-review";
import type {
  ScheduleProgressStage,
  ScheduleProgressStep,
} from "../domain/kernel/schedule-progress";
import type { ScheduleProgressOutcome } from "../ui/projections/schedule-progress-tasks";
import type { FlightPlanReconciliation } from "../domain/flights/flight-plan-reconciliation";
import type { DutyRosterImportPreview } from "../infrastructure/duty-roster-excel";
import type { WorkbookImport } from "../infrastructure/excel";
import type { LegacyScheduleImportPreview } from "../infrastructure/legacy-schedule-excel";
import type { OnlineFlight } from "../infrastructure/flight-query";
import type {
  AppSection,
  IsoWeekday,
  ScheduleGroupId,
  StaffStatusSelection,
} from "../model";
import type { ManualSwapAnalysis } from "../domain/reviews/manual-swap-analysis";
import type { FlightSelectionCandidate } from "../domain/flights/next-workday-flight-plan";
import type { LatePriorityCountsImportPreview } from "../infrastructure/late-priority-counts-excel";
import type { HalfRestMode } from "../domain/shared/schedule-run-preferences";
import type { TeamLeaderGapFillPreview } from "../domain/coverage/team-leader-gap-fill";
import type {
  HistoryImportSummary,
  WeeklyPlanImportPreview,
} from "./workbook-actions";
import type { DutyRosterAssignment } from "../domain/duty-roster/roster";
import type { ScheduleFailureDetails } from "../domain/shared/schedule-failure-details";
import type { PolicyEditingView } from "./policy-editing-session";

export type ApplicationDialog =
  | {
      kind: "temporary-designations";
      date: string;
      groupId: ScheduleGroupId;
      requests: import("../domain/rules/temporary-designations").TemporaryDesignation[];
      planning: boolean;
      error: string;
      preview: {
        fingerprint: string;
        result: import("../model").ScheduleResult;
      } | null;
    }
  | { kind: "templates" }
  | {
      kind: "schedule-preflight";
      adminSupportEnabled: boolean;
      date: string;
      groupId: ScheduleGroupId;
      candidates: FlightSelectionCandidate[];
      selectedIds: string[];
      staffStatuses: Record<string, StaffStatusSelection>;
      dutyRoster?: DutyRosterAssignment;
    }
  | {
      kind: "reschedule-flight-picker";
      adminSupportEnabled: boolean;
      date: string;
      groupId: ScheduleGroupId;
      candidates: FlightSelectionCandidate[];
      selectedIds: string[];
      staffStatuses?: Record<string, StaffStatusSelection>;
      dutyRoster?: DutyRosterAssignment;
    }
  | {
      kind: "next-workday-flight-picker";
      adminSupportEnabled: boolean;
      date: string;
      sourceDate: string;
      groupId: ScheduleGroupId;
      weekday: IsoWeekday;
      candidates: FlightSelectionCandidate[];
      selectedIds: string[];
      staffStatuses: Record<string, StaffStatusSelection>;
      dutyRoster?: DutyRosterAssignment;
    }
  | { kind: "qualification"; positionRuleId: string }
  | {
      kind: "flight-query";
      date: string;
      loading: boolean;
      reconciliation: FlightPlanReconciliation<OnlineFlight> | null;
      fetchedAt: string;
      error: string;
    }
  | { kind: "duty-roster-import"; preview: DutyRosterImportPreview }
  | {
      kind: "late-priority-counts-import";
      preview: LatePriorityCountsImportPreview;
    }
  | {
      kind: "legacy-schedule-import";
      date: string;
      preview: LegacyScheduleImportPreview;
    }
  | {
      kind: "workbook-import";
      mode: "all" | "config" | "history";
      imported: WorkbookImport;
      recognized: string;
      warnings: string[];
      changedConfig: boolean;
      flightPlanReview?: FlightPlanReviewSummary[];
      sharedTemplatesAvailable: boolean;
      replaceSharedTemplates: boolean;
      restoreFlightConfiguration?: boolean;
      restoreErrors?: string[];
      restoreDefaults?: string[];
      weeklyPlanPreview?: WeeklyPlanImportPreview;
      historySummary?: HistoryImportSummary;
    }
  | {
      kind: "swap-analysis";
      sourceAssignmentId: string;
      targetAssignmentId: string | null;
      analysis: ManualSwapAnalysis | null;
    }
  | {
      kind: "team-leader-gap-fill";
      selectedTeamLeaderId: string;
      selectedVacancyAssignmentIds: string[];
      planning: boolean;
      preview: TeamLeaderGapFillPreview | null;
      reasons: string[];
    };

export interface ApplicationToast {
  details?: ScheduleFailureDetails & {
    date: string;
    vacancies?: readonly {
      assignmentId: string;
      label: string;
      reasons: readonly string[];
    }[];
  };
  id: number;
  message: string;
  tone: "success" | "danger" | "warning";
}

export interface ScheduleProgressView {
  outcome: ScheduleProgressOutcome;
  visible: boolean;
  stage: ScheduleProgressStage;
  percent: number;
  steps: readonly ScheduleProgressStep[];
  canAdoptCurrentResult: boolean;
}

export interface ApplicationViewState {
  policyEditing?: PolicyEditingView;
  flightIdentityEditing?: import("./flight-identity-editing-session").FlightIdentityEditingView;
  policyQuery?: string;
  section: AppSection;
  date: string;
  zoom: number;
  cellSize?: number;
  halfRestStaffIds: string[];
  halfRestModes: Record<string, HalfRestMode>;
  historyEditDate?: string | null;
  dialog: ApplicationDialog | null;
  toast: ApplicationToast | null;
  /** True only during the session immediately after restoring a saved schedule. */
  restoredScheduleNotice?: boolean;
  progress: ScheduleProgressView;
}
