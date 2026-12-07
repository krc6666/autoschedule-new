import { describe, expect, it } from "vitest";
import { createDefaultState } from "../../src/defaults";
import { buildMonthlyLatePriorityStatistics } from "../../src/domain/statistics/monthly-late-priority-statistics";
import {
  latePriorityFrequencyProfileForRule,
  exceedsTr121NumberOneAutomaticLimit,
} from "../../src/domain/statistics/late-priority-frequency";
import { previousWorkdayLateProtection } from "../../src/domain/reviews/cross-day-recovery";
import { buildOrdinaryPriorityStatistics } from "../../src/domain/statistics/ordinary-priority-statistics";
import {
  resetMonthlyLatePriorityFrequencyCounts,
  updateLatePriorityFrequencyAdjustment,
} from "../../src/app/statistics-actions";
import { latePriorityKindForLabel } from "../../src/domain/reviews/late-priority-policy";
import { reassignmentSafetyReasons } from "../../src/domain/reviews/rotation-review-safety";
import { createLatePriorityFrequencyScheduleGuard } from "../../src/domain/kernel/schedule-guard";
import { createScheduleFrequencyFacts } from "../../src/domain/statistics/schedule-frequency";
import type { Assignment, PositionRule } from "../../src/model";
import { normalizeScheduleSettings } from "../../src/domain/rules/schedule-settings";
import { scheduleRuleFingerprint } from "../../src/domain/rules/schedule-rule-fingerprint";
import { createScheduleSafetyCredential } from "../../src/domain/kernel/schedule-safety-credential";

function scenario(remark = "") {
  const state = createDefaultState();
  state.staff = state.staff
    .filter((p) => p.staffType === "常规" && p.status === "正常")
    .slice(0, 2);
  const rule: PositionRule = {
    ...state.positionRules[0]!,
    id: "custom-role",
    flightNo: "TR121",
    name: "H99",
    remark,
    category: "常规" as const,
    manual: false,
    qualifiedStaffIds: state.staff.map((p) => p.id),
  };
  state.positionRules = [rule, { ...rule, id: "other-role", name: "H98" }];
  state.flights = [
    {
      id: "late",
      flightNo: "TR121",
      startTime: "22:00",
      endTime: "23:55",
      bookedPassengers: 0,
      positions: ["H99", "H98"],
      remark: "",
    },
  ];
  state.assignments = [];
  state.activeScheduleDate = null;
  state.settings.latePriorityFlightNumbers = ["TR121"];
  state.settings.latePriorityPositions = [
    { flightNo: "TR121", position: "H99" },
  ];
  state.settings.lateShiftRecoveryPositionRules = [];
  state.settings.ordinaryPriorityPositions = [];
  state.history = [
    {
      id: "previous",
      date: "2026-12-05",
      flightNo: "TR121",
      position: "H99",
      remark,
      staffId: state.staff[0]!.id,
      staffName: "人员甲",
      startTime: "22:00",
      endTime: "23:55",
      workHours: 2,
      fatiguePoints: 3,
    },
  ];
  return { state, rule };
}

