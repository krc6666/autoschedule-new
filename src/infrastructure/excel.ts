import { isLatePriorityKind } from "../domain/reviews/late-priority-policy";
import {
  appendFlightSeasonOverrides,
  parseFlightSeasonOverrides,
} from "./flight-season-excel";
import {
  appendFlightIdentities,
  parseFlightIdentities,
} from "./flight-identities-excel";
import { temporaryPositionEvidence } from "../domain/records/temporary-position-evidence";
import type { FlightIdentity } from "../model";
import {
  appendFlightPlanConfirmations,
  parseFlightPlanConfirmations,
} from "./flight-plan-confirmations-excel";
import type { FlightPlanConfirmation } from "../model";
import { withConfiguredFlightPositions } from "../domain/flights/configured-flight-positions";
import { migrateLegacySupervisorFillConfiguration } from "../domain/coverage/supervisor-fill-configuration";
import * as XLSX from "xlsx-js-style";
import { hasDuplicateStandbyStaff } from "../domain/duty-roster/roster";
import { workbookBytes } from "./workbook-bytes";
import { SCHEDULE_SETTING_DEFINITIONS } from "../domain/rules/schedule-settings";
import { OPTIONAL_CONFIGURATION_SCALARS } from "./workbook-configuration-contract";
import {
  additionalAttendanceByAssignment,
  normalizeAttendanceIntervals,
} from "../domain/statistics/attendance-intervals";
import {
  parseManualCountEvidence,
  serializeManualCountEvidence,
} from "./manual-count-evidence";

import type {
  AppState,
  Assignment,
  DutyRosterOverride,
  Flight,
  FlightTemplate,
  HistoryRecord,
  LatePriorityFrequencyAdjustment,
  OrdinaryPriorityFrequencyAdjustment,
  PositionRule,
  ScheduleSettings,
  Staff,
  LeaveType,
  WeeklyFlightPlanEntry,
} from "../model";
import {
  assignmentWarningRemark,
  createId,
  downloadBlob,
  normalizeText,
  orderPositionRules,
  splitList,
  splitPositionList,
} from "../utils";
import { durationHours, normalizeTime } from "../domain/shared/time";
import { mergeLatePriorityFrequencyAdjustments } from "../domain/statistics/late-priority-frequency-adjustment";
import { archivedFlightStarts } from "../domain/statistics/relaxed-shift-statistics";
import { mergeOrdinaryPriorityFrequencyAdjustments } from "../domain/statistics/ordinary-priority-frequency-adjustment";
import { normalizeOrdinaryPriorityPositions } from "../domain/reviews/position-rotation-policy";
import { sameAirlinePriorityWarningsByAssignment } from "../domain/rules/airline-rotation";
import {
  createEmptyWeeklyFlightPlans,
  replaceWeeklyFlightPlan,
  weekdayLabel,
} from "../domain/flights/weekly-flight-plan";
import {
  appendScheduleRuleSheets,
  parseScheduleRuleSettings,
} from "./excel-rule-settings";
import {
  parseLegacyScheduleWorkbook,
  type LegacyScheduleImportPreview,
  type LegacyScheduleParseOptions,
} from "./legacy-schedule-excel";
import {
  append,
  findSheet,
  headerIndex,
  normalizePosition,
  rows,
} from "./excel-worksheet";
import { appendLeaveTypes, parseLeaveTypes } from "./leave-types-excel";
import {
  appendHalfRestSelections,
  parseHalfRestSelections,
} from "./half-rest-selections-excel";
import type { HalfRestSelection } from "../model";
import type { FlightLeaderCoverageHistory } from "../model";
import { flightLeaderCoverage } from "../domain/rules/flight-leader-coverage";
import {
  appendFlightLeaderCoverageHistory,
  parseFlightLeaderCoverageHistory,
  appendFlightLeaderRequirements,
  parseFlightLeaderRequirements,
} from "./flight-leader-coverage-excel";
import { buildSchedulePrintSheet } from "./schedule-print-sheet";
import {
  BUILTIN_STAFF_STATUSES,
  staffStatusLabel,
} from "../domain/staff-status";

export interface WorkbookImport {
  flightLeaderCoverageHistory?: FlightLeaderCoverageHistory[];
  flightIdentities?: FlightIdentity[];
  flightIdentityErrors?: string[];
  flightSeasonOverrides?: Record<string, boolean>;
  flightPlanConfirmations?: FlightPlanConfirmation[];
  halfRestSelections?: HalfRestSelection[];
  leaveTypes?: LeaveType[];
  staff?: Staff[];
  flights?: Flight[];
  templates?: FlightTemplate[];
  flightConfigurationErrors?: string[];
  /** Parse-time evidence only; never persisted to the application model. */
  configurationRestoreErrors?: string[];
  weeklyFlightPlans?: WeeklyFlightPlanEntry[];
  weeklyFlightPlanStatus?: "valid" | "invalid";
  positionRules?: PositionRule[];
  history?: HistoryRecord[];
  settings?: Partial<ScheduleSettings>;
  latePriorityFrequencyAdjustments?: LatePriorityFrequencyAdjustment[];
  ordinaryPriorityFrequencyAdjustments?: OrdinaryPriorityFrequencyAdjustment[];
  dutyRosterOverrides?: DutyRosterOverride[];
  dutyRosterInvalid?: boolean;
  legacySchedule?: LegacyScheduleImportPreview;
  warnings: string[];
}

