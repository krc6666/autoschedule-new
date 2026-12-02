import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getDutyRosterForDate,
  getMonthlyDutyRoster,
  getMonthlyDutyRosterStats,
  updateDutyRosterSlot,
} from "../../src/domain/duty-roster/roster";
import { buildScheduleFeedback } from "../../src/domain/feedback/schedule-feedback";
import {
  assertScheduleSafetyCredential,
  createScheduleSafetySession,
} from "../../src/domain/kernel/schedule-safety-session";
import {
  BUILT_IN_RULE_REGISTRY,
  builtInRulePreferences,
} from "../../src/domain/rules/built-in-rule-registry";
import { createScheduleRunFacts } from "../../src/domain/shared/schedule-run-facts";
import { buildDutyRosterPageModel } from "../../src/ui/projections/duty-roster-page-model";
import {
  dutyEarliestScenario,
  DUTY_EARLIEST_DATE as date,
} from "../helpers/duty-earliest-scenario";
import { generateSchedule } from "../helpers/generate-schedule";

afterEach(() => vi.restoreAllMocks());

describe("duty and standby overlap", () => {
  it.each([0, 1] as const)(
    "keeps standby %s when selecting its worker for duty, in both directions",
    (index) => {
      const state = dutyEarliestScenario();
      const before = getDutyRosterForDate(state, date);
      const standbyId = before.standbyStaffIds[index]!;
      // The previous duty worker need not qualify for standby: no cross-role swap.
      state.staff[0]!.standbyQualified = false;
      expect(updateDutyRosterSlot(state, date, "duty", standbyId)).toBeNull();
      expect(getDutyRosterForDate(state, date)).toMatchObject({
        dutyStaffId: standbyId,
        standbyStaffIds: before.standbyStaffIds,
      });

      const other = dutyEarliestScenario();
      const original = getDutyRosterForDate(other, date);
      expect(
        updateDutyRosterSlot(
          other,
          date,
          index ? "standby-1" : "standby-0",
          "p0"
        )
      ).toBeNull();
      const result = getDutyRosterForDate(other, date);
      expect(result.dutyStaffId).toBe("p0");
      expect(result.standbyStaffIds[index]).toBe("p0");
      expect(result.standbyStaffIds[1 - index]).toBe(
        original.standbyStaffIds[1 - index]
      );
    }
  );

  it("fills both standby seats with two qualified workers and keeps independent counts", () => {
    const state = dutyEarliestScenario();
    state.dutyRosterOverrides = [];
    state.staff[2]!.standbyQualified = false;
    state.staff.forEach((person, index) => {
      person.dutyQualified = index < 2;
    });
    const rows = getMonthlyDutyRoster(state, date);
    expect(
      rows.every((row) => row.standbyStaffIds.includes(row.dutyStaffId))
    ).toBe(true);
    expect(
      rows.every(
        (row) =>
          new Set(row.standbyStaffIds).size === 2 &&
          !row.standbyStaffIds.includes(null)
      )
    ).toBe(true);
    expect(
      rows.every(
        (row) =>
          !row.cxPreflightStaffId || row.cxPreflightStaffId !== row.dutyStaffId
      )
    ).toBe(true);
    const stats = getMonthlyDutyRosterStats(state, date);
    expect(
      stats
        .slice(0, 2)
        .every((item) => item.standbyDates.length === rows.length)
    ).toBe(true);
    expect(stats.reduce((sum, item) => sum + item.dutyDates.length, 0)).toBe(
      rows.length
    );
    expect(stats.reduce((sum, item) => sum + item.standbyDates.length, 0)).toBe(
      rows.length * 2
    );
    expect(buildDutyRosterPageModel(state, date).unfilledStandbyCount).toBe(0);
  });

  it("recovers a protected duty worker even when the replacement is on standby", () => {
    const state = dutyEarliestScenario();
    state.dutyRosterOverrides = [];
    state.staff.forEach((person, index) => {
      person.dutyQualified = index < 2;
      person.standbyQualified = index < 2;
      person.cxPreflightQualified = index === 2;
    });
    const before = getMonthlyDutyRoster(state, date);
    const first = before[0]!;
    state.settings.lateShiftRecoveryEnabled = true;
    state.settings.latePriorityFlightNumbers = ["ZZ900"];
    state.history = [
      {
        id: "protected",
        date: "2026-10-30",
        flightNo: "ZZ900",
        position: "G01",
        staffId: first.dutyStaffId!,
        staffName: "员工",
        startTime: "21:00",
        endTime: "23:55",
        workHours: 2.9,
        fatiguePoints: 10,
        remark: "一号",
      },
    ];
    const after = getMonthlyDutyRoster(state, date);
    expect(after[0]!.recoveryAdjusted).toBe(true);
    expect(after[0]!.dutyStaffId).not.toBe(first.dutyStaffId);
    expect(after.map((row) => row.standbyStaffIds)).toEqual(
      before.map((row) => row.standbyStaffIds)
    );
    expect(after.map((row) => row.dutyStaffId).sort()).toEqual(
      before.map((row) => row.dutyStaffId).sort()
    );
  });

  it("keeps two standby seats distinct after manual edits and rejects a corrupted override", () => {
    const state = dutyEarliestScenario();
    expect(updateDutyRosterSlot(state, date, "standby-0", "p2")).toBeNull();
    expect(getDutyRosterForDate(state, date).standbyStaffIds).toEqual([
      "p2",
      "p1",
    ]);
    state.dutyRosterOverrides[0]!.standbyStaffIds = ["p0", "p0"];
    const resolved = getDutyRosterForDate(state, date);
    expect(resolved.adjusted).toBe(false);
    expect(new Set(resolved.standbyStaffIds.filter(Boolean)).size).toBe(
      resolved.standbyStaffIds.filter(Boolean).length
    );
  });

  it("preserves duty morning/late locks through the full pipeline and rejects a later broken lock", async () => {
    const state = dutyEarliestScenario();
    state.dutyRosterOverrides[0]!.standbyStaffIds = ["p0", "p2"];
    const result = await generateSchedule(state, date);
    state.assignments = result.assignments;
    expect(result.unfilledCount).toBe(0);
    expect(
      result.assignments.find((row) => row.flightId === "early")?.staffId
    ).toBe("p0");
    expect(
      result.assignments.find((row) => row.flightId === "late")?.staffId
    ).toBe("p0");
    const feedback = buildScheduleFeedback(state, date).find(
      (item) => item.key === "duty-roster"
    )!;
    expect(feedback.text).not.toContain("轮值未完整配置");
    expect(feedback.text).not.toContain("值班与备勤发生冲突");
    const safety = createScheduleSafetySession({
      phase: "final",
      state,
      date,
      runFacts: createScheduleRunFacts(state, date),
    });
    expect(() =>
      safety.assertAssignmentsSafe(result.assignments)
    ).not.toThrow();
    const broken = result.assignments.map((row) =>
      row.flightId === "late"
        ? { ...row, staffId: "p1", staffName: "员工1" }
        : row
    );
    expect(() =>
      assertScheduleSafetyCredential({
        date,
        result: { ...result, assignments: broken },
        state,
      })
    ).toThrow();
  });

  it("rolls back a real final review that postpones the duty worker who also holds standby", async () => {
    const state = dutyEarliestScenario();
    state.dutyRosterOverrides[0]!.standbyStaffIds = ["p0", "p2"];
    const executor = BUILT_IN_RULE_REGISTRY.executionPlan(
      builtInRulePreferences(state.settings)
    )
      .flatMap((hook) => hook.execute)
      .find((item) => item.kind === "final-review")!;
    if (executor.kind !== "final-review")
      throw new Error("missing final review");
    const attempted = vi
      .spyOn(executor, "execute")
      .mockImplementation(({ assignments }) => {
        const changed = structuredClone([...assignments]);
        Object.assign(
          changed.find((row) => row.flightId === "early")!,
          { staffId: "p1", staffName: "员工1" }
        );
        Object.assign(
          changed.find((row) => row.flightId === "later")!,
          { staffId: "p0", staffName: "员工0" }
        );
        return changed;
      });
    const result = await generateSchedule(state, date);
    expect(attempted).toHaveBeenCalled();
    expect(
      result.assignments.find((row) => row.flightId === "early")?.staffId
    ).toBe("p0");
    expect(result.warnings.join("；")).toContain("推迟值班人员");
    expect(getDutyRosterForDate(state, date).standbyStaffIds).toEqual([
      "p0",
      "p2",
    ]);
  });
});
