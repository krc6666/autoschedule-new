import type * as XLSX from "xlsx-js-style";
import type { ScheduleSettings } from "../model";
import {
  PRIORITY_POSITION_ROLES,
  normalizePriorityPositionRoles,
} from "../domain/rules/priority-position-roles";
import { append, rows } from "./excel-worksheet";
import { normalizeText } from "../utils";

const SHEET = "岗位统一识别";

export function parsePriorityPositionRoles(workbook: XLSX.WorkBook): {
  present: boolean;
  value?: ScheduleSettings["priorityPositionRoles"];
  warnings: string[];
} {
  if (!workbook.SheetNames.includes(SHEET))
    return { present: false, warnings: [] };
  const data = rows(workbook, SHEET)
    .slice(1)
    .filter((row) => row.some((value) => normalizeText(value)));
  const parsed: ScheduleSettings["priorityPositionRoles"] = [];
  for (const [index, row] of data.entries()) {
    const flightNo = normalizeText(row[0]),
      position = normalizeText(row[1]);
    const role = PRIORITY_POSITION_ROLES.find(
      (item) => item.label === normalizeText(row[2])
    );
    if (!flightNo || !position || !role)
      return {
        present: true,
        warnings: [
          `${SHEET}第${index + 2}行航班、岗位或统一分类无效，未导入该设置`,
        ],
      };
    parsed.push({ flightNo, position, role: role.value });
  }
  return {
    present: true,
    value: normalizePriorityPositionRoles(parsed),
    warnings: [],
  };
}

export function appendPriorityPositionRoles(
  workbook: XLSX.WorkBook,
  value: ScheduleSettings["priorityPositionRoles"]
) {
  append(
    workbook,
    SHEET,
    [
      ["航班号", "岗位名称", "统一识别为"],
      ...value.map((item) => [
        item.flightNo,
        item.position,
        PRIORITY_POSITION_ROLES.find((role) => role.value === item.role)!.label,
      ]),
    ],
    [24, 24, 32]
  );
}
