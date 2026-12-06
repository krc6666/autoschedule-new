/** One committed byte snapshot per project/account/access scope. */
interface StoredRecovery {
  raw: string | null;
  legacyRaw: string | null;
  revision: number;
}

const DATABASE = "autoschedule-recovery";
const COPIES = "copies";

export function indexedDbRecovery(
  key: string,
  legacy: Pick<Storage, "getItem">,
  factory: IDBFactory | undefined,
  validate: (raw: string) => void
) {
  let committed: StoredRecovery | undefined;
  // Failed validation still leaves the observed bytes downloadable/discardable.
  let observed:
    | { existing: unknown; legacyRaw: string | null; raw: string | null }
    | undefined;
  let database: Promise<IDBDatabase> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const open = () => {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (!factory) {
        reject(
          new Error("本机数据库不可用，未保存修改；请保留当前页面并下载备份。")
        );
        return;
      }
      const request = factory.open(DATABASE, 1);
      let blocked = false;
      request.onupgradeneeded = () => {
        request.result.createObjectStore(COPIES);
      };
      request.onblocked = () => {
        blocked = true;
        reject(new Error("本机数据库被其他页面占用，请关闭旧排班页面后重试。"));
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        if (blocked) {
          request.result.close();
          return;
        }
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
    });
    return database;
  };
  const transaction = async (
    update: (existing: StoredRecovery | undefined) => StoredRecovery
  ): Promise<StoredRecovery> => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(COPIES, "readwrite");
      const store = tx.objectStore(COPIES);
      let next: StoredRecovery;
      let failure: unknown;
      tx.onabort = () =>
        reject(
          failure ?? tx.error ?? new Error("本机副本事务未完成，原副本保留。")
        );
      tx.onerror = () => {
        /* onabort reports the final transaction result. */
      };
      tx.oncomplete = () => resolve(next);
      const request = store.get(key);
      request.onsuccess = () => {
        try {
          next = update(request.result);
          store.put(next, key);
          const check = store.get(key);
          check.onsuccess = () => {
            if (JSON.stringify(check.result) !== JSON.stringify(next)) {
              failure = new Error("本机副本读回核对失败，未采用新副本。");
              tx.abort();
            }
          };
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
    });
  };
  const enqueue = (operation: () => Promise<void>) => {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  };
  return {
    initialize: () =>
      enqueue(async () => {
        if (committed) return;
        committed = await transaction((existing) => {
          const old = legacy.getItem(key);
          observed = {
            existing,
            legacyRaw: old,
            raw:
              existing && typeof existing.raw === "string"
                ? existing.raw
                : existing?.raw === null
                  ? null
                  : old,
          };
          if (existing !== undefined) {
            if (
              !existing ||
              !(typeof existing.raw === "string" || existing.raw === null) ||
              !(
                typeof existing.legacyRaw === "string" ||
                existing.legacyRaw === null
              ) ||
              !Number.isSafeInteger(existing.revision) ||
              existing.revision < 0
            )
              throw new Error("本机副本记录损坏，原始资料保留，请先下载备份。");
            if (existing.legacyRaw !== old)
              throw new Error(
                "旧排班页面改写了迁移前副本，未覆盖任一副本；请保留页面并核对备份。"
              );
            if (existing.raw !== null) validate(existing.raw);
            return existing;
          }
          if (old !== null) validate(old);
          return { raw: old, legacyRaw: old, revision: 0 };
        });
      }),
    raw: () =>
      committed ? committed.raw : observed ? observed.raw : legacy.getItem(key),
    write: (raw: string | null) =>
      enqueue(async () => {
        if (!committed) {
          const failed = observed;
          if (raw !== null || !failed)
            throw new Error("本机副本尚未初始化，未写入。");
          // Explicit discard after failed validation: compare the observed source,
          // retain legacy bytes, then commit a tombstone so reload cannot reimport it.
          committed = await transaction((existing) => {
            if (
              JSON.stringify(existing) !== JSON.stringify(failed.existing) ||
              legacy.getItem(key) !== failed.legacyRaw
            )
              throw new Error(
                "其他页面已更新副本，未放弃新资料；请重新读取并核对。"
              );
            const revision = existing?.revision;
            return {
              raw: null,
              legacyRaw: failed.legacyRaw,
              revision:
                revision !== undefined &&
                Number.isSafeInteger(revision) &&
                revision >= 0 &&
                Number.isSafeInteger(revision + 1)
                  ? revision + 1
                  : 0,
            };
          });
          return;
        }
        const previous = committed;
        committed = await transaction((existing) => {
          if (!existing || existing.revision !== previous.revision)
            throw new Error(
              "其他页面已更新本机副本，未覆盖它；请先备份并核对最新资料。"
            );
          if (existing.legacyRaw !== legacy.getItem(key))
            throw new Error(
              "旧排班页面改写了迁移前副本，未覆盖它；请先核对备份。"
            );
          if (!Number.isSafeInteger(existing.revision + 1))
            throw new Error("本机副本版本无效，未覆盖原资料。");
          return { ...existing, raw, revision: existing.revision + 1 };
        });
      }),
  };
}
