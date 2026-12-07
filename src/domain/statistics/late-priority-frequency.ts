import { latePriorityScopeFlights } from "../reviews/late-priority-policy";
import type {
  Assignment,
  Flight,
  HistoryRecord,
  PositionRule,
} from "../../model";
import type { ScheduleGenerationFacts } from "../shared/scheduling-facts";
import {
  createScheduleFrequencyFacts,
  type ScheduleFrequencyFacts,
} from "./schedule-frequency";
import {
  isLatePriorityPosition,
  latePriorityAllowedDifference,
  canonicalLatePriorityKind,
  latePriorityKinds,
  latePriorityKindLabel,
  canSelectLatePriorityPosition,
  latePriorityFrequencyKinds,
  LATE_PRIORITY_FREQUENCY_ORDER,
  normalizeLatePriorityFlightNumber,
  type LatePriorityFrequencyKind,
} from "../reviews/late-priority-policy";
import { assignmentRule } from "../flights/schedule-position-rules";
import { latePriorityFlightInScope } from "./late-priority-flight-scope";
import {
  latePriorityHistoryRule,
  latePriorityRecordSemantics,
} from "./late-priority-record-semantics";
import {
  flightHasSpecialRule,
  flightIdentities,
  flightRuleMatches,
  type FlightIdentityFacts,
} from "../flights/flight-identities";
import { buildMonthlyLatePriorityStatistics } from "./monthly-late-priority-statistics";
import {
  isTrDeliveryTarget,
  trDeliveryRotationCredit,
} from "./tr-delivery-credit";

function manualAdjustmentCount(
  state: ScheduleGenerationFacts,
  staffId: string,
  month: string,
  flightNo: string | undefined,
  kind: LatePriorityFrequencyKind
): number {
  const normalizedFlight =
    flightNo && normalizeLatePriorityFlightNumber(flightNo);
  // An explicit flight serves the independent TR121 monthly limit. Its ledger
  // remains effective when the user removes that job from late rotation.
  const countState = normalizedFlight
    ? { ...state, settings: { ...state.settings, latePriorityPositions: null } }
    : state;
  return (state.latePriorityFrequencyAdjustments ?? [])
    .filter((item) => {
      const itemFlight = normalizeLatePriorityFlightNumber(item.flightNo);
      return (
        item.month === month &&
        item.staffId === staffId &&
        canonicalLatePriorityKind(state, item.kind) === kind &&
        (normalizedFlight
          ? flightRuleMatches(state, normalizedFlight, itemFlight)
          : latePriorityFlightInScope(
              latePriorityScopeFlights(state),
              itemFlight,
              state
            )) &&
        (state.positionRules.some(
          (rule) =>
            (countState.settings.latePriorityPositions == null
              ? rule.category === "常规"
              : canSelectLatePriorityPosition(rule)) &&
            normalizeLatePriorityFlightNumber(rule.flightNo) === itemFlight &&
            latePriorityFrequencyKinds(rule, countState).includes(kind)
        ) ||
          state.history.some((record) => {
            if (
              !record.date.startsWith(month) ||
              normalizeLatePriorityFlightNumber(record.flightNo) !== itemFlight
            )
              return false;
            const projected = scopedLatePriorityHistoryRecord(
              countState,
              record
            );
            return (
              projected &&
              latePriorityFrequencyKinds(
                {
                  name: projected.position,
                  remark: projected.remark,
                },
                countState,
                record.flightNo,
                record.date
              ).includes(kind)
            );
          }))
      );
    })
    .reduce((sum, item) => sum + item.delta, 0);
}

export interface LatePriorityFrequencyCount {
  currentMonthCount: number;
  recentWorkdayCount: number;
}

export interface LatePriorityFrequencyProfile {
  /** Virtual monthly rotation credit only for the current TR delivery target. */
  trDeliveryRotationCredit?: number;
  applies: boolean;
  targetKinds: readonly LatePriorityFrequencyKind[];
  previousWorkdayAssigned: boolean;
  supervisorQualified: boolean;
  supervisorRotationDeficit: number;
  categoryBoundaryExcess: Readonly<Record<LatePriorityFrequencyKind, number>>;
  counts: Readonly<
    Record<LatePriorityFrequencyKind, LatePriorityFrequencyCount>
  >;
  totalCurrentMonthCount: number;
  totalRecentWorkdayCount: number;
}

