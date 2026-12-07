import type { FlightPlanReviewSummary } from "../domain/flights/flight-plan-review";
import type { DutyRosterImportPreview } from "../infrastructure/duty-roster-excel";
import type { AppState } from "../model";
import type { LegacyScheduleImportPreview } from "../infrastructure/legacy-schedule-excel";
import {
  applyWorkbookImport,
  type HistoryImportSummary,
  type WeeklyPlanImportPreview,
  validateDutyRosterImport,
} from "./workbook-actions";
import type { WorkbookImport } from "../infrastructure/excel";

export type WorkbookImportMode =
  "all" | "config" | "history" | "duty-roster" | "late-priority-counts";

export type PreparedWorkbookImport =
  | { kind: "duty-roster"; preview: DutyRosterImportPreview }
  | {
      kind: "legacy-schedule";
      preview: LegacyScheduleImportPreview;
    }
  | {
      kind: "workbook";
      recognized: string;
      warnings: string[];
      changedConfig: boolean;
      restoreFlightConfiguration: boolean;
      restoreErrors?: string[];
      restoreDefaults?: string[];
      imported: WorkbookImport;
      weeklyPlanPreview?: WeeklyPlanImportPreview;
      flightPlanReview?: FlightPlanReviewSummary[];
      sharedTemplatesAvailable: boolean;
      historySummary?: HistoryImportSummary;
    };

export async function prepareWorkbookImport(
  state: AppState,
  file: File,
  mode: WorkbookImportMode,
  dutyRosterReferenceDate: string
): Promise<PreparedWorkbookImport> {
  if (mode === "late-priority-counts")
    throw new Error("末班重点岗位次数使用专用导入入口");
  if (mode === "duty-roster") {
    const { importDutyRosterWorkbook } =
      await import("../infrastructure/duty-roster-excel");
    const parsed = await importDutyRosterWorkbook(
      file,
      state.staff,
      dutyRosterReferenceDate
    );
    return {
      kind: "duty-roster",
      preview: validateDutyRosterImport(parsed),
    };
  }
  const { importWorkbook } = await import("../infrastructure/excel");
  const imported = await importWorkbook(file, state.staff, {
    leaveTypes: state.leaveTypes,
    legacySchedule: {
      targetDate: dutyRosterReferenceDate,
      latePriorityOnly: true,
      latePriorityFlightNumbers: state.settings.latePriorityFlightNumbers,
      latePriorityPositions: state.settings.latePriorityPositions,
      priorityPositionRoles: state.settings.priorityPositionRoles,
      flightIdentities: state.shared.flightIdentities,
      positionRules: state.positionRules,
      lateShiftEndTime: state.settings.lateShiftEndTime,
    },
  });
  if (imported.legacySchedule?.recognizedSheets)
    return { kind: "legacy-schedule", preview: imported.legacySchedule };
  const restoreFlightConfiguration =
    mode !== "history" &&
    imported.templates !== undefined &&
    (imported.staff !== undefined || imported.positionRules !== undefined);
  const applied = applyWorkbookImport(state, imported, mode, {
    restoreFlightConfiguration,
  });
  return {
    kind: "workbook",
    imported,
    weeklyPlanPreview: applied.weeklyPlanPreview,
    sharedTemplatesAvailable:
      mode !== "history" &&
      (imported.templates !== undefined ||
        (imported.flights !== undefined && imported.templates === undefined)),
    recognized: applied.recognized,
    changedConfig: applied.changedConfig,
    restoreFlightConfiguration,
    restoreErrors: applied.errors,
    restoreDefaults: applied.restoreDefaults,
    historySummary: applied.historySummary,
    flightPlanReview: applied.flightPlanReview,
    warnings: [
      ...imported.warnings,
      ...(applied.errors?.map((error) => `导入的班表未写入：${error}`) ?? []),
    ],
  };
}