function parseDutyRosterOverrides(
  workbook: XLSX.WorkBook,
  staff: Staff[]
): { value?: DutyRosterOverride[]; warnings: string[] } {
  const sheetName = findSheet(workbook, ["值班轮值"]);
  if (!sheetName) return { warnings: [] };
  const data = rows(workbook, sheetName);
  const header = data[0] ?? [];
  const dateIndex = headerIndex(header, ["日期", "工作班日期"], 0);
  const cxIndex = headerIndex(header, ["CX航前人员编号", "CX航前编号"], 1);
  const dutyIndex = headerIndex(header, ["值班人员编号", "值班编号"], 2);
  const standby0Index = headerIndex(header, ["备勤1编号", "备勤一编号"], 3);
  const standby1Index = headerIndex(header, ["备勤2编号", "备勤二编号"], 4);
  const staffIds = new Set(staff.map((person) => person.id));
  const staffById = new Map(staff.map((person) => [person.id, person]));
  const warnings: string[] = [];
  const result: DutyRosterOverride[] = [];
  const dates = new Set<string>();
  const isDate = (value: string): boolean => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return (
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  };
  data.slice(1).forEach((row, rowIndex) => {
    const excelRow = rowIndex + 2;
    const date = normalizeText(row[dateIndex]).slice(0, 10);
    const ids = [
      normalizeText(row[cxIndex]),
      normalizeText(row[dutyIndex]),
      normalizeText(row[standby0Index]),
      normalizeText(row[standby1Index]),
    ];
    if (!date && ids.every((id) => !id)) return;
    if (!isDate(date)) {
      warnings.push(`值班轮值第${excelRow}行：日期“${date}”无效`);
      return;
    }
    if (dates.has(date)) {
      warnings.push(`值班轮值第${excelRow}行：日期“${date}”重复`);
      return;
    }
    dates.add(date);
    const labels = ["CX航前人员编号", "值班人员编号", "备勤1编号", "备勤2编号"];
    let invalid = false;
    ids.forEach((id, index) => {
      if (id && !staffIds.has(id)) {
        warnings.push(`值班轮值第${excelRow}行：${labels[index]}“${id}”不存在`);
        invalid = true;
      }
    });
    if (
      ids[0] &&
      staffById.get(ids[0]) &&
      !staffById.get(ids[0])!.cxPreflightQualified
    ) {
      warnings.push(`值班轮值第${excelRow}行：CX航前人员不具备CX航前资质`);
      invalid = true;
    }
    if (
      ids[1] &&
      staffById.get(ids[1]) &&
      !staffById.get(ids[1])!.dutyQualified
    ) {
      warnings.push(`值班轮值第${excelRow}行：值班人员不具备值班资质`);
      invalid = true;
    }
    if (
      ids
        .slice(2)
        .some(
          (id) =>
            id && staffById.get(id) && !staffById.get(id)!.standbyQualified
        )
    ) {
      warnings.push(`值班轮值第${excelRow}行：备勤人员不具备备勤资质`);
      invalid = true;
    }
    if (hasDuplicateStandbyStaff([ids[2] || null, ids[3] || null])) {
      warnings.push(`值班轮值第${excelRow}行：两名备勤不能重复`);
      invalid = true;
    }
    if (invalid) return;
    result.push({
      date,
      cxPreflightStaffId: ids[0] || null,
      dutyStaffId: ids[1] || null,
      standbyStaffIds: [ids[2] || null, ids[3] || null],
    });
  });
  return warnings.length
    ? { warnings, value: undefined }
    : { value: result, warnings };
}

function parseLatePriorityFrequencyAdjustments(
  workbook: XLSX.WorkBook,
  restoreErrors: string[]
): LatePriorityFrequencyAdjustment[] | undefined {
  if (!workbook.SheetNames.includes("末班重点次数修正")) return undefined;
  const data = rows(workbook, "末班重点次数修正");
  const header = data[0] ?? [];
  const index = (names: string[], fallback: number) =>
    headerIndex(header, names, fallback);
  const kindIndex = index(["类别", "岗位类别"], 3);
  return mergeLatePriorityFrequencyAdjustments(
    data
      .slice(1)
      .flatMap((row, rowIndex): LatePriorityFrequencyAdjustment[] => {
        if (row.every((value) => !normalizeText(value))) return [];
        const month = normalizeText(row[index(["月份"], 0)]);
        const staffId = normalizeText(row[index(["人员编号", "编号"], 1)]);
        const flightNo = normalizeText(row[index(["航班号"], 2)]).toUpperCase();
        const kind = normalizeText(row[kindIndex]);
        const delta = Number(row[index(["修正次数", "修正值"], 4)]);
        const resetBaseline = Number(row[index(["清零基准次数"], 5)] ?? 0);
        if (
          !/^\d{4}-\d{2}$/.test(month) ||
          !staffId ||
          !flightNo ||
          !isLatePriorityKind(kind) ||
          !Number.isFinite(delta) ||
          !Number.isInteger(delta) ||
          (delta === 0 && resetBaseline <= 0) ||
          !Number.isFinite(resetBaseline) ||
          !Number.isInteger(resetBaseline) ||
          resetBaseline < 0
        ) {
          restoreErrors.push(
            `末班重点次数修正第${rowIndex + 2}行：月份、人员、航班、类别或次数无效，不能完整恢复`
          );
          return [];
        }
        return [
          {
            month,
            staffId,
            flightNo,
            kind: kind as LatePriorityFrequencyAdjustment["kind"],
            delta,
            resetBaseline: resetBaseline || undefined,
          },
        ];
      })
  );
}

function parseOrdinaryPriorityFrequencyAdjustments(
  workbook: XLSX.WorkBook,
  restoreErrors: string[]
): OrdinaryPriorityFrequencyAdjustment[] | undefined {
  if (!workbook.SheetNames.includes("普通重点次数修正")) return undefined;
  const data = rows(workbook, "普通重点次数修正");
  return mergeOrdinaryPriorityFrequencyAdjustments(
    data
      .slice(1)
      .flatMap((row, rowIndex): OrdinaryPriorityFrequencyAdjustment[] => {
        if (row.every((value) => !normalizeText(value))) return [];
        const month = normalizeText(row[0]);
        const staffId = normalizeText(row[1]);
        const airlineCode = normalizeText(row[2]);
        const position = normalizeText(row[3]);
        const delta = Number(row[4]);
        const resetBaseline = Number(row[5] ?? 0);
        if (
          !/^\d{4}-\d{2}$/.test(month) ||
          !staffId ||
          !airlineCode ||
          !position ||
          !Number.isInteger(delta) ||
          !Number.isInteger(resetBaseline) ||
          resetBaseline < 0 ||
          (delta === 0 && resetBaseline === 0)
        ) {
          restoreErrors.push(
            `普通重点次数修正第${rowIndex + 2}行：月份、人员、航司、岗位或次数无效，不能完整恢复`
          );
          return [];
        }
        return [
          {
            month,
            staffId,
            airlineCode,
            position,
            delta,
            resetBaseline: resetBaseline || undefined,
          },
        ];
      })
  );
}

function parseOrdinaryPriorityPositions(workbook: XLSX.WorkBook): {
  present: boolean;
  value: ScheduleSettings["ordinaryPriorityPositions"];
} {
  if (!workbook.SheetNames.includes("普通重点岗位集合"))
    return { present: false, value: [] };
  const data = rows(workbook, "普通重点岗位集合");
  return {
    present: true,
    value: normalizeOrdinaryPriorityPositions(
      data.slice(1).map((row) => ({
        airlineCode: normalizeText(row[0]),
        position: normalizeText(row[1]),
      }))
    ),
  };
}

export interface WorkbookImportOptions {
  leaveTypes?: readonly LeaveType[];
  legacySchedule?: LegacyScheduleParseOptions;
}

function sheetHasDataRows(
  workbook: XLSX.WorkBook,
  candidates: string[],
  excludedNames: string[] = []
): boolean {
  const sheetName = workbook.SheetNames.find(
    (name) =>
      candidates.some((candidate) => name.includes(candidate)) &&
      !excludedNames.some((excluded) => name.includes(excluded))
  );
  if (!sheetName) return false;
  return rows(workbook, sheetName)
    .slice(1)
    .some((row) => row.some((value) => normalizeText(value)));
}

