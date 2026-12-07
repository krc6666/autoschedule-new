import { describe, expect, it } from "vitest";
import { positionFrequencyProfileForRule } from "../../src/domain/statistics/schedule-frequency";
import {
  latePriorityFrequencyProfileForRule,
  latePriorityFrequencyProfileWithSchedule,
} from "../../src/domain/statistics/late-priority-frequency";
import { buildMonthlyLatePriorityStatistics } from "../../src/domain/statistics/monthly-late-priority-statistics";
import { buildOrdinaryPriorityStatistics } from "../../src/domain/statistics/ordinary-priority-statistics";
import { createScheduleFrequencyFacts } from "../../src/domain/statistics/schedule-frequency";
import { createScheduleSafetyCredential } from "../../src/domain/kernel/schedule-safety-credential";
import { createTestAutoscheduleStore } from "../helpers/application";
import {
  TR_CREDIT_DATE as DATE,
  trCreditAssignment,
  trCreditFixture,
  trCreditHistory,
} from "../helpers/tr-delivery-credit";

describe("TR收费引导抵扣只进入送资料轮换", () => {
  it("使用本次已编译收费事实和当前班表时不再读取原历史", () => {
    const state = trCreditFixture();
    const id = state.staff[0]!.id;
    state.history = ["01", "03", "05"].map((d) =>
      trCreditHistory(id, `2026-12-${d}`)
    );
    const facts = createScheduleFrequencyFacts(state, DATE);
    const withoutHistoryReads = new Proxy(state, {
      get(target, property, receiver) {
        if (property === "history")
          throw new Error("TR credit read history twice");
        return Reflect.get(target, property, receiver);
      },
    });
    expect(
      positionFrequencyProfileForRule(
        withoutHistoryReads,
        id,
        "TR121",
        state.positionRules[0]!,
        DATE,
        facts,
        [trCreditAssignment(state, id, "charge")]
      ).currentMonthCount
    ).toBe(2);
  });

  it("同档案沿用TR岗位的实际非TR航班不获得抵扣", () => {
    const state = trCreditFixture();
    const id = state.staff[0]!.id;
    state.shared.flightIdentities = [
      {
        id: "service",
        displayName: "服务档案",
        aliases: [{ flightNo: "TR121" }, { flightNo: "AK151" }],
      },
    ];
    state.settings.latePriorityPositions = [
      { flightNo: "@SERVICE", position: "H05" },
    ];
    state.history = [
      trCreditHistory(id, "2026-12-01"),
      trCreditHistory(id, "2026-12-03"),
    ];
    const profile = latePriorityFrequencyProfileForRule(
      state,
      id,
      { ...state.flights[0]!, flightNo: "AK151" },
      state.positionRules[0]!,
      DATE
    );
    expect(profile.applies).toBe(true);
    expect(profile.counts.delivery.currentMonthCount).toBe(0);
  });
  it("航班长期档案合并展示后仍把收费日期放在送资料明细，实际合计保持0", () => {
    const state = trCreditFixture();
    const id = state.staff[0]!.id;
    state.shared.flightIdentities = [
      {
        id: "tr-service",
        displayName: "TR服务",
        aliases: [{ flightNo: "TR121" }],
      },
    ];
    state.settings.latePriorityPositions = [
      { flightNo: "@TR-SERVICE", position: "H05" },
    ];
    state.history = [
      trCreditHistory(id, "2026-12-01"),
      trCreditHistory(id, "2026-12-03"),
    ];
    const row = buildMonthlyLatePriorityStatistics(state, DATE).rows.find(
      (r) => r.staff.id === id
    )!;
    expect(row.totalCount).toBe(0);
    expect(
      row.flights["@TR-SERVICE"]!.categories["送资料"]!.trChargeGuideDates
    ).toEqual(["2026-12-01", "2026-12-03"]);
    expect(
      latePriorityFrequencyProfileForRule(
        state,
        id,
        state.flights[0]!,
        state.positionRules[0]!,
        DATE
      ).counts.delivery.currentMonthCount
    ).toBe(1);
  });
  it("A/B独立使用本组实际历史，切回后仍从本组派生", () => {
    const state = trCreditFixture();
    const id = state.staff[0]!.id;
    state.history = [
      trCreditHistory(id, "2026-12-01"),
      trCreditHistory(id, "2026-12-03"),
    ];
    const store = createTestAutoscheduleStore(state);
    const count = () => {
      const model = store.getState().model;
      return positionFrequencyProfileForRule(
        model,
        id,
        "TR121",
        {
          ...model.positionRules[0]!,
          flightNo: "TR121",
          name: "H05",
          remark: "送资料",
        },
        DATE
      ).currentMonthCount;
    };
    expect(count()).toBe(1);
    store.getState().switchGroup("B");
    expect(count()).toBe(0);
    store.getState().switchGroup("A");
    expect(count()).toBe(1);
  });

  it.each([
    "latePriorityFrequencyFacts",
    "latePriorityAggregateRotationFacts",
    "positionFrequencyFacts",
  ] as const)("%s安全材料包括同一编译的月收费事实", (key) => {
    const state = trCreditFixture();
    const facts = createScheduleFrequencyFacts(state, DATE);
    const context = {
      phase: "final" as const,
      [key]: { state, date: DATE, scheduleFrequency: facts },
    };
    const before = createScheduleSafetyCredential({
      date: DATE,
      assignments: [],
      context,
    });
    facts.trChargeGuideCredits = new Map([
      [state.staff[0]!.id, { dates: ["2026-12-01", "2026-12-03"], credit: 1 }],
    ]);
    const after = createScheduleSafetyCredential({
      date: DATE,
      assignments: [],
      context,
    });
    expect(after.contextFingerprint).not.toBe(before.contextFingerprint);
  });
  it.each([
    [0, 0],
    [1, 0],
    [2, 1],
    [3, 1],
    [4, 2],
  ])(
    "本月实际收费引导%s次，两个轮换入口按%s轮考虑，显示仍0",
    (count, expected) => {
      const state = trCreditFixture();
      const person = state.staff[0]!;
      state.history = Array.from({ length: count }, (_, i) =>
        trCreditHistory(person.id, `2026-12-0${i + 1}`)
      );
      const rule = state.positionRules[0]!;
      const ordinary = positionFrequencyProfileForRule(
        state,
        person.id,
        "TR121",
        rule,
        DATE
      );
      const late = latePriorityFrequencyProfileForRule(
        state,
        person.id,
        state.flights[0]!,
        rule,
        DATE
      );
      expect(ordinary.currentMonthCount).toBe(expected);
      expect(late.counts.delivery.currentMonthCount).toBe(expected);
      expect(late.counts.delivery.recentWorkdayCount).toBe(0);
      expect(late.previousWorkdayAssigned).toBe(false);
      expect(
        buildMonthlyLatePriorityStatistics(state, DATE).rows.find(
          (r) => r.staff.id === person.id
        )!.totalCount
      ).toBe(0);
      expect(
        buildOrdinaryPriorityStatistics(state, DATE).find(
          (r) => r.staff.id === person.id
        )!.effectiveCount
      ).toBe(0);
    }
  );

  it("月末奇数不带入下月，旧本月记录即时生效，不凭资质发抵扣", () => {
    const state = trCreditFixture();
    const id = state.staff[0]!.id;
    state.history = [
      trCreditHistory(id, "2026-11-30"),
      trCreditHistory(id, "2026-12-01"),
    ];
    const rule = state.positionRules[0]!;
    expect(
      positionFrequencyProfileForRule(state, id, "TR121", rule, DATE)
        .currentMonthCount
    ).toBe(0);
    state.history.push(trCreditHistory(id, "2026-12-02"));
    expect(
      positionFrequencyProfileForRule(state, id, "TR121", rule, DATE)
        .currentMonthCount
    ).toBe(1);
    expect(
      positionFrequencyProfileForRule(
        state,
        state.staff[1]!.id,
        "TR121",
        rule,
        DATE
      ).currentMonthCount
    ).toBe(0);
  });

  it("实际送资料原次数加抵扣；同一天不同TR航班分别算，重复档案不重复算", () => {
    const state = trCreditFixture();
    const id = state.staff[0]!.id;
    const first = trCreditHistory(id, "2026-12-01");
    state.history = [
      first,
      { ...first, id: "duplicate" },
      trCreditHistory(id, "2026-12-01", "收费/引导", "TR123"),
      trCreditHistory(id, "2026-12-03", "H05"),
    ];
    const rule = state.positionRules[0]!;
    expect(
      positionFrequencyProfileForRule(state, id, "TR121", rule, DATE)
        .currentMonthCount
    ).toBe(2);
    expect(
      latePriorityFrequencyProfileForRule(
        state,
        id,
        state.flights[0]!,
        rule,
        DATE
      ).counts.delivery.currentMonthCount
    ).toBe(2);
    expect(
      buildMonthlyLatePriorityStatistics(state, DATE).rows.find(
        (r) => r.staff.id === id
      )!.totalCount
    ).toBe(1);
  });

  it("当前收费人替代同日历史，人工基准不能代替实际承担者，清空立即撤销当日抵扣", () => {
    const state = trCreditFixture();
    const [a, b] = state.staff;
    state.history = [
      trCreditHistory(a!.id, "2026-12-01"),
      trCreditHistory(a!.id, DATE),
      trCreditHistory(b!.id, "2026-12-03"),
    ];
    const delivery = trCreditAssignment(state, a!.id);
    const charge = {
      ...trCreditAssignment(state, b!.id, "charge"),
      countBaseline: { staffId: a!.id, staffName: a!.name },
    };
    const assignments = [delivery, charge];
    const get = (id: string) =>
      latePriorityFrequencyProfileWithSchedule(
        state,
        id,
        delivery,
        assignments,
        DATE
      ).counts.delivery.currentMonthCount;
    expect(get(a!.id)).toBe(1); // actual delivery today only
    expect(get(b!.id)).toBe(1); // two actual charges, no delivery
    charge.staffId = null;
    charge.status = "unfilled";
    expect(get(b!.id)).toBe(0);
  });

  it("仅TR收费/引导进入抵扣，TR其他岗位及非TR送资料不受影响", () => {
    const state = trCreditFixture();
    const id = state.staff[0]!.id;
    state.history = [
      trCreditHistory(id, "2026-12-01"),
      trCreditHistory(id, "2026-12-02"),
      trCreditHistory(id, "2026-12-03", "引导"),
      trCreditHistory(id, "2026-12-04", "收费/引导", "AK151"),
    ];
    for (const [no, remark] of [
      ["AK151", "送资料"],
      ["TR121", "督导"],
      ["TR121", "一号"],
      ["TR121", "申报"],
    ]) {
      const rule = {
        ...state.positionRules[0]!,
        flightNo: no!,
        remark: remark!,
      };
      state.settings.ordinaryPriorityPositions.push({
        airlineCode: no!.slice(0, 2),
        position: "H05",
      });
      expect(
        positionFrequencyProfileForRule(state, id, no!, rule, DATE)
          .currentMonthCount
      ).toBe(0);
    }
  });
});