function emptyCounts(
  state?: ScheduleGenerationFacts
): Record<LatePriorityFrequencyKind, LatePriorityFrequencyCount> {
  return Object.fromEntries(
    (state ? latePriorityKinds(state) : LATE_PRIORITY_FREQUENCY_ORDER).map(
      (kind) => [kind, { currentMonthCount: 0, recentWorkdayCount: 0 }]
    )
  ) as Record<LatePriorityFrequencyKind, LatePriorityFrequencyCount>;
}

function emptyBoundaryExcess(): Record<LatePriorityFrequencyKind, number> {
  return { supervisor: 0, "number-one": 0, declaration: 0, delivery: 0 };
}

const EMPTY_LATE_PRIORITY_FREQUENCY: LatePriorityFrequencyProfile = {
  applies: false,
  targetKinds: [],
  previousWorkdayAssigned: false,
  supervisorQualified: false,
  supervisorRotationDeficit: 0,
  categoryBoundaryExcess: emptyBoundaryExcess(),
  counts: emptyCounts(),
  totalCurrentMonthCount: 0,
  totalRecentWorkdayCount: 0,
};

function historyRule(
  state: ScheduleGenerationFacts,
  record: HistoryRecord
): PositionRule | undefined {
  return latePriorityHistoryRule(
    state,
    state.positionRules.filter((rule) =>
      state.settings.latePriorityPositions == null
        ? rule.category === "常规"
        : canSelectLatePriorityPosition(rule)
    ),
    record
  );
}

function scopedLatePriorityHistoryRecord(
  state: ScheduleGenerationFacts,
  record: HistoryRecord
): HistoryRecord | undefined {
  const rule = historyRule(state, record);
  const semantics = latePriorityRecordSemantics(record, rule);
  return rule &&
    latePriorityFlightInScope(
      latePriorityScopeFlights(state),
      record.flightNo,
      state,
      record.date
    ) &&
    isLatePriorityPosition(
      { ...rule, ...semantics },
      record,
      state.settings.lateShiftEndTime,
      state
    )
    ? // All historical consumers use role evidence without changing the archive.
      { ...record, position: semantics.name, remark: semantics.remark }
    : undefined;
}

function countForKind(
  records: readonly HistoryRecord[],
  kind: LatePriorityFrequencyKind,
  state: ScheduleGenerationFacts
): number {
  return new Set(
    records.flatMap((record) =>
      latePriorityFrequencyKinds(
        {
          name: record.position,
          remark: record.remark,
        },
        state,
        record.flightNo,
        record.date
      ).includes(kind) && !(kind === "supervisor" && record.teamLeaderGapFill)
        ? [
            [
              record.date,
              normalizeLatePriorityFlightNumber(record.flightNo),
              kind,
            ].join("\u0000"),
          ]
        : []
    )
  ).size;
}

function hasCountedLatePriorityKind(
  record: HistoryRecord,
  state: ScheduleGenerationFacts
): boolean {
  return latePriorityFrequencyKinds(
    {
      name: record.position,
      remark: record.remark,
    },
    state,
    record.flightNo,
    record.date
  ).some((kind) => !(kind === "supervisor" && record.teamLeaderGapFill));
}

function totalCount(
  counts: Readonly<
    Record<LatePriorityFrequencyKind, LatePriorityFrequencyCount>
  >,
  period: keyof LatePriorityFrequencyCount
): number {
  return Object.values(counts).reduce((sum, count) => sum + count[period], 0);
}

function scopedRecordsForStaff(
  state: ScheduleGenerationFacts,
  staffId: string,
  date: string,
  facts: ScheduleFrequencyFacts
): HistoryRecord[] {
  return (facts.recordsByStaffId.get(staffId) ?? []).flatMap((record) => {
    if (record.date >= date) return [];
    const projected = scopedLatePriorityHistoryRecord(state, record);
    return projected ? [projected] : [];
  });
}