function parseStaff(
  workbook: XLSX.WorkBook,
  leaveTypes: readonly LeaveType[],
  warnings: string[],
  restoreErrors: string[]
): Staff[] | undefined {
  const sheetName = findSheet(workbook, ["人员信息", "员工信息"]);
  if (!sheetName) return undefined;
  const data = rows(workbook, sheetName);
  const header = data[0] ?? [];
  const idIndex = headerIndex(header, ["编号", "员工号"], 0);
  const nameIndex = headerIndex(header, ["姓名"], 1);
  const nightIndex = headerIndex(header, ["夜班"], 2);
  const statusIndex = headerIndex(header, ["状态"], 3);
  const leaveIdIndex = header.findIndex(
    (cell) => normalizeText(cell) === "休假类别编号"
  );
  const remarkIndex = headerIndex(header, ["备注"], 4);
  const staffTypeIndex = headerIndex(
    header,
    ["人员类型", "人员分类", "类型"],
    5
  );
  const cxPreflightIndex = headerIndex(
    header,
    ["CX航前资质", "CX航前", "航前资质"],
    6
  );
  const dutyIndex = header.findIndex((cell) =>
    ["值班资质", "值班人员资质"].some((candidate) =>
      normalizeText(cell).includes(candidate)
    )
  );
  const standbyIndex = header.findIndex((cell) =>
    ["备勤资质", "备勤人员资质"].some((candidate) =>
      normalizeText(cell).includes(candidate)
    )
  );
  const teamLeaderIndex = header.findIndex((cell) =>
    ["是否为分队长", "分队长"].some((candidate) =>
      normalizeText(cell).includes(candidate)
    )
  );
  const leaderIndex = header.findIndex(
    (cell) => normalizeText(cell) === "可担任负责人"
  );
  return data.slice(1).flatMap((row, rowIndex) => {
    if (row.every((value) => !normalizeText(value))) return [];
    const leaderValue =
      leaderIndex < 0
        ? undefined
        : normalizeText(row[leaderIndex]).toLowerCase();
    const leaderValid =
      leaderValue !== undefined &&
      ["", "是", "有", "true", "1", "否", "无", "false", "0"].includes(
        leaderValue
      );
    if (leaderValue !== undefined && !leaderValid) {
      const message = `人员信息第${rowIndex + 2}行：可担任负责人须填写是或否，未覆盖已有标记`;
      warnings.push(message);
      restoreErrors.push(message);
    }
    const id = normalizeText(row[idIndex]);
    const name = normalizeText(row[nameIndex]);
    if (!id || !name) {
      restoreErrors.push(
        `人员信息第${rowIndex + 2}行：缺少人员编号或姓名，不能完整恢复`
      );
      return [];
    }
    const rawStatus = normalizeText(row[statusIndex]);
    const leaveId = leaveIdIndex >= 0 ? normalizeText(row[leaveIdIndex]) : "";
    const leaveType = leaveId
      ? leaveTypes.find((type) => type.id === leaveId)
      : leaveTypes.find((type) => type.name === rawStatus);
    const builtin = BUILTIN_STAFF_STATUSES.find(
      (status) => status === rawStatus
    );
    const status: Staff["status"] =
      leaveId || leaveType
        ? "休假"
        : (builtin ?? (rawStatus ? "休假" : "正常"));
    if ((leaveId && !leaveType) || (rawStatus && !builtin && !leaveType))
      warnings.push(
        `人员信息第${rowIndex + 2}行：无法识别休假类别“${rawStatus || leaveId}”，保留人员并按休假处理，请核对类别`
      );
    const staffType: Staff["staffType"] = normalizeText(
      row[staffTypeIndex]
    ).includes("行政")
      ? "行政支援"
      : "常规";
    return [
      {
        id,
        name,
        staffType,
        teamLeader:
          staffType === "常规" &&
          teamLeaderIndex >= 0 &&
          ["是", "有", "true", "1"].includes(
            normalizeText(row[teamLeaderIndex]).toLowerCase()
          ),
        cxPreflightQualified:
          staffType === "常规" &&
          ["是", "有", "true", "1"].includes(
            normalizeText(row[cxPreflightIndex]).toLowerCase()
          ),
        dutyQualified:
          staffType === "常规" &&
          (dutyIndex < 0 ||
            !["否", "无", "false", "0"].includes(
              normalizeText(row[dutyIndex]).toLowerCase()
            )),
        standbyQualified:
          staffType === "常规" &&
          (standbyIndex < 0 ||
            !["否", "无", "false", "0"].includes(
              normalizeText(row[standbyIndex]).toLowerCase()
            )),
        nightShift: !["否", "不可以", "false", "0"].includes(
          normalizeText(row[nightIndex]).toLowerCase()
        ),
        ...(leaderValid
          ? {
              flightLeaderQualified: ["是", "有", "true", "1"].includes(
                leaderValue!
              ),
            }
          : {}),
        status,
        ...(leaveType || leaveId
          ? { leaveTypeId: leaveType?.id ?? leaveId }
          : {}),
        remark: normalizeText(row[remarkIndex]),
      },
    ];
  });
}

function parseFlightPositions(value: unknown): string[] {
  return splitPositionList(value).map(normalizePosition).filter(Boolean);
}

function recordFlightHeaderErrors(
  header: unknown[],
  sheetName: string,
  errors: string[]
): void {
  if (
    ["航班号", "开始时间", "结束时间"].some(
      (name) => headerIndex(header, [name], -1) < 0
    )
  )
    errors.push(
      `${sheetName}表头需包含航班号、开始时间和结束时间；不能完整恢复`
    );
}

function acceptFlightRow(
  sheetName: string,
  rowNumber: number,
  flightNo: string,
  startTime: string,
  endTime: string,
  seen: Set<string>,
  errors: string[],
  allowEmptyTime = false
): boolean {
  if (!flightNo || ((!startTime || !endTime) && !allowEmptyTime)) {
    errors.push(
      `${sheetName}第${rowNumber}行：航班号或开始、结束时间缺失/无效；不能完整恢复`
    );
    return false;
  }
  if (seen.has(flightNo))
    errors.push(`${sheetName}第${rowNumber}行：航班号重复；不能完整恢复`);
  seen.add(flightNo);
  return true;
}

function parseFlights(
  workbook: XLSX.WorkBook,
  errors: string[]
): Flight[] | undefined {
  const sheetName = workbook.SheetNames.find(
    (name) => name.includes("航班计划") && !name.includes("每周航班计划")
  );
  if (!sheetName) return undefined;
  const data = rows(workbook, sheetName);
  const header = data[0] ?? [];
  recordFlightHeaderErrors(header, sheetName, errors);
  const flightIndex = headerIndex(header, ["航班号"], 0);
  const startIndex = headerIndex(header, ["开始时间"], 1);
  const endIndex = headerIndex(header, ["结束时间"], 2);
  const passengerIndex = headerIndex(
    header,
    ["预定人数", "旅客人数", "运力人数"],
    3
  );
  const positionIndex = headerIndex(header, ["涉及岗位", "岗位"], 4);
  const remarkIndex = headerIndex(header, ["备注"], 5);
  const seen = new Set<string>();
  return data.slice(1).flatMap((row, index) => {
    if (row.every((value) => !normalizeText(value))) return [];
    const flightNo = normalizeText(row[flightIndex]).toUpperCase();
    const startTime = normalizeTime(normalizeText(row[startIndex]));
    const endTime = normalizeTime(normalizeText(row[endIndex]));
    if (
      !acceptFlightRow(
        sheetName,
        index + 2,
        flightNo,
        startTime,
        endTime,
        seen,
        errors
      )
    )
      return [];
    return [
      {
        id: createId("flight"),
        flightNo,
        startTime,
        endTime,
        bookedPassengers: Number(row[passengerIndex]) || 0,
        positions: parseFlightPositions(row[positionIndex]),
        remark: normalizeText(row[remarkIndex]),
      },
    ];
  });
}

