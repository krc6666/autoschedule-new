import { getDutyRosterForDate } from "../domain/duty-roster/roster";
import { flightLeaderCoverage } from "../domain/rules/flight-leader-coverage";
import type { FlightLeaderCoverageStatus } from "../model";
import { flightPositionSource } from "../domain/flights/flight-identities";
import { assignmentUsesUnavailableStaff } from "../domain/kernel/schedule-state";
import { isCountedWorkloadAssignment } from "../domain/shared/workload-accounting";
import type { AppState, HistoryRecord } from "../model";
import { assignmentWarningRemark, createId } from "../utils";
import {
  activeFlightRules,
  isGuideAssignment,
  makeUnfilled,
} from "../domain/flights/schedule-position-rules";
import type { Assignment } from "../model";
import { isClearedCountRecord } from "../domain/statistics/manual-count-evidence";
import { additionalAttendanceByAssignment } from "../domain/statistics/attendance-intervals";
import { operationalInterval, timeToMinutes } from "../domain/shared/time";
import { archivedFlightStarts } from "../domain/statistics/relaxed-shift-statistics";
import {
  historicalTemporaryPosition,
  temporaryPositionEvidence,
} from "../domain/records/temporary-position-evidence";

export interface HistoricalScheduleDraft {
  flights: AppState["flights"];
  assignments: Assignment[];
  warnings: string[];
}

