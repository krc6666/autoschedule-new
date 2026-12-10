import { describe, expect, it } from "vitest";
import { designationScenario } from "../helpers/temporary-designation-scenario";
import { generateSchedule } from "../helpers/generate-schedule";
import { createScheduleSafetySession } from "../../src/domain/kernel/schedule-safety-session";
import { createScheduleRunFacts } from "../../src/domain/shared/schedule-run-facts";
import { createScheduleLedger } from "../../src/domain/kernel/schedule-ledger";
import { runScheduleMutationPlan } from "../../src/domain/kernel/schedule-pipeline";
import { defaultHighsSolver } from "../../src/infrastructure/solver/highs-solver";
import { normalizeTemporaryDesignations } from "../../src/domain/rules/temporary-designations";

const date = "2026-12-10";
describe("当天临时指定", () => {
  it("大于五航班时末尾均衡保留指定，并提示无法同时满足的航班数差距", async () => {
    const state = designationScenario();
    state.staff.push({ ...state.staff[0]!, id: "d", name: "人员d" });
    state.settings.dailyPrimaryPositionUniqueEnabled = false;
    const baseFlight = state.flights[0]!;
    const baseRules = state.positionRules;
    state.flights = Array.from({ length: 6 }, (_, i) => ({
      ...baseFlight,
      id: `f${i}`,
      flightNo: `AB${100 + i}`,
      startTime: `${String(i * 4).padStart(2, "0")}:00`,
      endTime: `${String(i * 4 + 2).padStart(2, "0")}:00`,
    }));
    state.positionRules = state.flights.flatMap((f, i) =>
      baseRules.map((r, j) => ({
        ...r,
        id: `r${i}-${j}`,
        flightNo: f.flightNo,
        qualifiedStaffIds: ["a", "b", "c", "d"],
      }))
    );
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: [0, 1, 2, 3].map((i) => ({
            flightId: `f${i}`,
            positionRuleId: `r${i}-0`,
            staffId: "a",
          })),
        },
      },
    });
    const counts = state.staff.map(
      (p) =>
        new Set(
          result.assignments
            .filter((a) => a.staffId === p.id)
            .map((a) => a.flightId)
        ).size
    );
    expect(Math.max(...counts) - Math.min(...counts)).toBe(2);
    expect(
      result.assignments.filter(
        (a) => a.staffId === "a" && a.position === "一号"
      )
    ).toHaveLength(4);
    expect(
      result.warnings.some(
        (w) =>
          w.includes("当天临时指定优先保留") && w.includes("航班数最多相差2")
      )
    ).toBe(true);
    expect(result.safetyCredential).toBeDefined();
  });
  it("同一岗位不能同时指定两人，重复相同要求去重", () => {
    const request = { flightId: "ab", positionRuleId: "r0", staffId: "a" };
    expect(
      normalizeTemporaryDesignations({ date, assignments: [request, request] })
        ?.assignments
    ).toHaveLength(1);
    expect(() =>
      normalizeTemporaryDesignations({
        date,
        assignments: [request, { ...request, staffId: "b" }],
      })
    ).toThrow("不能同时指定两个人");
  });
  it("同一人指定到两个重叠岗位时只落实合法的一条", async () => {
    const state = designationScenario();
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: state.positionRules.map((r) => ({
            flightId: "ab",
            positionRuleId: r.id,
            staffId: "a",
          })),
        },
      },
    });
    expect(result.assignments.filter((a) => a.staffId === "a")).toHaveLength(1);
    expect(result.unfilledCount).toBe(0);
  });
  it("六航班分支经过最终航班数均衡仍保留多条指定", async () => {
    const state = designationScenario();
    const originalRules = state.positionRules;
    state.settings.dailyPrimaryPositionUniqueEnabled = false;
    state.flights = Array.from({ length: 6 }, (_, i) => ({
      ...state.flights[0]!,
      id: `f${i}`,
      flightNo: `AB${100 + i}`,
      startTime: `${String(i * 4).padStart(2, "0")}:00`,
      endTime: `${String(i * 4 + 2).padStart(2, "0")}:00`,
    }));
    state.positionRules = state.flights.flatMap((flight, i) =>
      originalRules.map((r, j) => ({
        ...r,
        id: `r${i}-${j}`,
        flightNo: flight.flightNo,
      }))
    );
    const requests = [0, 3].map((i) => ({
      flightId: `f${i}`,
      positionRuleId: `r${i}-0`,
      staffId: "a",
    }));
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: { date, assignments: requests },
      },
    });
    for (const request of requests)
      expect(
        result.assignments.find(
          (a) => a.positionRuleId === request.positionRuleId
        )?.staffId
      ).toBe("a");
    expect(result.safetyCredential).toBeDefined();
  });
  it("指定可高于普通重点轮换，但仍留下真实轮换提醒", async () => {
    const state = designationScenario();
    state.settings.ordinaryPriorityPositions = [
      { airlineCode: "AB", position: "一号" },
    ];
    state.history = ["2026-12-04", "2026-12-06", "2026-12-08"].map((day) => ({
      id: day,
      date: day,
      flightNo: "AB100",
      position: "一号",
      staffId: "a",
      staffName: "人员a",
      startTime: "08:00",
      endTime: "10:00",
      workHours: 2,
      fatiguePoints: 1,
      remark: "",
    }));
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: [{ flightId: "ab", positionRuleId: "r0", staffId: "a" }],
        },
      },
    });
    expect(
      result.assignments.find((a) => a.positionRuleId === "r0")?.staffId
    ).toBe("a");
    expect(
      result.assignments
        .find((a) => a.positionRuleId === "r0")
        ?.decisionTrace?.some((d) => d.ruleId === "temporary-designation")
    ).toBe(true);
  });
  it("独立机动督导可以指定，既有柜台正常排满且不重复创建督导", async () => {
    const state = designationScenario();
    state.positionRules.push({
      ...state.positionRules[0]!,
      id: "supervisor",
      name: "督导",
      category: "机动督导",
      qualifiedStaffIds: ["a", "b"],
    });
    state.flights[0]!.positions.push("督导");
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: [
            { flightId: "ab", positionRuleId: "supervisor", staffId: "b" },
          ],
        },
      },
    });
    expect(
      result.assignments.filter((a) => a.positionRuleId === "supervisor")
    ).toHaveLength(1);
    expect(
      result.assignments.find((a) => a.positionRuleId === "supervisor")?.staffId
    ).toBe("b");
    expect(result.unfilledCount).toBe(0);
  });

  it("指定督导临时不可用时沿原流程补人，不重复生成督导岗位", async () => {
    const state = designationScenario();
    state.staff[0]!.status = "病假";
    state.staff.push({ ...state.staff[1]!, id: "d", name: "人员d" });
    for (const rule of state.positionRules)
      rule.qualifiedStaffIds = ["b", "c", "d"];
    state.positionRules.push({
      ...state.positionRules[0]!,
      id: "supervisor",
      name: "督导",
      category: "机动督导",
      qualifiedStaffIds: ["a", "b", "c", "d"],
    });
    state.flights[0]!.positions.push("督导");
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: [
            { flightId: "ab", positionRuleId: "supervisor", staffId: "a" },
          ],
        },
      },
    });
    const supervisors = result.assignments.filter(
      (row) => row.positionRuleId === "supervisor"
    );
    expect(supervisors).toHaveLength(1);
    expect(supervisors[0]?.staffId).not.toBe("a");
    expect(supervisors[0]?.status).toBe("assigned");
    expect(result.unfilledCount).toBe(0);
    expect(result.safetyCredential).toBeDefined();
  });

  it("KE166唯一可用督导先保留，重叠航班指定未落实但仍给出安全班表", async () => {
    const state = designationScenario();
    state.flights.push({
      ...state.flights[0]!,
      id: "ke",
      flightNo: "KE166",
      positions: ["督导", "H05"],
    });
    state.positionRules.push(
      {
        ...state.positionRules[0]!,
        id: "ke-supervisor",
        flightNo: "KE166",
        name: "督导",
        category: "机动督导",
        qualifiedStaffIds: ["a"],
      },
      {
        ...state.positionRules[0]!,
        id: "ke-counter",
        flightNo: "KE166",
        name: "H05",
        qualifiedStaffIds: ["b", "c"],
      }
    );
    state.positionRules = state.positionRules.filter((r) => r.id !== "r1");
    state.flights[0]!.positions = ["一号"];
    const baseline = await generateSchedule(state, date);
    expect(
      baseline.assignments.find((a) => a.positionRuleId === "ke-supervisor")
        ?.staffId
    ).toBe("a");
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: [{ flightId: "ab", positionRuleId: "r0", staffId: "a" }],
        },
      },
    });
    expect(
      result.assignments.find((a) => a.positionRuleId === "ke-supervisor")
        ?.staffId,
      JSON.stringify(result.assignments)
    ).toBe("a");
    expect(
      result.assignments.find((a) => a.positionRuleId === "r0")?.staffId
    ).not.toBe("a");
    expect(result.safetyCredential).toBeDefined();
  });

  it.each(["换人", "删除", "清空"])(
    "真实后置管线拒绝%s已落实指定并回退",
    async (mode) => {
      const state = designationScenario();
      const request = { flightId: "ab", positionRuleId: "r0", staffId: "a" };
      const result = await generateSchedule(state, date, {
        preferences: {
          halfRestStaffIds: [],
          temporaryDesignations: { date, assignments: [request] },
        },
      });
      const runFacts = createScheduleRunFacts(state, date);
      const session = createScheduleSafetySession({
        phase: "partial",
        state,
        date,
        runFacts,
        temporaryDesignations: [request],
      });
      const ledger = createScheduleLedger(result.assignments, {
        safetySession: session,
      });
      const target = result.assignments.find((a) => a.positionRuleId === "r0")!;
      const proposal = result.assignments.flatMap((a) =>
        a.id !== target.id
          ? [a]
          : mode === "删除"
            ? []
            : [
                {
                  ...a,
                  staffId: mode === "清空" ? null : "b",
                  staffName: "",
                  status:
                    mode === "清空"
                      ? ("unfilled" as const)
                      : ("assigned" as const),
                },
              ]
      );
      const warnings = await runScheduleMutationPlan(
        {
          state,
          date,
          ledger,
          runFacts,
          flights: state.flights,
          displayRulesByFlight: new Map(),
          lockedAssignmentIds: new Set([target.id]),
          solver: defaultHighsSolver,
          finalizeMobileSupervisors: async () => undefined,
        },
        [
          {
            ruleId: "position-rotation",
            label: "轮岗",
            stage: "position-rotation",
            executor: {
              kind: "post-schedule",
              id: "position-rotation",
              pass: "primary",
              execute: () => ({ assignments: proposal, warnings: [] }),
            },
          },
        ]
      );
      expect(ledger.snapshot()).toEqual(result.assignments);
      expect(warnings.join(" ")).toContain("临时指定");
    }
  );
  it("围绕多个指定重排，其余岗位仍合法完整，输入不被改写", async () => {
    const state = designationScenario();
    const before = structuredClone(state);
    const baseline = await generateSchedule(state, date);
    const original = baseline.assignments.find(
      (a) => a.positionRuleId === "r0"
    )!;
    const selected = original.staffId === "a" ? "b" : "a";
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: [
            { flightId: "ab", positionRuleId: "r0", staffId: selected },
            { flightId: "ab", positionRuleId: "r1", staffId: "c" },
          ],
        },
      },
    });
    expect(
      result.assignments.find((a) => a.positionRuleId === "r0")?.staffId
    ).toBe(selected);
    expect(
      result.assignments.find((a) => a.positionRuleId === "r1")?.staffId
    ).toBe("c");
    expect(result.unfilledCount).toBe(0);
    expect(state).toEqual(before);
    expect(result.safetyCredential).toBeDefined();
  });

  it("不授予资质、不跨日期、重叠指定不会同时硬塞上岗", async () => {
    const state = designationScenario();
    state.positionRules[0]!.qualifiedStaffIds = ["b"];
    const result = await generateSchedule(state, date, {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: [
            { flightId: "ab", positionRuleId: "r0", staffId: "a" },
            { flightId: "ab", positionRuleId: "r1", staffId: "a" },
          ],
        },
      },
    });
    expect(
      result.assignments.find((a) => a.positionRuleId === "r0")?.staffId
    ).toBe("b");
    expect(result.assignments.filter((a) => a.staffId === "a")).toHaveLength(1);
    const otherDate = await generateSchedule(state, "2026-12-12", {
      preferences: {
        halfRestStaffIds: [],
        temporaryDesignations: {
          date,
          assignments: [{ flightId: "ab", positionRuleId: "r0", staffId: "a" }],
        },
      },
    });
    expect(
      otherDate.assignments.every(
        (a) =>
          !a.decisionTrace?.some((d) => d.ruleId === "temporary-designation")
      )
    ).toBe(true);
  });
});