function parseTemplates(
  workbook: XLSX.WorkBook,
  errors: string[]
): FlightTemplate[] | undefined {
  const sheetName = findSheet(workbook, ["航班配置", "航班模板"]);
  if (!sheetName) return undefined;
  const data = rows(workbook, sheetName);
  const header = data[0] ?? [];
  recordFlightHeaderErrors(header, sheetName, errors);
  const flightIndex = headerIndex(header, ["航班号"], 0);
  const startIndex = headerIndex(header, ["开始时间"], 1);
  const endIndex = headerIndex(header, ["结束时间"], 2);
  const positionIndex = headerIndex(header, ["涉及岗位", "岗位"], 3);
  const remarkIndex = headerIndex(header, ["备注"], 4);
  const seen = new Set<string>();
  return data.slice(1).flatMap((row, index) => {
    if (row.every((value) => !normalizeText(value))) return [];
    const flightNo = normalizeText(row[flightIndex]).toUpperCase();
    const startTime = normalizeTime(normalizeText(row[startIndex]));
    const endTime = normalizeTime(normalizeText(row[endIndex]));
    if (
      !acceptFlightRow(
        sheetName,
        index + 2,
        flightNo,
        startTime,
        endTime,
        seen,
        errors,
        !normalizeText(row[startIndex]) && !normalizeText(row[endIndex])
      )
    )
      return [];
    return [
      {
        id: createId("template"),
        flightNo,
        startTime,
        endTime,
        positions: parseFlightPositions(row[positionIndex]),
        remark: normalizeText(row[remarkIndex]),
      },
    ];
  });
}

function parseWeeklyFlightPlans(
  workbook: XLSX.WorkBook
):
  | { status: "valid"; plans: WeeklyFlightPlanEntry[] }
  | { status: "invalid"; warning: string }
  | undefined {
  const sheetName = findSheet(workbook, ["每周航班计划"]);
  if (!sheetName) return undefined;
  const data = rows(workbook, sheetName);
  const header = data[0] ?? [];
  const weekdayIndex = headerIndex(header, ["星期"], -1);
  const flightIndex = headerIndex(header, ["航班号"], -1);
  if (weekdayIndex < 0 || flightIndex < 0)
    return {
      status: "invalid",
      warning: "每周航班计划表头需包含“星期”和“航班号”，现有计划保留",
    };
  const dataRows = data
    .slice(1)
    .map((row, index) => ({ row, excelRow: index + 2 }))
    .filter(({ row }) => row.some((cell) => normalizeText(cell) !== ""));
  if (!dataRows.length)
    return { status: "valid", plans: createEmptyWeeklyFlightPlans() };
  let plans = createEmptyWeeklyFlightPlans();
  const seenWeekdays = new Set<number>();
  const weekdayByLabel = new Map<string, number>([
    ["星期一", 1],
    ["周一", 1],
    ["星期二", 2],
    ["周二", 2],
    ["星期三", 3],
    ["周三", 3],
    ["星期四", 4],
    ["周四", 4],
    ["星期五", 5],
    ["周五", 5],
    ["星期六", 6],
    ["周六", 6],
    ["星期日", 7],
    ["星期天", 7],
    ["周日", 7],
    ["周天", 7],
  ]);
  for (const { row, excelRow } of dataRows) {
    const rawWeekday = normalizeText(row[weekdayIndex]);
    const numericWeekday = Number(rawWeekday);
    const weekday =
      weekdayByLabel.get(rawWeekday) ??
      (Number.isInteger(numericWeekday) &&
      numericWeekday >= 1 &&
      numericWeekday <= 7
        ? numericWeekday
        : undefined);
    if (!weekday)
      return {
        status: "invalid",
        warning: rawWeekday
          ? `每周航班计划第${excelRow}行星期“${rawWeekday}”无效，现有计划保留`
          : `每周航班计划第${excelRow}行没有填写星期，现有计划保留`,
      };
    if (seenWeekdays.has(weekday))
      return {
        status: "invalid",
        warning: `每周航班计划第${excelRow}行星期“${rawWeekday}”重复，现有计划保留`,
      };
    seenWeekdays.add(weekday);
    plans = replaceWeeklyFlightPlan(
      plans,
      weekday as WeeklyFlightPlanEntry["weekday"],
      splitList(row[flightIndex])
    );
  }
  if (seenWeekdays.size !== 7) {
    const missing = Array.from({ length: 7 }, (_, index) => index + 1)
      .filter((weekday) => !seenWeekdays.has(weekday))
      .map((weekday) =>
        weekdayLabel(weekday as WeeklyFlightPlanEntry["weekday"])
      );
    return {
      status: "invalid",
      warning: `每周航班计划缺少${missing.join("、")}，现有计划保留`,
    };
  }
  return { status: "valid", plans };
}

function parseFatigueMap(workbook: XLSX.WorkBook): Map<string, number> {
  const sheetName = findSheet(workbook, ["岗位疲劳度", "疲劳度计算"]);
  const result = new Map<string, number>();
  if (!sheetName) return result;
  const data = rows(workbook, sheetName);
  let currentFlight = "";
  for (const row of data.slice(1)) {
    currentFlight = normalizeText(row[1]).toUpperCase() || currentFlight;
    const position = normalizePosition(row[5]);
    const points = Number(row[7]);
    if (currentFlight && position && Number.isFinite(points))
      result.set(`${currentFlight}|${position}`, points);
  }
  return result;
}