function currentMonthKindCount(
  state: ScheduleGenerationFacts,
  staffId: string,
  date: string,
  kind: LatePriorityFrequencyKind,
  facts: ScheduleFrequencyFacts,
  cache: LatePriorityHistoryCache
): number {
  return historicalStaffProfile(state, staffId, date, facts, cache).counts[
    kind
  ]!.currentMonthCount;
}

type HistoricalStaffProfile = Pick<
  LatePriorityFrequencyProfile,
  "counts" | "previousWorkdayAssigned" | "supervisorQualified"
>;

interface LatePriorityHistoryCache {
  configuration: string;
  staffProfiles: Map<string, HistoricalStaffProfile>;
}

// Lifetime is the immutable history snapshot of one run, never the application
// state. Today's assignments are deliberately NOT cached here.
const historyCaches = new WeakMap<
  ScheduleFrequencyFacts,
  LatePriorityHistoryCache
>();

function historyCache(
  state: ScheduleGenerationFacts,
  facts: ScheduleFrequencyFacts
): LatePriorityHistoryCache {
  const configuration = JSON.stringify([
    latePriorityScopeFlights(state),
    state.settings.latePriorityPositions,
    state.settings.priorityPositionRoles,
    state.settings.lateShiftEndTime,
    state.positionRules.map((rule) => [
      rule.category,
      rule.flightNo,
      rule.name,
      rule.remark,
      rule.qualifiedStaffIds,
    ]),
    state.latePriorityFrequencyAdjustments,
    flightIdentities(state),
  ]);
  const existing = historyCaches.get(facts);
  if (existing?.configuration === configuration) return existing;
  const cache = {
    configuration,
    staffProfiles: new Map<string, HistoricalStaffProfile>(),
  };
  historyCaches.set(facts, cache);
  return cache;
}

function historicalStaffProfile(
  state: ScheduleGenerationFacts,
  staffId: string,
  date: string,
  facts: ScheduleFrequencyFacts,
  cache: LatePriorityHistoryCache
): HistoricalStaffProfile {
  const existing = cache.staffProfiles.get(staffId);
  if (existing) return existing;
  const month = date.slice(0, 7);
  const matching = scopedRecordsForStaff(state, staffId, date, facts);
  const monthly = matching.filter((record) => record.date.startsWith(month));
  const recent = matching.filter((record) =>
    facts.recentEightWorkdayRecordIds.has(record.id)
  );
  const counts = emptyCounts(state);
  const identityStatistics = flightIdentities(state).length
    ? buildMonthlyLatePriorityStatistics(
        {
          ...state,
          activeScheduleDate: null,
          assignments: [],
          history: state.history.filter((r) => r.date < date),
        },
        date
      ).rows.find((r) => r.staff.id === staffId)
    : undefined;
  for (const kind of latePriorityKinds(state)) {
    counts[kind]! = {
      currentMonthCount: identityStatistics
        ? identityStatistics.categories[latePriorityKindLabel(kind)]!
            .effectiveCount
        : Math.max(
            0,
            countForKind(monthly, kind, state) +
              manualAdjustmentCount(state, staffId, month, undefined, kind)
          ),
      recentWorkdayCount: countForKind(recent, kind, state),
    };
  }
  const previousDate = facts.recentConsecutiveWorkdays[0];
  const profile = {
    counts,
    previousWorkdayAssigned: Boolean(
      previousDate &&
      matching.some(
        (record) =>
          record.date === previousDate &&
          hasCountedLatePriorityKind(record, state)
      )
    ),
    supervisorQualified: supervisorQualifiedForScope(state, staffId),
  };
  cache.staffProfiles.set(staffId, profile);
  return profile;
}

function supervisorQualifiedForScope(
  state: ScheduleGenerationFacts,
  staffId: string
): boolean {
  return state.positionRules.some(
    (rule) =>
      rule.category === "常规" &&
      latePriorityFlightInScope(
        latePriorityScopeFlights(state),
        rule.flightNo,
        state
      ) &&
      latePriorityFrequencyKinds(rule, state).includes("supervisor") &&
      rule.qualifiedStaffIds.includes(staffId)
  );
}