export function buildHistoricalScheduleDraft(
  state: AppState,
  date: string
): HistoricalScheduleDraft {
  const records = state.history.filter((item) => item.date === date);
  if (!records.length)
    return {
      flights: [],
      assignments: [],
      warnings: ["该日期没有可编辑的完整历史排班"],
    };
  if (records.some((item) => item.historyCoverage === "late-priority-only"))
    return {
      flights: [],
      assignments: [],
      warnings: ["该日期只有末班重点历史记录，不能还原完整排班"],
    };
  const assignableRecords = records.filter(
    (record) => record.flightNo !== "轮值"
  );
  if (!assignableRecords.length)
    return {
      flights: [],
      assignments: [],
      warnings: ["该日期没有可编辑的航班岗位记录"],
    };

  const flightNos = [
    ...new Set(assignableRecords.map((record) => record.flightNo)),
  ];
  const unmatchedFlightNos = new Set<string>();
  const flights = flightNos.flatMap((flightNo) => {
    const positionSource = flightPositionSource(state, flightNo, date);
    const source =
      state.templates.find((item) => item.flightNo === flightNo) ??
      state.flights.find((item) => item.flightNo === flightNo) ??
      (positionSource !== flightNo
        ? (state.templates.find((item) => item.flightNo === positionSource) ??
          state.flights.find((item) => item.flightNo === positionSource))
        : undefined);
    if (!source) {
      unmatchedFlightNos.add(flightNo);
      return [];
    }
    const timedRecords = assignableRecords
      .filter((record) => record.flightNo === flightNo)
      .flatMap((record) => {
        const endTime = Number.isFinite(
          timeToMinutes(record.flightCutoffTime ?? "")
        )
          ? record.flightCutoffTime!
          : record.endTime;
        const interval = operationalInterval(
          record.startTime,
          endTime,
          state.settings.nightEnd
        );
        return interval
          ? [{ startTime: record.startTime, endTime, interval }]
          : [];
      });
    const first = [...timedRecords].sort(
      (a, b) => a.interval[0] - b.interval[0]
    )[0];
    const last = [...timedRecords].sort(
      (a, b) => b.interval[1] - a.interval[1]
    )[0];
    if (positionSource !== flightNo && (!first || !last)) {
      unmatchedFlightNos.add(flightNo);
      return [];
    }
    return [
      {
        ...source,
        flightNo,
        id: `historical-${date}-${source.id}-${flightNo}`,
        startTime: first?.startTime ?? source.startTime,
        endTime: last?.endTime ?? source.endTime,
        bookedPassengers:
          state.flights.find((item) => item.flightNo === flightNo)
            ?.bookedPassengers ?? 0,
        positions: [...source.positions],
      },
    ];
  });
  const assignments = flights.flatMap((flight) =>
    activeFlightRules({ ...state, flightIdentityDate: date }, flight).map(
      (rule) => makeUnfilled(flight, rule.name, rule)
    )
  );
  const temporaryRecords = new Map(
    assignableRecords.flatMap((record) => {
      const layout = historicalTemporaryPosition(
        record,
        state.positionRules.some(
          (rule) =>
            rule.flightNo === record.flightNo && rule.name === record.position
        )
      );
      return layout ? [[record.id, layout] as const] : [];
    })
  );
  const temporaryRecordByAssignment = new Map<string, HistoryRecord>();
  for (const record of assignableRecords) {
    const layout = temporaryRecords.get(record.id);
    const flight = flights.find((item) => item.flightNo === record.flightNo);
    if (!layout || !flight) continue;
    const assignment = {
      ...makeUnfilled(flight, record.position, undefined),
      ...layout,
      workHours: 0,
      fatiguePoints: 0,
      status: "manual" as const,
    };
    assignments.push(assignment);
    temporaryRecordByAssignment.set(assignment.id, record);
  }
  const unmatched = new Set(assignableRecords.map((record) => record.id));
  for (const assignment of assignments) {
    const record =
      temporaryRecordByAssignment.get(assignment.id) ??
      records.find(
        (item) =>
          unmatched.has(item.id) &&
          !temporaryRecords.has(item.id) &&
          item.flightNo === assignment.flightNo &&
          item.position === assignment.position &&
          (!item.startTime || item.startTime === assignment.startTime) &&
          (!item.endTime || item.endTime === assignment.endTime)
      ) ??
      records.find(
        (item) =>
          unmatched.has(item.id) &&
          !temporaryRecords.has(item.id) &&
          item.flightNo === assignment.flightNo &&
          item.position === assignment.position
      );
    if (!record) continue;
    unmatched.delete(record.id);
    assignment.staffId = record.staffId || null;
    assignment.staffName = record.staffName;
    if (Number.isFinite(timeToMinutes(record.startTime)))
      assignment.startTime = record.startTime;
    if (Number.isFinite(timeToMinutes(record.endTime)))
      assignment.endTime = record.endTime;
    if (!isClearedCountRecord(record)) {
      assignment.workHours = record.workHours;
      assignment.fatiguePoints = record.fatiguePoints;
    }
    assignment.remark = record.assignmentRemarks?.remark ?? record.remark;
    if (record.countBaseline)
      assignment.countBaseline = structuredClone(record.countBaseline);
    if (record.manualOverrideWarnings)
      assignment.manualOverrideWarnings = structuredClone(
        record.manualOverrideWarnings
      );
    if (record.teamLeaderGapFill) assignment.teamLeaderGapFill = true;
    if (record.guideMode) assignment.guideMode = record.guideMode;
    assignment.manualRemark = record.assignmentRemarks?.manualRemark ?? "";
    assignment.status = assignment.staffId
      ? record.manualGuideReuse
        ? "manual"
        : "assigned"
      : assignment.status;
  }
  const warnings = [...unmatched].map((id) => {
    const record = assignableRecords.find((item) => item.id === id)!;
    const prefix = `${record.flightNo}/${record.position} 未载入人员：`;
    if (unmatchedFlightNos.has(record.flightNo))
      return `${prefix}历史航班“${record.flightNo}”在当前航班模板和当天航班中均不存在（按航班原文匹配）`;
    const configured = state.positionRules.filter(
      (r) => r.flightNo === record.flightNo
    );
    const matching = configured.find((r) => r.name === record.position);
    if (!matching)
      return `${prefix}历史岗位“${record.position}”与当前岗位不匹配；当前配置：${configured.map((r) => `“${r.name}”`).join("、") || "无"}（按岗位原文匹配）`;
    const active = assignments.some(
      (a) => a.flightNo === record.flightNo && a.position === record.position
    );
    return `${prefix}${active ? "同一航班岗位的历史记录多于当前可载入岗位，存在重复记录" : `历史岗位“${record.position}”当前未启用；请核对岗位分类、人工设置和人数门槛 ${matching.minPassengers}`}`;
  });
  return { flights, assignments, warnings };
}

