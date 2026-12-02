import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

// Independently read actual component output against raw anonymous intervals.
// This script does not import the production statistics calculation.
const minutes = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
const findings = [];
for (const scenario of ["morning", "evening"]) {
  const base = `docs/acceptance/evidence/2026-12-02-afternoon-free-${scenario}`;
  const data = JSON.parse(readFileSync(`${base}.json`, "utf8"));
  const [from, until] = data.window.map(minutes);
  let freeTotal = 0;
  let offTotal = 0;
  for (const person of data.staff) {
    const tasks = data.assignments.filter(
      (a) => a.staffId === person.id && a.status === "assigned"
    );
    const free = Number(
      tasks.length > 0 &&
        !tasks.some(
          (a) => minutes(a.startTime) < until && minutes(a.endTime) > from
        )
    );
    const off = Number(
      tasks.length > 0 && !tasks.some((a) => minutes(a.startTime) > 720)
    );
    const row = data.observed.find((r) => r.staffId === person.id);
    assert.deepEqual(
      row.columns.map((c) => c.count),
      [free, off]
    );
    for (const [index, expected] of [free, off].entries()) {
      assert.equal(row.columns[index].dates, expected ? "11-18" : "暂无日期");
    }
    freeTotal += free;
    offTotal += off;
  }
  assert.equal(freeTotal, 2);
  assert.equal(offTotal, scenario === "morning" ? 2 : 0);
  findings.push({
    scenario,
    rows: data.observed.length,
    freeTotal,
    offTotal,
    result: "passed",
  });
}
const result = {
  source:
    "independent Node calculation from raw synthetic intervals and rendered DOM output",
  findings,
  realOwnerBrowserAcceptance: "unverified",
};
writeFileSync(
  "docs/acceptance/evidence/2026-12-02-afternoon-free-independent.json",
  `${JSON.stringify(result, null, 2)}\n`
);
console.log(JSON.stringify(result, null, 2));
