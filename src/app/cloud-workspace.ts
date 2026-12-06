import { createDefaultState } from "../defaults";
import type { AppState } from "../model";
import {
  assertAccountMutation,
  restrictAccountModel,
  type AccountAccess,
} from "./account-access";
import {
  CloudError,
  type CloudBackend,
  type CloudPublication,
} from "./cloud-contract";
import {
  createAutoscheduleStore,
  type AutoscheduleStore,
} from "./store/autoschedule-store";
import type {
  CloudRecoveryStore,
  RecoveryCopy,
} from "../infrastructure/cloud-recovery-store";

export function workspaceFingerprint(model: AppState): string {
  const { updatedAt: _updatedAt, ...facts } = model;
  // PostgreSQL jsonb reorders object keys; property order is not a user edit.
  return JSON.stringify(facts, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0
          )
        )
      : value
  );
}

/** Coordinates one editor. Database CAS remains authoritative across devices. */
export class CloudWorkspace {
  readonly store: AutoscheduleStore;
  private baseline: string;
  private version: number;
  private pending = false;
  private conflict = false;
  private recovery: RecoveryCopy | null = null;
  private disposed = false;
  cacheWarning = "";
  onChange: () => void = () => {};
  private readonly unsubscribe: () => void;

  constructor(
    private readonly backend: CloudBackend,
    remote: { version: number; model: AppState | null },
    private readonly cache: CloudRecoveryStore,
    private readonly sessionId = "test-session",
    access?: AccountAccess
  ) {
    this.version = remote.version;
    let initial = remote.model ?? createDefaultState();
    if (access) initial = restrictAccountModel(initial, access);
    this.baseline = remote.model ? workspaceFingerprint(initial) : "";
    try {
      const value = cache.read();
      if (value) {
        const model = access
          ? restrictAccountModel(value.model, access)
          : value.model;
        this.recovery = value;
        const hasEdits = value.unsaved;
        if (hasEdits && value.baseVersion !== remote.version) {
          this.conflict = true;
        } else if (hasEdits) {
          initial = model;
        } else {
          this.recovery = null;
        }
      }
    } catch {
      // Keep unreadable bytes downloadable; never silently overwrite them.
      this.conflict = true;
      this.cacheWarning =
        "本机恢复副本无法完整读取，请先下载副本，再选择使用云端数据。";
    }
    this.store = createAutoscheduleStore({
      initialState: initial,
      validateMutation: access
        ? (before, after) => assertAccountMutation(access, before, after)
        : undefined,
      persistence: {
        load: () => initial,
        save: (model) => {
          const finish = () => ({
            state: model,
            sizeBytes: new Blob([JSON.stringify(model)]).size,
            nearCapacity: false,
          });
          const result = this.writeCache(model);
          return result instanceof Promise ? result.then(finish) : finish();
        },
        clear: () => {
          /* Reset affects editor only; explicit cloud save is still required. */
        },
      },
    });
    // Store initialization reconciles group projections. Use that same shape as baseline.
    if (remote.model && !this.recovery)
      this.baseline = workspaceFingerprint(this.store.getState().model);
    this.unsubscribe = this.store.subscribe(() => this.onChange());
  }

  get busy(): boolean {
    return this.pending;
  }
  get recoveryConflict(): boolean {
    return this.conflict;
  }
  get cloudVersion(): number {
    return this.version;
  }
  get hasUnsavedChanges(): boolean {
    return (
      this.conflict ||
      workspaceFingerprint(this.store.getState().model) !== this.baseline
    );
  }

  private writeCache(model: AppState): void | Promise<void> {
    if (this.conflict)
      throw new CloudError("conflict", "本机旧恢复副本尚未处理，未覆盖它。");
    const result = this.cache.write({
      baseVersion: this.version,
      unsaved: workspaceFingerprint(model) !== this.baseline,
      model,
    });
    const finish = () => {
      this.cacheWarning = "";
    };
    return result instanceof Promise ? result.then(finish) : finish();
  }

  stash(): void | Promise<void> {
    return this.writeCache(this.store.getState().model);
  }

  recoveryJson(): string {
    if (this.conflict) return this.cache.raw() ?? "";
    return JSON.stringify(
      { baseVersion: this.version, model: this.store.getState().model },
      null,
      2
    );
  }

  async discardRecovery(): Promise<void> {
    // Called only after explicit user confirmation; remote model stays untouched.
    await this.cache.remove();
    this.conflict = false;
    this.recovery = null;
    this.cacheWarning = "";
    this.onChange();
  }

  async importLocal(model: AppState): Promise<void> {
    if (this.version !== 0 || this.pending || this.conflict)
      throw new CloudError("invalid", "只有空云端工作区可以接收首次本机迁移。");
    await this.run(async () => {
      await this.store.getState().replaceModelAndPersist(model);
    });
  }

  async restoreRecovery(model: AppState): Promise<void> {
    if (this.pending || this.conflict)
      throw new CloudError(
        "conflict",
        "请先处理本机旧副本或等待当前操作完成。"
      );
    // The current remote version stays authoritative; old file versions never replace it.
    await this.run(async () => {
      await this.store.getState().replaceModelAndPersist(model);
    });
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.pending || this.conflict)
      throw new CloudError("conflict", "请先完成当前操作或处理本机恢复副本。");
    this.pending = true;
    this.onChange();
    try {
      return await operation();
    } finally {
      this.pending = false;
      this.onChange();
    }
  }

  async save(): Promise<void> {
    return this.run(async () => {
      const snapshot = structuredClone(this.store.getState().model);
      try {
        await this.stash();
      } catch {
        this.cacheWarning = "本机恢复副本保存失败，请下载副本备份。";
      }
      const nextVersion = await this.backend.save(
        this.version,
        snapshot,
        this.sessionId
      );
      this.version = nextVersion;
      this.baseline = workspaceFingerprint(snapshot);
      try {
        await this.stash();
      } catch {
        this.cacheWarning = "云端已保存，但本机恢复副本未更新，请下载备份。";
      }
    });
  }

  async publish(): Promise<CloudPublication> {
    return this.run(async () => {
      if (this.hasUnsavedChanges)
        throw new CloudError("invalid", "请先保存到云端，再发布班表。");
      const model = this.store.getState().model;
      if (
        !model.activeScheduleDate ||
        !model.assignments.length ||
        model.schedulePolicyStale
      ) {
        throw new CloudError(
          "invalid",
          "当前没有可发布的有效班表，请先重新排班。"
        );
      }
      return this.backend.publish(
        this.version,
        model.activeGroupId,
        this.sessionId
      );
    });
  }

  async restoreVersion(id: string): Promise<void> {
    return this.run(async () => {
      const restored = await this.backend.restoreVersion(
        this.version,
        id,
        this.sessionId
      );
      if (this.disposed) return;
      // Only a successful server receipt replaces local edits and the recovery baseline.
      this.version = restored.version;
      this.baseline = workspaceFingerprint(restored.model);
      this.store.getState().replaceModel(restored.model);
      try {
        await this.stash();
      } catch {
        this.cacheWarning = "云端已恢复，但本机恢复副本未更新，请下载备份。";
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
  }
}