describe("末班重点航班岗位范围", () => {
  it.each([
    "latePriorityFrequencyFacts",
    "latePriorityAggregateRotationFacts",
  ] as const)(
    "includes exact job selection in the final safety credential for %s",
    (key) => {
      const { state } = scenario();
      const credential = () =>
        createScheduleSafetyCredential({
          date: "2026-12-07",
          assignments: [],
          context: { phase: "final", [key]: { state, date: "2026-12-07" } },
        });
      const before = credential();
      state.settings.latePriorityPositions = [
        { flightNo: "TR121", position: "H98" },
      ];
      expect(credential().contextFingerprint).not.toBe(
        before.contextFingerprint
      );
    }
  );

  it("keeps the independent TR121 monthly automatic limit when its one-number job is not selected", () => {
    const { state, rule } = scenario("一号");
    state.history = [];
    state.latePriorityFrequencyAdjustments = [
      {
        month: "2026-12",
        staffId: state.staff[0]!.id,
        flightNo: "TR121",
        kind: "number-one",
        delta: 2,
      },
    ];
    state.settings.latePriorityPositions = [];
    expect(
      exceedsTr121NumberOneAutomaticLimit(
        state,
        state.staff[0]!.id,
        "TR121",
        rule,
        "2026-12-07"
      )
    ).toBe(true);
  });

  it.each(["常规", "分流", "机动督导"] as const)(
    "uses explicit selection for the supported job category %s",
    (category) => {
      const { state, rule } = scenario();
      rule.category = category;
      expect(
        buildMonthlyLatePriorityStatistics(state, "2026-12-07").rows.find(
          (row) => row.staff.id === state.staff[0]!.id
        )!.totalCount
      ).toBe(1);
      expect(
        latePriorityFrequencyProfileForRule(
          state,
          state.staff[0]!.id,
          state.flights[0]!,
          rule,
          "2026-12-07"
        ).applies
      ).toBe(true);
    }
  );

  it("normalizes the flight projection and changes the original rule fingerprint with the selection", () => {
    const { state } = scenario();
    const before = scheduleRuleFingerprint(state);
    state.settings = normalizeScheduleSettings({
      ...state.settings,
      latePriorityPositions: [
        { flightNo: " tr 121 ", position: " H99 " },
        { flightNo: "TR121", position: "H99" },
      ],
    });
    expect(state.settings.latePriorityPositions).toEqual([
      { flightNo: "TR121", position: "H99" },
    ]);
    expect(state.settings.latePriorityFlightNumbers).toEqual(["TR121"]);
    state.settings.latePriorityPositions = [];
    expect(scheduleRuleFingerprint(state)).not.toBe(before);
  });

  it("retains a deselected custom ledger through clearing the selected scope and restores it when reselected", () => {
    const { state } = scenario();
    const kind = latePriorityKindForLabel("TR121 / H99");
    updateLatePriorityFrequencyAdjustment(
      state,
      "2026-12",
      state.staff[0]!.id,
      "TR121",
      kind,
      2
    );
    const original = structuredClone(state.latePriorityFrequencyAdjustments);
    state.settings.latePriorityPositions = [
      { flightNo: "TR121", position: "H98" },
    ];
    resetMonthlyLatePriorityFrequencyCounts(state, "2026-12-07");
    expect(state.latePriorityFrequencyAdjustments).toEqual(original);
    state.settings.latePriorityPositions = [
      { flightNo: "TR121", position: "H99" },
    ];
    expect(
      buildMonthlyLatePriorityStatistics(state, "2026-12-07").rows.find(
        (row) => row.staff.id === state.staff[0]!.id
      )!.totalCount
    ).toBe(3);
  });

  it("resolves a custom ledger's original flight through the shared long-term identity", () => {
    const { state } = scenario();
    updateLatePriorityFrequencyAdjustment(
      state,
      "2026-12",
      state.staff[0]!.id,
      "TR121",
      latePriorityKindForLabel("TR121 / H99"),
      2
    );
    state.shared.flightIdentities = [
      {
        id: "late-service",
        displayName: "末班测试",
        aliases: [{ flightNo: "TR121" }, { flightNo: "TR999" }],
      },
    ];
    state.settings.latePriorityPositions = [
      { flightNo: "@LATE-SERVICE", position: "H99" },
    ];
    const row = buildMonthlyLatePriorityStatistics(
      state,
      "2026-12-07"
    ).rows.find((row) => row.staff.id === state.staff[0]!.id)!;
    expect(row.totalCount).toBe(3);
    expect(row.flights["@LATE-SERVICE"]!.totalCount).toBe(3);
  });
  it("counts a selected non-keyword job once and feeds that same count to rotation", () => {
    const { state, rule } = scenario();
    const statistics = buildMonthlyLatePriorityStatistics(state, "2026-12-07");
    const row = statistics.rows.find((r) => r.staff.id === state.staff[0]!.id)!;
    expect(row?.totalCount).toBe(1);
    expect(row.flights.TR121!.applicableCategories).toContain("TR121 / H99");
    const profile = latePriorityFrequencyProfileForRule(
      state,
      state.staff[0]!.id,
      state.flights[0]!,
      rule,
      "2026-12-07"
    );
    expect(profile.applies).toBe(true);
    expect(profile.totalCurrentMonthCount).toBe(1);
    expect(profile.previousWorkdayAssigned).toBe(true);
    expect(profile.counts[profile.targetKinds[0]!]!.currentMonthCount).toBe(1);
  });

  it("excludes an unchecked built-in job and an explicit empty selection without deleting history", () => {
    const { state, rule } = scenario("一号");
    state.settings.latePriorityPositions = [
      { flightNo: "TR121", position: "H98" },
    ];
    expect(
      buildMonthlyLatePriorityStatistics(state, "2026-12-07").rows.every(
        (r) => r.totalCount === 0
      )
    ).toBe(true);
    expect(
      latePriorityFrequencyProfileForRule(
        state,
        state.staff[0]!.id,
        state.flights[0]!,
        rule,
        "2026-12-07"
      ).applies
    ).toBe(false);
    state.settings.latePriorityPositions = [];
    expect(
      buildMonthlyLatePriorityStatistics(state, "2026-12-07").flightNumbers
    ).toEqual([]);
    expect(state.history).toHaveLength(1);
  });

  it("keeps ordinary scope and recovery sources independent and honors the strict late boundary", () => {
    const { state } = scenario();
    expect(
      previousWorkdayLateProtection(state, "2026-12-07").protectedStaffIds.size
    ).toBe(0);
    expect(buildOrdinaryPriorityStatistics(state, "2026-12-07")).toEqual([]);
    state.settings.ordinaryPriorityPositions = [
      { airlineCode: "TR", position: "H99" },
    ];
    expect(
      buildOrdinaryPriorityStatistics(state, "2026-12-07").find(
        (r) => r.staff.id === state.staff[0]!.id
      )!.effectiveCount
    ).toBe(1);
    expect(
      buildMonthlyLatePriorityStatistics(state, "2026-12-07").rows.find(
        (r) => r.staff.id === state.staff[0]!.id
      )!.totalCount
    ).toBe(1);
    state.history[0]!.endTime = "23:00";
    expect(
      buildMonthlyLatePriorityStatistics(state, "2026-12-07").rows.every(
        (r) => r.totalCount === 0
      )
    ).toBe(true);
  });

  it("preserves built-in classification, adds no duplicate, and preserves old null selection", () => {
    const { state } = scenario("申报/送资料");
    const row = buildMonthlyLatePriorityStatistics(
      state,
      "2026-12-07"
    ).rows.find((r) => r.staff.id === state.staff[0]!.id)!;
    expect(row.totalCount).toBe(1);
    expect(row.categories.送资料.effectiveCount).toBe(1);
    expect(row.categories.申报.effectiveCount).toBe(0);
    state.settings.latePriorityPositions = null;
    expect(
      buildMonthlyLatePriorityStatistics(state, "2026-12-07").rows.find(
        (r) => r.staff.id === state.staff[0]!.id
      )!.totalCount
    ).toBe(1);
  });

  it("round-trips manual correction and reset through the custom job ledger without touching ordinary counts", () => {
    const { state } = scenario();
    const kind = latePriorityKindForLabel("TR121 / H99");
    expect(
      updateLatePriorityFrequencyAdjustment(
        state,
        "2026-12",
        state.staff[0]!.id,
        "TR121",
        kind,
        2
      )
    ).toBe(true);
    expect(
      buildMonthlyLatePriorityStatistics(state, "2026-12-07").rows.find(
        (r) => r.staff.id === state.staff[0]!.id
      )!.totalCount
    ).toBe(3);
    expect(resetMonthlyLatePriorityFrequencyCounts(state, "2026-12-07")).toBe(
      true
    );
    expect(
      buildMonthlyLatePriorityStatistics(state, "2026-12-07").rows.every(
        (r) => r.totalCount === 0
      )
    ).toBe(true);
    expect(state.ordinaryPriorityFrequencyAdjustments).toEqual([]);
    expect(state.history).toHaveLength(1);
  });

  it("rejects a later comfort change that would put an established custom late job back onto its frequent worker", () => {
    const { state, rule } = scenario();
    state.staff.forEach((person) => {
      person.nightShift = true;
      person.dutyQualified = false;
    });
    state.settings.highLoadProtectionEnabled = false;
    state.settings.rollingLoadProtectionEnabled = false;
    state.settings.workloadBalanceEnabled = false;
    state.settings.crossFlightPriorityPolicies = [];
    state.settings.crossWorkdayQualificationReservations = [];
    const assignments: Assignment[] = [
      {
        id: "legal-custom",
        flightId: "late",
        flightNo: "TR121",
        positionRuleId: rule.id,
        position: rule.name,
        staffId: state.staff[1]!.id,
        staffName: state.staff[1]!.name,
        startTime: "22:00",
        endTime: "23:55",
        workHours: 2,
        fatiguePoints: rule.fatiguePoints,
        remark: "",
        manualRemark: "",
        status: "assigned",
      },
    ];
    state.history.push({
      ...state.history[0]!,
      id: "older",
      date: "2026-12-03",
    });
    const frequency = createScheduleFrequencyFacts(state, "2026-12-07");
    const context = {
      phase: "final" as const,
      latePriorityFrequencyFacts: {
        state,
        date: "2026-12-07",
        scheduleFrequency: frequency,
      },
    };
    const guard = createLatePriorityFrequencyScheduleGuard();
    expect(guard.validate(assignments, context)).toEqual([]);
    const reasons = reassignmentSafetyReasons({
      kind: "direct",
      state,
      assignments,
      assignmentId: "legal-custom",
      staffId: state.staff[0]!.id,
      date: "2026-12-07",
      intent: { kind: "staff-work-continuity-review" },
      frequencyFacts: frequency,
    });
    expect(reasons.some((reason) => reason.includes("末班"))).toBe(true);
    const damaged = assignments.map((item) => ({
      ...item,
      staffId: state.staff[0]!.id,
    }));
    expect(
      guard
        .validate(damaged, context)
        .some((violation) => violation.ruleId === "late-priority-frequency")
    ).toBe(true);
  });
});