function parsePositions(
  workbook: XLSX.WorkBook,
  restoreErrors: string[]
): PositionRule[] | undefined {
  const sheetName = findSheet(workbook, ["岗位配置"]);
  if (!sheetName) return undefined;
  const fatigueMap = parseFatigueMap(workbook);
  const data = rows(workbook, sheetName);
  const header = data[0] ?? [];
  const flightIndex = headerIndex(header, ["航班号"], 0);
  const categoryIndex = headerIndex(header, ["项目分类", "分类"], 1);
  const nameIndex = headerIndex(header, ["岗位名称"], 2);
  const remarkIndex = headerIndex(header, ["备注"], 3);
  const qualifiedIndex = headerIndex(header, ["可胜任人员"], 4);
  const fatiguePointsIndex = headerIndex(header, ["疲劳点数"], 5);
  const minPassengersIndex = headerIndex(
    header,
    ["启用旅客人数", "最少旅客人数", "运力阈值"],
    fatiguePointsIndex + 1
  );
  const earlyReleaseIndex = headerIndex(
    header,
    ["提前撤岗分钟", "提前撤岗", "分流分钟"],
    minPassengersIndex + 1
  );
  const manualIndex = header.findIndex((value) =>
    normalizeText(value).includes("是否手动输入")
  );
  const result: PositionRule[] = [];
  let currentFlight = "";
  for (const [rowIndex, row] of data.slice(1).entries()) {
    if (row.every((value) => !normalizeText(value))) continue;
    currentFlight =
      normalizeText(row[flightIndex]).toUpperCase() || currentFlight;
    const name = normalizePosition(row[nameIndex]);
    if (!currentFlight || !name) {
      restoreErrors.push(
        `岗位配置第${rowIndex + 2}行：缺少航班号或岗位名称，不能完整恢复`
      );
      continue;
    }
    const rawQualified = normalizeText(row[qualifiedIndex]);
    const categoryText = normalizeText(row[categoryIndex]);
    if (categoryText.includes("支援") && !categoryText.includes("行政支援")) {
      restoreErrors.push(
        `岗位配置第${rowIndex + 2}行：包含已停用的岗位分类，不能完整恢复`
      );
      continue;
    }
    if (
      normalizeText(row[fatiguePointsIndex]) === "" ||
      !Number.isFinite(Number(row[fatiguePointsIndex])) ||
      Number(row[fatiguePointsIndex]) < 0
    )
      restoreErrors.push(
        `岗位配置第${rowIndex + 2}行：疲劳点数无效，不能完整恢复`
      );
    const supervisorFill = categoryText.includes("督导补位");
    const category: PositionRule["category"] = supervisorFill
      ? "常规"
      : categoryText.includes("机动督导")
        ? "机动督导"
        : categoryText.includes("行政支援")
          ? "行政支援"
          : categoryText.includes("引导")
            ? "引导"
            : categoryText.includes("分流")
              ? "分流"
              : "常规";
    result.push({
      id: createId("position"),
      flightNo: currentFlight,
      name,
      category,
      coverageRole: supervisorFill ? "supervisor-fill" : "none",
      remark: normalizeText(row[remarkIndex]),
      qualifiedStaffIds: rawQualified.includes("手动输入")
        ? []
        : splitList(rawQualified),
      manual:
        manualIndex >= 0
          ? ["是", "true", "1"].includes(normalizeText(row[manualIndex]))
          : rawQualified.includes("手动输入"),
      fatiguePoints:
        fatigueMap.get(`${currentFlight}|${name}`) ??
        (normalizeText(row[fatiguePointsIndex]) !== "" &&
        Number.isFinite(Number(row[fatiguePointsIndex]))
          ? Number(row[fatiguePointsIndex])
          : 1),
      minPassengers: Number(row[minPassengersIndex]) || 0,
      earlyReleaseMinutes: Number(row[earlyReleaseIndex]) || 0,
    });
  }
  const unique = new Map(
    result.map((rule) => [
      `${rule.flightNo}|${rule.name}|${rule.category}`,
      rule,
    ])
  );
  if (unique.size !== result.length)
    restoreErrors.push("岗位配置存在重复岗位，不能完整恢复");
  return orderPositionRules([...unique.values()]);
}

function staffIdByName(staff: Staff[], name: string): string {
  return staff.find((person) => person.name === name)?.id ?? "";
}

function parseHistory(
  workbook: XLSX.WorkBook,
  staff: Staff[]
): HistoryRecord[] | undefined {
  const sheetName = findSheet(workbook, ["历史排班", "排班结果"]);
  if (!sheetName) return undefined;
  const data = rows(workbook, sheetName);
  const header = data[0] ?? [];
  const idIndex = headerIndex(header, ["记录ID", "历史记录ID"], -1);
  const dateIndex = headerIndex(header, ["日期"], 0);
  const flightIndex = headerIndex(header, ["航班号"], -1);
  const positionIndex = headerIndex(header, ["岗位"], 1);
  const staffIdIndex = headerIndex(header, ["人员编号", "编号"], -1);
  const nameIndex = headerIndex(header, ["姓名"], 2);
  const startIndex = headerIndex(header, ["开始时间"], -1);
  const endIndex = headerIndex(header, ["结束时间"], -1);
  const flightCutoffIndex = headerIndex(header, ["航班截载时间"], -1);
  const flightStartIndex = headerIndex(header, ["航班开始时间"], -1);
  const hoursIndex = headerIndex(header, ["工作时长"], 3);
  const fatigueIndex = headerIndex(header, ["疲劳点"], -1);
  const remarkIndex = headerIndex(header, ["备注"], 4);
  const coverageIndex = headerIndex(header, ["历史覆盖范围"], -1);
  const gapFillIndex = headerIndex(header, ["分队长补差"], -1);
  const evidenceIndex = headerIndex(header, ["人工调整证据"], -1);
  const attendanceIndex = headerIndex(header, ["出勤时段"], -1);
  const guideModeIndex = headerIndex(header, ["引导安排"], -1);
  return data.slice(1).flatMap((row) => {
    const date = normalizeText(row[dateIndex]).slice(0, 10);
    const staffName = normalizeText(row[nameIndex]);
    let attendanceIntervals: HistoryRecord["attendanceIntervals"];
    try {
      attendanceIntervals = normalizeAttendanceIntervals(
        JSON.parse(
          attendanceIndex >= 0
            ? normalizeText(row[attendanceIndex]) || "null"
            : "null"
        )
      );
    } catch {
      /* Optional attendance metadata must not discard the load record. */
    }
    const position = normalizePosition(row[positionIndex]);
    const evidence = parseManualCountEvidence(
      evidenceIndex >= 0 ? normalizeText(row[evidenceIndex]) : ""
    );
    if (
      !date ||
      (!staffName &&
        !evidence.countBaseline?.staffId &&
        !evidence.temporaryPosition) ||
      !position
    )
      return [];
    const importedStaffId =
      staffIdIndex >= 0 ? normalizeText(row[staffIdIndex]) : "";
    const startTime =
      startIndex >= 0 ? normalizeTime(normalizeText(row[startIndex])) : "";
    const endTime =
      endIndex >= 0 ? normalizeTime(normalizeText(row[endIndex])) : "";
    const flightCutoffTime =
      flightCutoffIndex >= 0
        ? normalizeTime(normalizeText(row[flightCutoffIndex]))
        : "";
    const flightStartTime =
      flightStartIndex >= 0
        ? normalizeTime(normalizeText(row[flightStartIndex]))
        : "";
    const rawHours = row[hoursIndex];
    const parsedHours = Number(rawHours);
    const hours =
      normalizeText(rawHours) !== "" && Number.isFinite(parsedHours)
        ? parsedHours
        : durationHours(startTime, endTime);
    const rawFatigue = fatigueIndex >= 0 ? row[fatigueIndex] : "";
    const parsedFatigue = Number(rawFatigue);
    const historyCoverage =
      coverageIndex >= 0 &&
      (normalizeText(row[coverageIndex]) === "complete" ||
        normalizeText(row[coverageIndex]) === "late-priority-only")
        ? (normalizeText(
            row[coverageIndex]
          ) as HistoryRecord["historyCoverage"])
        : undefined;
    const teamLeaderGapFill =
      gapFillIndex >= 0 &&
      ["是", "true", "1"].includes(
        normalizeText(row[gapFillIndex]).toLowerCase()
      )
        ? true
        : undefined;
    return [
      {
        id:
          (idIndex >= 0 && normalizeText(row[idIndex])) || createId("history"),
        date,
        flightNo:
          flightIndex >= 0 ? normalizeText(row[flightIndex]).toUpperCase() : "",
        position,
        staffId: importedStaffId || staffIdByName(staff, staffName),
        staffName,
        startTime,
        endTime,
        ...(flightCutoffTime ? { flightCutoffTime } : {}),
        ...(flightStartTime ? { flightStartTime } : {}),
        ...(attendanceIntervals ? { attendanceIntervals } : {}),
        workHours: hours,
        fatiguePoints:
          normalizeText(rawFatigue) !== "" && Number.isFinite(parsedFatigue)
            ? parsedFatigue
            : hours,
        remark: normalizeText(row[remarkIndex]),
        ...(historyCoverage ? { historyCoverage } : {}),
        ...(teamLeaderGapFill ? { teamLeaderGapFill } : {}),
        ...(guideModeIndex >= 0 && normalizeText(row[guideModeIndex]) === "独立"
          ? { guideMode: "independent" as const }
          : {}),
        ...(guideModeIndex >= 0 &&
        normalizeText(row[guideModeIndex]) === "手动复用"
          ? { manualGuideReuse: true as const }
          : {}),
        ...evidence,
      },
    ];
  });
}

