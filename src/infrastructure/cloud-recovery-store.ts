import type { AppState } from "../model";
import type { ApplicationPreferences } from "../app/application-preferences";
import { createBrowserPreferences } from "./browser-preferences";
import { STORAGE_KEY } from "./storage";
import { createDefaultState } from "../defaults";
import {
  clearLastRestorationReport,
  getLastRestorationReport,
  restorePersistedState,
} from "./state-restoration";
import { restoreCloudModel } from "./supabase-backend";
import { indexedDbRecovery } from "./indexeddb-recovery";

export interface RecoveryCopy {
  baseVersion: number;
  unsaved: boolean;
  model: AppState;
}

export interface CloudRecoveryStore {
  initialize?(): Promise<void>;
  read(): RecoveryCopy | null;
  write(copy: RecoveryCopy): void | Promise<void>;
  raw(): string | null;
  remove(): void | Promise<void>;
}

function parseRecovery(raw: string): RecoveryCopy {
  const value = JSON.parse(raw);
  if (
    !Number.isSafeInteger(value.baseVersion) ||
    value.baseVersion < 0 ||
    typeof value.unsaved !== "boolean"
  )
    throw new Error("恢复副本版本无效");
  return {
    baseVersion: value.baseVersion,
    unsaved: value.unsaved,
    model: restoreCloudModel(value.model),
  };
}

export interface BrowserCloudPersistence {
  recovery: CloudRecoveryStore;
  preferences: ApplicationPreferences;
  loadLocalModel(): AppState | null;
}

/** Pages on the same device share a lease; the database owns its authority. */
export function editorSessionId(
  scope: string,
  storage?: Pick<Storage, "getItem" | "setItem">
): string {
  const key = `autoschedule.editor-session:${scope}`;
  try {
    const target = storage ?? localStorage;
    const existing = target.getItem(key);
    if (existing) return existing;
    const value =
      globalThis.crypto?.randomUUID?.() ??
      `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    target.setItem(key, value);
    return value;
  } catch {
    return `session-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

export async function readCloudRecoveryFile(
  file: Pick<File, "text">
): Promise<AppState> {
  const value: unknown = JSON.parse(await file.text());
  if (typeof value !== "object" || value === null || !("model" in value)) {
    throw new Error("这不是完整云端恢复副本；Excel请使用工作台原有导入入口。");
  }
  return restoreCloudModel(value.model);
}

export function createBrowserCloudPersistence(
  scope: string,
  userId: string,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  database: IDBFactory | undefined = storage ? undefined : globalThis.indexedDB
): BrowserCloudPersistence {
  const target = storage ?? localStorage;
  const prefix = `autoschedule.cloud.v1:${scope}:${userId}`;
  const key = `${prefix}:recovery`;
  // Explicit storage injection supplies the synchronous adapter used by local tests.
  // Production always uses IndexedDB and never falls back after a database failure.
  const durable =
    database || !storage
      ? indexedDbRecovery(key, target, database, parseRecovery)
      : null;
  return {
    recovery: {
      ...(durable ? { initialize: durable.initialize } : {}),
      read() {
        const raw = durable ? durable.raw() : target.getItem(key);
        if (!raw) return null;
        return parseRecovery(raw);
      },
      write: (copy) =>
        durable
          ? durable.write(JSON.stringify(copy))
          : target.setItem(key, JSON.stringify(copy)),
      raw: () => (durable ? durable.raw() : target.getItem(key)),
      remove: () => (durable ? durable.write(null) : target.removeItem(key)),
    },
    preferences: createBrowserPreferences({
      getItem: (name) => target.getItem(`${prefix}:${name}`),
      setItem: (name, value) => target.setItem(`${prefix}:${name}`, value),
    }),
    loadLocalModel() {
      const raw = target.getItem(STORAGE_KEY);
      if (!raw) return null;
      clearLastRestorationReport();
      const model = restorePersistedState(
        JSON.parse(raw),
        createDefaultState()
      );
      if (!model || getLastRestorationReport().issues.length)
        throw new Error("原本地数据未能完整恢复，未迁移，请先检查Excel备份。");
      return model;
    },
  };
}
