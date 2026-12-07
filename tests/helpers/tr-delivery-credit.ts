import { createDefaultState } from "../../src/defaults";
import type { Assignment, HistoryRecord } from "../../src/model";

export const TR_CREDIT_DATE = "2026-12-15";

export function trCreditFixture() {
  const state = createDefaultState();
  state.staff = state.staff
    .filter((p) => p.staffType === "常规" && p.status === "正常")
    .slice(0, 2);
  state.staff.forEach((p, i) => {
    p.name = `抵扣人员${i + 1}`;
    p.nightShift = true;
    p.teamLeader = false;
  });
  state.flights = [
    {
      ...state.flights[0]!,
      id: "tr",
      flightNo: "TR121",
      startTime: "21:00",
      endTime: "23:55",
    },
  ];
  state.positionRules = [
    {
      ...state.positionRules[0]!,
      id: "delivery",
      flightNo: "TR121",
      category: "常规",
      name: "H05",
      remark: "送资料",
      qualifiedStaffIds: state.staff.map((p) => p.id),
      manual: false,
      earlyReleaseMinutes: 0,
      fatiguePoints: 1,
    },
    {
      ...state.positionRules[0]!,
      id: "charge",
      flightNo: "TR121",
      category: "常规",
      name: "收费/引导",
      remark: "",
      qualifiedStaffIds: state.staff.map((p) => p.id),
      manual: false,
      earlyReleaseMinutes: 0,
      fatiguePoints: 1,
    },
  ];
  state.assignments = [];
  state.activeScheduleDate = null;
  state.history = [];
  state.latePriorityFrequencyAdjustments = [];
  state.ordinaryPriorityFrequencyAdjustments = [];
  state.settings.latePriorityFlightNumbers = ["TR121"];
  state.settings.latePriorityPositions = [
    { flightNo: "TR121", position: "H05" },
  ];
  state.settings.ordinaryPriorityPositions = [
    { airlineCode: "TR", position: "H05" },
  ];
  state.settings.positionRotationEnabled = true;
  return state;
}

export function trCreditHistory(
  staffId: string,
  date: string,
  position = "收费/引导",
  flightNo = "TR121"
): HistoryRecord {
  return {
    id: `${staffId}-${date}-${flightNo}-${position}`,
    date,
    flightNo,
    position,
    staffId,
    staffName: "匿名人员",
    startTime: "21:00",
    endTime: "23:55",
    workHours: 2.92,
    fatiguePoints: 1,
    remark: position === "H05" ? "送资料" : "",
  };
}

export function trCreditAssignment(
  state: ReturnType<typeof trCreditFixture>,
  staffId: string,
  ruleId = "delivery"
): Assignment {
  const rule = state.positionRules.find((r) => r.id === ruleId)!;
  return {
    id: `a-${ruleId}`,
    flightId: "tr",
    flightNo: "TR121",
    positionRuleId: rule.id,
    position: rule.name,
    staffId,
    staffName: state.staff.find((p) => p.id === staffId)!.name,
    startTime: "21:00",
    endTime: "23:55",
    workHours: 2.92,
    fatiguePoints: 1,
    remark: rule.remark,
    manualRemark: "",
    status: "assigned",
  };
}
