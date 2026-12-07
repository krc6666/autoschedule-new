import type * as XLSX from "xlsx-js-style";
import type { ScheduleSettings } from "../model";
import { normalizeLatePriorityPositions } from "../domain/reviews/late-priority-policy";
import { append, rows } from "./excel-worksheet";
import { normalizeText } from "../utils";

const SHEET = "末班重点岗位范围";

export function parseLatePriorityPositions(workbook: XLSX.WorkBook): {
  present: boolean;
  value?: ScheduleSettings["latePriorityPositions"];
  warnings: string[];
} {
  if (!workbook.SheetNames.includes(SHEET))
    return { present: false, warnings: [] };
  const data = rows(workbook, SHEET)
    .slice(1)
    .filter((row) => row.some((value) => normalizeText(value)));
  if (data.length === 1 && normalizeText(data[0]![0]) === "原航班范围")
    return { present: true, value: null, warnings: [] };
  if (
    data.some(
      (row) =>
        normalizeText(row[0]) !== "指定" ||
        !normalizeText(row[1]) ||
        !normalizeText(row[2])
    )
  )
    return {
      present: true,
      warnings: [`${SHEET}含无效选择方式、航班或岗位，未导入该范围`],
    };
  return {
    present: true,
    value: normalizeLatePriorityPositions(
      data.map((row) => ({
        flightNo: normalizeText(row[1]),
        position: normalizeText(row[2]),
      }))
    ),
    warnings: [],
  };
}

export function appendLatePriorityPositions(
  workbook: XLSX.WorkBook,
  value: ScheduleSettings["latePriorityPositions"]
) {
  append(
    workbook,
    SHEET,
    [
      ["选择方式", "航班号", "岗位名称"],
      ...(value == null
        ? [["原航班范围", "", ""]]
        : value.map((item) => ["指定", item.flightNo, item.position])),
    ],
    [20, 24, 24]
  );
}
