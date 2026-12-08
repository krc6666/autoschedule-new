import { expect, it } from "vitest";
import * as XLSX from "xlsx-js-style";
import { currentScheduleHistory } from "../../src/app/history-actions";
import {
  balanceRelaxedShifts,
  preservesRelaxedShiftBalance,
} from "../../src/domain/reviews/relaxed-shift-balance";
import { buildMonthlyRelaxedShiftStatistics as statistics } from "../../src/domain/statistics/relaxed-shift-statistics";
import {
  buildConfigWorkbook,
  parseWorkbook,
} from "../../src/infrastructure/excel";
import { loadState, saveState } from "../../src/infrastructure/storage";
import { generateSchedule } from "../helpers/generate-schedule";
import {
  matrixHistory,
  relaxedMatrixFixture,
} from "../helpers/relaxed-flight-matrix";

const date = "2026-11-18";

function noAfternoonFixture(evening = false) {
  const state = relaxedMatrixFixture();
  state.staff.forEach((p) => {
    p.teamLeader = false;
  });
  const morning = state.assignments[0]!;
  const late = state.assignments[1]!;
  state.assignments = state.staff.slice(0, 2).flatMap((person) =>
    (evening ? [morning, late] : [morning]).map((task) => ({
      ...task,
      id: `${person.id}-${task.id}`,
      staffId: person.id,
      staffName: person.name,
    }))
  );
  state.flights = state.flights.filter((f) =>
    state.assignments.some((a) => a.flightId === f.id)
  );
  return state;
}

it.each([false, true])(
  "excludes afternoon-half-rest from afternoon-free with evening work=%s",
  (evening) => {
    const state = noAfternoonFixture(evening);
    const report = statistics(state, date);
    expect(report.rows.map((r) => r.afternoonFreeDates)).toEqual([
      evening ? [date] : [],
      evening ? [date] : [],
      [],
      [],
      [],
    ]);
    expect(report.rows.map((r) => r.afternoonOffDates)).toEqual([
      evening ? [] : [date],
      evening ? [] : [date],
      [],
      [],
      [],
    ]);
    // The original team-flight prerequisite remains specific to the old summary.
    expect(report.currentAfternoonRest).toEqual([]);
    expect(report.rows.every((r) => r.afternoonRestDates.length === 0)).toBe(
      true
    );
  }
);

it.each([false, true])(
  "counts final generated schedules with evening work=%s",
  async (evening) => {
    const state = noAfternoonFixture(evening);
    state.staff = state.staff.slice(0, 2);
    const ruleIds = new Set(state.assignments.map((a) => a.positionRuleId));
    state.positionRules = state.positionRules.filter((r) => ruleIds.has(r.id));
    state.positionRules.push(
      ...state.positionRules.map((r) => ({
        ...r,
        id: `${r.id}-second`,
        name: "柜台2",
      }))
    );
    state.flights.forEach((f) => {
      f.positions = ["柜台", "柜台2"];
    });
    const result = await generateSchedule(state, date);
    expect(result.unfilledCount).toBe(0);
    expect(result.safetyCredential).toBeDefined();
    expect(
      result.assignments.filter((a) => a.status === "assigned")
    ).toHaveLength(evening ? 4 : 2);
    const report = statistics(
      { ...state, assignments: result.assignments },
      date
    );
    expect(report.rows.map((r) => r.afternoonFreeDates)).toEqual([
      evening ? [date] : [],
      evening ? [date] : [],
    ]);
    expect(report.rows.map((r) => r.afternoonOffDates)).toEqual(
      evening ? [[], []] : [[date], [date]]
    );
  }
);

it("recomputes dates after manual assignment, clearing and duplicate roles", () => {
  const state = noAfternoonFixture(true);
  const morning = state.assignments[0]!;
  state.assignments.push({ ...morning, id: "duplicate" });
  expect(statistics(state, date).rows[0]!.afternoonFreeDates).toEqual([date]);
  state.assignments.push({
    ...morning,
    id: "afternoon",
    startTime: "11:50",
    endTime: "13:00",
  });
  expect(statistics(state, date).rows[0]).toMatchObject({
    afternoonFreeDates: [],
    afternoonOffDates: [],
  });
  state.assignments.pop();
  expect(statistics(state, date).rows[0]!.afternoonFreeDates).toEqual([date]);
  state.assignments = state.assignments.filter(
    (a) => a.staffId !== morning.staffId
  );
  expect(statistics(state, date).rows[0]).toMatchObject({
    afternoonFreeDates: [],
    afternoonOffDates: [],
  });
});

it.each([
  ["12:00", "18:00", "08:00", "12:00", false],
  ["12:00", "18:00", "11:50", "12:01", false],
  ["12:00", "18:00", "17:59", "19:00", false],
  ["12:00", "18:00", "18:00", "20:00", true],
  ["14:00", "18:00", "12:30", "13:30", true],
  ["22:00", "02:00", "01:00", "03:00", false],
  ["22:00", "02:00", "08:00", "10:00", false],
] as const)(
  "uses actual positive overlap for window %s—%s and task %s—%s",
  (from, until, startTime, endTime, free) => {
    const state = noAfternoonFixture();
    state.settings.afternoonRestStartTime = from;
    state.settings.afternoonRestEndTime = until;
    state.assignments = [{ ...state.assignments[0]!, startTime, endTime }];
    expect(statistics(state, date).rows[0]!.afternoonFreeDates).toEqual(
      free ? [date] : []
    );
  }
);