export function parseWorkbook(
  workbook: XLSX.WorkBook,
  currentStaff: Staff[],
  options: WorkbookImportOptions = {}
): WorkbookImport {
  const configurationRestoreErrors: string[] = [];
  const parsedLeaveTypes = parseLeaveTypes(workbook);
  const staffWarnings: string[] = [];
  const staff = parseStaff(
    workbook,
    parsedLeaveTypes.types ?? options.leaveTypes ?? [],
    staffWarnings,
    configurationRestoreErrors
  );
  const effectiveStaff = staff !== undefined ? staff : currentStaff;
  const flightConfigurationErrors: string[] = [];
  const flights = parseFlights(workbook, flightConfigurationErrors);
  const templates = parseTemplates(workbook, flightConfigurationErrors);
  const weeklyFlightPlanImport = parseWeeklyFlightPlans(workbook);
  const weeklyFlightPlans =
    weeklyFlightPlanImport?.status === "valid"
      ? weeklyFlightPlanImport.plans
      : undefined;
  const positionRules = parsePositions(workbook, configurationRestoreErrors);
  const history = parseHistory(workbook, effectiveStaff);
  const parsedRules = parseScheduleRuleSettings(workbook, effectiveStaff);
  if (
    positionRules &&
    parsedRules.settings?.mobileSupervisorFillRules !== undefined
  )
    migrateLegacySupervisorFillConfiguration(
      positionRules,
      parsedRules.settings.mobileSupervisorFillRules
    );
  const latePriorityFrequencyAdjustments =
    parseLatePriorityFrequencyAdjustments(workbook, configurationRestoreErrors);
  const ordinaryPriorityFrequencyAdjustments =
    parseOrdinaryPriorityFrequencyAdjustments(
      workbook,
      configurationRestoreErrors
    );
  const ordinaryPriorityPositions = parseOrdinaryPriorityPositions(workbook);
  const dutyRoster = parseDutyRosterOverrides(workbook, effectiveStaff);
  const halfRest = parseHalfRestSelections(workbook);
  const leaderHistory = parseFlightLeaderCoverageHistory(workbook);
  const leaderRequirements = parseFlightLeaderRequirements(workbook);
  if (leaderRequirements.value !== undefined)
    parsedRules.settings = {
      ...parsedRules.settings,
      flightLeaderRequirements: leaderRequirements.value,
    };
  const flightPlanConfirmations = parseFlightPlanConfirmations(workbook);
  const flightSeasonOverrides = parseFlightSeasonOverrides(workbook);
  const flightIdentities = parseFlightIdentities(workbook);
  if (ordinaryPriorityPositions.present) {
    parsedRules.settings = {
      ...(parsedRules.settings ?? {}),
      ordinaryPriorityPositions: ordinaryPriorityPositions.value,
    };
  }
  const warnings = [
    ...flightIdentities.errors,
    ...flightConfigurationErrors,
    ...halfRest.warnings,
    ...leaderHistory.warnings,
    ...leaderRequirements.warnings,
    ...flightPlanConfirmations.warnings,
    ...flightSeasonOverrides.warnings,
    ...parsedRules.warnings,
    ...dutyRoster.warnings,
    ...parsedLeaveTypes.warnings,
    ...staffWarnings,
  ];
  // Older/partial parameter tables can supply defaults for ordinary import.
  // Complete restore must prove every parameter was actually in the file.
  const parameterRows = workbook.Sheets["规则参数"]
    ? rows(workbook, "规则参数")
    : [];
  const parameterCodeIndex = headerIndex(
    parameterRows[0] ?? [],
    ["参数代码"],
    0
  );
  const parameterCodes = new Set(
    parameterRows.slice(1).map((row) => normalizeText(row[parameterCodeIndex]))
  );
  configurationRestoreErrors.push(
    ...SCHEDULE_SETTING_DEFINITIONS.filter(
      (definition) =>
        !parameterCodes.has(definition.key) &&
        !OPTIONAL_CONFIGURATION_SCALARS.has(definition.key)
    ).map((definition) => `完整恢复缺少规则参数：${definition.label}`)
  );
  if (weeklyFlightPlanImport?.status === "invalid")
    warnings.push(weeklyFlightPlanImport.warning);
  const hasStandardSheet = Boolean(
    workbook.Sheets["航班负责人人数"] ||
    workbook.Sheets["负责人保障记录"] ||
    workbook.Sheets["航班长期档案"] ||
    workbook.Sheets["航班换季确认"] ||
    workbook.Sheets["半休选择"] ||
    workbook.SheetNames.some((name) => name.includes("休假类别")) ||
    staff ||
    flights ||
    templates ||
    weeklyFlightPlanImport ||
    positionRules ||
    history ||
    parsedRules.recognized ||
    latePriorityFrequencyAdjustments !== undefined ||
    ordinaryPriorityFrequencyAdjustments !== undefined ||
    ordinaryPriorityPositions.present ||
    workbook.SheetNames.some((name) => name.includes("值班轮值"))
  );
  const legacySchedule = hasStandardSheet
    ? undefined
    : parseLegacyScheduleWorkbook(workbook, effectiveStaff, {
        year: new Date().getFullYear(),
        ...options.legacySchedule,
      });
  if (legacySchedule?.recognizedSheets)
    warnings.push(
      `识别到旧版横向排班：${legacySchedule.recognizedSheets} 个工作日、${legacySchedule.readyRecords} 条可导入、${legacySchedule.reviewRecords} 条待确认`
    );
  if (
    staff?.length === 0 &&
    sheetHasDataRows(workbook, ["人员信息", "员工信息"])
  )
    warnings.push("人员信息工作表没有有效数据");
  if (
    flights?.length === 0 &&
    sheetHasDataRows(workbook, ["航班计划"], ["每周航班计划"])
  )
    warnings.push("航班计划工作表没有有效数据");
  if (
    templates?.length === 0 &&
    sheetHasDataRows(workbook, ["航班配置", "航班模板"])
  )
    warnings.push("航班配置工作表没有有效数据");
  if (positionRules?.length === 0 && sheetHasDataRows(workbook, ["岗位配置"]))
    warnings.push("岗位配置工作表没有有效数据");
  if (
    !workbook.Sheets["航班长期档案"] &&
    !workbook.Sheets["航班换季确认"] &&
    !workbook.Sheets["本季航班状态"] &&
    !staff &&
    !workbook.SheetNames.some((name) => name.includes("休假类别")) &&
    !flights &&
    !templates &&
    !weeklyFlightPlanImport &&
    !positionRules &&
    !history &&
    !parsedRules.recognized &&
    latePriorityFrequencyAdjustments === undefined &&
    ordinaryPriorityFrequencyAdjustments === undefined &&
    !ordinaryPriorityPositions.present &&
    !workbook.SheetNames.some((name) => name.includes("值班轮值")) &&
    !legacySchedule?.recognizedSheets
  )
    warnings.push("未识别到受支持的工作表");
  return {
    flightIdentities: flightIdentities.value,
    flightIdentityErrors: flightIdentities.errors,
    leaveTypes: parsedLeaveTypes.types,
    flightSeasonOverrides: flightSeasonOverrides.value,
    staff,
    flights,
    templates,
    flightConfigurationErrors,
    configurationRestoreErrors,
    weeklyFlightPlans,
    ...(weeklyFlightPlanImport
      ? { weeklyFlightPlanStatus: weeklyFlightPlanImport.status }
      : {}),
    positionRules,
    history,
    legacySchedule,
    settings: parsedRules.settings,
    latePriorityFrequencyAdjustments,
    ordinaryPriorityFrequencyAdjustments,
    dutyRosterOverrides: dutyRoster.value,
    halfRestSelections: halfRest.value,
    flightLeaderCoverageHistory: leaderHistory.value,
    flightPlanConfirmations: flightPlanConfirmations.value,
    dutyRosterInvalid: dutyRoster.warnings.length > 0,
    warnings,
  };
}

