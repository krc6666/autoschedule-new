import type {
  PriorityPositionRole,
  PriorityPositionRoleOverride,
  ScheduleSettings,
} from "../../model";
import {
  flightRuleMatches,
  type FlightIdentityFacts,
} from "../flights/flight-identities";

export const PRIORITY_POSITION_ROLES: readonly {
  value: PriorityPositionRole;
  label: string;
}[] = [
  { value: "supervisor", label: "督导" },
  { value: "number-one", label: "一号" },
  { value: "declaration", label: "申报" },
  { value: "delivery", label: "送资料" },
  { value: "charge-guide", label: "收费/引导" },
  { value: "separate", label: "独立岗位（单独统计）" },
];

export type PriorityPositionRoleFacts = FlightIdentityFacts & {
  settings?: Partial<Pick<ScheduleSettings, "priorityPositionRoles">>;
};

function reference(value: string): string {
  return value.normalize("NFKC").trim().toUpperCase().replaceAll(/\s+/g, "");
}

export function isPriorityPositionRole(
  value: unknown
): value is PriorityPositionRole {
  return PRIORITY_POSITION_ROLES.some((role) => role.value === value);
}

export function normalizePriorityPositionRoles(
  value: readonly PriorityPositionRoleOverride[]
): PriorityPositionRoleOverride[] {
  const unique = new Map<string, PriorityPositionRoleOverride>();
  for (const item of value) {
    if (!item || typeof item !== "object" || !isPriorityPositionRole(item.role))
      continue;
    const flightNo = reference(String(item.flightNo ?? ""));
    const position = String(item.position ?? "").trim();
    if (flightNo && position)
      unique.set(`${flightNo}\u0000${reference(position)}`, {
        flightNo,
        position,
        role: item.role,
      });
  }
  return [...unique.values()];
}

/** Exact original job first; a stable flight-directory reference is the fallback.
 * Returns only the explicit classification, never rewrites original role evidence.
 */
export function priorityPositionRole(
  target: { flightNo: string; name: string },
  context: PriorityPositionRoleFacts = {},
  date?: string
): PriorityPositionRole | undefined {
  const matches = (context.settings?.priorityPositionRoles ?? []).filter(
    (item) => reference(item.position) === reference(target.name)
  );
  return (
    matches.find(
      (item) => reference(item.flightNo) === reference(target.flightNo)
    ) ??
    matches.find(
      (item) =>
        item.flightNo.startsWith("@") &&
        flightRuleMatches(context, item.flightNo, target.flightNo, date)
    )
  )?.role;
}
