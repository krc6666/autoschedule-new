import { afterEach, describe, expect, it, vi } from "vitest";
import { writeFileSync, readFileSync } from "node:fs";
import * as XLSX from "xlsx-js-style";
import {
  trCreditFixture,
  trCreditHistory,
  trCreditAssignment,
  TR_CREDIT_DATE as DATE,
} from "../helpers/tr-delivery-credit";
import {
  buildConfigWorkbook,
  parseWorkbook,
} from "../../src/infrastructure/excel";
import { normalizeScheduleSettings } from "../../src/domain/rules/schedule-settings";
import { restorePersistedState } from "../../src/infrastructure/state-restoration";
import { createDefaultState } from "../../src/defaults";
import { createScheduleGenerationFacts } from "../../src/domain/shared/scheduling-facts";
import type {
  ScheduleWorkerRequest,
  ScheduleWorkerResponse,
} from "../../src/infrastructure/schedule-worker-protocol";
import { buildMonthlyLatePriorityStatistics } from "../../src/domain/statistics/monthly-late-priority-statistics";
import { reviewLatePriorityFrequency } from "../../src/domain/reviews/late-priority-frequency-review";
import { reviewSamePositionFrequency } from "../../src/domain/reviews/position-frequency-review";
import { reassignmentSafetyReasons } from "../../src/domain/reviews/rotation-review-safety";
import { defaultHighsSolver } from "../../src/infrastructure/solver/highs-solver";
import { compileWorkbookConfigurationRestore } from "../../src/infrastructure/workbook-configuration-contract";
import { generateSchedule } from "../helpers/generate-schedule";

afterEach(() => vi.unstubAllGlobals());