export async function importWorkbook(
  file: File,
  currentStaff: Staff[],
  options: WorkbookImportOptions = {}
): Promise<WorkbookImport> {
  const workbook = XLSX.read(await file.arrayBuffer(), {
    type: "array",
    cellDates: false,
  });
  return parseWorkbook(workbook, currentStaff, options);
}

export function buildConfigWorkbook(state: AppState): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  const activeStaffIds = new Set(state.staff.map((person) => person.id));
  append(
    workbook,
    "人员信息",
    [
      [
        "编号",
        "姓名",
        "是否可上夜班",
        "状态",
        "备注",
        "人员类型",
        "CX航前资质",
        "值班资质",
        "备勤资质",
        "是否为分队长",
        "休假类别编号",
        "可担任负责人",
      ],
      ...state.staff.map((person) => [
        person.id,
        person.name,
        person.nightShift ? "是" : "否",
        staffStatusLabel(person, state.leaveTypes),
        person.remark,
        person.staffType,
        person.cxPreflightQualified ? "是" : "否",
        person.dutyQualified ? "是" : "否",
        person.standbyQualified ? "是" : "否",
        person.teamLeader ? "是" : "否",
        person.leaveTypeId ?? "",
        person.flightLeaderQualified === true ? "是" : "否",
      ]),
    ],
    [10, 14, 16, 16, 24, 14, 14, 14, 14, 16, 30, 18]
  );
  append(
    workbook,
    "航班计划",
    [
      [
        "航班号",
        "开始时间",
        "结束时间",
        "预定人数（当天填写）",
        "涉及岗位（用逗号分隔）",
        "备注",
      ],
      ...withConfiguredFlightPositions(state.flights, state.positionRules).map(
        (flight) => [
          flight.flightNo,
          flight.startTime,
          flight.endTime,
          flight.bookedPassengers,
          flight.positions.join(","),
          flight.remark,
        ]
      ),
    ],
    [12, 12, 12, 12, 48, 24]
  );
  append(
    workbook,
    "航班配置",
    [
      ["航班号", "开始时间", "结束时间", "涉及岗位（用逗号分隔）", "备注"],
      ...withConfiguredFlightPositions(
        state.templates,
        state.positionRules
      ).map((template) => [
        template.flightNo,
        template.startTime,
        template.endTime,
        template.positions.join(","),
        template.remark,
      ]),
    ],
    [12, 12, 12, 48, 24]
  );
  append(
    workbook,
    "每周航班计划",
    [
      ["星期", "航班号（用逗号分隔）"],
      ...state.weeklyFlightPlans.map((entry) => [
        `星期${["一", "二", "三", "四", "五", "六", "日"][entry.weekday - 1]}`,
        entry.flightNos.join(","),
      ]),
    ],
    [12, 48]
  );
  append(
    workbook,
    "岗位配置",
    [
      [
        "航班号",
        "项目分类",
        "岗位名称",
        "备注",
        "可胜任人员（用逗号分隔）",
        "疲劳点数",
        "启用旅客人数",
        "提前撤岗分钟",
        "是否手动输入",
      ],
      ...state.positionRules.map((rule) => [
        rule.flightNo,
        rule.category,
        rule.name,
        rule.remark,
        rule.qualifiedStaffIds
          .filter((staffId) => activeStaffIds.has(staffId))
          .join(","),
        rule.fatiguePoints,
        rule.minPassengers,
        rule.earlyReleaseMinutes,
        rule.manual ? "是" : "否",
      ]),
    ],
    [12, 18, 16, 24, 48, 12, 18, 18, 16]
  );
  append(
    workbook,
    "普通重点岗位集合",
    [
      ["航司", "规范岗位"],
      ...state.settings.ordinaryPriorityPositions.map((item) => [
        item.airlineCode,
        item.position,
      ]),
    ],
    [12, 24]
  );
  appendScheduleRuleSheets(workbook, {
    ...state,
    settings: {
      ...state.settings,
      crossFlightPriorityPolicies:
        state.settings.crossFlightPriorityPolicies.map((rule) => ({
          ...rule,
          staffIds: rule.staffIds.filter((staffId) =>
            activeStaffIds.has(staffId)
          ),
        })),
      sameFlightStaffExclusions:
        state.settings.sameFlightStaffExclusions.filter((rule) =>
          rule.staffIds.every((id) => activeStaffIds.has(id))
        ),
    },
  });
  append(
    workbook,
    "末班重点次数修正",
    [
      ["月份", "人员编号", "航班号", "类别", "修正次数", "清零基准次数"],
      ...state.latePriorityFrequencyAdjustments.map((item) => [
        item.month,
        item.staffId,
        item.flightNo,
        item.kind,
        item.delta,
        item.resetBaseline ?? 0,
      ]),
    ],
    [12, 14, 14, 16, 12, 16]
  );
  append(
    workbook,
    "普通重点次数修正",
    [
      ["月份", "人员编号", "航司", "规范岗位", "修正次数", "清零基准次数"],
      ...state.ordinaryPriorityFrequencyAdjustments.map((item) => [
        item.month,
        item.staffId,
        item.airlineCode,
        item.position,
        item.delta,
        item.resetBaseline ?? 0,
      ]),
    ],
    [12, 14, 12, 18, 12, 16]
  );
  append(
    workbook,
    "值班轮值",
    [
      ["日期", "CX航前人员编号", "值班人员编号", "备勤1编号", "备勤2编号"],
      ...state.dutyRosterOverrides.map((item) => [
        item.date,
        item.cxPreflightStaffId ?? "",
        item.dutyStaffId ?? "",
        item.standbyStaffIds[0] ?? "",
        item.standbyStaffIds[1] ?? "",
      ]),
    ],
    [14, 20, 20, 16, 16]
  );
  append(
    workbook,
    "历史排班",
    [
      [
        "记录ID",
        "日期",
        "航班号",
        "岗位",
        "人员编号",
        "姓名",
        "开始时间",
        "结束时间",
        "工作时长(小时)",
        "疲劳点数",
        "备注",
        "历史覆盖范围",
        "分队长补差",
        "航班截载时间",
        "人工调整证据",
        "出勤时段",
        "引导安排",
        "航班开始时间",
      ],
      ...state.history.map((record) => [
        record.id,
        record.date,
        record.flightNo,
        record.position,
        record.staffId,
        record.staffName,
        record.startTime,
        record.endTime,
        record.workHours,
        record.fatiguePoints,
        record.remark,
        record.historyCoverage ?? "",
        record.teamLeaderGapFill ? "是" : "否",
        record.flightCutoffTime ?? record.endTime,
        serializeManualCountEvidence(record),
        record.attendanceIntervals
          ? JSON.stringify(record.attendanceIntervals)
          : "",
        record.guideMode === "independent"
          ? "独立"
          : record.manualGuideReuse
            ? "手动复用"
            : "",
        record.flightStartTime ?? "",
      ]),
    ],
    [18, 12, 12, 18, 16, 14, 12, 12, 16, 12, 32, 20, 14, 12, 36, 15, 12, 16]
  );
  appendLeaveTypes(workbook, state.leaveTypes);
  appendHalfRestSelections(workbook, state.halfRestSelections ?? []);
  appendFlightLeaderCoverageHistory(
    workbook,
    state.flightLeaderCoverageHistory ?? []
  );
  appendFlightLeaderRequirements(
    workbook,
    state.settings.flightLeaderRequirements ?? []
  );
  appendFlightPlanConfirmations(workbook, state.flightPlanConfirmations ?? []);
  appendFlightSeasonOverrides(workbook, state.flightSeasonOverrides);
  appendFlightIdentities(workbook, state.shared.flightIdentities);
  return workbook;
}

