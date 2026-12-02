import { describe, expect, it } from "vitest";
import { createBrowserPreferences } from "../../src/infrastructure/browser-preferences";
import { getDutyRosterForDate } from "../../src/domain/duty-roster/roster";
import {
  createTestApplicationCoordinator,
  createTestAutoscheduleStore,
  setTestScheduleRunner,
} from "../helpers/application";
import {
  dutyEarliestAssignments,
  dutyEarliestScenario,
  DUTY_EARLIEST_DATE as date,
} from "../helpers/duty-earliest-scenario";
import { generateSchedule } from "../helpers/generate-schedule";

const entries = [
  {
    open: "generate-schedule",
    update: "update-schedule-preflight-duty-roster",
    confirm: "confirm-schedule-preflight",
    target: date,
  },
  {
    open: "open-reschedule-flight-picker",
    update: "update-reschedule-flight-picker-duty-roster",
    confirm: "confirm-reschedule-flight-picker",
    target: date,
  },
  {
    open: "archive-next-duty-day",
    update: "update-next-workday-flight-picker-duty-roster",
    confirm: "confirm-next-workday-flight-picker",
    target: "2026-11-19",
  },
] as const;

describe.each(entries)("duty/standby through $open", (entry) => {
  it.each(["cancel", "failure", "success"] as const)(
    "retains the overlapping draft through reload and %s",
    async (mode) => {
      const state = dutyEarliestScenario();
      state.assignments = dutyEarliestAssignments(state);
      state.templates = state.flights.map((flight) => ({
        ...state.templates[0]!,
        ...flight,
      }));
      state.dutyRosterOverrides.push({
        ...state.dutyRosterOverrides[0]!,
        date: "2026-11-19",
      });
      const store = createTestAutoscheduleStore(state);
      const saved = new Map<string, string>();
      const storage = {
        getItem: (key: string) => saved.get(key) ?? null,
        setItem: (key: string, value: string) => {
          saved.set(key, value);
        },
      };
      const preferences = createBrowserPreferences(storage);
      preferences.saveScheduleDate(date);
      const create = () =>
        createTestApplicationCoordinator(store, {
          preferences: createBrowserPreferences(storage),
          confirm: () => true,
        });
      const coordinator = create();
      const original = structuredClone(coordinator.model());
      await coordinator.handle({ type: entry.open });
      await coordinator.handle({
        type: entry.update,
        slot: "duty",
        staffId: "p2",
      });
      expect(coordinator.view().dialog).toMatchObject({
        dutyRoster: { dutyStaffId: "p2", standbyStaffIds: ["p1", "p2"] },
      });
      await coordinator.handle({ type: "close-dialog" });
      const reopened = create();
      await reopened.handle({ type: entry.open });
      const dialog = reopened.view().dialog;
      if (!dialog || !("selectedIds" in dialog))
        throw new Error("missing preflight");
      expect(dialog.dutyRoster).toMatchObject({
        date: entry.target,
        dutyStaffId: "p2",
        standbyStaffIds: ["p1", "p2"],
      });
      expect(reopened.model()).toEqual(original);
      if (mode === "cancel") await reopened.handle({ type: "close-dialog" });
      else {
        let calculated = false;
        setTestScheduleRunner(reopened, {
          calculate: async (input, targetDate) => {
            calculated = true;
            expect(getDutyRosterForDate(input, targetDate)).toMatchObject({
              dutyStaffId: "p2",
              standbyStaffIds: ["p1", "p2"],
            });
            if (mode === "failure")
              throw new Error("expected calculation failure");
            return {
              kind: "completed",
              result: await generateSchedule(input, targetDate),
            };
          },
        });
        await reopened.handle({
          type: entry.confirm,
          selectedIds: dialog.candidates.map((candidate) => candidate.id),
        });
        expect(calculated).toBe(true);
      }
      if (mode === "success") {
        expect(
          getDutyRosterForDate(reopened.model(), entry.target)
        ).toMatchObject({ dutyStaffId: "p2", standbyStaffIds: ["p1", "p2"] });
        expect(reopened.model().activeScheduleDate).toBe(entry.target);
        expect(reopened.model().assignments.length).toBeGreaterThan(0);
        expect(reopened.model().groups.B).toEqual(original.groups.B);
      } else expect(reopened.model()).toEqual(original);
    }
  );
});
