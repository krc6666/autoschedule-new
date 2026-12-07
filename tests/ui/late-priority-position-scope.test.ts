// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createDefaultState } from "../../src/defaults";
import { applyScheduleSettingsPatch } from "../../src/domain/rules/schedule-settings";
import type { UiCommand } from "../../src/ui/events/ui-command";
import type { LatePriorityPositionScopeElement } from "../../src/ui/components/late-priority-position-scope";
import type { StatisticsPageElement } from "../../src/ui/components/statistics-page";
import "../../src/ui/components/late-priority-position-scope";
import "../../src/ui/components/statistics-page";
import { mountElement, settleLit } from "./lit-test-helpers";
import { mountAutoscheduleApp } from "../../src/app";
import { createTestAutoscheduleStore } from "../helpers/application";
import type { AutoscheduleAppElement } from "../../src/ui/components/autoschedule-app";

describe("末班重点岗位选择与统计联动", () => {
  it("collapses each flight by default and summarizes distinct selected jobs", async () => {
    const state = createDefaultState();
    state.settings.latePriorityPositions = [
      { flightNo: "TR121", position: "H99" },
      { flightNo: "TR121", position: "H99" },
      { flightNo: "TR121", position: "H98" },
      { flightNo: "KE166", position: "H01" },
    ];
    const scope = await mountElement<LatePriorityPositionScopeElement>(
      "autoschedule-late-priority-position-scope",
      { model: state }
    );
    const original = structuredClone(state);
    const commands: UiCommand[] = [];
    scope.addEventListener("autoschedule-command", (event) => {
      commands.push((event as CustomEvent<UiCommand>).detail);
    });
    const tr = scope.querySelector<HTMLDetailsElement>(
      'details[data-late-flight="TR121"]'
    )!;
    const ke = scope.querySelector<HTMLDetailsElement>(
      'details[data-late-flight="KE166"]'
    )!;
    expect(tr).not.toBeNull();
    expect(ke).not.toBeNull();
    expect(tr.open).toBe(false);
    expect(ke.open).toBe(false);
    expect(tr.querySelector("summary")?.textContent).toContain("TR121");
    expect(tr.querySelector("summary")?.textContent).toContain("已选 2 个岗位");
    expect(ke.querySelector("summary")?.textContent).toContain("已选 1 个岗位");
    tr.querySelector("summary")!.click();
    expect(tr.open).toBe(true);
    expect(ke.open).toBe(false);
    tr.querySelector("summary")!.click();
    expect(tr.open).toBe(false);
    expect(commands).toEqual([]);
    expect(state).toEqual(original);
  });

  it("keeps expansion attached to its flight through list changes, search, and group switching", async () => {
    const state = createDefaultState();
    state.settings.latePriorityPositions = [
      { flightNo: "TR121", position: "H99" },
      { flightNo: "KE166", position: "H01" },
    ];
    const scope = await mountElement<LatePriorityPositionScopeElement>(
      "autoschedule-late-priority-position-scope",
      { model: state, query: "" }
    );
    const ke = scope.querySelector<HTMLDetailsElement>(
      'details[data-late-flight="KE166"]'
    )!;
    expect(ke).not.toBeNull();
    ke.querySelector("summary")!.click();
    scope.model = {
      ...state,
      settings: {
        ...state.settings,
        latePriorityPositions: [{ flightNo: "KE166", position: "H01" }],
      },
    };
    await settleLit();
    expect(scope.querySelector('[data-late-flight="TR121"]')).toBeNull();
    expect(scope.querySelector('[data-late-flight="KE166"]')).toBe(ke);
    expect(ke.open).toBe(true);
    scope.model = { ...scope.model, activeGroupId: "B" };
    await settleLit();
    const otherGroup = scope.querySelector<HTMLDetailsElement>(
      'details[data-late-flight="KE166"]'
    )!;
    expect(otherGroup.open).toBe(false);
    Object.assign(scope, { query: "KE166" });
    await settleLit();
    expect(otherGroup.open).toBe(true);
    Object.assign(scope, { query: "" });
    await settleLit();
    expect(otherGroup.open).toBe(false);
  });

  it("saves exact positions through the mounted rules page and keeps the other group unchanged", async () => {
    const initial = createDefaultState();
    const store = createTestAutoscheduleStore(initial);
    const root = document.createElement("div");
    document.body.append(root);
    const mounted = mountAutoscheduleApp(root, { store });
    try {
      await settleLit();
      const app =
        root.querySelector<AutoscheduleAppElement>("autoschedule-app")!;
      await app.commandHandler.handle({ type: "navigate", section: "policy" });
      await settleLit();
      root
        .querySelector<HTMLButtonElement>('[data-policy-section="priority"]')!
        .click();
      await settleLit();
      const scope = root.querySelector<LatePriorityPositionScopeElement>(
        "autoschedule-late-priority-position-scope"
      )!;
      expect(scope).not.toBeNull();
      const original = structuredClone(store.getState().model);
      const flight = scope.querySelector<HTMLDetailsElement>(
        "details[data-late-flight]"
      )!;
      expect(flight).not.toBeNull();
      flight.querySelector("summary")!.click();
      await settleLit();
      expect(mounted.hasUnsavedRules()).toBe(false);
      const job = scope.querySelector<HTMLInputElement>(
        'input[aria-label^="末班重点岗位 "]'
      )!;
      const chosen = !job.checked;
      job.checked = chosen;
      job.dispatchEvent(new Event("change", { bubbles: true }));
      await settleLit();
      expect(mounted.hasUnsavedRules()).toBe(true);
      expect(store.getState().model).toEqual(original);
      expect(flight.open).toBe(true);
      const selectedCount = [
        ...flight.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      ].filter((input) => input.checked).length;
      expect(flight.querySelector("summary")?.textContent).toContain(
        `已选 ${selectedCount} 个岗位`
      );
      flight.querySelector("summary")!.click();
      await settleLit();
      expect(flight.open).toBe(false);
      flight.querySelector("summary")!.click();
      await settleLit();
      expect(job.checked).toBe(chosen);
      expect(mounted.hasUnsavedRules()).toBe(true);
      await app.commandHandler.handle({ type: "save-policy" });
      await settleLit();
      const saved = structuredClone(
        store.getState().model.settings.latePriorityPositions
      );
      expect(saved).not.toBeNull();
      expect(mounted.hasUnsavedRules()).toBe(false);
      expect(store.getState().model.groups.B).toEqual(original.groups.B);
      expect(
        store.getState().model.settings.lateShiftRecoveryPositionRules
      ).toEqual(original.settings.lateShiftRecoveryPositionRules);
      expect(store.getState().model.settings.ordinaryPriorityPositions).toEqual(
        original.settings.ordinaryPriorityPositions
      );
      await app.commandHandler.handle({ type: "switch-group", groupId: "B" });
      await app.commandHandler.handle({ type: "switch-group", groupId: "A" });
      expect(store.getState().model.settings.latePriorityPositions).toEqual(
        saved
      );
    } finally {
      mounted.dispose();
      root.remove();
    }
  });

  it("clears an unfinished flight picker when switching groups", async () => {
    const state = createDefaultState();
    state.settings.latePriorityPositions = [];
    const scope = await mountElement<LatePriorityPositionScopeElement>(
      "autoschedule-late-priority-position-scope",
      { model: state }
    );
    [...scope.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("新增航班"))!
      .click();
    await settleLit();
    expect(scope.querySelector("select")).not.toBeNull();
    scope.model = { ...state, activeGroupId: "B" };
    await settleLit();
    expect(scope.querySelector("select")).toBeNull();
  });

  it("shows a long-term flight name for custom categories while emitting the stable count key", async () => {
    const state = createDefaultState();
    state.shared.flightIdentities = [
      {
        id: "late-service",
        displayName: "末班测试",
        aliases: [{ flightNo: "TR121" }],
      },
    ];
    const rule = state.positionRules.find(
      (rule) => rule.flightNo === "TR121" && rule.category === "常规"
    )!;
    rule.name = "H99";
    rule.remark = "";
    state.settings.latePriorityPositions = [
      { flightNo: "@LATE-SERVICE", position: "H99" },
    ];
    const scope = await mountElement<LatePriorityPositionScopeElement>(
      "autoschedule-late-priority-position-scope",
      { model: state }
    );
    const summary = scope.querySelector(
      '[data-late-flight="@LATE-SERVICE"] summary'
    )!;
    expect(summary.textContent).toContain("末班测试");
    expect(summary.textContent).toContain("已选 1 个岗位");
    expect(summary.textContent).not.toContain("@LATE-SERVICE");
    const statistics = await mountElement<StatisticsPageElement>(
      "autoschedule-statistics-page",
      { model: state, date: "2026-12-07" }
    );
    expect(
      statistics.querySelector(
        '[aria-label="末班重点岗位统计类别：末班测试 / H99"]'
      )
    ).not.toBeNull();
    expect(statistics.textContent).not.toContain("@LATE-SERVICE / H99");
    let lastCommand: UiCommand | undefined;
    statistics.addEventListener("autoschedule-command", (event) => {
      lastCommand = (event as CustomEvent<UiCommand>).detail;
    });
    const plus = [
      ...statistics.querySelectorAll<HTMLButtonElement>(
        'button[aria-label$="增加一次"]'
      ),
    ].find((button) =>
      button.getAttribute("aria-label")?.includes("末班测试 / H99")
    )!;
    expect(plus).not.toBeUndefined();
    plus.click();
    expect(lastCommand).toMatchObject({
      type: "adjust-late-priority-frequency",
      flightNo: "@LATE-SERVICE",
      kind: "position:%40LATE-SERVICE:H99",
      delta: 1,
    });
  });

  it("selects an exact flight/job, displays its category, and retains recovery and ordinary configuration", async () => {
    let state = createDefaultState();
    const rule = state.positionRules.find(
      (rule) =>
        rule.flightNo === "TR121" && rule.category === "常规" && !rule.manual
    )!;
    rule.name = "H99";
    rule.remark = "自选重岗";
    state.settings.latePriorityPositions = [];
    const recovery = structuredClone(
      state.settings.lateShiftRecoveryPositionRules
    );
    const ordinary = structuredClone(state.settings.ordinaryPriorityPositions);
    const element = await mountElement<LatePriorityPositionScopeElement>(
      "autoschedule-late-priority-position-scope",
      { model: state }
    );
    element.addEventListener("autoschedule-command", (event) => {
      const command = (event as CustomEvent<UiCommand>).detail;
      if (command.type === "edit-policy-input") {
        state = {
          ...state,
          settings: applyScheduleSettingsPatch(state.settings, command.input),
        };
        element.model = state;
      }
    });
    [...element.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("新增航班"))!
      .click();
    await settleLit();
    const select = element.querySelector<HTMLSelectElement>(
      'select[aria-label="新增末班重点航班"]'
    )!;
    select.value = "TR121";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settleLit();
    const flight = element.querySelector<HTMLDetailsElement>(
      '[data-late-flight="TR121"]'
    )!;
    expect(flight.open).toBe(false);
    expect(flight.querySelector("summary")?.textContent).toContain(
      "已选 0 个岗位"
    );
    flight.querySelector("summary")!.click();
    const job = element.querySelector<HTMLInputElement>(
      '[aria-label="末班重点岗位 TR121 / H99"]'
    )!;
    expect(job.closest("label")?.textContent).toContain("自选重岗");
    job.checked = true;
    job.dispatchEvent(new Event("change", { bubbles: true }));
    await settleLit();
    expect(state.settings.latePriorityPositions).toEqual([
      { flightNo: "TR121", position: "H99" },
    ]);
    expect(state.settings.lateShiftRecoveryPositionRules).toEqual(recovery);
    expect(state.settings.ordinaryPriorityPositions).toEqual(ordinary);
    const statistics = await mountElement<StatisticsPageElement>(
      "autoschedule-statistics-page",
      { model: state, date: "2026-12-07" }
    );
    expect(
      statistics.querySelector(
        '[aria-label="末班重点岗位统计类别：TR121 / H99"]'
      )
    ).not.toBeNull();
    expect(statistics.textContent).toContain("TR121 / H99");
    element
      .querySelector<HTMLButtonElement>(
        '[aria-label="移除末班重点航班 TR121"]'
      )!
      .click();
    await settleLit();
    expect(state.settings.latePriorityPositions).toEqual([]);
  });
});
