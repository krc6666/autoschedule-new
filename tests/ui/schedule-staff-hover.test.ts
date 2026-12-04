// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { createDefaultState } from "../../src/defaults";
import type { Assignment } from "../../src/model";
import { UI_COMMAND_EVENT } from "../../src/ui/events/ui-command";
import "../../src/ui/components/schedule-page";
import {
  mountElement,
  settleLit,
  type LitTestElement,
} from "./lit-test-helpers";

function fixture() {
  const state = createDefaultState();
  state.settings.adminSupportEnabled = true;
  state.staff = state.staff.slice(0, 4).map((person, index) => ({
    ...person,
    name: index < 2 ? "同名人员" : `核查人员${index}`,
    status: "正常",
    staffType: index === 3 ? "行政支援" : "常规",
  }));
  const rule = state.positionRules[0]!;
  const assignment = (
    id: string,
    staffIndex: number,
    flightIndex: number
  ): Assignment => {
    const person = state.staff[staffIndex]!;
    const flight = state.flights[flightIndex]!;
    return {
      id,
      flightId: flight.id,
      flightNo: flight.flightNo,
      positionRuleId: rule.id,
      position: rule.name,
      staffId: person.id,
      staffName: person.name,
      startTime: flight.startTime,
      endTime: flight.endTime,
      workHours: 1,
      fatiguePoints: 0,
      remark: "",
      manualRemark: "",
      status: "assigned",
    };
  };
  state.assignments = [
    assignment("first", 0, 0),
    assignment("second", 0, 1),
    assignment("same-name", 1, 0),
    assignment("admin", 3, 1),
  ];
  return state;
}

async function mount() {
  const state = fixture();
  const element = await mountElement<LitTestElement>(
    "autoschedule-schedule-page",
    {
      model: state,
      date: "2026-12-04",
      source: "current",
    }
  );
  const person = (index: number) =>
    element.querySelectorAll<HTMLElement>(".staff-palette-item")[index]!;
  const hover = async (
    index: number,
    type = "pointerenter",
    pointerType = "mouse"
  ) => {
    person(index).dispatchEvent(new PointerEvent(type, { pointerType }));
    await settleLit();
  };
  const highlighted = () =>
    [
      ...element.querySelectorAll<HTMLElement>(
        ".schedule-person-cell.is-person-hovered"
      ),
    ]
      .map((cell) => cell.dataset.assignmentId)
      .sort();
  return { state, element, person, hover, highlighted };
}

describe("人员悬停核查", () => {
  it("按身份突出跨航班全部承担格，岗位和姓名对应，同名不串格", async () => {
    const { element, hover, highlighted } = await mount();
    await hover(0);
    expect(highlighted()).toEqual(["first", "second"]);
    expect(
      element.querySelectorAll(".schedule-position-cell.is-person-hovered")
    ).toHaveLength(2);
    await hover(1);
    expect(highlighted()).toEqual(["same-name"]);
    await hover(2);
    expect(highlighted()).toEqual([]);
    await hover(0);
    await hover(0, "pointerleave");
    expect(highlighted()).toEqual([]);
  });

  it("禁用人员和行政支援都可核查，取消与触屏不留下悬停状态", async () => {
    const { state, element, hover, highlighted } = await mount();
    state.staff[0]!.status = "病假";
    Object.assign(element, { model: structuredClone(state) });
    await settleLit();
    expect(
      element
        .querySelector(".staff-palette-item")
        ?.classList.contains("is-disabled")
    ).toBe(true);
    await hover(0);
    expect(highlighted()).toEqual(["first", "second"]);
    await hover(0, "pointercancel");
    expect(highlighted()).toEqual([]);
    await hover(3);
    expect(highlighted()).toEqual(["admin"]);
    await hover(3, "pointerleave");
    await hover(0, "pointerenter", "touch");
    expect(highlighted()).toEqual([]);
  });

  it("悬停不发业务命令、不修改资料，原人员拖动仍可发起", async () => {
    const { state, element, person, hover } = await mount();
    const before = JSON.stringify(state);
    const commands: unknown[] = [],
      drags: unknown[] = [];
    element.addEventListener(UI_COMMAND_EVENT, (event) =>
      commands.push((event as CustomEvent).detail)
    );
    element.addEventListener("autoschedule-pointer-drag-start", (event) =>
      drags.push((event as CustomEvent).detail)
    );
    await hover(0);
    person(0).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(drags).toEqual([{ staffId: state.staff[0]!.id }]);
    expect(commands).toEqual([]);
    expect(JSON.stringify(state)).toBe(before);
  });

  it("手调、日期和来源切换清除旧高亮，再次悬停使用新的承担事实", async () => {
    const { state, element, hover, highlighted } = await mount();
    await hover(0);
    const next = structuredClone(state);
    next.assignments[0]!.staffId = next.staff[1]!.id;
    next.assignments[0]!.staffName = next.staff[1]!.name;
    Object.assign(element, { model: next });
    await settleLit();
    expect(highlighted()).toEqual([]);
    await hover(0);
    expect(highlighted()).toEqual(["second"]);
    Object.assign(element, { date: "2026-12-06" });
    await settleLit();
    expect(highlighted()).toEqual([]);
    await hover(1);
    expect(highlighted()).toEqual(["first", "same-name"]);
    Object.assign(element, { source: "empty" });
    await settleLit();
    expect(highlighted()).toEqual([]);
  });
});
