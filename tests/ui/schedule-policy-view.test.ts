// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";

import type { AppState } from "../../src/model";
import type { PolicyPageElement } from "../../src/ui/components/policy-page";
import {
  createTestApplicationCoordinator,
  createTestAutoscheduleStore,
} from "../helpers/application";
import { createDefaultState } from "../../src/defaults";
import { ACTIVE_SCHEDULING_RULES } from "../../src/domain/rules/schedule-rule-contract";
import "../../src/ui/components/policy-page";
import { mountElement, settleLit } from "./lit-test-helpers";

async function mountPolicyPage(state: AppState) {
  const store = createTestAutoscheduleStore(state);
  let element: PolicyPageElement;
  const app = createTestApplicationCoordinator(store, {
    preferences: {
      loadScheduleDate: () => null,
      saveScheduleDate: () => {},
      loadScheduleZoom: () => 1,
      saveScheduleZoom: () => {},
    },
    confirm: () => true,
    onViewChange: (view) => {
      if (element) {
        element.model = view.policyEditing!.model;
        element.editing = view.policyEditing;
      }
    },
  });
  element = await mountElement<PolicyPageElement>("autoschedule-policy-page", {
    model: app.model(),
    editing: app.view().policyEditing,
  });
  element.addEventListener("autoschedule-command", (event) => {
    void app.handle((event as CustomEvent).detail);
  });
  return element;
}

