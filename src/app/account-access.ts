import type { AppState, ScheduleGroupId } from "../model";
import type { UiCommand } from "../ui/events/ui-command";
import { createDefaultState } from "../defaults";

/** A server projection, never part of AppState, Excel or recovery JSON. */
export interface AccountAccess {
  id: string;
  name: string;
  status: "pending" | "approved" | "disabled";
  groupId: ScheduleGroupId | null;
  requestedGroup: ScheduleGroupId | null;
  canWrite: boolean;
  admin: boolean;
  email?: string;
}
export type OnlineAccount = Pick<
  AccountAccess,
  "id" | "name" | "groupId" | "canWrite" | "admin"
>;
export interface AccountService {
  status(): Promise<AccountAccess>;
  check(expected: AccountAccess, session: string | null): Promise<void>;
  register(email: string, password: string): Promise<void>;
  apply(group: ScheduleGroupId, name: string): Promise<AccountAccess>;
  list(session: string): Promise<AccountAccess[]>;
  manage(
    session: string,
    id: string,
    group: ScheduleGroupId,
    write: boolean,
    status: AccountAccess["status"]
  ): Promise<void>;
  online(session: string): Promise<OnlineAccount[]>;
}

export function accountGroups(access: AccountAccess): ScheduleGroupId[] {
  return access.status !== "approved"
    ? []
    : access.admin
      ? ["A", "B"]
      : access.groupId
        ? [access.groupId]
        : [];
}
export class AccountPermissionError extends Error {}

const VIEW_COMMANDS = new Set<string>([
  "navigate",
  "change-date",
  "set-schedule-zoom",
  "set-schedule-cell-size",
  "close-dialog",
  "dismiss-toast",
  "export-config",
  "export-schedule",
  "export-share-html",
  "export-share-png",
  "export-statistics",
]);
/** Fail closed for new commands; mutation permission is never inferred from UI labels. */
export function accountAllowsCommand(
  access: AccountAccess,
  command: UiCommand
): boolean {
  if (access.status !== "approved") return false;
  if (command.type === "switch-group")
    return accountGroups(access).includes(command.groupId);
  if ("groupId" in command && !accountGroups(access).includes(command.groupId))
    return false;
  if (
    !access.admin &&
    [
      "sync-b-flight-season",
      "save-flight-identities",
      "edit-flight-identities",
      "add-template",
      "delete-template",
      "set-weekly-flight-template",
    ].includes(command.type)
  )
    return false;
  if (VIEW_COMMANDS.has(command.type)) return true;
  return access.canWrite;
}

export function assertAccountMutation(
  access: AccountAccess,
  before: AppState,
  after: AppState
): void {
  if (!accountGroups(access).includes(after.activeGroupId))
    throw new AccountPermissionError("没有此班组权限。");
  if (access.admin && access.canWrite) return;
  if (JSON.stringify(before.shared) !== JSON.stringify(after.shared))
    throw new AccountPermissionError(
      "公共配置只允许管理员修改，未改变原资料。"
    );
  for (const id of ["A", "B"] as const) {
    if (access.canWrite && id === access.groupId) continue;
    if (JSON.stringify(before.groups[id]) !== JSON.stringify(after.groups[id]))
      throw new AccountPermissionError(
        "没有修改此班组资料的权限，未改变原资料。"
      );
  }
}

/** Strip cached forbidden groups and rebuild the active projection before any export. */
export function restrictAccountModel(
  model: AppState,
  access: AccountAccess
): AppState {
  const next = structuredClone(model);
  const groups = accountGroups(access);
  if (!groups.length) throw new Error("账号尚无班组读取权限。");
  const id = groups.includes(next.activeGroupId)
    ? next.activeGroupId
    : groups[0]!;
  for (const key of ["A", "B"] as const) {
    if (groups.includes(key)) continue;
    const empty = createDefaultState().groups.B;
    empty.positionRules = [];
    next.groups[key] = empty;
  }
  return {
    version: 12,
    shared: next.shared,
    groups: next.groups,
    updatedAt: next.updatedAt,
    ...next.groups[id],
    activeGroupId: id,
    templates: next.shared.templates,
    weeklyFlightPlans: next.shared.weeklyFlightPlans,
  };
}
