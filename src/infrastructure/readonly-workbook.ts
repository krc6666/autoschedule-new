import type { AppState } from "../model";
import { buildConfigWorkbook, buildScheduleWorkbook } from "./excel";

/** Historical records remain historical facts, even if today's rules no longer match. */
export function buildReadonlyScheduleWorkbook(model: AppState, date: string) {
  if (date === model.activeScheduleDate)
    return buildScheduleWorkbook(model, date);
  const workbook = buildConfigWorkbook({
    ...model,
    history: model.history.filter((row) => row.date === date),
    halfRestSelections: (model.halfRestSelections ?? []).filter(
      (row) => row.date === date
    ),
    flightLeaderCoverageHistory: (
      model.flightLeaderCoverageHistory ?? []
    ).filter((row) => row.date === date),
  });
  // Consume the established history serialization; never reconstruct old
  // assignments using current staffing, flight identities or qualifications.
  const names = new Set(["历史排班", "半休选择", "负责人保障记录"]);
  workbook.SheetNames = workbook.SheetNames.filter((name) => names.has(name));
  workbook.Sheets = Object.fromEntries(
    workbook.SheetNames.map((name) => [name, workbook.Sheets[name]!])
  );
  return workbook;
}