describe("rules page", () => {
  it("opens priority settings in a separate subpage and searches across both subpages", async () => {
    const element = await mountPolicyPage(createDefaultState());
    const general = element.querySelector<HTMLElement>(
      '[data-policy-panel="general"]'
    )!;
    const priority = element.querySelector<HTMLElement>(
      '[data-policy-panel="priority"]'
    )!;
    expect(general).not.toBeNull();
    expect(priority).not.toBeNull();
    expect(general.hidden).toBe(false);
    expect(priority.hidden).toBe(true);
    element
      .querySelector<HTMLButtonElement>('[data-policy-section="priority"]')!
      .click();
    await settleLit();
    expect(general.hidden).toBe(true);
    expect(priority.hidden).toBe(false);
    expect(priority.textContent).toContain("普通重点岗位集合");
    expect(priority.textContent).toContain("末班重点岗位航班范围");
    expect(
      priority.querySelector("[data-policy-recovery-mode]")
    ).not.toBeNull();
    expect(
      priority.querySelector('[data-policy-setting="maxDailyHours"]')
    ).toBeNull();
    expect(
      general.querySelector(".ordinary-priority-position-scope")
    ).toBeNull();
    expect(general.querySelector(".late-priority-flight-scope")).toBeNull();
    const fields = [
      ...element.querySelectorAll<HTMLElement>("[data-policy-setting]"),
    ].map((item) => item.dataset.policySetting);
    expect(new Set(fields).size).toBe(fields.length);
    expect(element.querySelectorAll(".policy-save-bar")).toHaveLength(1);
    expect(element.editing?.dirty).toBe(false);
    const search = element.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!;
    search.value = "每日工时上限";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(general.hidden).toBe(false);
    expect(
      general.querySelector('[data-policy-setting="maxDailyHours"]')
    ).not.toBeNull();
    expect(priority.querySelector("details")).toBeNull();
    search.value = "普通重点岗位集合";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(priority.hidden).toBe(false);
    expect(
      priority.querySelector(".ordinary-priority-position-scope")
    ).not.toBeNull();
    expect(priority.querySelector(".late-priority-flight-scope")).toBeNull();
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(general.hidden).toBe(true);
    expect(priority.hidden).toBe(false);
  });

  it("starts with every rule disclosure collapsed and expands matching cards for search", async () => {
    const element = await mountPolicyPage(createDefaultState());
    const disclosures = [
      ...element.querySelectorAll<HTMLDetailsElement>("details"),
    ];
    expect(disclosures.length).toBeGreaterThan(5);
    expect(disclosures.every((item) => !item.open)).toBe(true);
    const search = element.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!;
    search.value = "最大当日疲劳差";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(
      element.querySelector<HTMLDetailsElement>(
        "autoschedule-policy-settings details"
      )?.open
    ).toBe(true);
    search.value = "TR121";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(
      element.querySelector<HTMLDetailsElement>(
        'autoschedule-late-priority-position-scope details[data-late-flight="TR121"]'
      )?.open
    ).toBe(true);
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(
      [...element.querySelectorAll<HTMLDetailsElement>("details")].every(
        (item) => !item.open
      )
    ).toBe(true);
  });

  it("finds the recent actual fatigue supplement through the existing workload rule", async () => {
    const element = await mountPolicyPage(createDefaultState());
    const search = element.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!;
    search.value = "近期累计";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    const rows = element.querySelectorAll(".policy-ledger tbody tr");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("工时与疲劳均衡");
    expect(rows[0]!.textContent).toContain("默认7天");
    expect(rows[0]!.textContent).toContain(
      "后续休息均衡和舒适性换人使用同一负荷复核"
    );
  });
  it("finds the ordinary staff continuity rule with its exception and fallback", async () => {
    const element = await mountPolicyPage(createDefaultState());
    expect(
      element.querySelector<HTMLDetailsElement>(".policy-ledger")?.open
    ).toBe(false);
    const search = element.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!;
    search.value = "早晚任务集中";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(element.querySelectorAll(".policy-ledger tbody tr")).toHaveLength(1);
    for (const text of [
      "普通员工早晚任务集中",
      "值班人员豁免",
      "不靠加航班填空",
      "其他人员休息机会继续保护",
      "保留原班表",
    ])
      expect(element.textContent).toContain(text);
  });
  it("shows duty afternoon relief and finds it by its rule name", async () => {
    const state = createDefaultState();
    const before = structuredClone(state);
    const element = await mountPolicyPage(state);
    const ruleRow = () =>
      [
        ...element.querySelectorAll<HTMLTableRowElement>(
          ".policy-ledger tbody tr"
        ),
      ].find((row) => row.textContent?.includes("值班岗位锁定与下午避排"));

    expect(
      element.querySelector<HTMLDetailsElement>(".policy-ledger")?.open
    ).toBe(false);
    expect(ruleRow()).toBeDefined();
    expect(ruleRow()?.textContent).toContain("按航班开始时间联动下午起止设置");
    expect(ruleRow()?.textContent).toContain("最早可合法排全");
    expect(ruleRow()?.textContent).toContain("不能推迟已落实的早班");
    expect(ruleRow()?.textContent).toContain("缺员才用值班兜底");
    expect(ruleRow()?.textContent).toContain("尽量补非下午航班");
    expect(ruleRow()?.textContent).toContain("不为凑数增加下午任务");

    const search = element.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!;
    search.value = "下午避排";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();

    expect(element.querySelectorAll(".policy-ledger tbody tr")).toHaveLength(1);
    expect(ruleRow()?.textContent).toContain("始终执行");
    expect(ruleRow()?.textContent).toContain("保留值班上午与晚撤任务");
    expect(state).toEqual(before);
  });

  it("saves independent monthly rest switches and target differences through the normal command", async () => {
    const state = createDefaultState();
    const element = await mountPolicyPage(state);
    for (const key of [
      "earlyDepartureBalanceEnabled",
      "afternoonRestBalanceEnabled",
    ])
      expect(
        element.querySelector<HTMLInputElement>(`[data-policy-setting=${key}]`)!
          .checked
      ).toBe(true);
    const toggle = element.querySelector<HTMLInputElement>(
      "[data-policy-setting=earlyDepartureBalanceEnabled]"
    )!;
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));
    for (const [key, value] of [
      ["earlyDepartureMaxDifference", "3"],
      ["afternoonRestMaxDifference", "0"],
    ]) {
      const input = element.querySelector<HTMLInputElement>(
        `[data-policy-setting=${key}]`
      )!;
      input.value = value!;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await settleLit();
    let command: CustomEvent | undefined;
    element.addEventListener(
      "autoschedule-command",
      (event) => (command = event as CustomEvent)
    );
    element
      .querySelector<HTMLButtonElement>(".policy-save-bar button.btn-primary")!
      .click();
    await settleLit();
    expect(command?.detail).toEqual({ type: "save-policy" });
    expect(element.model.settings).toMatchObject({
      earlyDepartureBalanceEnabled: false,
      earlyDepartureMaxDifference: 3,
      afternoonRestBalanceEnabled: true,
      afternoonRestMaxDifference: 0,
    });
    expect(state.settings.earlyDepartureBalanceEnabled).toBe(true);
  });
  it("edits all three statistics windows in one compact section and rejects an empty window", async () => {
    const state = createDefaultState();
    const element = await mountPolicyPage(state);
    const section = element.querySelector<HTMLDetailsElement>(
      "details[data-statistics-periods]"
    );
    expect(section).not.toBeNull();
    expect(section!.open).toBe(false);
    const values = {
      morningStatsStartTime: "07:00",
      morningStatsEndTime: "11:00",
      afternoonRestStartTime: "13:00",
      afternoonRestEndTime: "17:00",
      eveningStatsStartTime: "19:00",
      eveningStatsEndTime: "05:00",
    };
    for (const [key, value] of Object.entries(values)) {
      const input = section!.querySelector<HTMLInputElement>(
        `input[data-policy-setting="${key}"]`
      )!;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await settleLit();
    let command: CustomEvent | undefined;
    element.addEventListener("autoschedule-command", (event) => {
      command = event as CustomEvent;
    });
    const button = element.querySelector<HTMLButtonElement>(
      ".policy-save-bar button.btn-primary"
    )!;
    button.click();
    await settleLit();
    expect(command?.detail).toEqual({ type: "save-policy" });
    expect(element.model.settings).toMatchObject(values);
    expect(state.settings.afternoonRestStartTime).toBe("12:00");
    const start = section!.querySelector<HTMLInputElement>(
      'input[data-policy-setting="afternoonRestStartTime"]'
    )!;
    start.value = "17:00";
    start.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(section!.textContent).toContain("开始和结束不能相同");
    expect(button.disabled).toBe(false);
    button.click();
    await settleLit();
    expect(element.editing?.dirty).toBe(true);
    expect(element.model.settings.afternoonRestStartTime).toBe("17:00");
  });
  function tw616FillState() {
    const state = createDefaultState();
    state.templates.push({
      ...state.templates[0]!,
      id: "tw-template",
      flightNo: "tw616",
      positions: ["督导", "G16"],
    });
    state.positionRules.push(
      {
        ...state.positionRules[0]!,
        id: "tw-source",
        flightNo: "TW616",
        name: "督导",
        category: "机动督导",
      },
      {
        ...state.positionRules[0]!,
        id: "tw-target",
        flightNo: "TW616",
        name: "G16",
        category: "常规",
        coverageRole: "supervisor-fill",
      }
    );
    state.settings.mobileSupervisorFillRules = [
      {
        id: "tw-fill",
        enabled: true,
        sourceFlightNo: "TW616",
        sourcePositionKeyword: "督导",
        targetFlightNo: "TW616",
        targetPositionKeyword: "G16",
        allowAutomatic: true,
        allowManual: true,
      },
    ];
    return state;
  }

  it("does not call a configured TW616 template nonexistent when today's plan omits it", async () => {
    const state = tw616FillState();
    const element = await mountPolicyPage(state);
    const card = element.querySelector<HTMLElement>("[data-supervisor-fill]")!;
    expect(card.textContent).not.toContain("TW616 不存在");
    expect(card.textContent).toContain("当前航班计划未包含");
  });

  it("keeps repair instructions collapsed and identifies the field to change", async () => {
    const state = tw616FillState();
    state.settings.mobileSupervisorFillRules[0]!.requiresConfirmation = true;
    const element = await mountPolicyPage(state);
    const card = element.querySelector<HTMLElement>("[data-supervisor-fill]")!;
    const help = card.querySelector<HTMLDetailsElement>(
      "details[data-policy-diagnostic]"
    );
    expect(help).not.toBeNull();
    expect(help!.open).toBe(false);
    expect(help!.querySelector("summary")?.textContent).toContain(
      "查看原因与处理方法"
    );
    expect(help!.textContent).toContain("点击编辑");
    expect(help!.textContent).toContain("保存规则");
  });

  it("explains unmatched rules beyond supervisor fill and keeps all help closed", async () => {
    const state = createDefaultState();
    state.settings.dutyPositionPriorities = [
      {
        id: "missing-duty",
        enabled: true,
        flightNo: "MISSING",
        positionKeyword: "柜台",
      },
    ];
    state.settings.crossFlightPriorityPolicies = [
      {
        id: "missing-people",
        enabled: true,
        flightNo: state.templates[0]!.flightNo,
        staffIds: [],
      },
    ];
    const element = await mountPolicyPage(state);
    const duty = element.querySelector<HTMLElement>(
      '[data-policy-diagnostics="dutyPositionPriorities:missing-duty"]'
    );
    expect(duty?.textContent).toContain("没有对应航班配置");
    expect(duty?.textContent).toContain("配置 → 航班计划模板");
    expect(
      element.querySelector(
        '[data-policy-diagnostics="crossFlightPriorityPolicies:missing-people"]'
      )?.textContent
    ).toContain("优先人员未选择");
    expect(
      [
        ...element.querySelectorAll<HTMLDetailsElement>(
          "details[data-policy-diagnostic]"
        ),
      ].every((detail) => !detail.open)
    ).toBe(true);
  });

  it("shows an obsolete selected late scope and lets the user deselect it", async () => {
    const state = createDefaultState();
    state.settings.latePriorityFlightNumbers = ["MISSING"];
    const element = await mountPolicyPage(state);
    element
      .querySelector<HTMLButtonElement>('[data-policy-section="priority"]')!
      .click();
    await settleLit();
    const scope = element.querySelector<HTMLElement>(
      ".late-priority-flight-scope"
    )!;
    expect(scope.textContent).toContain("MISSING 没有符合范围");
    const check = [
      ...scope.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ].find((input) =>
      input.closest("label")?.textContent?.includes("MISSING")
    )!;
    expect(check?.checked).toBe(true);
    check.checked = false;
    check.dispatchEvent(new Event("change", { bubbles: true }));
    await settleLit();
    expect(scope.textContent).toContain("未选择航班");
    expect(scope.textContent).not.toContain("MISSING 没有符合范围");
  });

  it("explains disabled core switches from the current draft before saving", async () => {
    const state = createDefaultState();
    state.settings.highLoadProtectionEnabled = true;
    const element = await mountPolicyPage(state);
    const field = element.querySelector<HTMLInputElement>(
      'input[data-policy-setting="highLoadProtectionEnabled"]'
    )!;
    field.checked = false;
    field.dispatchEvent(new Event("change", { bubbles: true }));
    await settleLit();
    expect(
      element.querySelector(
        '[data-policy-diagnostics="corePolicySettings:highLoadProtectionEnabled"]'
      )?.textContent
    ).toContain("高负荷岗位恢复已关闭");
    expect(state.settings.highLoadProtectionEnabled).toBe(true);
  });

  it("connects every structured-rule row to its explanation", async () => {
    const state = tw616FillState();
    state.settings.sameFlightStaffExclusions = [
      {
        id: "pair",
        enabled: true,
        flightNo: "MISSING",
        staffIds: [state.staff[0]!.id, state.staff[1]!.id],
      },
    ];
    state.settings.crossFlightPriorityPolicies = [
      {
        id: "priority",
        enabled: true,
        flightNo: "MISSING",
        staffIds: [state.staff[0]!.id],
      },
    ];
    state.settings.dutyPositionPriorities = [
      {
        id: "duty",
        enabled: true,
        flightNo: "MISSING",
        positionKeyword: "岗位",
      },
    ];
    state.settings.crossWorkdayQualificationReservations = [
      {
        id: "reserve",
        enabled: true,
        flightNo: "MISSING",
        matchField: "position",
        keyword: "岗位",
        minimumStaffCount: 1,
      },
    ];
    state.settings.lateShiftRecoveryPositionRules = [
      {
        id: "late",
        enabled: true,
        flightNo: "MISSING",
        matchField: "position",
        keyword: "岗位",
        nextWorkdayCutoffTime: "",
      },
    ];
    state.settings.nextWorkdayRecoveryTargets = [
      {
        id: "recovery",
        enabled: true,
        flightNo: "MISSING",
        positionKeyword: "岗位",
      },
    ];
    state.settings.mobileSupervisorCoverageRules = [
      {
        id: "cover",
        enabled: true,
        flightNo: "MISSING",
        matchField: "position",
        keyword: "岗位",
        mode: "allow",
      },
    ];
    state.settings.positionTransitionPolicies = [
      {
        id: "transition",
        name: "规则",
        enabled: true,
        sourceFlightNo: "MISSING",
        sourcePositions: [],
        targetFlightNo: "MISSING",
        targetPosition: "岗位",
        minimumGapMinutes: 90,
        mode: "forbid",
      },
    ];
    const element = await mountPolicyPage(state);
    for (const [key, id] of [
      ["sameFlightStaffExclusions", "pair"],
      ["crossFlightPriorityPolicies", "priority"],
      ["dutyPositionPriorities", "duty"],
      ["crossWorkdayQualificationReservations", "reserve"],
      ["lateShiftRecoveryPositionRules", "late"],
      ["nextWorkdayRecoveryTargets", "recovery"],
      ["mobileSupervisorCoverageRules", "cover"],
      ["positionTransitionPolicies", "transition"],
      ["mobileSupervisorFillRules", "tw-fill"],
    ]) {
      const help = element.querySelector<HTMLDetailsElement>(
        `[data-policy-diagnostics="${key}:${id}"] details[data-policy-diagnostic]`
      );
      expect(help, key).not.toBeNull();
      expect(help!.open, key).toBe(false);
      expect(help!.querySelectorAll("li").length, key).toBeGreaterThan(0);
    }
  });

  it("offers the two flight-count exemption checkboxes and saves their values", async () => {
    const state = createDefaultState();
    const element = await mountPolicyPage(state);
    const form = element.querySelector("autoschedule-policy-settings")!;
    const halfRest = form.querySelector<HTMLInputElement>(
      'input[data-policy-setting="dailyFlightCountBalanceExemptHalfRest"]'
    )!;
    const teamLeader = form.querySelector<HTMLInputElement>(
      'input[data-policy-setting="dailyFlightCountBalanceExemptTeamLeaders"]'
    )!;
    let command: CustomEvent | undefined;
    element.addEventListener("autoschedule-command", (event) => {
      command = event as CustomEvent;
    });

    expect(halfRest.checked).toBe(true);
    expect(teamLeader.checked).toBe(true);
    expect(form.textContent).toContain("半休人员豁免");
    expect(form.textContent).toContain("分队长豁免");

    halfRest.checked = false;
    halfRest.dispatchEvent(new Event("change", { bubbles: true }));
    await settleLit();
    element
      .querySelector<HTMLButtonElement>(".policy-save-bar button.btn-primary")!
      .click();
    await settleLit();
    expect(command?.detail).toEqual({ type: "save-policy" });
    expect(element.model.settings).toMatchObject({
      dailyFlightCountBalanceExemptHalfRest: false,
      dailyFlightCountBalanceExemptTeamLeaders: true,
    });
  });

  it("shows editable supervisor-fill relationships separately from coverage rules", async () => {
    const state = createDefaultState();
    state.settings.mobileSupervisorFillRules = [
      {
        id: "ke166-h05-fill",
        enabled: true,
        sourceFlightNo: "KE166",
        sourcePositionKeyword: "机动督导",
        targetFlightNo: "KE166",
        targetPositionKeyword: "H05",
        allowAutomatic: true,
        allowManual: false,
      },
    ];
    const element = await mountPolicyPage(state);
    const card = element.querySelector<HTMLElement>("[data-supervisor-fill]")!;

    expect(card).not.toBeNull();
    expect(card.textContent).toContain("督导补位关系");
    expect(card.textContent).toContain("人手不足");
    expect(card.textContent?.replace(/\s+/g, " ")).toContain(
      "KE166：机动督导 → H05"
    );
    card
      .querySelector<HTMLButtonElement>('[aria-label="编辑补位关系"]')!
      .click();
    await settleLit();
    expect(
      card.querySelector<HTMLSelectElement>('select[aria-label="航班"]')?.value
    ).toBe("KE166");
    const switches = card.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]'
    );
    expect([...switches].map((input) => input.checked)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("reports an old supervisor fill relationship that needs confirmation", async () => {
    const state = createDefaultState();
    const flightNo = state.flights[0]!.flightNo;
    state.positionRules.push({
      ...state.positionRules[0]!,
      id: "target-h05",
      flightNo,
      name: "H05",
      category: "常规",
      coverageRole: "none",
    });
    state.positionRules.push({
      ...state.positionRules[0]!,
      id: "source-supervisor",
      flightNo,
      name: "机动督导",
      category: "机动督导",
      coverageRole: "none",
    });
    state.settings.mobileSupervisorFillRules = [
      {
        id: "ke166-h05-fill",
        enabled: true,
        sourceFlightNo: flightNo,
        sourcePositionKeyword: "机动督导",
        targetFlightNo: flightNo,
        targetPositionKeyword: "H05",
        requiresConfirmation: true,
        allowAutomatic: true,
        allowManual: true,
      },
    ];

    const element = await mountPolicyPage(state);
    const card = element.querySelector<HTMLElement>("[data-supervisor-fill]")!;

    expect(card.textContent).toContain("此补位关系待确认");
  });

  it("configures cross-flight priority by current-group people instead of positions", async () => {
    const state = createDefaultState();
    const selected = state.staff[0]!;
    state.settings.crossFlightPriorityPolicies = [
      {
        id: "priority-1",
        enabled: true,
        flightNo: "KE166",
        staffIds: [selected.id, "B-1"],
      },
    ];
    const element = await mountPolicyPage(state);
    const card = element.querySelector<HTMLElement>(
      "[data-cross-flight-priorities]"
    )!;

    expect(card.textContent).toContain("跨航班重点人员优先");
    expect(card.textContent).toContain("优先人员");
    expect(card.textContent).toContain(`${selected.name}（${selected.id}）`);
    expect(card.textContent).not.toContain("优先岗位");
    expect(card.textContent).not.toContain("B-1");
    expect(
      card.querySelector<HTMLInputElement>('input[type="checkbox"]:checked')
        ?.checked
    ).toBe(true);
  });

  it("renders configurable same-flight staff exclusions with an optional flight", async () => {
    const state = createDefaultState();
    state.settings.sameFlightStaffExclusions = [
      {
        id: "pair-1",
        enabled: false,
        staffIds: [state.staff[0]!.id, state.staff[1]!.id],
        flightNo: "KE166",
      },
    ];
    const element = await mountPolicyPage(state);
    const card = element.querySelector<HTMLElement>(
      "[data-same-flight-staff-exclusions]"
    );

    expect(card?.textContent).toContain("同航班人员互斥");
    expect(card?.textContent).toContain("新增互斥规则");
    expect(card?.textContent?.replace(/\s+/g, " ")).toContain("0/1 条启用");
    expect(
      card?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked
    ).toBe(false);
    const selects = card?.querySelectorAll<HTMLSelectElement>("select");
    expect(selects).toHaveLength(1);
    expect(selects?.[0]?.value).toBe("KE166");
    expect(selects?.[0]?.textContent).toContain("全部航班");
    expect(card?.querySelectorAll("fieldset input:checked")).toHaveLength(2);
    let command: CustomEvent | undefined;
    element.addEventListener("autoschedule-command", (event) => {
      command = event as CustomEvent;
    });
    const third =
      card!.querySelectorAll<HTMLInputElement>("fieldset input")[2]!;
    third.click();
    expect(command?.detail).toMatchObject({
      type: "update-policy",
      entity: "same-flight-staff-exclusion",
      id: "pair-1",
      field: "staffIds",
      value: state.staff
        .slice(0, 3)
        .map((p) => p.id)
        .join(","),
    });
    expect(card?.querySelector('button[aria-label="删除"]')).not.toBeNull();
  });

  it("keeps the ordinary-priority position collection compact and editable", async () => {
    const state = createDefaultState();
    state.settings.ordinaryPriorityPositions = [
      { airlineCode: "AK", position: "G08" },
      { airlineCode: "TR", position: "H02" },
      { airlineCode: "CX", position: "一号" },
      { airlineCode: "KE", position: "控制" },
      { airlineCode: "MU", position: "送资料" },
    ];
    const element = await mountPolicyPage(state);
    element
      .querySelector<HTMLButtonElement>('[data-policy-section="priority"]')!
      .click();
    await settleLit();
    const collection = element.querySelector<HTMLDetailsElement>(
      ".ordinary-priority-position-scope"
    )!;
    const summary = collection.querySelector("summary")!;

    expect(collection.open).toBe(false);
    expect(summary.textContent).toContain("5 项");
    expect(summary.textContent).toContain("AK / G08");
    expect(summary.textContent).toContain("KE / 控制");
    expect(summary.textContent).not.toContain("MU / 送资料");
    expect(
      collection.querySelector(".ordinary-priority-position-content .row")
    ).not.toBeNull();
    expect(
      collection.querySelectorAll(".ordinary-priority-position-row")
    ).toHaveLength(5);
    expect(
      collection.querySelectorAll('input[aria-label="普通重点航司"]')
    ).toHaveLength(5);
    expect(
      collection.querySelectorAll('input[aria-label="普通重点规范岗位"]')
    ).toHaveLength(5);
    expect(
      collection.querySelectorAll('button[aria-label="删除普通重点岗位"]')
    ).toHaveLength(5);

    let emitted: CustomEvent | undefined;
    element.addEventListener("autoschedule-command", (event) => {
      emitted = event as CustomEvent;
    });
    collection.querySelector<HTMLButtonElement>("summary button")!.click();
    expect(collection.open).toBe(true);
    expect(emitted?.detail.type).toBe("add-ordinary-priority-position");
  });

  it("projects settings, structured rules, and the central rule ledger", async () => {
    const state = createDefaultState();
    const element = await mountPolicyPage(state);
    const text = element.textContent ?? "";

    expect(text).toContain("排班规则");
    expect(text).not.toContain("排班策略");
    expect(text).toContain("核心保护与公平参数");
    expect(text).toContain("分队长补差岗位保护");
    expect(text).toContain("固定保护");
    expect(text).toContain("允许参与补差换人");
    expect(text).toContain("跨工作日恢复保护");
    expect(text).toContain("跨工作日恢复目标强度");
    expect(text).toContain("优先避开");
    expect(text).toContain("严格限制");
    expect(
      element.querySelector(
        "autoschedule-policy-structured-rules [data-policy-recovery-mode]"
      )
    ).not.toBeNull();
    expect(
      element.querySelector(
        "autoschedule-policy-settings [data-policy-recovery-mode]"
      )
    ).toBeNull();
    expect(text).toContain("普通岗位最小衔接间隔");
    expect(text).toContain("TR121/H02 冷却工作班数");
    expect(
      element.querySelector<HTMLInputElement>(
        'input[data-policy-setting="tr121H02CooldownWorkdays"]'
      )?.value
    ).toBe(String(state.settings.tr121H02CooldownWorkdays));
    expect(text).toContain("每日工时上限");
    expect(
      element.querySelector<HTMLInputElement>(
        'input[data-policy-setting="maxDailyHours"]'
      )?.value
    ).toBe(String(state.settings.maxDailyHours));
    expect(text).toContain("跨工作日资质预留");
    expect(text).not.toContain("下班次值班人员预休");
    expect(text).toContain("机动督导兼任范围");
    expect(text).toContain("规则如何执行");
    expect(text).toContain("必须遵守");
    expect(text).toContain("保护与均衡");
    expect(text).toContain(
      "若整体缺员使晚班不可避免，则保留晚班并优先安全撤掉其截止前岗位"
    );
    expect(text).toContain(
      "晚班不可避免时，在不制造岗位空缺的前提下优先安全撤掉其截止前岗位"
    );
    expect(text).toContain("多人冲突时先保护截止更早的人");
    expect(text).not.toContain("后续晚班只有少数人能做时");
    expect(text).not.toContain("早班重点岗位");
    expect(text).not.toContain("规则启用与优先顺序");
    expect(text).not.toContain("扩展规则文件");
    expect(element.querySelector('input[type="search"]')).not.toBeNull();
    expect(element.querySelector('input[type="file"]')).toBeNull();
    for (const rule of ACTIVE_SCHEDULING_RULES) {
      expect(text).toContain(rule.label);
      expect(text).not.toContain(rule.id);
    }
    [
      "Hook",
      "API 1",
      "hard-constraint",
      "candidate-priority",
      "post-schedule",
      "protection",
    ].forEach((internalTerm) => expect(text).not.toContain(internalTerm));
  });

  it("shows concrete gap-fill positions and emits single-position and category updates", async () => {
    const state = createDefaultState();
    const element = await mountPolicyPage(state);
    const settings = element.querySelector<HTMLElement>(
      "autoschedule-team-leader-gap-fill-protection-settings"
    )!;
    const configurable = settings.querySelector<HTMLInputElement>(
      "input[data-gap-fill-position-movable]:not(:disabled)"
    )!;
    let emitted: CustomEvent | undefined;
    settings.addEventListener("autoschedule-command", (event) => {
      emitted = event as CustomEvent;
    });

    expect(settings.textContent).toContain("TR121");
    configurable.checked = !configurable.checked;
    configurable.dispatchEvent(new Event("change", { bubbles: true }));
    expect(emitted?.detail).toMatchObject({
      type: "set-team-leader-gap-fill-positions-movable",
      positionRuleIds: [configurable.dataset.positionRuleId],
      movable: configurable.checked,
    });

    const bulk = settings.querySelector<HTMLButtonElement>(
      "button[data-gap-fill-category-allow]"
    )!;
    bulk.click();
    expect(emitted?.detail.type).toBe(
      "set-team-leader-gap-fill-positions-movable"
    );
    expect(emitted?.detail.positionRuleIds.length).toBeGreaterThan(1);
  });

  it("emits the selected recovery mode from the recovery module", async () => {
    const state = createDefaultState();
    const element = await mountPolicyPage(state);
    element
      .querySelector<HTMLButtonElement>('[data-policy-section="priority"]')!
      .click();
    await settleLit();
    const structuredRules = element.querySelector(
      '[data-policy-panel="priority"] autoschedule-policy-structured-rules'
    )!;
    const select = structuredRules.querySelector<HTMLSelectElement>(
      "[data-policy-recovery-mode] select"
    )!;
    let emitted: CustomEvent | undefined;
    structuredRules.addEventListener("autoschedule-command", (event) => {
      emitted = event as CustomEvent;
    });

    select.value = "forbid";
    select.dispatchEvent(new Event("change", { bubbles: true }));

    expect(emitted?.detail.type).toBe("edit-policy-input");
    expect(emitted?.detail.input.nextWorkdayRecoveryMode).toBe("forbid");
  });

  it("searches actual structured-rule values and hides unrelated rule cards", async () => {
    const state = createDefaultState();
    state.settings.crossWorkdayQualificationReservations = [
      {
        id: "search-reservation",
        enabled: true,
        flightNo: "CX931",
        matchField: "position",
        keyword: "控制",
        minimumStaffCount: 1,
      },
    ];
    const element = await mountPolicyPage(state);
    const search = element.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!;

    search.value = "CX931";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();

    const text = element.textContent ?? "";
    expect(text).toContain("跨工作日资质预留");
    const visibleValues = [
      ...element.querySelectorAll<HTMLInputElement>(
        "autoschedule-policy-structured-rules input"
      ),
    ].map((input) => input.value);
    expect(visibleValues).toContain("CX931");
    expect(visibleValues).toContain("控制");
    expect(text).not.toContain("值班任务规则");
    expect(text).not.toContain("规则如何执行");
    expect(
      element.querySelector<HTMLDetailsElement>(".policy-rule-card")?.open
    ).toBe(true);
  });

  it("searches field labels and central rule descriptions across the whole page", async () => {
    const state = createDefaultState();
    const element = await mountPolicyPage(state);
    const search = element.querySelector<HTMLInputElement>(
      'input[type="search"]'
    )!;

    search.value = "最大工时差";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(element.textContent).toContain("核心保护与公平参数");
    expect(element.textContent).not.toContain("值班任务规则");

    search.value = "历史疲劳";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settleLit();
    expect(element.textContent).toContain("规则如何执行");
    expect(element.textContent).toContain("历史疲劳");
    expect(element.textContent).not.toContain("核心保护与公平参数");
    expect(element.textContent).not.toContain("岗位衔接间隔规则");
  });

  it("shows persisted non-default structured-rule selections after remount", async () => {
    const state = createDefaultState();
    const transition = state.settings.positionTransitionPolicies[0]!;
    transition.mode = "forbid";
    const reservation = {
      id: "non-default-reservation",
      enabled: true,
      flightNo: "TEST931",
      matchField: "remark" as const,
      keyword: "控制",
      minimumStaffCount: 1,
    };
    state.settings.crossWorkdayQualificationReservations = [reservation];
    const element = await mountPolicyPage(state);
    const transitionSelect = element.querySelector<HTMLSelectElement>(
      ".transition-policy-grid select"
    );
    const reservationRow = [
      ...element.querySelectorAll<HTMLElement>(".supervisor-coverage-row"),
    ].find((row) =>
      [...row.querySelectorAll<HTMLInputElement>('input[type="text"]')].some(
        (input) => input.value === reservation.flightNo
      )
    );

    expect(transitionSelect?.value).toBe("forbid");
    expect(reservationRow?.querySelector("select")?.value).toBe("remark");
  });
});
