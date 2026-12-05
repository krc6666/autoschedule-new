// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { createDefaultState } from "../../src/defaults";
import "../../src/ui/components/history-page";
import {
  UI_COMMAND_EVENT,
  type UiCommandEvent,
} from "../../src/ui/events/ui-command";
import { mountElement, settleLit } from "./lit-test-helpers";

describe("history page", () => {
  it("constrains archived cells and long labels to their columns", async () => {
    const state = createDefaultState();
    state.history = [
      {
        id: "long-warning",
        date: "2026-12-05",
        flightNo: "CX937",
        position: "H06 岗位名称很长时仍然保留原文",
        staffId: "test-person",
        staffName: "测试人员姓名",
        startTime: "08:00",
        endTime: "10:00",
        workHours: 2,
        fatiguePoints: 2,
        remark: "警告：岗位资格需要核对\n第二行原因\n第三行补充说明",
      },
    ];
    const before = structuredClone(state.history);
    const element = await mountElement<
      HTMLElement & { updateComplete: Promise<unknown> }
    >("autoschedule-history-page", { model: state });
    const stylesheet = document.createElement("style");
    stylesheet.textContent = readFileSync("src/styles.css", "utf8");
    document.head.append(stylesheet);
    try {
      const position =
        element.querySelector<HTMLElement>(".schedule-position")!;
      const remark = element.querySelector<HTMLElement>(
        ".history-position-remark"
      )!;
      const person = element.querySelector<HTMLElement>(".history-person")!;
      expect(position.title).toBe(before[0]!.position);
      expect(remark.title).toBe(before[0]!.remark);
      expect(person.title).toBe(before[0]!.staffName);
      for (const label of [position, remark, person]) {
        const style = getComputedStyle(label);
        expect(style.whiteSpace).toBe("nowrap");
        expect(style.overflow).toBe("hidden");
        expect(style.textOverflow).toBe("ellipsis");
      }
      for (const cell of element.querySelectorAll(".schedule-cell")) {
        const style = getComputedStyle(cell);
        expect(style.gridTemplateColumns).toBe("minmax(0, 1fr)");
        expect(style.alignContent).toBe("center");
      }
      const board = getComputedStyle(
        element.querySelector(".history-schedule-board")!
      );
      expect(board.minWidth).toBe("0");
      expect(board.maxWidth).toBe("100%");
      expect(board.overflowX).toBe("auto");
      expect(state.history).toEqual(before);
    } finally {
      stylesheet.remove();
    }
  });

  it("preserves full warning text and deletion after collapsing and reopening a day", async () => {
    const state = createDefaultState();
    state.history = [
      "长报警说明\n需要核对人员资格和时间".repeat(10),
      "申报",
      "",
    ].map((remark, index) => ({
      id: `warning-${index}`,
      date: "2026-12-05",
      flightNo: "CX937",
      position: `H0${index + 1}`,
      staffId: `test-${index}`,
      staffName: `测试${index}`,
      startTime: "08:00",
      endTime: "10:00",
      workHours: 2,
      fatiguePoints: 2,
      remark,
    }));
    state.flightLeaderCoverageHistory = [
      {
        date: "2026-12-05",
        flights: [
          {
            flightId: "test-flight",
            flightNo: "CX937",
            required: 1,
            actual: 0,
          },
        ],
      },
    ];
    const before = structuredClone(state);
    const element = await mountElement<
      HTMLElement & { updateComplete: Promise<unknown> }
    >("autoschedule-history-page", { model: state });
    const commands: UiCommandEvent["detail"][] = [];
    element.addEventListener(UI_COMMAND_EVENT, (event) => {
      commands.push((event as UiCommandEvent).detail);
    });
    const day = element.querySelector<HTMLDetailsElement>(".history-day")!;
    for (const open of [false, true]) {
      day.open = open;
      day.dispatchEvent(new Event("toggle"));
      await settleLit();
    }
    const remarks = element.querySelectorAll<HTMLElement>(
      ".history-position-remark"
    );
    expect(remarks).toHaveLength(2);
    expect(remarks[0]!.textContent).toBe("长报…");
    expect(remarks[0]!.title).toBe(before.history[0]!.remark);
    expect(remarks[1]!.textContent).toBe("申报");
    const warning = element.querySelector<HTMLElement>(
      ".history-leader-warning"
    )!;
    expect(warning.title).toContain("无负责人");
    expect(warning.title).toBe(warning.textContent);
    expect(element.querySelector(".history-load")).toBeNull();
    element
      .querySelector<HTMLButtonElement>('[aria-label="删除这条历史记录"]')!
      .click();
    expect(commands).toEqual([{ type: "delete-history", id: "warning-0" }]);
    expect(state).toEqual(before);
  });

  it("groups archived work by date in a read-only flight grid", async () => {
    const state = createDefaultState();
    state.history = [
      {
        id: "h1",
        date: "2026-07-18",
        flightNo: "CX937",
        position: "G13",
        staffId: "1",
        staffName: "甲",
        startTime: "06:00",
        endTime: "08:00",
        workHours: 2,
        fatiguePoints: 2,
        remark: "申报",
      },
      {
        id: "h2",
        date: "2026-07-18",
        flightNo: "TR121",
        position: "H02",
        staffId: "2",
        staffName: "乙",
        startTime: "21:55",
        endTime: "23:55",
        workHours: 2,
        fatiguePoints: 4,
        remark: "",
      },
      {
        id: "h3",
        date: "2026-07-16",
        flightNo: "CX937",
        position: "G13",
        staffId: "2",
        staffName: "乙",
        startTime: "06:00",
        endTime: "08:00",
        workHours: 2,
        fatiguePoints: 2,
        remark: "",
      },
    ];
    const element = await mountElement<
      HTMLElement & { updateComplete: Promise<unknown> }
    >("autoschedule-history-page", { model: state });

    expect(element.querySelectorAll(".history-day")).toHaveLength(2);
    expect(element.querySelector(".history-day")?.hasAttribute("open")).toBe(
      true
    );
    expect(
      element.querySelector(".history-day")?.querySelectorAll('th[colspan="2"]')
    ).toHaveLength(2);
    expect(element.textContent).toContain("2026-07-18");
    expect(element.textContent).toContain("CX937");
    expect(element.textContent).toContain("TR121");
    expect(element.textContent).toContain("甲");
    expect(
      element.querySelector('[aria-label="删除这条历史记录"]')
    ).not.toBeNull();
    expect(element.textContent).not.toContain("导入上一班图片");
  });

  it("emits one date-level edit command for a complete archived day", async () => {
    const state = createDefaultState();
    state.history = [
      {
        id: "editable-history",
        date: "2026-08-20",
        flightNo: "CX937",
        position: "G01",
        staffId: state.staff[0]!.id,
        staffName: state.staff[0]!.name,
        startTime: "08:30",
        endTime: "10:30",
        workHours: 2,
        fatiguePoints: 2,
        remark: "",
        historyCoverage: "complete",
      },
    ];
    const commands: UiCommandEvent["detail"][] = [];
    const element = await mountElement<
      HTMLElement & { updateComplete: Promise<unknown> }
    >("autoschedule-history-page", { model: state });
    element.addEventListener(UI_COMMAND_EVENT, (event) => {
      commands.push((event as UiCommandEvent).detail);
    });
    await settleLit();

    const editButtons = element.querySelectorAll<HTMLButtonElement>(
      '[aria-label="编辑该日排班"]'
    );
    expect(editButtons).toHaveLength(1);
    editButtons[0]!.click();
    expect(commands).toEqual([
      { type: "edit-history-date", date: "2026-08-20" },
    ]);
  });

  it("does not offer editing for a late-priority-only archive", async () => {
    const state = createDefaultState();
    state.history = [
      {
        id: "partial-history",
        date: "2026-08-20",
        flightNo: "TR121",
        position: "H02",
        staffId: state.staff[0]!.id,
        staffName: state.staff[0]!.name,
        startTime: "21:55",
        endTime: "23:55",
        workHours: 2,
        fatiguePoints: 4,
        remark: "一号",
        historyCoverage: "late-priority-only",
      },
    ];
    const element = await mountElement<
      HTMLElement & { updateComplete: Promise<unknown> }
    >("autoschedule-history-page", { model: state });

    expect(element.querySelector('[aria-label="编辑该日排班"]')).toBeNull();
  });
});
