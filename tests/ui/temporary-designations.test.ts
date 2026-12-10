// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createDefaultState } from "../../src/defaults";
import { designationScenario } from "../helpers/temporary-designation-scenario";
import {
  mountElement,
  settleLit,
  type LitTestElement,
} from "./lit-test-helpers";
import {
  UI_COMMAND_EVENT,
  type UiCommand,
} from "../../src/ui/events/ui-command";
import "../../src/ui/components/schedule-toolbar";
import "../../src/ui/components/app-dialog";
import "../../src/ui/components/autoschedule-app";
import type { AutoscheduleAppElement } from "../../src/ui/components/autoschedule-app";
import {
  createTestApplicationCoordinator,
  createTestAutoscheduleStore,
  setTestScheduleRunner,
} from "../helpers/application";
import { generateSchedule } from "../helpers/generate-schedule";

describe("当天临时指定界面", () => {
  it("完整界面命令链从工具栏添加指定到预览采用，确认前保留原表", async () => {
    const date = "2026-12-10";
    const store = createTestAutoscheduleStore(designationScenario());
    store
      .getState()
      .schedule.install(
        date,
        await generateSchedule(store.getState().model, date)
      );
    const element = await mountElement<AutoscheduleAppElement>(
      "autoschedule-app",
      { model: store.getState().model }
    );
    const coordinator = createTestApplicationCoordinator(store, {
      preferences: {
        loadScheduleDate: () => date,
        saveScheduleDate: () => {},
        loadScheduleZoom: () => null,
        saveScheduleZoom: () => {},
      },
      confirm: () => true,
      onViewChange: (view) => {
        element.view = view;
      },
    });
    element.commandHandler = coordinator;
    const unsubscribe = store.subscribe((state) => {
      element.model = state.model;
      element.view = coordinator.view();
    });
    try {
      await coordinator.handle({ type: "navigate", section: "schedule" });
      await settleLit();
      const button = (label: string) =>
        [...element.querySelectorAll<HTMLButtonElement>("button")].find(
          (b) => b.textContent?.trim() === label
        )!;
      button("当天临时指定").click();
      await vi.waitFor(async () => {
        await settleLit();
        expect(
          element.querySelector('select[aria-label="选择岗位"]')
        ).not.toBeNull();
      });
      const original = structuredClone(store.getState().model);
      const previous = original.assignments.find(
        (a) => a.positionRuleId === "r0"
      )!.staffId;
      const chosen = previous === "a" ? "b" : "a";
      const task = element.querySelector<HTMLSelectElement>(
        'select[aria-label="选择岗位"]'
      )!;
      task.value = JSON.stringify(["ab", "r0"]);
      task.dispatchEvent(new Event("change", { bubbles: true }));
      await settleLit();
      const staff = element.querySelector<HTMLSelectElement>(
        'select[aria-label="指定人员"]'
      )!;
      staff.value = chosen;
      staff.dispatchEvent(new Event("change", { bubbles: true }));
      await settleLit();
      button("增加岗位").click();
      await vi.waitFor(() => {
        expect(coordinator.view().dialog).toMatchObject({
          requests: [{ staffId: chosen }],
        });
      });
      await settleLit();
      setTestScheduleRunner(coordinator, {
        calculate: async (model, day, preferences) => ({
          kind: "completed",
          result: await generateSchedule(model, day, { preferences }),
        }),
      });
      button("生成预览").click();
      await vi.waitFor(
        async () => {
          await settleLit();
          expect(button("采用此预览")).toBeDefined();
        },
        { timeout: 5000 }
      );
      expect(store.getState().model).toEqual(original);
      expect(element.textContent?.replace(/\s+/g, " ")).toContain(
        "已落实 1 / 1 条指定"
      );
      button("采用此预览").click();
      await vi.waitFor(() => {
        expect(
          store
            .getState()
            .model.assignments.find((a) => a.positionRuleId === "r0")?.staffId
        ).toBe(chosen);
      });
      expect(store.getState().model.settings).toEqual(original.settings);
      expect(coordinator.view().dialog).toBeNull();
    } finally {
      unsubscribe();
      element.remove();
    }
  });

  it("排班工具栏提供入口，历史编辑时不提供", async () => {
    const model = createDefaultState();
    const commands: UiCommand[] = [];
    const element = await mountElement<
      LitTestElement & { historyEditDate: string | null }
    >("autoschedule-schedule-toolbar", { model, date: "2026-12-10" });
    element.addEventListener(UI_COMMAND_EVENT, (e) =>
      commands.push((e as CustomEvent<UiCommand>).detail)
    );
    const button = [...element.querySelectorAll("button")].find((b) =>
      b.textContent.includes("当天临时指定")
    );
    expect(button).toBeDefined();
    button!.click();
    expect(commands).toContainEqual({ type: "open-temporary-designations" });
    element.historyEditDate = "2026-12-10";
    await settleLit();
    expect(element.textContent).not.toContain("当天临时指定");
  });
  it("窗口说明仅当天，原生选择岗位和合格人员；查看关闭不改业务模型", async () => {
    const model = createDefaultState();
    const before = structuredClone(model);
    const element = await mountElement<LitTestElement>(
      "autoschedule-app-dialog",
      {
        model,
        dialog: {
          kind: "temporary-designations",
          date: "2026-12-10",
          groupId: "A",
          requests: [],
          planning: false,
          preview: null,
          error: "",
        },
      }
    );
    expect(element.textContent).toContain("仅用于 2026-12-10");
    expect(
      element.querySelector('select[aria-label="选择岗位"]')
    ).not.toBeNull();
    expect(
      element.querySelector('select[aria-label="指定人员"]')
    ).not.toBeNull();
    expect(element.textContent).toContain("生成预览");
    expect(model).toEqual(before);
  });
  it("真实岗位与人员选择发出临时增加命令，不改模型", async () => {
    const model = designationScenario();
    const before = structuredClone(model);
    const commands: UiCommand[] = [];
    const element = await mountElement<LitTestElement>(
      "autoschedule-app-dialog",
      {
        model,
        dialog: {
          kind: "temporary-designations",
          date: "2026-12-10",
          groupId: "A",
          requests: [],
          planning: false,
          preview: null,
          error: "",
        },
      }
    );
    element.addEventListener(UI_COMMAND_EVENT, (e) =>
      commands.push((e as CustomEvent<UiCommand>).detail)
    );
    const task = element.querySelector<HTMLSelectElement>(
      'select[aria-label="选择岗位"]'
    )!;
    task.value = JSON.stringify(["ab", "r0"]);
    task.dispatchEvent(new Event("change", { bubbles: true }));
    await settleLit();
    const staff = element.querySelector<HTMLSelectElement>(
      'select[aria-label="指定人员"]'
    )!;
    staff.value = "a";
    staff.dispatchEvent(new Event("change", { bubbles: true }));
    await settleLit();
    [...element.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("增加岗位"))!
      .click();
    expect(commands).toContainEqual({
      type: "set-temporary-designation",
      request: { flightId: "ab", positionRuleId: "r0", staffId: "a" },
    });
    expect(model).toEqual(before);
  });
});