function supervisorRotationDeficit(
  state: ScheduleGenerationFacts,
  staffId: string,
  date: string,
  facts: ScheduleFrequencyFacts,
  cache: LatePriorityHistoryCache
): number {
  if (!supervisorQualifiedForScope(state, staffId)) return 0;
  const qualifiedIds = new Set(
    state.positionRules.flatMap((rule) =>
      rule.category === "常规" &&
      latePriorityFlightInScope(
        latePriorityScopeFlights(state),
        rule.flightNo,
        state
      ) &&
      latePriorityFrequencyKinds(rule, state).includes("supervisor")
        ? rule.qualifiedStaffIds
        : []
    )
  );
  const counts = [...qualifiedIds].map((qualifiedStaffId) =>
    currentMonthKindCount(
      state,
      qualifiedStaffId,
      date,
      "supervisor",
      facts,
      cache
    )
  );
  return Math.max(
    0,
    Math.max(0, ...counts) -
      currentMonthKindCount(state, staffId, date, "supervisor", facts, cache)
  );
}

function categoryBoundaryExcess(
  state: ScheduleGenerationFacts,
  staffId: string,
  rule: Pick<
    PositionRule,
    "qualifiedStaffIds" | "name" | "remark" | "flightNo"
  >,
  date: string,
  facts: ScheduleFrequencyFacts,
  cache: LatePriorityHistoryCache,
  assignments?: readonly Assignment[]
): Record<LatePriorityFrequencyKind, number> {
  const result = emptyBoundaryExcess();
  const eligibleIds = rule.qualifiedStaffIds.filter((qualifiedStaffId) => {
    const person = state.staff.find((item) => item.id === qualifiedStaffId);
    return person?.status === "正常" && person.staffType === "常规";
  });
  if (!eligibleIds.length) return result;
  for (const kind of latePriorityFrequencyKinds(rule, state)) {
    const creditFor = (id: string) =>
      kind === "delivery" && isTrDeliveryTarget(rule, state)
        ? trDeliveryRotationCredit(
            facts.trChargeGuideCredits,
            id,
            date,
            assignments,
            state
          )
        : 0;
    const counts = eligibleIds.map(
      (qualifiedStaffId) =>
        currentMonthKindCount(
          state,
          qualifiedStaffId,
          date,
          kind,
          facts,
          cache
        ) + creditFor(qualifiedStaffId)
    );
    const minimum = counts.length ? Math.min(...counts) : 0;
    const projected =
      currentMonthKindCount(state, staffId, date, kind, facts, cache) +
      creditFor(staffId) +
      1;
    result[kind] = Math.max(
      0,
      projected - (minimum + latePriorityAllowedDifference(kind))
    );
  }
  return result;
}

export function latePriorityFrequencyProfileForRule(
  state: ScheduleGenerationFacts,
  staffId: string,
  flight: Pick<Flight, "startTime" | "endTime"> &
    Partial<Pick<Flight, "flightNo">>,
  rule: Pick<
    PositionRule,
    "flightNo" | "category" | "name" | "remark" | "qualifiedStaffIds"
  >,
  date: string,
  facts?: ScheduleFrequencyFacts,
  assignments?: readonly Assignment[]
): LatePriorityFrequencyProfile {
  if (
    !state.settings.positionRotationEnabled ||
    !latePriorityFlightInScope(
      latePriorityScopeFlights(state),
      rule.flightNo,
      state
    ) ||
    !isLatePriorityPosition(
      rule,
      flight,
      state.settings.lateShiftEndTime,
      state
    )
  )
    return EMPTY_LATE_PRIORITY_FREQUENCY;
  const scheduleFacts =
    facts?.date === date ? facts : createScheduleFrequencyFacts(state, date);
  const cache = historyCache(state, scheduleFacts);
  const historical = historicalStaffProfile(
    state,
    staffId,
    date,
    scheduleFacts,
    cache
  );
  const creditRule = { ...rule, flightNo: flight.flightNo ?? rule.flightNo };
  const credit = isTrDeliveryTarget(creditRule, state)
    ? trDeliveryRotationCredit(
        scheduleFacts.trChargeGuideCredits,
        staffId,
        date,
        assignments,
        state
      )
    : 0;
  const counts = credit
    ? {
        ...historical.counts,
        delivery: {
          ...historical.counts.delivery,
          currentMonthCount:
            historical.counts.delivery.currentMonthCount + credit,
        },
      }
    : historical.counts;
  return {
    applies: true,
    ...(credit ? { trDeliveryRotationCredit: credit } : {}),
    targetKinds: latePriorityFrequencyKinds(rule, state),
    previousWorkdayAssigned: historical.previousWorkdayAssigned,
    supervisorQualified: historical.supervisorQualified,
    supervisorRotationDeficit: supervisorRotationDeficit(
      state,
      staffId,
      date,
      scheduleFacts,
      cache
    ),
    categoryBoundaryExcess: categoryBoundaryExcess(
      state,
      staffId,
      creditRule,
      date,
      scheduleFacts,
      cache,
      assignments
    ),
    counts,
    totalCurrentMonthCount: totalCount(counts, "currentMonthCount"),
    totalRecentWorkdayCount: totalCount(counts, "recentWorkdayCount"),
  };
}

