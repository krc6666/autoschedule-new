// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { createDefaultState } from "../../src/defaults";
import "../../src/ui/components/statistics-page";
import { mountElement, type LitTestElement } from "./lit-test-helpers";

it("targets only the hovered name's complete row in all six personnel tables", async () => {
  const state = createDefaultState();
  state.staff = state.staff.slice(0, 2).map((p, i) => ({
    ...p,
    id: `hover-${i}`,
    name: `人员${i + 1}`,
    status: "正常",
    staffType: "常规",
    dutyQualified: true,
    standbyQualified: true,
    cxPreflightQualified: true,
  }));
  state.positionRules.forEach((r) => {
    r.qualifiedStaffIds = state.staff.map((p) => p.id);
  });
  state.settings.ordinaryPriorityPositions = [
    { airlineCode: "TR", position: "H02" },
  ];
  state.settings.latePriorityFlightNumbers = ["TR121"];
  state.history = [];
  state.assignments = [];
  const before = structuredClone(state);
  const page = await mountElement<LitTestElement>(
    "autoschedule-statistics-page",
    { model: state, date: "2026-12-08" }
  );
  const styles = readFileSync("src/styles.css", "utf8");
  // happy-dom has no pointer hit testing: exercise the production selector
  // with an explicit hover marker, without reimplementing its table scope.
  const rule = styles.match(
    /([^{}]+:has\(> td:first-child:hover\)\s*> td)\s*\{([^}]+)\}/
  );
  expect(rule, "a shared name-hover selector must exist").not.toBeNull();
  const selector = rule![1]!
    .trim()
    .replace(/\s+/g, " ")
    .replaceAll(":hover", "[data-test-hover]");
  expect(rule![2]).toContain("--bs-table-bg-state");
  const tables = page.querySelectorAll(
    ".staff-fatigue-table, .duty-roster-fairness-table, .relaxed-shift-table, .ordinary-priority-summary-table, .late-priority-summary-table"
  );
  expect(tables).toHaveLength(6);
  for (const table of tables) {
    const rows = table.querySelectorAll("tbody > tr");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of [...rows].slice(0, 2)) {
      const cells = [...row.children];
      cells[0]!.setAttribute("data-test-hover", "");
      expect([...page.querySelectorAll(selector)]).toEqual(cells);
      cells[0]!.removeAttribute("data-test-hover");
      expect(page.querySelectorAll(selector)).toHaveLength(0);
      cells[1]!.setAttribute("data-test-hover", "");
      expect(page.querySelectorAll(selector)).toHaveLength(0);
      cells[1]!.removeAttribute("data-test-hover");
    }
  }
  const dateCell = page.querySelector(".duty-roster-table tbody td")!;
  dateCell.setAttribute("data-test-hover", "");
  expect(page.querySelectorAll(selector)).toHaveLength(0);
  expect(styles).toContain("@media (hover: hover) and (pointer: fine)");
  expect(styles).toMatch(
    /:has\(> td:first-child:hover\)\s*> td\.statistics-position-selected/
  );
  expect(state).toEqual(before);
  writeFileSync(
    "docs/acceptance/evidence/2026-12-08-statistics-row-hover-component.html",
    page.outerHTML
  );
  writeFileSync(
    "docs/acceptance/evidence/2026-12-08-statistics-row-hover-selector.json",
    JSON.stringify(
      {
        source:
          "Automated synthetic component; hover selector uses explicit test marker, not real pointer/visual acceptance",
        tables: [...tables].map((table) => ({
          class: table.className,
          rows: table.querySelectorAll("tbody > tr").length,
        })),
        selector: rule![1]!.trim(),
        checked: [
          "six table coverage",
          "all direct cells in current row",
          "switch rows and clear",
          "numeric cell excluded",
          "date editing table excluded",
          "model unchanged",
          "mouse media guard",
          "selected-column intersection rule",
        ],
      },
      null,
      2
    ) + "\n"
  );
});
