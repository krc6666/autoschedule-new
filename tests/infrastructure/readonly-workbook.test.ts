import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx-js-style";
import { buildReadonlyScheduleWorkbook } from "../../src/infrastructure/readonly-workbook";
import { publishableCloudModel } from "../helpers/cloud";

describe("readonly schedule export", () => {
  it("exports original history for the selected date, including unmatched flights, without today's assignments", () => {
    const model = publishableCloudModel();
    const record = {
      ...model.assignments[0]!,
      id: "historical-original",
      staffId: "",
      date: "2026-11-01",
      flightNo: "OLD999",
      position: "旧岗位",
      staffName: "历史人员",
    };
    model.history = [
      record,
      {
        ...record,
        id: "other-date",
        date: "2026-11-02",
        staffName: "不可混入",
      },
    ];
    const before = structuredClone(model);
    const bytes = XLSX.write(
      buildReadonlyScheduleWorkbook(model, record.date),
      { type: "buffer", bookType: "xlsx" }
    );
    const exported = XLSX.read(bytes, { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(
      exported.Sheets["历史排班"]!,
      { header: 1 }
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]!.slice(0, 6)).toEqual([
      record.id,
      record.date,
      "OLD999",
      "旧岗位",
      "",
      "历史人员",
    ]);
    expect(JSON.stringify(exported)).not.toContain("不可混入");
    expect(exported.Sheets["排班结果"]).toBeUndefined();
    expect(model).toEqual(before);
  });
  it("keeps the existing workbook format for the active schedule", () => {
    const model = publishableCloudModel();
    const workbook = buildReadonlyScheduleWorkbook(
      model,
      model.activeScheduleDate!
    );
    expect(workbook.Sheets["排班结果"]).toBeDefined();
    expect(
      XLSX.utils.sheet_to_json(workbook.Sheets["排班结果"]!, { header: 1 })
    ).toHaveLength(2);
  });
});
