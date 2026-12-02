import * as XLSX from "xlsx-js-style";
import { writeFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  buildConfigWorkbook,
  parseWorkbook,
} from "../../src/infrastructure/excel";
import {
  buildDutyRosterTemplateWorkbook,
  parseDutyRosterWorkbook,
} from "../../src/infrastructure/duty-roster-excel";
import { createStatePersistence } from "../../src/infrastructure/storage";
import { applyDutyRosterImport } from "../../src/app/workbook-actions";
import { getDutyRosterForDate } from "../../src/domain/duty-roster/roster";
import { createScheduleGenerationFacts } from "../../src/domain/shared/scheduling-facts";
import type {
  ScheduleWorkerRequest,
  ScheduleWorkerResponse,
} from "../../src/infrastructure/schedule-worker-protocol";
import { createTestAutoscheduleStore } from "../helpers/application";
import { buildScheduleWorkbook } from "../../src/infrastructure/excel";
import {
  dutyEarliestScenario,
  DUTY_EARLIEST_DATE as date,
} from "../helpers/duty-earliest-scenario";

afterEach(() => vi.unstubAllGlobals());

it.each([0, 1] as const)(
  "round-trips duty overlap with standby %s through real config/template XLSX and storage",
  (index) => {
    const state = dutyEarliestScenario();
    state.dutyRosterOverrides[0]!.standbyStaffIds = index
      ? ["p2", "p0"]
      : ["p0", "p2"];
    const bytes = XLSX.write(buildConfigWorkbook(state), {
      type: "array",
      bookType: "xlsx",
    });
    const imported = parseWorkbook(XLSX.read(bytes, { type: "array" }), []);
    expect(imported.dutyRosterOverrides).toEqual(state.dutyRosterOverrides);
    const template = XLSX.read(
      XLSX.write(buildDutyRosterTemplateWorkbook(state, date), {
        type: "array",
        bookType: "xlsx",
      }),
      { type: "array" }
    );
    const preview = parseDutyRosterWorkbook(template, state.staff, date);
    expect(preview.errors).toEqual([]);
    expect(preview.canApply).toBe(true);
    const target = dutyEarliestScenario();
    applyDutyRosterImport(target, preview);
    const expected = getDutyRosterForDate(target, date);
    expect(expected.dutyStaffId).toBe("p0");
    expect(expected.standbyStaffIds).toContain("p0");
    expect(new Set(expected.standbyStaffIds).size).toBe(2);
    let saved = "";
    const persistence = createStatePersistence({
      getItem: () => saved || null,
      setItem: (_key, value) => {
        saved = value;
      },
      removeItem: () => {
        saved = "";
      },
    });
    persistence.save(target);
    const restored = persistence.load();
    expect(getDutyRosterForDate(restored, date)).toEqual(expected);
    expect(restored.groups.B).toEqual(target.groups.B);
  }
);

it("still rejects duplicate standby seats as an atomic config import failure", () => {
  const state = dutyEarliestScenario();
  const book = buildConfigWorkbook(state);
  book.Sheets["值班轮值"] = XLSX.utils.aoa_to_sheet([
    ["日期", "CX航前人员编号", "值班人员编号", "备勤1编号", "备勤2编号"],
    [date, "p1", "p0", "p0", "p0"],
  ]);
  const imported = parseWorkbook(book, state.staff);
  expect(imported.dutyRosterOverrides).toBeUndefined();
  expect(imported.warnings.join("；")).toContain("两名备勤不能重复");
});

