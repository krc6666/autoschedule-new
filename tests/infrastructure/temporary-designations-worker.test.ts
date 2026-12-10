import { afterEach, expect, it, vi } from "vitest";
import * as XLSX from "xlsx-js-style";
import { designationScenario } from "../helpers/temporary-designation-scenario";
import { createScheduleGenerationFacts } from "../../src/domain/shared/scheduling-facts";
import type {
  ScheduleWorkerRequest,
  ScheduleWorkerResponse,
} from "../../src/infrastructure/schedule-worker-protocol";
import { createTestAutoscheduleStore } from "../helpers/application";
import {
  buildConfigWorkbook,
  buildScheduleWorkbook,
} from "../../src/infrastructure/excel";
import { saveState, loadState } from "../../src/infrastructure/storage";
import { writeFileSync } from "node:fs";

afterEach(() => vi.unstubAllGlobals());
it("真实Worker/WASM落实指定、安装保存与XLSX保留结果，不保存临时输入", async () => {
  const state = designationScenario();
  const date = "2026-12-10";
  const messages: ScheduleWorkerResponse[] = [];
  const host: {
    onmessage:
      ((event: MessageEvent<ScheduleWorkerRequest>) => Promise<void>) | null;
    postMessage: (message: ScheduleWorkerResponse) => void;
  } = {
    onmessage: null,
    postMessage: (message) => messages.push(structuredClone(message)),
  };
  vi.stubGlobal("self", host);
  await import("../../src/schedule.worker");
  await host.onmessage!(
    new MessageEvent<ScheduleWorkerRequest>("message", {
      data: {
        state: createScheduleGenerationFacts(state),
        date,
        preferences: {
          halfRestStaffIds: [],
          temporaryDesignations: {
            date,
            assignments: [
              { flightId: "ab", positionRuleId: "r0", staffId: "a" },
              { flightId: "ab", positionRuleId: "r1", staffId: "b" },
            ],
          },
        },
      },
    })
  );
  expect(messages.filter((m) => m.type === "error")).toEqual([]);
  const response = messages.find((m) => m.type === "result");
  if (response?.type !== "result") throw new Error("没有Worker排班结果");
  expect(
    response.result.assignments.find((a) => a.positionRuleId === "r0")?.staffId
  ).toBe("a");
  expect(
    response.result.assignments.find((a) => a.positionRuleId === "r1")?.staffId
  ).toBe("b");
  const store = createTestAutoscheduleStore(state);
  store.getState().schedule.install(date, response.result);
  const installed = store.getState().model;
  let saved = "";
  saveState(installed, {
    setItem: (_key, value) => {
      saved = value;
    },
  });
  const restored = loadState({ getItem: () => saved });
  expect(
    restored.assignments.map((a) => [a.positionRuleId, a.staffId])
  ).toEqual(installed.assignments.map((a) => [a.positionRuleId, a.staffId]));
  expect(restored.settings).toEqual(installed.settings);
  expect(saved).not.toContain('"temporaryDesignations"');
  const config = buildConfigWorkbook(restored);
  expect(config.SheetNames.some((n) => n.includes("临时指定"))).toBe(false);
  const workbook = XLSX.read(
    XLSX.write(buildScheduleWorkbook(restored, date), {
      bookType: "xlsx",
      type: "array",
    }),
    { type: "array" }
  );
  const cells = JSON.stringify(workbook.Sheets);
  expect(cells).toContain("人员a");
  expect(cells).toContain("人员b");
  const totalHours = response.result.assignments.reduce(
    (n, a) => n + a.workHours,
    0
  );
  const totalFatigue = response.result.assignments.reduce(
    (n, a) => n + a.fatiguePoints,
    0
  );
  expect(totalHours).toBe(4);
  expect(totalFatigue).toBe(3);
  writeFileSync(
    "docs/acceptance/evidence/2026-12-10-temporary-designations-worker.json",
    JSON.stringify(
      {
        date,
        source:
          "actual schedule.worker module and WASM; no browser/site access",
        assignments: response.result.assignments.map((a) => ({
          flightNo: a.flightNo,
          position: a.position,
          staffId: a.staffId,
          hours: a.workHours,
          fatigue: a.fatiguePoints,
        })),
        independentTotals: {
          positions: 2,
          assigned: 2,
          totalHours,
          totalFatigue,
        },
        credential: response.result.safetyCredential,
        storageRoundTrip: true,
        xlsxReadBack: true,
        temporaryInputPersisted: false,
      },
      null,
      2
    ) + "\n"
  );
}, 15000);
