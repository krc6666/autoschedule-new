import { describe, expect, it } from "vitest";
import {
  latePriorityFrequencyKinds,
  latePriorityKinds,
} from "../../src/domain/reviews/late-priority-policy";
import { buildMonthlyLatePriorityStatistics } from "../../src/domain/statistics/monthly-late-priority-statistics";
import { positionFrequencyProfileForRule } from "../../src/domain/statistics/schedule-frequency";
import {
  trCreditFixture,
  trCreditHistory,
  trCreditAssignment,
  TR_CREDIT_DATE as DATE,
} from "../helpers/tr-delivery-credit";
import {
  renameGroupFlightReferences,
  removeFlightScopedReferences,
} from "../../src/domain/flights/group-flight-references";
import { createScheduleSafetyCredential } from "../../src/domain/kernel/schedule-safety-credential";
import { createScheduleFrequencyFacts } from "../../src/domain/statistics/schedule-frequency";
import {
  priorityPositionRole,
  normalizePriorityPositionRoles,
} from "../../src/domain/rules/priority-position-roles";

function configured(role: string) {
  const state = trCreditFixture();
  state.positionRules[0]!.remark = "实际岗位说明，备注不标准";
  Object.assign(state.settings, {
    priorityPositionRoles: [{ flightNo: "TR121", position: "H05", role }],
  });
  return state;
}

