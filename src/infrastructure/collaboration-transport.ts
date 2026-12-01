import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppState, ScheduleGroupId } from "../model";
import { createDefaultState } from "../defaults";
import {
  CloudError,
  type CloudBackend,
  type CloudPublication,
} from "../app/cloud-contract";
import {
  accountGroups,
  restrictAccountModel,
  type AccountAccess,
  type AccountService,
  type OnlineAccount,
} from "../app/account-access";
import { workspaceFingerprint } from "../app/cloud-workspace";

type Rpc = (name: string, args?: Record<string, unknown>) => Promise<unknown>;
const invalid = (): never => {
  throw new CloudError("invalid", "云端账号或分组回执不完整，未采用资料。");
};
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export function parseAccount(v: unknown): AccountAccess {
  if (
    !record(v) ||
    typeof v.id !== "string" ||
    typeof v.name !== "string" ||
    !["pending", "approved", "disabled"].includes(String(v.status)) ||
    ![null, "A", "B"].includes(v.groupId as string | null) ||
    ![null, "A", "B"].includes(v.requestedGroup as string | null) ||
    typeof v.canWrite !== "boolean" ||
    typeof v.admin !== "boolean" ||
    (v.status === "approved" && !v.admin && v.groupId === null)
  )
    return invalid();
  return {
    id: v.id,
    name: v.name,
    status: v.status as AccountAccess["status"],
    groupId: v.groupId as ScheduleGroupId | null,
    requestedGroup: v.requestedGroup as ScheduleGroupId | null,
    canWrite: v.canWrite,
    admin: v.admin,
    ...(typeof v.email === "string" ? { email: v.email } : {}),
  };
}

