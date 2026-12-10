import { createDefaultState } from "../../src/defaults";
import type { PositionRule, Staff } from "../../src/model";

export function designationScenario() {
  const state = createDefaultState();
  state.staff = ["a", "b", "c"].map((id): Staff => ({
    id,
    name: `人员${id}`,
    staffType: "常规",
    teamLeader: false,
    cxPreflightQualified: false,
    dutyQualified: false,
    standbyQualified: false,
    nightShift: true,
    status: "正常",
    remark: "",
  }));
  state.flights = [
    {
      id: "ab",
      flightNo: "AB100",
      startTime: "08:00",
      endTime: "10:00",
      positions: ["一号", "申报"],
      bookedPassengers: 100,
      remark: "",
    },
  ];
  state.positionRules = ["一号", "申报"].map((name, i): PositionRule => ({
    id: `r${i}`,
    flightNo: "AB100",
    name,
    category: "常规",
    remark: "",
    qualifiedStaffIds: ["a", "b", "c"],
    manual: false,
    fatiguePoints: i + 1,
    minPassengers: 0,
    earlyReleaseMinutes: 0,
  }));
  state.history = [];
  state.assignments = [];
  state.dutyRosterOverrides = [];
  state.settings.ordinaryPriorityPositions = [];
  state.settings.latePriorityPositions = [];
  state.settings.latePriorityFlightNumbers = [];
  state.settings.crossFlightPriorityPolicies = [];
  state.settings.crossWorkdayQualificationReservations = [];
  state.settings.positionTransitionPolicies = [];
  return state;
}
