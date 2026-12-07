import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx-js-style";
import { createDefaultState } from "../../src/defaults";
import {
  buildConfigWorkbook,
  parseWorkbook,
} from "../../src/infrastructure/excel";
import {
  buildLatePriorityCountsWorkbook,
  parseLatePriorityCountsWorkbook,
} from "../../src/infrastructure/late-priority-counts-excel";
import { restorePersistedState } from "../../src/infrastructure/state-restoration";
import { normalizeScheduleSettings } from "../../src/domain/rules/schedule-settings";
import { updateLatePriorityFrequencyAdjustment } from "../../src/app/statistics-actions";
import { latePriorityKindForLabel } from "../../src/domain/reviews/late-priority-policy";
import { compileWorkbookConfigurationRestore } from "../../src/infrastructure/workbook-configuration-contract";
import { parseLegacyScheduleWorkbook } from "../../src/infrastructure/legacy-schedule-excel";

function configured() {
  const state = createDefaultState();
  const rule = state.positionRules.find(
    (rule) =>
      rule.flightNo === "TR121" && rule.category === "常规" && !rule.manual
  )!;
  rule.remark = "";
  rule.name = "H99";
  state.settings.latePriorityPositions = [
    { flightNo: "TR121", position: "H99" },
  ];
  state.settings = normalizeScheduleSettings(state.settings);
  return { state, rule };
}

describe("末班重点航班岗位边界", () => {
  it("imports selected jobs from a horizontal legacy workbook using the stable flight directory", () => {
    const { state, rule } = configured();
    state.shared.flightIdentities = [
      {
        id: "late-service",
        displayName: "末班测试",
        aliases: [{ flightNo: "TR121" }],
      },
    ];
    state.settings.latePriorityPositions = [
      { flightNo: "@LATE-SERVICE", position: "H99" },
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ["岗位", "TR121（2200-2355）"],
        ["H99", state.staff[0]!.name],
        ["H98", state.staff[0]!.name],
      ]),
      "12.7岗位"
    );
    const options = {
      targetDate: "2026-12-07",
      latePriorityOnly: true,
      latePriorityFlightNumbers: ["@LATE-SERVICE"],
      latePriorityPositions: state.settings.latePriorityPositions,
      positionRules: [rule],
      lateShiftEndTime: "23:00",
      flightIdentities: state.shared.flightIdentities,
    };
    const preview = parseLegacyScheduleWorkbook(book, state.staff, options);
    expect(preview.readyRecords).toBe(1);
    expect(preview.records[0]).toMatchObject({
      flightNo: "TR121",
      position: "H99",
    });
    expect(preview.ignoredRecords).toBe(1);
  });

  it("preserves exact selection and custom manual counts through serialized JSON restore", () => {
    const { state, rule } = configured();
    expect(
      updateLatePriorityFrequencyAdjustment(
        state,
        "2026-12",
        rule.qualifiedStaffIds[0]!,
        "TR121",
        latePriorityKindForLabel("TR121 / H99"),
        3
      )
    ).toBe(true);
    const restored = restorePersistedState(
      JSON.parse(JSON.stringify(state)),
      createDefaultState()
    )!;
    expect(restored.settings.latePriorityPositions).toEqual(
      state.settings.latePriorityPositions
    );
    expect(restored.latePriorityFrequencyAdjustments).toEqual(
      state.latePriorityFrequencyAdjustments
    );
  });

  it("preserves configuration and counts through actual XLSX bytes", () => {
    const { state, rule } = configured();
    updateLatePriorityFrequencyAdjustment(
      state,
      "2026-12",
      rule.qualifiedStaffIds[0]!,
      "TR121",
      latePriorityKindForLabel("TR121 / H99"),
      3
    );
    const read = (book: XLSX.WorkBook) =>
      XLSX.read(XLSX.write(book, { type: "buffer", bookType: "xlsx" }), {
        type: "buffer",
      });
    const config = parseWorkbook(read(buildConfigWorkbook(state)), state.staff);
    expect(config.settings?.latePriorityPositions).toEqual(
      state.settings.latePriorityPositions
    );
    expect(config.latePriorityFrequencyAdjustments).toEqual(
      state.latePriorityFrequencyAdjustments
    );
    const counts = parseLatePriorityCountsWorkbook(
      read(buildLatePriorityCountsWorkbook(state, "2026-12-07")),
      state,
      "2026-12-07"
    );
    expect(counts.errors).toEqual([]);
    expect(counts.canApply).toBe(true);
    expect(
      counts.targets.find(
        (target) => target.staffId === rule.qualifiedStaffIds[0]
      )?.category
    ).toBe("TR121 / H99");
    expect(
      counts.targets.find(
        (target) => target.staffId === rule.qualifiedStaffIds[0]
      )?.finalCount
    ).toBe(3);
  });

  it("keeps null and explicit empty distinct, and compiles old-file defaults once", () => {
    const { state } = configured();
    state.settings.latePriorityPositions = [];
    expect(
      parseWorkbook(buildConfigWorkbook(state), state.staff).settings
        ?.latePriorityPositions
    ).toEqual([]);
    expect(
      restorePersistedState(
        JSON.parse(JSON.stringify(state)),
        createDefaultState()
      )!.settings.latePriorityPositions
    ).toEqual([]);
    state.settings.latePriorityPositions = null;
    const book = buildConfigWorkbook(state);
    expect(
      parseWorkbook(book, state.staff).settings?.latePriorityPositions
    ).toBeNull();
    delete book.Sheets["末班重点岗位范围"];
    book.SheetNames = book.SheetNames.filter(
      (name) => name !== "末班重点岗位范围"
    );
    const parsed = parseWorkbook(book, state.staff);
    expect(parsed.settings?.latePriorityPositions).toBeUndefined();
    expect(
      compileWorkbookConfigurationRestore(parsed).imported.settings
        ?.latePriorityPositions
    ).toBeNull();
    const old = JSON.parse(JSON.stringify(state));
    delete old.settings.latePriorityPositions;
    expect(
      restorePersistedState(old, createDefaultState())!.settings
        .latePriorityPositions
    ).toBeNull();
  });
});