export function currentScheduleHistory(
  state: AppState,
  date: string,
  options: {
    includeUnavailableStaff?: boolean;
    preserveArchivedFlightStarts?: boolean;
  } = {}
): HistoryRecord[] {
  const attendance = additionalAttendanceByAssignment(state.assignments);
  const flights = new Map(state.flights.map((flight) => [flight.id, flight]));
  const archivedStarts = options.preserveArchivedFlightStarts
    ? archivedFlightStarts(state.history, date)
    : undefined;
  const records: HistoryRecord[] = state.assignments
    .filter(
      (item) =>
        (item.status === "assigned" && item.staffName) ||
        (item.status === "manual" &&
          item.staffName &&
          isGuideAssignment(state, item)) ||
        isClearedCountRecord({ ...item, staffId: item.staffId ?? "" }) ||
        Boolean(temporaryPositionEvidence(item).temporaryPosition)
    )
    .filter(
      (item) =>
        options.includeUnavailableStaff ||
        !assignmentUsesUnavailableStaff(state, item)
    )
    .filter(
      (item) =>
        isCountedWorkloadAssignment(state, item) ||
        (item.status === "manual" && isGuideAssignment(state, item))
    )
    .map((item) => {
      const flight = flights.get(item.flightId);
      const flightStartTime = archivedStarts
        ? archivedStarts.get(item.flightNo)
        : flight?.startTime;
      return {
        id: createId("history"),
        date,
        flightNo: item.flightNo,
        position: item.position,
        staffId: item.staffId ?? "",
        staffName: item.staffName,
        startTime: item.startTime,
        endTime: item.endTime,
        ...(attendance.has(item.id)
          ? { attendanceIntervals: attendance.get(item.id) }
          : {}),
        flightCutoffTime: flight?.endTime ?? item.endTime,
        ...(flightStartTime ? { flightStartTime } : {}),
        workHours: item.staffId ? item.workHours : 0,
        fatiguePoints: item.staffId ? item.fatiguePoints : 0,
        remark: assignmentWarningRemark(
          item.remark,
          item.manualRemark,
          item.manualOverrideWarnings
        ),
        ...(item.teamLeaderGapFill ? { teamLeaderGapFill: true as const } : {}),
        ...(item.guideMode ? { guideMode: item.guideMode } : {}),
        ...(item.status === "manual" &&
        item.guideMode !== "independent" &&
        isGuideAssignment(state, item)
          ? { manualGuideReuse: true as const }
          : {}),
        ...(item.countBaseline
          ? { countBaseline: structuredClone(item.countBaseline) }
          : {}),
        ...(item.manualOverrideWarnings
          ? {
              manualOverrideWarnings: structuredClone(
                item.manualOverrideWarnings
              ),
            }
          : {}),
        assignmentRemarks: {
          remark: item.remark,
          manualRemark: item.manualRemark,
        },
        ...temporaryPositionEvidence(item),
      };
    });
  const roster = getDutyRosterForDate(state, date);
  const dutyPerson = roster.dutyStaffId
    ? state.staff.find((person) => person.id === roster.dutyStaffId)
    : undefined;
  if (dutyPerson && state.settings.dutyFatiguePoints > 0) {
    records.push({
      id: createId("history"),
      date,
      flightNo: "轮值",
      position: "值班人员",
      staffId: dutyPerson.id,
      staffName: dutyPerson.name,
      startTime: "",
      endTime: "",
      workHours: 0,
      fatiguePoints: state.settings.dutyFatiguePoints,
      remark: "月度轮值",
    });
  }
  return records;
}

export function replaceHistoryForDate(
  state: AppState,
  date: string,
  records: HistoryRecord[],
  coverage?: FlightLeaderCoverageStatus[]
): void {
  const snapshot =
    coverage ??
    (state.activeScheduleDate === date
      ? flightLeaderCoverage(state)
      : undefined);
  state.flightLeaderCoverageHistory = [
    ...(state.flightLeaderCoverageHistory ?? []).filter(
      (day) => day.date !== date
    ),
    ...(snapshot === undefined
      ? []
      : [{ date, flights: structuredClone(snapshot) }]),
  ];
  state.history = [
    ...state.history.filter((item) => item.date !== date),
    ...records,
  ];
}

export function clearHistory(state: AppState): void {
  state.flightLeaderCoverageHistory = [];
  state.history = [];
}

export function deleteHistory(state: AppState, id: string): void {
  const date = state.history.find((record) => record.id === id)?.date;
  state.history = state.history.filter((item) => item.id !== id);
  state.flightLeaderCoverageHistory = state.flightLeaderCoverageHistory?.filter(
    (day) => day.date !== date
  );
}