describe("岗位统一识别", () => {
  it("同航班不同收费岗位分别计次，同岗位的重复历史只计一次", () => {
    const state = configured("delivery");
    const id = state.staff[0]!.id;
    state.settings.priorityPositionRoles.push(
      { flightNo: "TR121", position: "H08", role: "charge-guide" },
      { flightNo: "TR121", position: "H09", role: "charge-guide" }
    );
    const first = trCreditHistory(id, "2026-12-01", "H08");
    state.history = [
      first,
      { ...first, id: "duplicate" },
      trCreditHistory(id, "2026-12-01", "H09"),
    ];
    expect(
      positionFrequencyProfileForRule(
        state,
        id,
        "TR121",
        state.positionRules[0]!,
        DATE
      ).currentMonthCount
    ).toBe(1);
  });
  it("航班改名和删除同步分类引用，历史原始记录不改写", () => {
    const state = configured("delivery");
    state.history = [trCreditHistory(state.staff[0]!.id, "2026-12-01", "H05")];
    const originalHistory = structuredClone(state.history);
    renameGroupFlightReferences(state.positionRules, state.settings, (no) =>
      no === "TR121" ? "TR123" : no
    );
    expect(
      priorityPositionRole({ flightNo: "TR123", name: "H05" }, state)
    ).toBe("delivery");
    expect(
      priorityPositionRole({ flightNo: "TR121", name: "H05" }, state)
    ).toBeUndefined();
    expect(removeFlightScopedReferences(state.settings, "TR123")).toBe(true);
    expect(state.settings.priorityPositionRoles).toEqual([]);
    expect(state.history).toEqual(originalHistory);
  });

  it("自选收费岗位的当日最终人员替代同日历史，月份奇数不串月", () => {
    const state = configured("delivery");
    const [a, b] = state.staff;
    state.positionRules[1]!.name = "H08";
    state.settings.priorityPositionRoles.push({
      flightNo: "TR121",
      position: "H08",
      role: "charge-guide",
    });
    state.history = [
      trCreditHistory(a!.id, "2026-11-30", "H08"),
      trCreditHistory(a!.id, "2026-12-01", "H08"),
      trCreditHistory(a!.id, DATE, "H08"),
      trCreditHistory(b!.id, "2026-12-03", "H08"),
    ];
    const charge = trCreditAssignment(state, b!.id, "charge");
    const facts = createScheduleFrequencyFacts(state, DATE);
    const count = (id: string) =>
      positionFrequencyProfileForRule(
        state,
        id,
        "TR121",
        state.positionRules[0]!,
        DATE,
        facts,
        [charge]
      ).currentMonthCount;
    expect(count(a!.id)).toBe(0);
    expect(count(b!.id)).toBe(1);
    charge.staffId = null;
    charge.status = "unfilled";
    expect(count(b!.id)).toBe(0);
  });
  it("精确原号优先于档案分类，不按相似岗位猜测，清洗去重并拒无效分类", () => {
    const state = configured("delivery");
    state.shared.flightIdentities = [
      {
        id: "service",
        displayName: "服务",
        aliases: [{ flightNo: "TR121" }, { flightNo: "TR123" }],
      },
    ];
    state.settings.priorityPositionRoles = normalizePriorityPositionRoles([
      { flightNo: "@SERVICE", position: "H05", role: "delivery" },
      { flightNo: "tr121", position: "H05", role: "declaration" },
      { flightNo: "TR121", position: "H05", role: "number-one" },
    ]);
    expect(state.settings.priorityPositionRoles).toHaveLength(2);
    expect(
      priorityPositionRole({ flightNo: "TR121", name: "H05" }, state)
    ).toBe("number-one");
    expect(
      priorityPositionRole({ flightNo: "TR123", name: "H05" }, state)
    ).toBe("delivery");
    expect(
      priorityPositionRole({ flightNo: "TR123", name: "H050" }, state)
    ).toBeUndefined();
    expect(
      normalizePriorityPositionRoles(
        JSON.parse('[{"flightNo":"TR121","position":"H05","role":"unknown"}]')
      )
    ).toEqual([]);
  });

  it.each([
    "latePriorityFrequencyFacts",
    "latePriorityAggregateRotationFacts",
    "positionFrequencyFacts",
  ] as const)("%s绑定分类配置，改变分类使旧凭证失效", (key) => {
    const state = configured("delivery");
    const context = {
      phase: "final" as const,
      [key]: {
        state,
        date: DATE,
        scheduleFrequency: createScheduleFrequencyFacts(state, DATE),
      },
    };
    const before = createScheduleSafetyCredential({
      date: DATE,
      assignments: [],
      context,
    });
    state.settings.priorityPositionRoles[0]!.role = "declaration";
    const after = createScheduleSafetyCredential({
      date: DATE,
      assignments: [],
      context,
    });
    expect(after.contextFingerprint).not.toBe(before.contextFingerprint);
  });
  it.each([
    ["number-one", "一号"],
    ["declaration", "申报"],
    ["delivery", "送资料"],
    ["supervisor", "督导"],
  ] as const)("显式%s覆盖不同备注并进入统计%s，保留原备注", (role, label) => {
    const state = configured(role!);
    const rule = state.positionRules[0]!;
    state.history = [trCreditHistory(state.staff[0]!.id, "2026-12-01", "H05")];
    const original = JSON.stringify(state);
    expect(latePriorityFrequencyKinds(rule, state)).toEqual([role]);
    const result = buildMonthlyLatePriorityStatistics(state, DATE);
    const own = result.rows.find((r) => r.staff.id === state.staff[0]!.id)!;
    expect(own.categories[label!]!.effectiveCount).toBe(1);
    expect(own.totalCount).toBe(1);
    expect(JSON.stringify(state)).toBe(original);
    expect(
      latePriorityKinds(state).filter((kind) => kind.startsWith("position:"))
    ).toEqual([]);
  });

  it("显式独立岗位覆盖备注，不混入原四类，自动识别可恢复", () => {
    const state = configured("separate");
    const rule = state.positionRules[0]!;
    rule.remark = "一号、申报、送资料";
    expect(latePriorityFrequencyKinds(rule, state)).toEqual([
      "position:TR121:H05",
    ]);
    Object.assign(state.settings, { priorityPositionRoles: [] });
    expect(latePriorityFrequencyKinds(rule, state)).toEqual([
      "number-one",
      "delivery",
    ]);
  });

  it("不加入末班的收费引导覆盖也参与已有本月抵扣，普通送资料目标共用覆盖", () => {
    const state = configured("delivery");
    state.positionRules[1]!.name = "H08";
    state.positionRules[1]!.remark = "临时收费与带路";
    Object.assign(state.settings, {
      priorityPositionRoles: [
        { flightNo: "TR121", position: "H05", role: "delivery" },
        { flightNo: "TR121", position: "H08", role: "charge-guide" },
      ],
    });
    state.history = ["01", "03", "05", "07"].map((d) =>
      trCreditHistory(state.staff[0]!.id, `2026-12-${d}`, "H08")
    );
    expect(
      positionFrequencyProfileForRule(
        state,
        state.staff[0]!.id,
        "TR121",
        state.positionRules[0]!,
        DATE
      ).currentMonthCount
    ).toBe(2);
    expect(
      buildMonthlyLatePriorityStatistics(state, DATE).rows.find(
        (r) => r.staff.id === state.staff[0]!.id
      )!.totalCount
    ).toBe(0);
  });
});
