// @vitest-environment happy-dom
import { expect, it } from "vitest";
import "../../src/ui/components/statistics-page";
import {
  dutyEarliestScenario,
  DUTY_EARLIEST_DATE as date,
} from "../helpers/duty-earliest-scenario";
import { mountElement } from "./lit-test-helpers";

it("offers the duty worker in both monthly standby controls and displays a saved overlap", async () => {
  const state = dutyEarliestScenario();
  state.dutyRosterOverrides[0]!.standbyStaffIds = ["p0", "p2"];
  const element = await mountElement("autoschedule-statistics-page", {
    model: state,
    date,
  });
  for (const label of ["次日备勤一", "次日备勤二"]) {
    const select = element.querySelector<HTMLSelectElement>(
      `select[aria-label="${date} ${label}"]`
    )!;
    expect([...select.options].map((option) => option.value)).toContain("p0");
    if (label === "次日备勤一") expect(select.value).toBe("p0");
  }
});
