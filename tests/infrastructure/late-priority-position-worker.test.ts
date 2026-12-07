import { afterEach, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { createDefaultState } from "../../src/defaults";
import { createScheduleGenerationFacts } from "../../src/domain/shared/scheduling-facts";
import type {
  ScheduleWorkerRequest,
  ScheduleWorkerResponse,
} from "../../src/infrastructure/schedule-worker-protocol";
import { buildMonthlyLatePriorityStatistics } from "../../src/domain/statistics/monthly-late-priority-statistics";
import { defaultHighsSolver } from "../../src/infrastructure/solver/highs-solver";
import { reviewLatePriorityFrequency } from "../../src/domain/reviews/late-priority-frequency-review";
import { reassignmentSafetyReasons } from "../../src/domain/reviews/rotation-review-safety";

afterEach(() => vi.unstubAllGlobals());

it("uses the selected custom late job in actual Worker/WASM, statistics and later recovery safety", async () => {
  const state = createDefaultState();
  const date = "2026-12-07";
  state.staff = state.staff
    .filter((person) => person.staffType === "常规" && person.status === "正常")
    .slice(0, 2)
    .map((person, index) => ({
      ...person,
      name: `测试人员${index + 1}`,
      nightShift: true,
      dutyQualified: false,
    }));
  const rule = {
    ...state.positionRules[0]!,
    id: "custom",
    flightNo: "TR121",
    name: "H99",
    remark: "",
    category: "常规" as const,
    qualifiedStaffIds: state.staff.map((person) => person.id),
    manual: false,
    fatiguePoints: 2,
    minPassengers: 0,
    earlyReleaseMinutes: 0,
  };
  state.positionRules = [rule];
  state.flights = [
    {
      id: "late",
      flightNo: "TR121",
      startTime: "22:00",
      endTime: "23:55",
      positions: ["H99"],
      bookedPassengers: 100,
      remark: "",
    },
  ];
  state.settings.latePriorityPositions = [
    { flightNo: "TR121", position: "H99" },
  ];
  state.settings.latePriorityFlightNumbers = ["TR121"];
  state.settings.ordinaryPriorityPositions = [];
  state.settings.lateShiftRecoveryPositionRules = [];
  state.settings.crossFlightPriorityPolicies = [];
  state.settings.crossWorkdayQualificationReservations = [];
  state.settings.positionTransitionPolicies = [];
  state.settings.highLoadProtectionEnabled = false;
  state.settings.rollingLoadProtectionEnabled = false;
  state.settings.workloadBalanceEnabled = false;
  state.settings.lateShiftRecoveryEnabled = true;
  state.history = ["2026-12-01", "2026-12-03", "2026-12-05"].map((day) => ({
    id: `history-${day}`,
    date: day,
    flightNo: "TR121",
    position: "H99",
    staffId: state.staff[0]!.id,
    staffName: state.staff[0]!.name,
    startTime: "22:00",
    endTime: "23:55",
    workHours: 2,
    fatiguePoints: 2,
    remark: "",
  }));
  state.assignments = [];
  state.activeScheduleDate = null;
  const messages: ScheduleWorkerResponse[] = [];
  const worker: {
    onmessage:
      ((event: MessageEvent<ScheduleWorkerRequest>) => Promise<void>) | null;
    postMessage: (message: ScheduleWorkerResponse) => void;
  } = {
    onmessage: null,
    postMessage: (message) => messages.push(structuredClone(message)),
  };
  vi.stubGlobal("self", worker);
  await import("../../src/schedule.worker");
  await worker.onmessage!(
    new MessageEvent<ScheduleWorkerRequest>("message", {
      data: {
        state: createScheduleGenerationFacts(state),
        date,
        preferences: { halfRestStaffIds: [], halfRestModes: {} },
      },
    })
  );
  expect(messages.filter((message) => message.type === "error")).toEqual([]);
  const final = messages.find((message) => message.type === "result");
  if (final?.type !== "result") throw new Error("没有完整排班结果");
  expect(final.result.assignments).toHaveLength(1);
  expect(final.result.unfilledCount).toBe(0);
  expect(final.result.assignments[0]!.staffId).toBe(state.staff[1]!.id);
  expect(final.result.safetyCredential?.phase).toBe("final");
  state.assignments = final.result.assignments;
  state.activeScheduleDate = date;
  const statistics = buildMonthlyLatePriorityStatistics(state, date);
  expect(
    statistics.rows.find((row) => row.staff.id === state.staff[0]!.id)!
      .totalCount
  ).toBe(3);
  expect(
    statistics.rows.find((row) => row.staff.id === state.staff[1]!.id)!
      .totalCount
  ).toBe(1);
  const reasons = reassignmentSafetyReasons({
    kind: "direct",
    state,
    assignments: state.assignments,
    date,
    intent: { kind: "late-shift-recovery-review" },
    assignmentId: state.assignments[0]!.id,
    staffId: state.staff[0]!.id,
  });
  expect(reasons.some((reason) => reason.includes("末班"))).toBe(true);
  const bad = state.assignments.map((assignment) => ({
    ...assignment,
    staffId: state.staff[0]!.id,
    staffName: state.staff[0]!.name,
  }));
  await reviewLatePriorityFrequency(
    defaultHighsSolver,
    state,
    bad,
    date,
    new Set()
  );
  expect(bad[0]!.staffId).toBe(state.staff[1]!.id);
  writeFileSync(
    "docs/acceptance/evidence/2026-12-07-late-scope-worker-final.json",
    JSON.stringify(
      {
        date,
        selected: state.settings.latePriorityPositions,
        assignments: final.result.assignments.map((a) => ({
          position: a.position,
          flightNo: a.flightNo,
          worker:
            state.staff.findIndex((person) => person.id === a.staffId) + 1,
          status: a.status,
        })),
        independentExpected: { firstWorker: 3, secondWorker: 1 },
        observedCounts: statistics.rows.map((row) => ({
          worker:
            state.staff.findIndex((person) => person.id === row.staff.id) + 1,
          count: row.totalCount,
        })),
        laterChangeRejected: reasons.some((reason) => reason.includes("末班")),
        lateReviewRestoredLowerFrequency:
          bad[0]!.staffId === state.staff[1]!.id,
        safetyPhase: final.result.safetyCredential?.phase,
      },
      null,
      2
    ) + "\n"
  );
}, 30_000);