export function buildScheduleWorkbook(
  state: AppState,
  date: string,
  options: { historicalEdit?: boolean } = {}
): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  const assignments = state.assignments;
  const originalStarts = options.historicalEdit
    ? archivedFlightStarts(state.history, date)
    : undefined;
  const attendance = additionalAttendanceByAssignment(assignments);
  const sameDayWarningsByAssignment =
    state.settings.sameDayCrossFlightPriorityEnabled === false
      ? new Map<string, readonly { code: string; message: string }[]>()
      : sameAirlinePriorityWarningsByAssignment(
          assignments,
          state.positionRules
        );
  XLSX.utils.book_append_sheet(
    workbook,
    buildSchedulePrintSheet(state, date),
    "保障明细"
  );
  append(
    workbook,
    "排班结果",
    [
      [
        "日期",
        "航班号",
        "岗位",
        "姓名",
        "开始时间",
        "结束时间",
        "工作时长(小时)",
        "疲劳点数",
        "备注",
        "状态",
        "航班截载时间",
        "系统说明",
        "人员编号",
        "人工调整证据",
        "出勤时段",
        "引导安排",
        "航班开始时间",
      ],
      ...assignments.map((item) => [
        date,
        item.flightNo,
        item.position,
        item.staffName,
        item.startTime,
        item.endTime,
        item.staffId ? item.workHours : 0,
        item.staffId ? item.fatiguePoints : 0,
        assignmentWarningRemark(item.remark, item.manualRemark, [
          ...(item.manualOverrideWarnings ?? []),
          ...(sameDayWarningsByAssignment.get(item.id) ?? []),
        ]),
        item.status === "assigned"
          ? "已排"
          : item.status === "manual"
            ? "可留空"
            : "待补位",
        state.flights.find((flight) => flight.id === item.flightId)?.endTime ??
          item.endTime,
        (item.systemNotes ?? []).join("；"),
        item.staffId ?? "",
        serializeManualCountEvidence({
          ...item,
          ...temporaryPositionEvidence(item),
          assignmentRemarks: {
            remark: item.remark,
            manualRemark: item.manualRemark,
          },
        }),
        attendance.has(item.id) ? JSON.stringify(attendance.get(item.id)) : "",
        item.guideMode === "independent"
          ? "独立"
          : item.status === "manual" &&
              state.positionRules.some(
                (rule) =>
                  rule.id === item.positionRuleId && rule.category === "引导"
              )
            ? "手动复用"
            : "",
        (originalStarts
          ? originalStarts.get(item.flightNo)
          : state.flights.find((flight) => flight.id === item.flightId)
              ?.startTime) ?? "",
      ]),
    ],
    [12, 12, 16, 14, 12, 12, 16, 12, 24, 12, 12, 60, 16, 36, 15, 12, 16]
  );
  const people = new Map<string, Assignment[]>();
  assignments
    .filter((item) => item.staffId)
    .forEach((item) =>
      people.set(item.staffName, [...(people.get(item.staffName) ?? []), item])
    );
  append(
    workbook,
    "人员排班",
    [
      [
        "日期",
        "姓名",
        "航班号",
        "岗位",
        "开始时间",
        "结束时间",
        "工作时长(小时)",
      ],
      ...[...people.entries()].flatMap(([name, items]) =>
        items.map((item) => [
          date,
          name,
          item.flightNo,
          item.position,
          item.startTime,
          item.endTime,
          item.workHours,
        ])
      ),
    ],
    [12, 14, 12, 18, 12, 12, 16]
  );
  appendHalfRestSelections(
    workbook,
    (state.halfRestSelections ?? []).filter((row) => row.date === date)
  );
  appendFlightLeaderCoverageHistory(workbook, [
    { date, flights: flightLeaderCoverage(state) },
  ]);
  return workbook;
}

export function writeWorkbook(workbook: XLSX.WorkBook, fileName: string): void {
  const bytes = workbookBytes(workbook);
  downloadBlob(
    new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    fileName
  );
}
