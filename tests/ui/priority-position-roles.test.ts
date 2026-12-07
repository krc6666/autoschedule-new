// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { mountAutoscheduleApp } from "../../src/app";
import { createDefaultState } from "../../src/defaults";
import { createTestAutoscheduleStore } from "../helpers/application";
import type { AutoscheduleAppElement } from "../../src/ui/components/autoschedule-app";
import { settleLit } from "./lit-test-helpers";
import { writeFileSync } from "node:fs";

describe("岗位旁统一识别选择", () => {
  it("opening the native selector and choosing its current category never creates a draft", async () => {
    const store = createTestAutoscheduleStore(createDefaultState());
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
      const original = structuredClone(store.getState().model);
      const commands: unknown[] = [];
      const scope = root.querySelector(
        "autoschedule-late-priority-position-scope"
      )!;
      scope.addEventListener("autoschedule-command", (event) =>
        commands.push((event as CustomEvent).detail)
      );
      const select = root.querySelector<HTMLSelectElement>(
        'select[aria-label^="岗位类别 "]'
      )!;
      expect(select).not.toBeNull();
      const originalValue = select.value;
      expect(originalValue).toBe("supervisor");
      expect(select.selectedOptions[0]?.textContent).toBe("督导");
      select.focus();
      select.click();
      select.blur();
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await settleLit();
      expect(root.textContent).not.toContain("取消修改");
      expect(mounted.hasUnsavedRules()).toBe(false);
      expect(store.getState().model).toEqual(original);
      expect(commands).toEqual([]);
      select.value = "delivery";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await settleLit();
      expect(mounted.hasUnsavedRules()).toBe(true);
      select.value = originalValue;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await settleLit();
      expect(select.value).toBe(originalValue);
      expect(mounted.hasUnsavedRules()).toBe(false);
      expect(store.getState().model).toEqual(original);
    } finally {
      mounted.dispose();
      root.remove();
    }
  });

  it("原规则页选择后统一保存，选择分类不改变末班范围、原备注和恢复，A/B隔离", async () => {
    const store = createTestAutoscheduleStore(createDefaultState());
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
      const original = structuredClone(store.getState().model);
      const select = root.querySelector<HTMLSelectElement>(
        'select[aria-label^="岗位类别 "]'
      )!;
      expect(select).not.toBeNull();
      const originalValue = select.value;
      const flight = select.closest<HTMLDetailsElement>(
        "details[data-late-flight]"
      )!;
      expect(flight.open).toBe(false);
      flight.querySelector("summary")!.click();
      select.click();
      await settleLit();
      expect(mounted.hasUnsavedRules()).toBe(false);
      expect(root.textContent).not.toContain("取消修改");
      expect([...select!.options].map((o) => o.text)).toEqual(
        expect.arrayContaining(["一号", "申报", "送资料", "收费/引导"])
      );
      select!.value = "delivery";
      select!.dispatchEvent(new Event("change", { bubbles: true }));
      await settleLit();
      expect(mounted.hasUnsavedRules()).toBe(true);
      expect(store.getState().model).toEqual(original);
      expect(flight.open).toBe(true);
      flight.querySelector("summary")!.click();
      await settleLit();
      expect(flight.open).toBe(false);
      flight.querySelector("summary")!.click();
      await settleLit();
      expect(select.value).toBe("delivery");
      await app.commandHandler.handle({ type: "save-policy" });
      await settleLit();
      const after = store.getState().model;
      expect(after.settings.priorityPositionRoles).toHaveLength(1);
      expect(after.settings.priorityPositionRoles[0]!.role).toBe("delivery");
      expect(after.settings.latePriorityPositions).toEqual(
        original.settings.latePriorityPositions
      );
      expect(after.settings.lateShiftRecoveryPositionRules).toEqual(
        original.settings.lateShiftRecoveryPositionRules
      );
      expect(after.positionRules).toEqual(original.positionRules);
      expect(after.groups.B).toEqual(original.groups.B);
      const saved = structuredClone(after.settings.priorityPositionRoles);
      await app.commandHandler.handle({ type: "switch-group", groupId: "B" });
      expect(store.getState().model.settings.priorityPositionRoles).toEqual([]);
      await app.commandHandler.handle({ type: "switch-group", groupId: "A" });
      expect(store.getState().model.settings.priorityPositionRoles).toEqual(
        saved
      );
      await settleLit();
      const restoredSelect = root.querySelector<HTMLSelectElement>(
        'select[aria-label^="岗位类别 "]'
      )!;
      expect(restoredSelect.value).toBe("delivery");
      writeFileSync(
        "docs/acceptance/evidence/2026-12-07-role-select-noop-ui.html",
        '<!doctype html><meta charset="utf-8"><p>自动组件证据，非现场页面验收。保存后、A/B切回仍选择送资料。</p>' +
          restoredSelect.outerHTML +
          "\n"
      );
      restoredSelect.value = "";
      restoredSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await settleLit();
      await app.commandHandler.handle({ type: "save-policy" });
      expect(store.getState().model.settings.priorityPositionRoles).toEqual([]);
      await settleLit();
      expect(
        root.querySelector<HTMLSelectElement>('select[aria-label^="岗位类别 "]')
          ?.value
      ).toBe(originalValue);
    } finally {
      mounted.dispose();
      root.remove();
    }
  });
});