export function isLatePriorityAssignment(
  state: ScheduleGenerationFacts,
  assignment: Assignment
): boolean {
  const rule = assignmentRule(state, assignment);
  return Boolean(
    rule &&
    assignment.status === "assigned" &&
    assignment.staffId &&
    latePriorityFlightInScope(
      latePriorityScopeFlights(state),
      assignment.flightNo,
      state
    ) &&
    isLatePriorityPosition(
      rule,
      assignment,
      state.settings.lateShiftEndTime,
      state
    )
  );
}

export function latePriorityFrequencyProfileForAssignment(
  state: ScheduleGenerationFacts,
  staffId: string,
  assignment: Assignment,
  date: string,
  facts?: ScheduleFrequencyFacts,
  assignments?: readonly Assignment[]
): LatePriorityFrequencyProfile {
  const rule = assignmentRule(state, assignment);
  if (!rule) return EMPTY_LATE_PRIORITY_FREQUENCY;
  return latePriorityFrequencyProfileForRule(
    state,
    staffId,
    assignment,
    rule,
    date,
    facts,
    assignments
  );
}

export function latePriorityFrequencyProfileWithSchedule(
  state: ScheduleGenerationFacts,
  staffId: string,
  target: Assignment,
  assignments: readonly Assignment[],
  date: string,
  facts?: ScheduleFrequencyFacts
): LatePriorityFrequencyProfile {
  const historical = latePriorityFrequencyProfileForAssignment(
    state,
    staffId,
    target,
    date,
    facts,
    assignments
  );
  if (!historical.applies) return historical;
  const current = assignments.filter(
    (assignment) =>
      assignment.staffId === staffId &&
      isLatePriorityAssignment(state, assignment)
  );
  const counts = emptyCounts(state);
  for (const kind of latePriorityKinds(state)) {
    const currentKeys = new Set(
      current.flatMap((assignment) => {
        const rule = assignmentRule(state, assignment);
        return rule &&
          latePriorityFrequencyKinds(rule, state).includes(kind) &&
          !(kind === "supervisor" && assignment.teamLeaderGapFill)
          ? [
              [
                date,
                normalizeLatePriorityFlightNumber(assignment.flightNo),
                kind,
              ].join("\u0000"),
            ]
          : [];
      })
    );
    counts[kind]! = {
      currentMonthCount:
        historical.counts[kind]!.currentMonthCount + currentKeys.size,
      recentWorkdayCount: historical.counts[kind]!.recentWorkdayCount,
    };
  }
  return {
    ...historical,
    counts,
    totalCurrentMonthCount: totalCount(counts, "currentMonthCount"),
    totalRecentWorkdayCount: totalCount(counts, "recentWorkdayCount"),
  };
}

export function compareLatePriorityAggregate(
  left: LatePriorityFrequencyProfile,
  right: LatePriorityFrequencyProfile
): number {
  if (!left.applies || !right.applies) return 0;
  return (
    Number(left.previousWorkdayAssigned) -
      Number(right.previousWorkdayAssigned) ||
    left.totalCurrentMonthCount - right.totalCurrentMonthCount ||
    left.totalRecentWorkdayCount - right.totalRecentWorkdayCount
  );
}