it("keeps the new counts through complete archive, local storage and real XLSX bytes", () => {
  const state = noAfternoonFixture();
  const before = statistics(state, date);
  expect(
    before.rows
      .slice(0, 2)
      .map((r) => [r.afternoonFreeDates, r.afternoonOffDates])
  ).toEqual([
    [[], [date]],
    [[], [date]],
  ]);
  state.history = currentScheduleHistory(state, date);
  state.assignments = [];
  state.activeScheduleDate = null;
  state.flights = [];
  const events = (value: typeof state) =>
    statistics(value, date).rows.map((r) => [
      r.afternoonFreeDates,
      r.afternoonOffDates,
      r.earlyDepartures,
    ]);
  const expected = before.rows.map((r) => [
    r.afternoonFreeDates,
    r.afternoonOffDates,
    r.earlyDepartures,
  ]);
  expect(events(state)).toEqual(expected);
  let saved = "";
  saveState(state, {
    setItem: (_key, value) => {
      saved = value;
    },
  });
  expect(events(loadState({ getItem: () => saved }))).toEqual(expected);
  const bytes = XLSX.write(buildConfigWorkbook(state), {
    type: "array",
    bookType: "xlsx",
  });
  const imported = parseWorkbook(
    XLSX.read(bytes, { type: "array" }),
    state.staff
  );
  expect(events({ ...state, history: imported.history! })).toEqual(expected);
});

it("uses saved extra attendance, excludes partial facts and support, and lets current results replace history", () => {
  const state = noAfternoonFixture(true);
  state.history = [
    {
      ...matrixHistory(state.assignments[0]!, date),
      attendanceIntervals: [{ startTime: "14:00", endTime: "15:00" }],
    },
  ];
  expect(statistics(state, date).rows[0]!.afternoonFreeDates).toEqual([date]);
  state.assignments = [];
  state.activeScheduleDate = null;
  expect(statistics(state, date).rows[0]).toMatchObject({
    afternoonFreeDates: [],
    afternoonOffDates: [],
  });
  state.history[0]!.attendanceIntervals = [
    { startTime: "19:00", endTime: "20:00" },
  ];
  expect(statistics(state, date).rows[0]!.afternoonFreeDates).toEqual([date]);
  state.staff[0]!.status = "病假";
  expect(statistics(state, date).rows[0]!.afternoonFreeDates).toEqual([date]);
  state.history[0]!.historyCoverage = "late-priority-only";
  expect(statistics(state, date).rows[0]!.afternoonFreeDates).toEqual([]);
  state.history[0]!.historyCoverage = "complete";
  state.staff[0]!.staffType = "行政支援";
  expect(
    statistics(state, date).rows.some((r) => r.staff.id === state.staff[0]!.id)
  ).toBe(false);
});

it("shares evening history with balancing and rejects a later transfer that worsens afternoon-free fairness", () => {
  const state = noAfternoonFixture(true);
  state.staff = state.staff.slice(0, 2);
  state.settings.earlyDepartureBalanceEnabled = false;
  state.settings.workloadBalanceEnabled = false;
  const afternoon = relaxedMatrixFixture().assignments[2]!;
  state.flights.push(relaxedMatrixFixture().flights[2]!);
  state.history = [matrixHistory(state.assignments[3]!, "2026-11-16")];
  const before = [
    ...state.assignments,
    {
      ...afternoon,
      staffId: state.staff[1]!.id,
      staffName: state.staff[1]!.name,
    },
  ];
  const after = before.map((a) =>
    a.id === afternoon.id
      ? { ...a, staffId: state.staff[0]!.id, staffName: state.staff[0]!.name }
      : a
  );
  expect(
    statistics({ ...state, assignments: before }, date)
      .rows.slice(0, 2)
      .map((r) => r.afternoonFreeDates.length)
  ).toEqual([1, 1]);
  expect(preservesRelaxedShiftBalance(state, date, before, after)).toBe(false);
  const balanced = balanceRelaxedShifts({
    state,
    date,
    assignments: after,
    lockedAssignmentIds: new Set(),
    assertSafe: () => undefined,
  });
  expect(
    statistics({ ...state, assignments: balanced }, date)
      .rows.slice(0, 2)
      .map((r) => r.afternoonFreeDates.length)
  ).toEqual([1, 1]);
  expect(balanced.filter((a) => a.status === "assigned")).toHaveLength(
    before.length
  );
});

it("excludes morning-only history from both balancing and the later-transfer guard", () => {
  const state = noAfternoonFixture(true);
  state.staff = state.staff.slice(0, 2);
  state.settings.earlyDepartureBalanceEnabled = false;
  state.settings.workloadBalanceEnabled = false;
  const fixture = relaxedMatrixFixture();
  const afternoon = fixture.assignments[2]!;
  state.flights.push(fixture.flights[2]!);
  state.history = [matrixHistory(state.assignments[2]!, "2026-11-16")];
  const before = [
    ...state.assignments,
    {
      ...afternoon,
      staffId: state.staff[1]!.id,
      staffName: state.staff[1]!.name,
    },
  ];
  const after = before.map((a) =>
    a.id === afternoon.id
      ? { ...a, staffId: state.staff[0]!.id, staffName: state.staff[0]!.name }
      : a
  );
  expect(
    statistics({ ...state, assignments: before }, date).rows.map((r) => [
      r.afternoonFreeDates.length,
      r.afternoonOffDates.length,
    ])
  ).toEqual([
    [1, 0],
    [0, 1],
  ]);
  expect(preservesRelaxedShiftBalance(state, date, before, after)).toBe(true);
  expect(
    balanceRelaxedShifts({
      state,
      date,
      assignments: after,
      lockedAssignmentIds: new Set(),
      assertSafe: () => undefined,
    })
  ).toEqual(after);
});