it("keeps duty/standby overlap through the real Worker/WASM and final Store/export artifacts", async () => {
  const state = dutyEarliestScenario();
  state.dutyRosterOverrides[0]!.standbyStaffIds = ["p0", "p2"];
  const messages: ScheduleWorkerResponse[] = [];
  const worker: {
    onmessage:
      ((event: MessageEvent<ScheduleWorkerRequest>) => Promise<void>) | null;
    postMessage: (message: ScheduleWorkerResponse) => void;
  } = {
    onmessage: null,
    postMessage: (message) => {
      messages.push(structuredClone(message));
    },
  };
  vi.stubGlobal("self", worker);
  await import("../../src/schedule.worker");
  await worker.onmessage!(
    new MessageEvent<ScheduleWorkerRequest>("message", {
      data: {
        state: createScheduleGenerationFacts(state),
        date,
        preferences: { halfRestStaffIds: [], halfRestModes: {} },
      },
    })
  );
  expect(messages.filter((message) => message.type === "error")).toEqual([]);
  const final = messages.find((message) => message.type === "result");
  if (final?.type !== "result") throw new Error("missing Worker final result");
  const checkpoints = messages.filter(
    (message) => message.type === "safe-result"
  );
  // A fast final result may finish before an intermediate snapshot is ready.
  for (const message of [...checkpoints, final]) {
    if (message.type !== "safe-result" && message.type !== "result") continue;
    expect(
      message.result.assignments.find((row) => row.flightId === "early")
        ?.staffId
    ).toBe("p0");
    expect(
      message.result.assignments.find((row) => row.flightId === "late")?.staffId
    ).toBe("p0");
    expect(message.result.safetyCredential?.phase).toBe("final");
  }
  const store = createTestAutoscheduleStore(state);
  store.getState().schedule.install(date, final.result);
  const installed = store.getState().model;
  const roster = getDutyRosterForDate(installed, date);
  expect(roster).toMatchObject({
    dutyStaffId: "p0",
    standbyStaffIds: ["p0", "p2"],
  });
  expect(final.result.unfilledCount).toBe(0);
  const resultBytes = XLSX.write(buildScheduleWorkbook(installed, date), {
    type: "buffer",
    bookType: "xlsx",
  });
  const resultBook = XLSX.read(resultBytes, { type: "buffer" });
  const resultRows = XLSX.utils.sheet_to_json<unknown[]>(
    resultBook.Sheets["排班结果"]!,
    { header: 1, defval: "" }
  );
  expect(resultRows).toHaveLength(4);
  const printedRows = XLSX.utils.sheet_to_json<unknown[]>(
    resultBook.Sheets["保障明细"]!,
    { header: 1, defval: "" }
  );
  const dutyRow = printedRows.find((row) => row[2] === "24小时值班人员")!;
  const standbyRow = printedRows.find((row) =>
    String(row[0]).startsWith("次日备勤一")
  )!;
  expect(dutyRow[3]).toBe("员工0");
  expect(standbyRow[1]).toBe("员工0");
  expect(standbyRow[3]).toBe("员工2");
  writeFileSync(
    "docs/acceptance/evidence/2026-12-02-duty-standby-result.xlsx",
    resultBytes
  );
  writeFileSync(
    "docs/acceptance/evidence/2026-12-02-duty-standby-final.json",
    JSON.stringify(
      {
        source:
          "synthetic Worker/WASM + real Store and XLSX; not owner browser acceptance",
        date,
        roster,
        safeCheckpoints: checkpoints.length,
        unfilledCount: final.result.unfilledCount,
        filledRows: final.result.assignments.filter(
          (row) => row.status === "assigned"
        ).length,
        assignments: final.result.assignments.map((row) => ({
          flightNo: row.flightNo,
          position: row.position,
          staffId: row.staffId,
          startTime: row.startTime,
          endTime: row.endTime,
        })),
        independentChecks: {
          dutyAndStandbySamePerson:
            roster.dutyStaffId === roster.standbyStaffIds[0],
          standbyDistinct:
            roster.standbyStaffIds[0] !== roster.standbyStaffIds[1],
          printedDutyAndStandbySamePerson: dutyRow[3] === standbyRow[1],
          printedStandbyDistinct: standbyRow[1] !== standbyRow[3],
          actualXlsxRows: resultRows.length - 1,
        },
      },
      null,
      2
    ) + "\n"
  );
});
