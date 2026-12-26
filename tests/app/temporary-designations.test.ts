import { describe, expect, it, vi } from "vitest";
import { designationScenario } from "../helpers/temporary-designation-scenario";
import {
  createTestApplicationCoordinator,
  createTestAutoscheduleStore,
  setTestScheduleRunner,
} from "../helpers/application";
import { generateSchedule } from "../helpers/generate-schedule";

const date = "2026-12-10";
const preferences = {
  loadScheduleDate: () => date,
  saveScheduleDate: vi.fn(),
  loadScheduleZoom: () => null,
  saveScheduleZoom: vi.fn(),
};
function application() {
  const state = designationScenario();
  const store = createTestAutoscheduleStore(state);
  const coordinator = createTestApplicationCoordinator(store, {
    preferences,
    confirm: () => true,
  });
  return { coordinator, store };
}
describe("临时指定预览采用", () => {
  it("资料变化后拒绝旧预览，关闭不采用，计算失败保留原资料", async () => {
    const { coordinator, store } = application();
    await coordinator.handle({ type: "open-temporary-designations" });
    await coordinator.handle({
      type: "set-temporary-designation",
      request: { flightId: "ab", positionRuleId: "r0", staffId: "a" },
    });
    setTestScheduleRunner(coordinator, {
      calculate: async (model, day, prefs) => ({
        kind: "completed",
        result: await generateSchedule(model, day, { preferences: prefs }),
      }),
    });
    await coordinator.handle({ type: "preview-temporary-designations" });
    const updated = structuredClone(coordinator.model());
    updated.positionRules[0]!.fatiguePoints = 4;
    store.getState().replaceModel(updated);
    const beforeApply = structuredClone(coordinator.model());
    await coordinator.handle({ type: "apply-temporary-designations" });
    expect(coordinator.model()).toEqual(beforeApply);
    expect(coordinator.view().dialog).toMatchObject({
      preview: null,
      error: expect.stringContaining("已变化"),
    });
    await coordinator.handle({ type: "close-dialog" });
    expect(coordinator.model()).toEqual(beforeApply);
    await coordinator.handle({ type: "open-temporary-designations" });
    await coordinator.handle({
      type: "set-temporary-designation",
      request: { flightId: "ab", positionRuleId: "r0", staffId: "a" },
    });
    setTestScheduleRunner(coordinator, {
      calculate: async () => {
        throw new Error("测试计算失败");
      },
    });
    await coordinator.handle({ type: "preview-temporary-designations" });
    expect(coordinator.view().dialog).toMatchObject({
      planning: false,
      preview: null,
      error: expect.stringContaining("原班表保持不变"),
    });
    expect(coordinator.model()).toEqual(beforeApply);
  });
  it("计算中关闭窗口后，不采用迟到的安全结果", async () => {
    const { coordinator } = application();
    await coordinator.handle({ type: "open-temporary-designations" });
    await coordinator.handle({
      type: "set-temporary-designation",
      request: { flightId: "ab", positionRuleId: "r0", staffId: "a" },
    });
    const original = structuredClone(coordinator.model());
    const result = await generateSchedule(original, date);
    let resolveCalculation!: (value: {
      kind: "completed";
      result: typeof result;
    }) => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    setTestScheduleRunner(coordinator, {
      calculate: () => {
        started();
        return new Promise((resolve) => {
          resolveCalculation = resolve;
        });
      },
    });
    const pending = coordinator.handle({
      type: "preview-temporary-designations",
    });
    await ready;
    await coordinator.handle({ type: "close-dialog" });
    resolveCalculation({ kind: "completed", result });
    await pending;
    expect(coordinator.view().dialog).toBeNull();
    expect(coordinator.model()).toEqual(original);
  });
  it("切组后不采用原组预览，新组输入为空", async () => {
    const { coordinator } = application();
    await coordinator.handle({ type: "open-temporary-designations" });
    await coordinator.handle({
      type: "set-temporary-designation",
      request: { flightId: "ab", positionRuleId: "r0", staffId: "a" },
    });
    await coordinator.handle({ type: "switch-group", groupId: "B" });
    const group = structuredClone(coordinator.model());
    await coordinator.handle({ type: "apply-temporary-designations" });
    expect(coordinator.model()).toEqual(group);
    await coordinator.handle({ type: "open-temporary-designations" });
    expect(coordinator.view().dialog).toMatchObject({
      groupId: "B",
      requests: [],
      preview: null,
    });
  });
  it("预览不写入，确认后才安装；关闭、换日期及输入变化不误用预览", async () => {
    const { coordinator } = application();
    await coordinator.handle({ type: "change-date", date });
    await coordinator.handle({ type: "open-temporary-designations" });
    expect(coordinator.view().dialog?.kind).toBe("temporary-designations");
    const flight = coordinator.model().flights[0]!;
    const rule = coordinator
      .model()
      .positionRules.find((r) => !r.manual && r.qualifiedStaffIds.length)!;
    const chosen = coordinator
      .model()
      .staff.find(
        (p) =>
          rule.qualifiedStaffIds.includes(p.id) &&
          p.status === "正常" &&
          p.staffType === "常规" &&
          !p.teamLeader &&
          p.nightShift
      )!;
    const request = {
      flightId: flight.id,
      positionRuleId: rule.id,
      staffId: chosen.id,
    };
    const original = structuredClone(coordinator.model());
    await coordinator.handle({ type: "set-temporary-designation", request });
    setTestScheduleRunner(coordinator, {
      calculate: async (model, day, prefs) => ({
        kind: "completed",
        result: await generateSchedule(model, day, { preferences: prefs }),
      }),
    });
    await coordinator.handle({ type: "preview-temporary-designations" });
    expect(coordinator.model()).toEqual(original);
    const dialog = coordinator.view().dialog;
    if (dialog?.kind !== "temporary-designations")
      throw new Error("指定窗口缺失");
    expect(dialog.preview?.result.safetyCredential).toBeDefined();
    await coordinator.handle({ type: "apply-temporary-designations" });
    expect(coordinator.model().activeScheduleDate).toBe(date);
    expect(
      coordinator.model().assignments.find((a) => a.positionRuleId === rule.id)
        ?.staffId
    ).toBe(request.staffId);
    expect(coordinator.model().settings).toEqual(original.settings);
    await coordinator.handle({ type: "change-date", date: "2026-12-12" });
    await coordinator.handle({ type: "open-temporary-designations" });
    expect(coordinator.view().dialog).toBeNull();
    expect(coordinator.view().toast?.message).toContain("当前日期没有班表");
  });
});
