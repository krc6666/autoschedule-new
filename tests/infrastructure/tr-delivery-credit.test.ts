import { afterEach, describe, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import * as XLSX from "xlsx-js-style";
import { createDefaultState } from "../../src/defaults";
import {
  buildConfigWorkbook,
  parseWorkbook,
} from "../../src/infrastructure/excel";
import {
  buildLatePriorityCountsWorkbook,
  parseLatePriorityCountsWorkbook,
} from "../../src/infrastructure/late-priority-counts-excel";
import { restorePersistedState } from "../../src/infrastructure/state-restoration";
import { createScheduleGenerationFacts } from "../../src/domain/shared/scheduling-facts";
import { positionFrequencyProfileForRule } from "../../src/domain/statistics/schedule-frequency";
import { buildMonthlyLatePriorityStatistics } from "../../src/domain/statistics/monthly-late-priority-statistics";
import type {
  ScheduleWorkerRequest,
  ScheduleWorkerResponse,
} from "../../src/infrastructure/schedule-worker-protocol";
import {
  TR_CREDIT_DATE as DATE,
  trCreditFixture,
  trCreditHistory,
} from "../helpers/tr-delivery-credit";

afterEach(() => vi.unstubAllGlobals());

describe("TR抵扣的保存恢复及实际Worker", () => {
  it("本月旧历史通过JSON及实际配置XLSX往返仍派生抵扣，次数导出保持0，不写抵扣账本", () => {
    const state = trCreditFixture();
    const a = state.staff[0]!;
    state.history = ["01", "03", "05", "07"].map((d) =>
      trCreditHistory(a.id, `2026-12-${d}`)
    );
    const before = JSON.stringify(state);
    const restored = restorePersistedState(
      JSON.parse(before),
      createDefaultState()
    )!;
    expect(
      positionFrequencyProfileForRule(
        restored,
        a.id,
        "TR121",
        restored.positionRules[0]!,
        DATE
      ).currentMonthCount
    ).toBe(2);
    const read = (book: XLSX.WorkBook) =>
      XLSX.read(XLSX.write(book, { type: "buffer", bookType: "xlsx" }), {
        type: "buffer",
      });
    const parsed = parseWorkbook(read(buildConfigWorkbook(state)), state.staff);
    const fromExcel = { ...state, history: parsed.history! };
    expect(parsed.history).toHaveLength(4);
    expect(
      positionFrequencyProfileForRule(
        fromExcel,
        a.id,
        "TR121",
        state.positionRules[0]!,
        DATE
      ).currentMonthCount
    ).toBe(2);
    const counts = parseLatePriorityCountsWorkbook(
      read(buildLatePriorityCountsWorkbook(state, DATE)),
      state,
      DATE
    );
    expect(counts.errors).toEqual([]);
    expect(
      counts.targets.find((t) => t.staffId === a.id && t.category === "送资料")!
        .finalCount
    ).toBe(0);
    expect(JSON.stringify(state)).toBe(before);
    expect(state.latePriorityFrequencyAdjustments).toEqual([]);
    expect(state.ordinaryPriorityFrequencyAdjustments).toEqual([]);
    const edited = structuredClone(fromExcel);
    edited.history[0]!.staffId = state.staff[1]!.id;
    expect(
      positionFrequencyProfileForRule(
        edited,
        a.id,
        "TR121",
        state.positionRules[0]!,
        DATE
      ).currentMonthCount
    ).toBe(1);
    expect(
      positionFrequencyProfileForRule(
        edited,
        state.staff[1]!.id,
        "TR121",
        state.positionRules[0]!,
        DATE
      ).currentMonthCount
    ).toBe(0);
  });

  it("实际Worker/WASM按四次收费抵两轮选择另一合法人员，最终统计仍是实际1和0", async () => {
    const state = trCreditFixture();
    state.positionRules = [state.positionRules[0]!];
    state.flights[0]!.positions = ["H05"];
    state.staff.forEach((p) => {
      p.dutyQualified = false;
    });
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
    const [a, b] = state.staff;
    state.history = ["03", "05", "07", "09"].map((d) =>
      trCreditHistory(a!.id, `2026-12-${d}`)
    );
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
    expect(messages.filter((m) => m.type === "error")).toEqual([]);
    const final = messages.find((m) => m.type === "result");
    if (final?.type !== "result") throw new Error("No final result");
    expect(final.result.unfilledCount).toBe(0);
    expect(final.result.assignments[0]!.staffId).toBe(b!.id);
    expect(final.result.safetyCredential?.phase).toBe("final");
    state.assignments = final.result.assignments;
    state.activeScheduleDate = DATE;
    const statistics = buildMonthlyLatePriorityStatistics(state, DATE);
    expect(statistics.rows.find((r) => r.staff.id === a!.id)!.totalCount).toBe(
      0
    );
    expect(statistics.rows.find((r) => r.staff.id === b!.id)!.totalCount).toBe(
      1
    );
    writeFileSync(
      "docs/acceptance/evidence/2026-12-07-tr-credit-worker.json",
      JSON.stringify(
        {
          date: DATE,
          history: state.history.map((r) => ({
            date: r.date,
            flightNo: r.flightNo,
            position: r.position,
            worker: state.staff.findIndex((p) => p.id === r.staffId) + 1,
          })),
          assignments: state.assignments.map((r) => ({
            flightNo: r.flightNo,
            position: r.position,
            worker: state.staff.findIndex((p) => p.id === r.staffId) + 1,
            status: r.status,
          })),
          actualCounts: statistics.rows.map((r) => ({
            worker: state.staff.findIndex((p) => p.id === r.staff.id) + 1,
            count: r.totalCount,
          })),
          safetyPhase: final.result.safetyCredential?.phase,
          unfilled: final.result.unfilledCount,
        },
        null,
        2
      ) + "\n"
    );
  }, 30_000);
});
