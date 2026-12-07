// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import "../../src/ui/components/statistics-page";
import { mountElement, settleLit } from "./lit-test-helpers";
import {
  TR_CREDIT_DATE as DATE,
  trCreditFixture,
  trCreditAssignment,
  trCreditHistory,
} from "../helpers/tr-delivery-credit";

describe("送资料原次数展开收费引导日期", () => {
  it("两种统计保持实际0，只在各自送资料展开区显示收费引导日期，切月及人工换人同步", async () => {
    const state = trCreditFixture();
    const [a, b] = state.staff;
    state.history = [
      trCreditHistory(a!.id, "2026-12-01"),
      trCreditHistory(a!.id, DATE),
      trCreditHistory(a!.id, "2026-11-02"),
    ];
    state.assignments = [trCreditAssignment(state, b!.id, "charge")];
    state.activeScheduleDate = DATE;
    type Page = HTMLElement & {
      model: typeof state;
      date: string;
      updateComplete: Promise<unknown>;
    };
    const page = await mountElement<Page>("autoschedule-statistics-page", {
      model: state,
      date: DATE,
    });
    const ordinary = (id: string) =>
      page.querySelector<HTMLDetailsElement>(
        `.ordinary-priority-count-detail[data-staff-id="${id}"]`
      )!;
    const late = (id: string) =>
      page.querySelector<HTMLDetailsElement>(
        `.late-priority-count-detail[data-staff-id="${id}"]`
      )!;
    const dates = (element: Element) =>
      element.querySelector(".tr-charge-guide-dates")?.textContent;
    for (const detail of [ordinary(a!.id), late(a!.id)]) {
      expect(detail.querySelector("summary")!.textContent!.trim()).toBe("0");
      detail.querySelector("summary")!.click();
      await settleLit();
      expect(detail.open).toBe(true);
      expect(dates(detail)).toContain("12-01");
      expect(dates(detail)).not.toContain("12-15");
      expect(dates(detail)).not.toContain("11-02");
      expect(detail.querySelector(".late-priority-detail-list")).toBeNull();
    }
    expect(dates(ordinary(b!.id))).toContain("12-15");
    expect(dates(late(b!.id))).toContain("12-15");
    expect(
      [...page.querySelectorAll("th")].some((th) =>
        /抵扣|轮换合计/.test(th.textContent!)
      )
    ).toBe(false);
    writeFileSync(
      "docs/acceptance/evidence/2026-12-07-tr-credit-ui.html",
      page.outerHTML
    );
    const changed = structuredClone(state);
    changed.assignments[0]!.staffId = a!.id;
    changed.assignments[0]!.staffName = a!.name;
    page.model = changed;
    await settleLit();
    expect(dates(ordinary(a!.id))).toContain("12-15");
    expect(dates(late(a!.id))).toContain("12-15");
    expect(dates(ordinary(b!.id))).toBeUndefined();
    for (const label of ["普通重点岗位统计月份", "末班重点岗位统计月份"]) {
      const input = page.querySelector<HTMLInputElement>(
        `input[aria-label="${label}"]`
      )!;
      input.value = "2026-11";
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await settleLit();
    expect(dates(ordinary(a!.id))).toContain("11-02");
    expect(dates(late(a!.id))).toContain("11-02");
    expect(dates(late(a!.id))).not.toContain("12-01");
  });
});
