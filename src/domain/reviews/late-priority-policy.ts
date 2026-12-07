import type {
  LatePriorityPosition,
  PositionRule,
  ScheduleSettings,
} from "../../model";
import {
  flightIdentityKey,
  flightIdentityLabel,
  flightRuleMatches,
  type FlightIdentityFacts,
} from "../flights/flight-identities";
import { timeToMinutes } from "../shared/time";
import { isCombinedDeclarationDeliveryPosition } from "../rules/priority-position-semantics";
import { isPriorityRotationPosition } from "./position-rotation-policy";
import {
  priorityPositionRole,
  type PriorityPositionRoleFacts,
} from "../rules/priority-position-roles";

const NEXT_DAY_EARLY_HOUR_CUTOFF_MINUTES = 6 * 60;

export const LATE_PRIORITY_KIND_DEFINITIONS = [
  {
    kind: "supervisor",
    label: "督导",
    keyword: "督导",
    allowedDifference: 1,
  },
  {
    kind: "number-one",
    label: "一号",
    keyword: "一号",
    allowedDifference: 1,
  },
  {
    kind: "declaration",
    label: "申报",
    keyword: "申报",
    allowedDifference: 2,
  },
  {
    kind: "delivery",
    label: "送资料",
    keyword: "送资料",
    allowedDifference: 2,
  },
] as const;

export type LatePriorityKindDefinition =
  (typeof LATE_PRIORITY_KIND_DEFINITIONS)[number];
export type LatePriorityFrequencyKind =
  LatePriorityKindDefinition["kind"] | `position:${string}`;
export type LatePriorityKindLabel =
  LatePriorityKindDefinition["label"] | `${string} / ${string}`;

export type LatePriorityScopeFacts = PriorityPositionRoleFacts & {
  settings: Pick<
    ScheduleSettings,
    "latePriorityPositions" | "latePriorityFlightNumbers"
  >;
  positionRules?: readonly Pick<PositionRule, "flightNo" | "name" | "remark">[];
};

export function normalizeLatePriorityPositions(
  value: readonly LatePriorityPosition[]
): LatePriorityPosition[] {
  const unique = new Map<string, LatePriorityPosition>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const flightNo = normalizeLatePriorityFlightNumber(
      String(item.flightNo ?? "")
    );
    const position = String(item.position ?? "").trim();
    if (flightNo && position)
      unique.set(
        `${flightNo}\u0000${normalizeLatePriorityPositionReference(position)}`,
        { flightNo, position }
      );
  }
  return [...unique.values()];
}

export function canSelectLatePriorityPosition(
  rule: Pick<PositionRule, "category">
): boolean {
  return (
    rule.category === "常规" ||
    rule.category === "分流" ||
    rule.category === "机动督导"
  );
}

function positionKind(
  scope: FlightIdentityFacts,
  item: LatePriorityPosition
): LatePriorityFrequencyKind {
  return `position:${encodeURIComponent(flightIdentityKey(scope, item.flightNo))}:${encodeURIComponent(item.position.trim())}`;
}

export function latePriorityKinds(
  scope: LatePriorityScopeFacts
): readonly LatePriorityFrequencyKind[] {
  const custom = (scope.settings.latePriorityPositions ?? []).filter((item) => {
    const rule = scope.positionRules?.find(
      (rule) =>
        flightRuleMatches(scope, item.flightNo, rule.flightNo) &&
        normalizeLatePriorityPositionReference(item.position) ===
          normalizeLatePriorityPositionReference(rule.name)
    );
    const role = priorityPositionRole(
      { flightNo: item.flightNo, name: item.position },
      scope
    );
    if (role) return role === "separate" || role === "charge-guide";
    return !rule || latePriorityFrequencyKinds(rule).length === 0;
  });
  return [
    ...LATE_PRIORITY_FREQUENCY_ORDER,
    ...new Set(custom.map((item) => positionKind(scope, item))),
  ];
}

export function latePriorityScopeFlights(
  scope: LatePriorityScopeFacts
): string[] {
  return [
    ...new Set(
      scope.settings.latePriorityPositions == null
        ? scope.settings.latePriorityFlightNumbers
        : scope.settings.latePriorityPositions.map((item) => item.flightNo)
    ),
  ];
}

export function isLatePriorityKind(
  value: string
): value is LatePriorityFrequencyKind {
  if (LATE_PRIORITY_FREQUENCY_ORDER.some((kind) => kind === value)) return true;
  if (!/^position:[^:]+:[^:]+$/.test(value)) return false;
  try {
    return value
      .slice(9)
      .split(":")
      .every((part) => Boolean(decodeURIComponent(part).trim()));
  } catch {
    return false;
  }
}

export function canonicalLatePriorityKind(
  scope: FlightIdentityFacts,
  kind: LatePriorityFrequencyKind
): LatePriorityFrequencyKind {
  if (!kind.startsWith("position:")) return kind;
  const [flightNo, position] = kind.slice(9).split(":").map(decodeURIComponent);
  return positionKind(scope, { flightNo: flightNo!, position: position! });
}

export function latePriorityAllowedDifference(
  kind: LatePriorityFrequencyKind
): number {
  return kind.startsWith("position:")
    ? 1
    : LATE_PRIORITY_ALLOWED_DIFFERENCE[kind]!;
}

const DEFINITION_BY_KIND = new Map<
  LatePriorityFrequencyKind,
  LatePriorityKindDefinition
>(
  LATE_PRIORITY_KIND_DEFINITIONS.map((definition) => [
    definition.kind,
    definition,
  ])
);
const KIND_BY_LABEL = new Map<LatePriorityKindLabel, LatePriorityFrequencyKind>(
  LATE_PRIORITY_KIND_DEFINITIONS.map((definition) => [
    definition.label,
    definition.kind,
  ])
);