/** Owns acknowledged scope versions; caller cannot supply another user's authority. */
export function createCollaborationTransport(
  client: SupabaseClient,
  rpc: Rpc,
  restore: (value: unknown) => AppState,
  parsePublication: (value: unknown) => CloudPublication
) {
  let session = "";
  let access: AccountAccess | null = null;
  let revisions: Record<string, number> | null = null;
  let baseline: AppState | null = null;
  let version = 0;
  const accounts: AccountService = {
    async check(expected, id) {
      await rpc("cloud_check_account_access", {
        p_session_id: id,
        p_group: expected.groupId,
        p_write: expected.canWrite,
        p_admin: expected.admin,
      });
    },
    async status() {
      access = parseAccount(await rpc("cloud_account_status"));
      return access;
    },
    async register(email, password) {
      const { error } = await client.auth.signUp({ email, password });
      if (error)
        throw new CloudError(
          "unauthorized",
          "注册未成功，请检查邮箱、密码要求或稍后重试。"
        );
    },
    async apply(group, name) {
      access = parseAccount(
        await rpc("cloud_apply_account", { p_group: group, p_name: name })
      );
      return access;
    },
    async list(id) {
      const values = await rpc("cloud_list_accounts", { p_session_id: id });
      if (!Array.isArray(values)) return invalid();
      return values.map(parseAccount);
    },
    async manage(id, user, group, write, status) {
      await rpc("cloud_manage_account", {
        p_session_id: id,
        p_user_id: user,
        p_group: group,
        p_write: write,
        p_status: status,
      });
    },
    async online(id) {
      const rows = await rpc("cloud_online_accounts", { p_session_id: id });
      if (!Array.isArray(rows)) return invalid();
      const seen = new Set<string>();
      return rows.map((v): OnlineAccount => {
        if (
          !record(v) ||
          typeof v.id !== "string" ||
          typeof v.name !== "string" ||
          typeof v.admin !== "boolean" ||
          typeof v.canWrite !== "boolean" ||
          ![null, "A", "B"].includes(v.groupId as string | null) ||
          seen.has(v.id)
        )
          return invalid();
        seen.add(v.id);
        return {
          id: v.id,
          name: v.name,
          groupId: v.groupId as ScheduleGroupId | null,
          canWrite: v.canWrite,
          admin: v.admin,
        };
      });
    },
  };
  function parsePacket(value: unknown): {
    version: number;
    model: AppState | null;
    versions: Record<string, number>;
  } {
    if (
      !access ||
      !record(value) ||
      !record(value.versions) ||
      !Number.isSafeInteger(value.version) ||
      Number(value.version) < 0
    )
      return invalid();
    const keys = ["shared", ...accountGroups(access)];
    if (
      Object.keys(value.versions).sort().join() !== keys.sort().join() ||
      !keys.every(
        (k) =>
          Number.isSafeInteger(
            value.versions && (value.versions as Record<string, unknown>)[k]
          ) && Number((value.versions as Record<string, unknown>)[k]) >= 0
      )
    )
      return invalid();
    let model: AppState | null = null;
    if (value.model !== null) {
      const raw = value.model;
      if (
        !record(raw) ||
        !record(raw.groups) ||
        !record(raw.shared) ||
        !keys
          .filter((k) => k !== "shared")
          .every((k) => record((raw.groups as Record<string, unknown>)[k]))
      )
        return invalid();
      if (
        Object.keys(raw.groups).sort().join() !==
        accountGroups(access).sort().join()
      )
        return invalid();
      const fallback = createDefaultState();
      const id =
        access.admin && raw.activeGroupId === "B"
          ? "B"
          : accountGroups(access)[0]!;
      const full = {
        ...fallback,
        ...raw,
        groups: { ...fallback.groups, ...raw.groups },
        ...(raw.groups[id] as object),
        templates: raw.shared.templates,
        weeklyFlightPlans: raw.shared.weeklyFlightPlans,
        activeGroupId: id,
      };
      model = restrictAccountModel(restore(full), access);
    } else if (value.version !== 0) return invalid();
    return {
      version: Number(value.version),
      model,
      versions: value.versions as Record<string, number>,
    };
  }
  function acknowledge(packet: ReturnType<typeof parsePacket>) {
    revisions = { ...packet.versions };
    version = packet.version;
    baseline = packet.model ? structuredClone(packet.model) : null;
    return { version: packet.version, model: packet.model };
  }
  async function saveModel(
    expected: number,
    model: AppState,
    id?: string,
    forceAll = false
  ) {
    if (!access || !revisions || expected !== version || !id)
      throw new CloudError("invalid", "请先重新连接读取账号和分组版本。");
    if (!access.canWrite)
      throw new CloudError("unauthorized", "当前账号只有查看权限。");
    if (
      !access.admin &&
      baseline &&
      workspaceFingerprint({ ...baseline, shared: model.shared }) !==
        workspaceFingerprint(baseline)
    )
      throw new CloudError(
        "unauthorized",
        "公共配置只允许管理员修改，当前输入保留。"
      );
    const changes: Record<string, { revision: number; document: unknown }> = {};
    const sharedChanged =
      !baseline ||
      workspaceFingerprint({ ...model, shared: baseline.shared }) !==
        workspaceFingerprint(model);
    for (const key of [
      ...accountGroups(access),
      ...(access.admin ? ["shared"] : []),
    ] as Array<"A" | "B" | "shared">) {
      const current = key === "shared" ? model.shared : model.groups[key];
      const old = key === "shared" ? baseline?.shared : baseline?.groups[key];
      if (
        forceAll ||
        sharedChanged ||
        JSON.stringify(current) !== JSON.stringify(old)
      )
        changes[key] = { revision: revisions[key]!, document: current };
    }
    if (!Object.keys(changes).length) return version;
    const packet = parsePacket(
      await rpc("cloud_save_scopes", {
        p_session_id: id,
        p_shared_revision: revisions.shared,
        p_changes: changes,
      })
    );
    if (
      packet.version <= version ||
      (!access.admin && packet.version !== packet.versions[access.groupId!])
    )
      return invalid();
    for (const k of Object.keys(changes))
      if (packet.versions[k] !== revisions[k]! + 1) return invalid();
    // Another group can commit concurrently; its revision is intentionally absent
    // for ordinary accounts. An admin may observe its newer revision in the reply.
    for (const k of Object.keys(changes)) revisions[k] = packet.versions[k]!;
    version = packet.version;
    baseline = structuredClone(model);
    return version;
  }
  const operations: Pick<
    CloudBackend,
    "load" | "save" | "restoreVersion" | "publish"
  > = {
    async load() {
      if (!access) await accounts.status();
      return acknowledge(
        parsePacket(await rpc("cloud_load_scopes", { p_session_id: session }))
      );
    },
    save: saveModel,
    async restoreVersion(expected, id, lease) {
      if (!access?.admin)
        throw new CloudError(
          "unauthorized",
          "只有管理员可以恢复完整云端版本。"
        );
      if (!/^[1-9]\d*$/.test(id))
        throw new CloudError("invalid", "历史版本编号不正确。");
      const model = restore(
        await rpc("cloud_read_workspace_version", { p_version_id: id })
      );
      const savedVersion = await saveModel(expected, model, lease, true);
      return { version: savedVersion, model };
    },
    async publish(_expected, group, id) {
      if (!revisions || !id)
        throw new CloudError("invalid", "请先读取云端资料。");
      return parsePublication(
        await rpc("cloud_publish_scope", {
          p_session_id: id,
          p_group_id: group,
          p_group_revision: revisions[group],
          p_shared_revision: revisions.shared,
        })
      );
    },
  };
  return {
    accounts,
    operations,
    setSession: (id: string) => {
      session = id;
    },
  };
}
