import { describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { createBrowserCloudPersistence } from "../../src/infrastructure/cloud-recovery-store";
import { cloudModel, MemoryCloudStorage } from "../helpers/cloud";
import { indexedDbRecovery } from "../../src/infrastructure/indexeddb-recovery";

describe("durable cloud recovery", () => {
  it("refuses unavailable databases without writing or deleting the legacy copy", async () => {
    const storage = new MemoryCloudStorage();
    storage.setItem("recovery", "retained-bytes");
    const recovery = indexedDbRecovery(
      "recovery",
      storage,
      undefined,
      () => {}
    );
    await expect(recovery.initialize()).rejects.toThrow("本机数据库不可用");
    await expect(recovery.write("new")).rejects.toThrow("尚未初始化");
    expect(recovery.raw()).toBe("retained-bytes");
    expect(storage.getItem("recovery")).toBe("retained-bytes");
  });

  it("keeps damaged database bytes downloadable and allows explicit discard", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    const first = createBrowserCloudPersistence(
      "damaged",
      "test",
      storage,
      database
    ).recovery;
    await first.initialize?.();
    await first.write({ baseVersion: 1, unsaved: true, model: cloudModel() });
    await new Promise<void>((resolve, reject) => {
      const request = database.open("autoschedule-recovery", 1);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("copies", "readwrite");
        tx.objectStore("copies").put(
          { raw: "{damaged-db", legacyRaw: null, revision: 1 },
          "autoschedule.cloud.v1:damaged:test:recovery"
        );
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    });
    const damaged = createBrowserCloudPersistence(
      "damaged",
      "test",
      storage,
      database
    ).recovery;
    await expect(damaged.initialize!()).rejects.toThrow();
    expect(damaged.raw()).toBe("{damaged-db");
    await damaged.remove();
    const reloaded = createBrowserCloudPersistence(
      "damaged",
      "test",
      storage,
      database
    ).recovery;
    await reloaded.initialize?.();
    expect(reloaded.read()).toBeNull();
    await reloaded.write({
      baseVersion: 2,
      unsaved: true,
      model: cloudModel(),
    });
    await expect(
      first.write({ baseVersion: 3, unsaved: true, model: cloudModel() })
    ).rejects.toThrow("其他页面");
  });
  it("saves and reloads a full B copy even when localStorage rejects writes", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    storage.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    const persistence = createBrowserCloudPersistence(
      "project",
      "test:B:write",
      storage,
      database
    );
    await persistence.recovery.initialize?.();
    const model = cloudModel();
    const copy = { baseVersion: 3, unsaved: true, model };
    await persistence.recovery.write(copy);
    const reloaded = createBrowserCloudPersistence(
      "project",
      "test:B:write",
      storage,
      database
    );
    await reloaded.recovery.initialize?.();
    expect(reloaded.recovery.read()).toEqual(copy);
    expect(JSON.parse(reloaded.recovery.raw()!)).toEqual(copy);
    expect(storage.length).toBe(0);
  });

  it("migrates exact old bytes once, retains the old copy, and never resurrects it after discard", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    const key = "autoschedule.cloud.v1:project:test:B:write:recovery";
    const bytes = JSON.stringify(
      { baseVersion: 3, unsaved: true, model: cloudModel() },
      null,
      2
    );
    storage.setItem(key, bytes);
    const first = createBrowserCloudPersistence(
      "project",
      "test:B:write",
      storage,
      database
    ).recovery;
    await first.initialize?.();
    expect(first.raw()).toBe(bytes);
    expect(storage.getItem(key)).toBe(bytes);
    const copy = first.read()!;
    copy.model.settings.maxDailyHours = 15;
    await first.write(copy);
    const second = createBrowserCloudPersistence(
      "project",
      "test:B:write",
      storage,
      database
    ).recovery;
    await second.initialize?.();
    expect(second.read()!.model.settings.maxDailyHours).toBe(15);
    await second.remove();
    const third = createBrowserCloudPersistence(
      "project",
      "test:B:write",
      storage,
      database
    ).recovery;
    await third.initialize?.();
    expect(third.read()).toBeNull();
    expect(storage.getItem(key)).toBe(bytes);
  });

  it("preserves damaged legacy bytes and rejects initialization instead of replacing them", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    const key = "autoschedule.cloud.v1:project:test:recovery";
    storage.setItem(key, "{broken");
    const recovery = createBrowserCloudPersistence(
      "project",
      "test",
      storage,
      database
    ).recovery;
    await expect(recovery.initialize!()).rejects.toThrow();
    expect(storage.getItem(key)).toBe("{broken");
    expect(recovery.raw()).toBe("{broken");
    // Explicit discard must work after failed validation without deleting the old bytes.
    await recovery.remove();
    const reloaded = createBrowserCloudPersistence(
      "project",
      "test",
      storage,
      database
    ).recovery;
    await reloaded.initialize?.();
    expect(reloaded.read()).toBeNull();
    expect(storage.getItem(key)).toBe("{broken");
  });

  it("roundtrips more than 5 MiB of complete history without localStorage writes", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    storage.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    const recovery = createBrowserCloudPersistence(
      "large",
      "test",
      storage,
      database
    ).recovery;
    await recovery.initialize?.();
    const model = cloudModel();
    const staff = model.staff[0]!;
    model.history = Array.from({ length: 2200 }, (_, index) => ({
      id: `synthetic-${index}`,
      date: "2026-12-01",
      flightNo: "TR121",
      position: "H02",
      staffId: staff.id,
      staffName: staff.name,
      startTime: "20:00",
      endTime: "22:00",
      workHours: 2,
      fatiguePoints: 4,
      remark: "synthetic-" + "x".repeat(1500),
    }));
    model.groups.A.history = model.history;
    const copy = { baseVersion: 1, unsaved: true, model };
    await recovery.write(copy);
    expect(recovery.raw()!.length).toBeGreaterThan(5 * 1024 * 1024);
    const reloaded = createBrowserCloudPersistence(
      "large",
      "test",
      storage,
      database
    ).recovery;
    await reloaded.initialize?.();
    expect(reloaded.read()).toEqual(copy);
    expect(reloaded.read()!.model.history).toHaveLength(2200);
    expect(reloaded.read()!.model.groups.B).toEqual(model.groups.B);
  });

  it("aborts migration on readback mismatch, retains legacy bytes, and retries safely", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    const key = "autoschedule.cloud.v1:readback:test:recovery";
    const bytes = JSON.stringify({
      baseVersion: 1,
      unsaved: true,
      model: cloudModel(),
    });
    storage.setItem(key, bytes);
    const recovery = createBrowserCloudPersistence(
      "readback",
      "test",
      storage,
      database
    ).recovery;
    const get = IDBObjectStore.prototype.get;
    const spy = vi
      .spyOn(IDBObjectStore.prototype, "get")
      .mockImplementationOnce(function (this: IDBObjectStore, key) {
        return get.call(this, key);
      })
      .mockImplementationOnce(function (this: IDBObjectStore, key) {
        const request = get.call(this, key);
        request.addEventListener("success", () => {
          Object.defineProperty(request, "result", { value: undefined });
        });
        return request;
      });
    await expect(recovery.initialize!()).rejects.toThrow("读回核对失败");
    spy.mockRestore();
    expect(storage.getItem(key)).toBe(bytes);
    expect(recovery.raw()).toBe(bytes);
    await recovery.initialize?.();
    expect(recovery.raw()).toBe(bytes);
  });

  it("serializes writes so its last successful copy survives reopening", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    const recovery = createBrowserCloudPersistence(
      "queue",
      "test",
      storage,
      database
    ).recovery;
    await recovery.initialize?.();
    await Promise.all(
      [1, 2, 3].map((baseVersion) =>
        recovery.write({ baseVersion, unsaved: true, model: cloudModel() })
      )
    );
    const reloaded = createBrowserCloudPersistence(
      "queue",
      "test",
      storage,
      database
    ).recovery;
    await reloaded.initialize?.();
    expect(reloaded.read()!.baseVersion).toBe(3);
  });

  it("keeps committed bytes after an aborted write and allows retry", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    const recovery = createBrowserCloudPersistence(
      "abort",
      "test",
      storage,
      database
    ).recovery;
    await recovery.initialize?.();
    const copy = { baseVersion: 1, unsaved: true, model: cloudModel() };
    await recovery.write(copy);
    const bytes = recovery.raw();
    const put = IDBObjectStore.prototype.put;
    const spy = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(function (this: IDBObjectStore, value, key) {
        const request = put.call(this, value, key);
        queueMicrotask(() => this.transaction.abort());
        return request;
      });
    await expect(recovery.write({ ...copy, baseVersion: 2 })).rejects.toThrow();
    spy.mockRestore();
    expect(recovery.raw()).toBe(bytes);
    const reloaded = createBrowserCloudPersistence(
      "abort",
      "test",
      storage,
      database
    ).recovery;
    await reloaded.initialize?.();
    expect(reloaded.raw()).toBe(bytes);
    await recovery.write({ ...copy, baseVersion: 2 });
    expect(recovery.read()!.baseVersion).toBe(2);
  });

  it("refuses mixed-version legacy changes and preserves both copies", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    const key = "autoschedule.cloud.v1:mixed:test:recovery";
    const recovery = createBrowserCloudPersistence(
      "mixed",
      "test",
      storage,
      database
    ).recovery;
    await recovery.initialize?.();
    const copy = { baseVersion: 1, unsaved: true, model: cloudModel() };
    await recovery.write(copy);
    const bytes = recovery.raw();
    const legacy = JSON.stringify({ ...copy, baseVersion: 2 });
    storage.setItem(key, legacy);
    await expect(recovery.write(copy)).rejects.toThrow("旧排班页面");
    expect(recovery.raw()).toBe(bytes);
    expect(storage.getItem(key)).toBe(legacy);
  });

  it("isolates project/account/group/permission and refuses stale same-device writes", async () => {
    const database = new IDBFactory();
    const storage = new MemoryCloudStorage();
    const first = createBrowserCloudPersistence(
      "project",
      "test:B:write",
      storage,
      database
    ).recovery;
    const second = createBrowserCloudPersistence(
      "project",
      "test:B:write",
      storage,
      database
    ).recovery;
    await first.initialize?.();
    await second.initialize?.();
    const copy = { baseVersion: 1, unsaved: true, model: cloudModel() };
    await first.write(copy);
    await expect(second.write({ ...copy, baseVersion: 2 })).rejects.toThrow(
      "其他页面"
    );
    for (const [project, user] of [
      ["other", "test:B:write"],
      ["project", "test:A:write"],
      ["project", "test:B:read"],
      ["project", "other:B:write"],
    ]) {
      const other = createBrowserCloudPersistence(
        project!,
        user!,
        storage,
        database
      ).recovery;
      await other.initialize?.();
      expect(other.read()).toBeNull();
    }
  });
});