export function compareLatePriorityCategoryBoundary(
  left: LatePriorityFrequencyProfile,
  right: LatePriorityFrequencyProfile
): number {
  if (!left.applies || !right.applies) return 0;
  for (const kind of left.targetKinds) {
    if (!left.targetKinds.includes(kind) || !right.targetKinds.includes(kind))
      continue;
    const difference =
      left.categoryBoundaryExcess[kind]! - right.categoryBoundaryExcess[kind]!;
    if (difference) return difference;
  }
  return 0;
}

export function compareLatePriorityFrequencyForKind(
  left: LatePriorityFrequencyProfile,
  right: LatePriorityFrequencyProfile,
  kind: LatePriorityFrequencyKind
): number {
  if (
    !left.applies ||
    !right.applies ||
    !left.targetKinds.includes(kind) ||
    !right.targetKinds.includes(kind)
  )
    return 0;
  if (kind !== "supervisor") {
    const reserveDifference =
      left.supervisorRotationDeficit - right.supervisorRotationDeficit;
    if (reserveDifference) return reserveDifference;
  }
  const preserveSupervisorRelief =
    (kind === "declaration" || kind === "delivery") &&
    left.supervisorQualified !== right.supervisorQualified;
  return (
    left.categoryBoundaryExcess[kind]! - right.categoryBoundaryExcess[kind]! ||
    (preserveSupervisorRelief
      ? 0
      : left.counts[kind]!.currentMonthCount -
        right.counts[kind]!.currentMonthCount)
  );
}

export function compareLatePriorityFrequency(
  left: LatePriorityFrequencyProfile,
  right: LatePriorityFrequencyProfile
): number {
  if (!left.applies || !right.applies) return 0;
  for (const kind of left.targetKinds) {
    const difference = compareLatePriorityFrequencyForKind(left, right, kind);
    if (difference) return difference;
  }
  return 0;
}

export function latePriorityFrequencyComparisonValue(
  profile: LatePriorityFrequencyProfile,
  kind: LatePriorityFrequencyKind,
  period: keyof LatePriorityFrequencyCount
): number {
  return profile.counts[kind]![period];
}

export function isTr121NumberOne(
  flightNo: string,
  rule: Pick<PositionRule, "name" | "remark">,
  context: FlightIdentityFacts = {}
): boolean {
  return (
    flightHasSpecialRule(context, flightNo, "TR121") &&
    latePriorityFrequencyKinds(rule).includes("number-one")
  );
}

export function tr121NumberOneCurrentMonthCount(
  state: ScheduleGenerationFacts,
  staffId: string,
  date: string,
  facts?: ScheduleFrequencyFacts
): number {
  const scheduleFacts =
    facts?.date === date ? facts : createScheduleFrequencyFacts(state, date);
  const month = date.slice(0, 7);
  return Math.max(
    0,
    new Set(
      (scheduleFacts.recordsByStaffId.get(staffId) ?? [])
        .filter(
          (record) =>
            record.date < date &&
            record.date.startsWith(month) &&
            flightHasSpecialRule(
              state,
              record.flightNo,
              "TR121",
              record.date
            ) &&
            latePriorityFrequencyKinds({
              name: record.position,
              remark: record.remark,
            }).includes("number-one")
        )
        .map((record) => record.date)
    ).size + manualAdjustmentCount(state, staffId, month, "TR121", "number-one")
  );
}

export const TR121_NUMBER_ONE_MONTHLY_AUTOMATIC_LIMIT = 2;

export function exceedsTr121NumberOneAutomaticLimit(
  state: ScheduleGenerationFacts,
  staffId: string,
  flightNo: string,
  rule: Pick<PositionRule, "name" | "remark">,
  date: string,
  facts?: ScheduleFrequencyFacts
): boolean {
  return (
    isTr121NumberOne(flightNo, rule, state) &&
    tr121NumberOneCurrentMonthCount(state, staffId, date, facts) >=
      TR121_NUMBER_ONE_MONTHLY_AUTOMATIC_LIMIT
  );
}
