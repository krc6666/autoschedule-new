import { describe, expect, it, vi } from "vitest";
import {
  createTestAutoscheduleStore,
  createTestApplicationCoordinator,
} from "../helpers/application";
import { createDefaultState } from "../../src/defaults";
import type { StateSaveResult } from "../../src/infrastructure/storage";

const options = {
  preferences: {
    loadScheduleDate: () => "2026-12-05",
    saveScheduleDate() {},
    loadScheduleZoom: () => 1,
    saveScheduleZoom() {},
  },
};

describe("async persistence adoption", () => {
  it("preserves later business warnings when async persistence succeeds", async () => {
    let finish!: () => void;
    const initial = createDefaultState();
    const store = createTestAutoscheduleStore(initial, {
      load: () => initial,
      clear() {},
      save: (state) =>
        new Promise<StateSaveResult>((resolve) => {
          finish = () => resolve({ state, sizeBytes: 1, nearCapacity: false });
        }),
    });
    const app = createTestApplicationCoordinator(store, options);
    app.commit("保存成功");
    // Schedule/import controllers report their domain warnings after calling commit.
    app.toast("岗位仍待补位，请核对", "warning");
    finish();
    await vi.waitFor(() => expect(app.isPersisting()).toBe(false));
    expect(app.view().toast).toMatchObject({
      message: "岗位仍待补位，请核对",
      tone: "warning",
    });
    app.commit("第二次保存成功");
    await app.handle({ type: "add-staff", administrative: false });
    expect(app.view().toast?.message).toContain("正在保存");
    finish();
    await vi.waitFor(() => expect(app.isPersisting()).toBe(false));
    expect(app.view().toast?.message).toBe("第二次保存成功");
  });
  it("keeps B formal rules until persistence completes, and adopts only after success", async () => {
    let complete!: () => void;
    const before = createDefaultState();
    const store = createTestAutoscheduleStore(before, {
      load: () => before,
      clear() {},
      save: (state) =>
        new Promise<StateSaveResult>((resolve) => {
          complete = () =>
            resolve({ state, sizeBytes: 1, nearCapacity: false });
        }),
    });
    store.getState().switchGroup("B");
    const original = structuredClone(store.getState().model);
    const settings = { ...original.settings, maxDailyHours: 15 };
    const saving = store.getState().savePolicySettings(settings);
    expect(store.getState().model).toEqual(original);
    complete();
    await saving;
    expect(store.getState().model.settings.maxDailyHours).toBe(15);
    expect(store.getState().model.groups.B.settings.maxDailyHours).toBe(15);
    expect(store.getState().model.groups.A).toEqual(original.groups.A);
  });

  it("leaves formal rules and original assignments unchanged after async failure", async () => {
    const before = createDefaultState();
    const store = createTestAutoscheduleStore(before, {
      load: () => before,
      clear() {},
      save: async () => {
        throw new Error("transaction aborted");
      },
    });
    const original = structuredClone(store.getState().model);
    await expect(
      store
        .getState()
        .savePolicySettings({ ...original.settings, maxDailyHours: 15 })
    ).rejects.toThrow("transaction aborted");
    expect(store.getState().model).toEqual(original);
  });

  it("retains the B draft through pending/failure and saves on retry without early success or handoff", async () => {
    let resolve!: (result: StateSaveResult) => void;
    let reject!: (reason: unknown) => void;
    let candidate = createDefaultState();
    const save = vi.fn((state: typeof candidate) => {
      candidate = state;
      return new Promise<StateSaveResult>((yes, no) => {
        resolve = yes;
        reject = no;
      });
    });
    const store = createTestAutoscheduleStore(candidate, {
      load: () => candidate,
      clear() {},
      save,
    });
    store.getState().switchGroup("B");
    const app = createTestApplicationCoordinator(store, options);
    const original = structuredClone(app.model());
    await app.handle({
      type: "edit-policy-input",
      input: { maxDailyHours: 15 },
    });
    const saving = app.handle({ type: "save-policy" });
    expect(app.canTransferWorkspace()).toBe(false);
    expect(app.hasUnsavedRules()).toBe(true);
    expect(app.view().toast?.message ?? "").not.toContain("全部规则已保存");
    await app.handle({ type: "switch-group", groupId: "A" });
    await app.handle({ type: "save-policy" });
    expect(save).toHaveBeenCalledOnce();
    expect(app.model()).toEqual(original);
    reject(new Error("transaction aborted"));
    await saving;
    expect(app.hasUnsavedRules()).toBe(true);
    expect(app.view().toast?.message).toContain("草稿均保留");
    const retry = app.handle({ type: "save-policy" });
    resolve({ state: candidate, sizeBytes: 1, nearCapacity: false });
    await retry;
    expect(app.hasUnsavedRules()).toBe(false);
    expect(app.canTransferWorkspace()).toBe(true);
    expect(app.model().groups.B.settings.maxDailyHours).toBe(15);
    expect(app.model().groups.A).toEqual(original.groups.A);
  });

  it("awaits ordinary commits and reports failed persistence without discarding page edits", async () => {
    let reject!: (reason: unknown) => void;
    const initial = createDefaultState();
    const store = createTestAutoscheduleStore(initial, {
      load: () => initial,
      clear() {},
      save: () =>
        new Promise<StateSaveResult>((_resolve, no) => {
          reject = no;
        }),
    });
    const app = createTestApplicationCoordinator(store, options);
    let finished = false;
    const operation = app
      .handle({ type: "add-staff", administrative: false })
      .then(() => {
        finished = true;
      });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(app.model().staff.length).toBe(initial.staff.length + 1);
    expect(finished).toBe(false);
    expect(app.isPersisting()).toBe(true);
    reject(new DOMException("full", "QuotaExceededError"));
    await operation;
    expect(app.model().staff.length).toBe(initial.staff.length + 1);
    expect(app.view().toast).toMatchObject({ tone: "danger" });
    expect(app.view().toast?.message).toContain("尚未保存");
  });

  it("never adopts an old completion over newer in-memory edits", async () => {
    let complete!: () => void;
    const initial = createDefaultState();
    const store = createTestAutoscheduleStore(initial, {
      load: () => initial,
      clear() {},
      save: (state) =>
        new Promise<StateSaveResult>((resolve) => {
          complete = () =>
            resolve({ state, sizeBytes: 1, nearCapacity: false });
        }),
    });
    const saving = store.getState().persist();
    store.getState().configuration.addStaff();
    complete();
    await expect(saving).rejects.toThrow("页面资料已改变");
    expect(store.getState().model.staff.length).toBe(initial.staff.length + 1);
    expect(store.getState().isDirty()).toBe(true);
  });
});
