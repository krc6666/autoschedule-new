import { describe, expect, it } from "vitest";
import { generateSchedule } from "../helpers/generate-schedule";
import { defaultHighsSolver } from "../../src/infrastructure/solver/highs-solver";
import { reviewLatePriorityFrequency } from "../../src/domain/reviews/late-priority-frequency-review";
import { reviewSamePositionFrequency } from "../../src/domain/reviews/position-frequency-review";
import { reviewConsecutivePositionRotation } from "../../src/domain/reviews/position-rotation-review";
import { reassignmentSafetyReasons } from "../../src/domain/reviews/rotation-review-safety";
import {
  TR_CREDIT_DATE as DATE,
  trCreditFixture,
  trCreditHistory,
  trCreditAssignment,
} from "../helpers/tr-delivery-credit";

function scenario() {
  const state = trCreditFixture();
  const [a, b] = state.staff;
  state.staff.forEach((p) => {
    p.dutyQualified = false;
  });
  state.positionRules = [state.positionRules[0]!];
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
  state.history = [
    trCreditHistory(b!.id, "2026-12-01", "H05"),
    ...["03", "05", "07", "09"].map((d) =>
      trCreditHistory(a!.id, `2026-12-${d}`)
    ),
  ];
  return state;
}

describe("TR送资料抵扣贯通初排与后置", () => {
  it("连续轮岗候选按当前收费人重算奇数进位，不读取旧班表", async () => {
    const state = scenario();
    const [a, b] = state.staff;
    const c = { ...b!, id: "tr-candidate-3", name: "抵扣人员3" };
    state.staff.push(c);
    state.positionRules[0]!.qualifiedStaffIds.push(c.id);
    state.settings.latePriorityPositions = [];
    state.history = [
      ...["01", "03", "05"].map((d) => trCreditHistory(b!.id, `2026-12-${d}`)),
      trCreditHistory(c.id, "2026-12-07", "H05"),
      trCreditHistory(a!.id, "2026-12-13", "H05"),
    ];
    const chargeRule = {
      ...state.positionRules[0]!,
      id: "charge",
      name: "收费/引导",
      remark: "",
    };
    state.positionRules.push(chargeRule);
    const charge = {
      ...trCreditAssignment(state, b!.id, "charge"),
      startTime: "18:00",
      endTime: "19:00",
      workHours: 1,
    };
    const assignments = [trCreditAssignment(state, a!.id), charge];
    expect(state.assignments).toEqual([]);
    await reviewConsecutivePositionRotation(
      defaultHighsSolver,
      state,
      assignments,
      DATE,
      new Set([charge.id])
    );
    expect(assignments[0]!.staffId).toBe(c.id);
    expect(charge.staffId).toBe(b!.id);
  });

  it.each([true, false])(
    "完整生成与全部后置保留低轮换次数人选，末班范围启用=%s",
    async (lateEnabled) => {
      const state = scenario();
      if (!lateEnabled) state.settings.latePriorityPositions = [];
      const result = await generateSchedule(state, DATE);
      expect(result.unfilledCount).toBe(0);
      expect(result.assignments).toHaveLength(1);
      expect(result.assignments[0]!.staffId).toBe(state.staff[1]!.id);
      expect(result.safetyCredential?.phase).toBe("final");
    },
    30_000
  );

  it("普通重点与末班复核都不能按实际0把岗位重新排给已有两轮抵扣的人", async () => {
    const state = scenario();
    const assignment = trCreditAssignment(state, state.staff[1]!.id);
    const assignments = [assignment];
    state.assignments = assignments;
    await reviewSamePositionFrequency(
      defaultHighsSolver,
      state,
      assignments,
      DATE,
      new Set()
    );
    expect(assignment.staffId).toBe(state.staff[1]!.id);
    await reviewLatePriorityFrequency(
      defaultHighsSolver,
      state,
      assignments,
      DATE,
      new Set()
    );
    expect(assignment.staffId).toBe(state.staff[1]!.id);
    const reasons = reassignmentSafetyReasons({
      kind: "direct",
      state,
      assignments,
      date: DATE,
      intent: { kind: "staff-work-continuity-review" },
      assignmentId: assignment.id,
      staffId: state.staff[0]!.id,
    });
    expect(reasons.some((r) => /末班|频率/.test(r))).toBe(true);
  });

  it("故意把合法结果换回高抵扣人选后，真实末班后置复核修复", async () => {
    const state = scenario();
    const assignments = [trCreditAssignment(state, state.staff[0]!.id)];
    await reviewLatePriorityFrequency(
      defaultHighsSolver,
      state,
      assignments,
      DATE,
      new Set()
    );
    expect(assignments[0]!.staffId).toBe(state.staff[1]!.id);
  });

  it.each(["qualification", "conflict", "lock"])(
    "无合法替代或被原锁定时保留已有抵扣者，不留空：%s",
    async (reason) => {
      const state = scenario();
      const a = state.staff[0]!;
      if (reason === "qualification")
        state.positionRules[0]!.qualifiedStaffIds = [a.id];
      if (reason === "conflict") {
        state.positionRules.push({
          ...state.positionRules[0]!,
          id: "fixed",
          name: "固定柜台",
          remark: "",
          manual: true,
          qualifiedStaffIds: [state.staff[1]!.id],
        });
      }
      if (reason === "lock") state.positionRules[0]!.manual = true;
      if (reason === "lock" || reason === "conflict") {
        const assignments = [trCreditAssignment(state, a.id)];
        if (reason === "conflict")
          assignments.push(
            trCreditAssignment(state, state.staff[1]!.id, "fixed")
          );
        const locked =
          reason === "lock"
            ? new Set([assignments[0]!.id])
            : new Set(["a-fixed"]);
        await reviewLatePriorityFrequency(
          defaultHighsSolver,
          state,
          assignments,
          DATE,
          locked
        );
        await reviewSamePositionFrequency(
          defaultHighsSolver,
          state,
          assignments,
          DATE,
          locked
        );
        expect(assignments[0]!.staffId).toBe(a.id);
        expect(
          assignments.every((assignment) => assignment.status === "assigned")
        ).toBe(true);
      } else {
        const result = await generateSchedule(state, DATE);
        expect(result.unfilledCount).toBe(0);
        expect(result.assignments[0]!.staffId).toBe(a.id);
      }
    },
    30_000
  );
});