describe("岗位统一识别配置往返", () => {
  it("自选送资料已有抵扣但无人具备替代资质时，完整生成仍安排合格者", async () => {
    const state = trCreditFixture();
    const a = state.staff[0]!;
    state.staff.forEach((person) => {
      person.dutyQualified = false;
    });
    state.positionRules = [
      {
        ...state.positionRules[0]!,
        remark: "原交接说明",
        qualifiedStaffIds: [a.id],
      },
    ];
    state.flights[0]!.positions = ["H05"];
    state.settings.priorityPositionRoles = [
      { flightNo: "TR121", position: "H05", role: "delivery" },
      { flightNo: "TR121", position: "H08", role: "charge-guide" },
    ];
    state.history = ["01", "03", "05", "07"].map((d) =>
      trCreditHistory(a.id, `2026-12-${d}`, "H08")
    );
    const result = await generateSchedule(state, DATE);
    expect(result.unfilledCount).toBe(0);
    expect(result.assignments[0]!.staffId).toBe(a.id);
    expect(result.assignments[0]!.remark).toBe("原交接说明");
    expect(result.safetyCredential?.phase).toBe("final");
  }, 30_000);
  it("下载模板包含空分类表且旧整包恢复回自动，非法分类不覆盖", () => {
    const state = trCreditFixture();
    const template = XLSX.read(
      readFileSync("public/template/排班工具配置模板.xlsx"),
      { type: "buffer" }
    );
    expect(
      parseWorkbook(template, state.staff).settings?.priorityPositionRoles
    ).toEqual([]);
    const book = buildConfigWorkbook(state);
    book.Sheets["岗位统一识别"] = XLSX.utils.aoa_to_sheet([
      ["航班号", "岗位名称", "统一识别为"],
      ["TR121", "H05", "unknown"],
    ]);
    const invalid = parseWorkbook(book, state.staff);
    expect(invalid.settings?.priorityPositionRoles).toBeUndefined();
    expect(
      invalid.warnings.some(
        (w) => w.includes("岗位统一识别") && w.includes("无效")
      )
    ).toBe(true);
    delete book.Sheets["岗位统一识别"];
    book.SheetNames = book.SheetNames.filter((n) => n !== "岗位统一识别");
    const old = compileWorkbookConfigurationRestore(
      parseWorkbook(book, state.staff)
    );
    expect(old.imported.settings?.priorityPositionRoles).toEqual([]);
  });

  it("真实Worker/WASM按自选送资料/收费类别轮换，后置拒绝换回且保留实际原文", async () => {
    const state = trCreditFixture();
    const [a, b] = state.staff;
    state.staff.forEach((person) => {
      person.dutyQualified = false;
    });
    state.positionRules = [state.positionRules[0]!];
    state.positionRules[0]!.remark = "资料交接，原备注原样保留";
    state.flights[0]!.positions = ["H05"];
    Object.assign(state.settings, {
      highLoadProtectionEnabled: false,
      rollingLoadProtectionEnabled: false,
      workloadBalanceEnabled: false,
      lateShiftRecoveryEnabled: false,
      positionTransitionPolicies: [],
      crossWorkdayQualificationReservations: [],
      crossFlightPriorityPolicies: [],
      airlineMixPolicies: [],
      dailyPrimaryPositionUniqueEnabled: false,
    });
    state.settings.priorityPositionRoles = [
      { flightNo: "TR121", position: "H05", role: "delivery" },
      { flightNo: "TR121", position: "H08", role: "charge-guide" },
    ];
    state.history = [
      trCreditHistory(b!.id, "2026-12-01", "H05"),
      ...["03", "05", "07", "09"].map((d) =>
        trCreditHistory(a!.id, `2026-12-${d}`, "H08")
      ),
    ];
    const messages: ScheduleWorkerResponse[] = [];
    const worker: {
      onmessage:
        ((event: MessageEvent<ScheduleWorkerRequest>) => Promise<void>) | null;
      postMessage: (message: ScheduleWorkerResponse) => void;
    } = {
      onmessage: null,
      postMessage: (message) => messages.push(structuredClone(message)),
    };
    vi.stubGlobal("self", worker);
    await import("../../src/schedule.worker");
    await worker.onmessage!(
      new MessageEvent<ScheduleWorkerRequest>("message", {
        data: {
          state: createScheduleGenerationFacts(state),
          date: DATE,
          preferences: { halfRestStaffIds: [], halfRestModes: {} },
        },
      })
    );
    const final = messages.find((message) => message.type === "result");
    if (final?.type !== "result") throw new Error("No worker result");
    expect(final.result.unfilledCount).toBe(0);
    expect(final.result.assignments[0]!.staffId).toBe(b!.id);
    expect(final.result.assignments[0]!.remark).toBe(
      state.positionRules[0]!.remark
    );
    expect(final.result.safetyCredential?.phase).toBe("final");
    const assignment = trCreditAssignment(state, b!.id);
    const reasons = reassignmentSafetyReasons({
      kind: "direct",
      state,
      assignments: [assignment],
      date: DATE,
      intent: { kind: "staff-work-continuity-review" },
      assignmentId: assignment.id,
      staffId: a!.id,
    });
    expect(reasons.some((reason) => /末班|频率/.test(reason))).toBe(true);
    assignment.staffId = a!.id;
    assignment.staffName = a!.name;
    await reviewLatePriorityFrequency(
      defaultHighsSolver,
      state,
      [assignment],
      DATE,
      new Set()
    );
    expect(assignment.staffId).toBe(b!.id);
    await reviewSamePositionFrequency(
      defaultHighsSolver,
      state,
      [assignment],
      DATE,
      new Set()
    );
    expect(assignment.staffId).toBe(b!.id);
    state.assignments = final.result.assignments;
    state.activeScheduleDate = DATE;
    const statistics = buildMonthlyLatePriorityStatistics(state, DATE);
    expect(
      statistics.rows.find((row) => row.staff.id === a!.id)!.totalCount
    ).toBe(0);
    expect(
      statistics.rows.find((row) => row.staff.id === b!.id)!.totalCount
    ).toBe(2);
    writeFileSync(
      "docs/acceptance/evidence/2026-12-07-position-roles-worker.json",
      JSON.stringify(
        {
          date: DATE,
          roles: state.settings.priorityPositionRoles,
          history: state.history.map((record) => ({
            date: record.date,
            flightNo: record.flightNo,
            position: record.position,
            worker:
              state.staff.findIndex((person) => person.id === record.staffId) +
              1,
          })),
          assignments: final.result.assignments.map((record) => ({
            flightNo: record.flightNo,
            position: record.position,
            remark: record.remark,
            worker:
              state.staff.findIndex((person) => person.id === record.staffId) +
              1,
          })),
          actualCounts: statistics.rows.map((row) => ({
            worker:
              state.staff.findIndex((person) => person.id === row.staff.id) + 1,
            count: row.totalCount,
          })),
          safetyPhase: final.result.safetyCredential?.phase,
          unfilled: final.result.unfilledCount,
          postProcessingRepaired: assignment.staffId === b!.id,
        },
        null,
        2
      ) + "\n"
    );
  }, 30_000);
  it("JSON与实际XLSX保留分类，缺表不覆盖局部导入、空表清空", () => {
    const state = trCreditFixture();
    state.settings.priorityPositionRoles = [
      { flightNo: "TR121", position: "H05", role: "delivery" },
    ];
    const restored = restorePersistedState(
      JSON.parse(JSON.stringify(state)),
      createDefaultState()
    )!;
    expect(restored.settings.priorityPositionRoles).toEqual(
      state.settings.priorityPositionRoles
    );
    const book = buildConfigWorkbook(state);
    const actual = XLSX.read(
      XLSX.write(book, { type: "buffer", bookType: "xlsx" }),
      { type: "buffer" }
    );
    expect(
      parseWorkbook(actual, state.staff).settings?.priorityPositionRoles
    ).toEqual(state.settings.priorityPositionRoles);
    expect(actual.SheetNames).toContain("岗位统一识别");
    actual.Sheets["岗位统一识别"] = XLSX.utils.aoa_to_sheet([
      ["航班号", "岗位名称", "统一识别为"],
    ]);
    expect(
      parseWorkbook(actual, state.staff).settings?.priorityPositionRoles
    ).toEqual([]);
    delete actual.Sheets["岗位统一识别"];
    actual.SheetNames = actual.SheetNames.filter((n) => n !== "岗位统一识别");
    expect(
      parseWorkbook(actual, state.staff).settings?.priorityPositionRoles
    ).toBeUndefined();
    expect(normalizeScheduleSettings({}).priorityPositionRoles).toEqual([]);
  });
});
