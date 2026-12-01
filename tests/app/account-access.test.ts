import { describe, it, expect } from "vitest";
import { cloudModel } from "../helpers/cloud";
import {
  accountAllowsCommand,
  assertAccountMutation,
  restrictAccountModel,
  type AccountAccess,
} from "../../src/app/account-access";
import { createAutoscheduleStore } from "../../src/app/store/autoschedule-store";

export const operator: AccountAccess = {
  id: "a",
  name: "A账号",
  status: "approved",
  groupId: "A",
  requestedGroup: "A",
  canWrite: true,
  admin: false,
};
describe("account projection and all store writes", () => {
  it("removes forbidden cached data before backup, including the active root projection", () => {
    const m = cloudModel();
    m.groups.B.staff = [{ ...m.staff[0]!, name: "forbidden-B" }];
    m.flightLeaderCoverageHistory = [{ date: "2026-12-01", flights: [] }];
    m.scheduleRuleFingerprint = "private-B-fingerprint";
    const p = restrictAccountModel(m, operator);
    expect(JSON.stringify(p)).not.toContain("forbidden-B");
    expect(p.groups.B.staff).toEqual([]);
    expect(p.staff).toEqual(p.groups.A.staff);
    expect(p.flightLeaderCoverageHistory).toBeUndefined();
    expect(p.scheduleRuleFingerprint).not.toBe("private-B-fingerprint");
  });
  it("rejects read-only mutation commands including later archive, import, recovery and manual paths", () => {
    const readonly = { ...operator, canWrite: false };
    for (const type of [
      "generate-schedule",
      "archive-schedule",
      "clear-history",
      "apply-workbook-import",
      "save-policy",
      "assign-staff",
    ])
      expect(
        accountAllowsCommand(readonly, { type } as Parameters<
          typeof accountAllowsCommand
        >[1])
      ).toBe(false);
    expect(accountAllowsCommand(readonly, { type: "export-config" })).toBe(
      true
    );
    expect(
      accountAllowsCommand(operator, { type: "switch-group", groupId: "B" })
    ).toBe(false);
  });
  it("rejects a legal local result later changed through replaceModel, shared edits or switching group", () => {
    const m = restrictAccountModel(cloudModel(), operator);
    const persistence = {
      load: () => m,
      save: (state: typeof m) => ({ state, sizeBytes: 0, nearCapacity: false }),
      clear: () => {
        throw Error("must not clear");
      },
    };
    const store = createAutoscheduleStore({
      initialState: m,
      persistence,
      validateMutation: (a, b) => assertAccountMutation(operator, a, b),
    });
    const before = structuredClone(store.getState().model);
    const bad = structuredClone(before);
    bad.shared.templates = [];
    bad.templates = [];
    expect(() => store.getState().replaceModel(bad)).toThrow("公共配置");
    expect(() => store.getState().switchGroup("B")).toThrow("班组权限");
    expect(store.getState().model).toEqual(before);
  });
  it("read-only store rejects direct formal settings writes and reset, preserving original state", () => {
    const access = { ...operator, canWrite: false },
      m = restrictAccountModel(cloudModel(), access);
    const store = createAutoscheduleStore({
      initialState: m,
      persistence: {
        load: () => m,
        save: (state) => ({ state, sizeBytes: 0, nearCapacity: false }),
        clear: () => {},
      },
      validateMutation: (a, b) => assertAccountMutation(access, a, b),
    });
    const settings = {
      ...m.settings,
      maxDailyHours: m.settings.maxDailyHours + 1,
    };
    expect(() => store.getState().savePolicySettings(settings)).toThrow("权限");
    expect(() => store.getState().reset()).toThrow();
    expect(store.getState().model.settings).toEqual(m.settings);
  });
});