export const LATE_PRIORITY_FREQUENCY_ORDER: readonly LatePriorityFrequencyKind[] =
  LATE_PRIORITY_KIND_DEFINITIONS.map((definition) => definition.kind);

export const LATE_PRIORITY_ALLOWED_DIFFERENCE: Readonly<
  Record<LatePriorityFrequencyKind, number>
> = Object.fromEntries(
  LATE_PRIORITY_KIND_DEFINITIONS.map((definition) => [
    definition.kind,
    definition.allowedDifference,
  ])
) as Record<LatePriorityFrequencyKind, number>;

export function latePriorityKindDefinition(
  kind: LatePriorityFrequencyKind
): LatePriorityKindDefinition {
  return DEFINITION_BY_KIND.get(kind)!;
}

export function latePriorityKindLabel(
  kind: LatePriorityFrequencyKind,
  scope?: FlightIdentityFacts
): LatePriorityKindLabel {
  if (kind.startsWith("position:")) {
    const [flightNo, position] = kind
      .slice(9)
      .split(":")
      .map(decodeURIComponent);
    return `${scope ? flightIdentityLabel(scope, flightNo!) : flightNo} / ${position}`;
  }
  return latePriorityKindDefinition(kind).label;
}

export function latePriorityKindForLabel(
  label: LatePriorityKindLabel
): LatePriorityFrequencyKind {
  if (label.includes(" / ")) {
    const split = label.indexOf(" / ");
    return `position:${encodeURIComponent(label.slice(0, split))}:${encodeURIComponent(label.slice(split + 3))}`;
  }
  return KIND_BY_LABEL.get(label)!;
}

export function latePriorityMonthlyLabel(
  kind: LatePriorityFrequencyKind
): string {
  return `本月跨航班${latePriorityKindLabel(kind)}`;
}

function normalizeLatePriorityReference(value: string): string {
  return value.trim().toUpperCase().replaceAll(/\s+/g, "");
}

export function normalizeLatePriorityFlightNumber(value: string): string {
  return normalizeLatePriorityReference(value);
}

export function normalizeLatePriorityPositionReference(value: string): string {
  return normalizeLatePriorityReference(value);
}

export function endsAfterLateShiftThreshold(
  target: Pick<{ startTime: string; endTime: string }, "startTime" | "endTime">,
  thresholdTime: string
): boolean {
  const start = timeToMinutes(target.startTime);
  let end = timeToMinutes(target.endTime);
  const threshold = timeToMinutes(thresholdTime);
  if (![start, end, threshold].every(Number.isFinite)) return false;
  if (end <= start || start < NEXT_DAY_EARLY_HOUR_CUTOFF_MINUTES)
    end += 24 * 60;
  return end > threshold;
}

export function isLatePriorityPosition(
  rule: Pick<PositionRule, "category" | "name" | "remark"> &
    Partial<Pick<PositionRule, "flightNo">>,
  target: { startTime: string; endTime: string },
  thresholdTime: string,
  scope?: LatePriorityScopeFacts
): boolean {
  const explicitRole =
    scope && rule.flightNo
      ? priorityPositionRole(
          { flightNo: rule.flightNo, name: rule.name },
          scope
        )
      : undefined;
  return (
    (scope?.settings.latePriorityPositions != null
      ? canSelectLatePriorityPosition(rule) &&
        latePriorityFrequencyKinds(rule, scope).length > 0
      : explicitRole
        ? rule.category === "常规" &&
          latePriorityFrequencyKinds(rule, scope).length > 0
        : isPriorityRotationPosition(rule)) &&
    endsAfterLateShiftThreshold(target, thresholdTime)
  );
}

export function isDeclarationOrDeliveryPosition(
  target: Pick<PositionRule, "name" | "remark">
): boolean {
  const kinds = latePriorityFrequencyKinds(target);
  return kinds.includes("declaration") || kinds.includes("delivery");
}

export function latePriorityFrequencyKinds(
  target: Pick<PositionRule, "name" | "remark"> &
    Partial<Pick<PositionRule, "flightNo">>,
  scope?: LatePriorityScopeFacts,
  flightNo = target.flightNo,
  date?: string
): readonly LatePriorityFrequencyKind[] {
  const selection = scope?.settings.latePriorityPositions;
  const selected = selection?.find(
    (item) =>
      flightNo &&
      flightRuleMatches(scope!, item.flightNo, flightNo, date) &&
      normalizeLatePriorityPositionReference(item.position) ===
        normalizeLatePriorityPositionReference(target.name)
  );
  if (selection != null && !selected) return [];
  const role =
    flightNo && scope
      ? priorityPositionRole({ ...target, flightNo }, scope, date)
      : undefined;
  if (role) {
    if (role === "separate" || role === "charge-guide")
      return selected ? [positionKind(scope!, selected)] : [];
    return [role];
  }
  const searchable = `${target.name} ${target.remark}`;
  const kinds = LATE_PRIORITY_KIND_DEFINITIONS.flatMap((definition) =>
    searchable.includes(definition.keyword) ? [definition.kind] : []
  );
  if (!kinds.length && selected) return [positionKind(scope!, selected)];
  return isCombinedDeclarationDeliveryPosition(target)
    ? kinds.filter((kind) => kind !== "declaration")
    : kinds;
}

export function isSupervisorPosition(
  target: Pick<PositionRule, "name" | "remark">
): boolean {
  return latePriorityFrequencyKinds(target).includes("supervisor");
}
