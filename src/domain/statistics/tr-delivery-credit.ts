import type { Assignment, HistoryRecord } from "../../model";
import {
  airlineCode,
  normalizedRotationPosition,
} from "../rules/airline-rotation";
import { normalizedPolicyValue } from "../reviews/schedule-protection";
import {
  flightIdentities,
  type FlightIdentityFacts,
} from "../flights/flight-identities";

export interface TrChargeGuideMonth {
  dates: readonly string[];
  credit: number;
}

export function isTrDeliveryTarget(
  target: { flightNo: string; name: string; remark: string },
  context: FlightIdentityFacts = {}
): boolean {
  const isTr =
    airlineCode(target.flightNo) === "TR" ||
    (target.flightNo.startsWith("@") &&
      flightIdentities(context).some(
        (identity) =>
          `@${identity.id}`.toUpperCase() === target.flightNo.toUpperCase() &&
          identity.aliases.some((alias) => airlineCode(alias.flightNo) === "TR")
      ));
  return (
    isTr && normalizedRotationPosition(target.name, target.remark) === "送资料"
  );
}

/** Final actual events only: current schedule replaces the entire archived date.
 * No qualification, manual count baseline, rotation ledger or workload is inferred.
 */
export function trChargeGuideMonthFacts(
  history: readonly HistoryRecord[],
  month: string,
  current?: { date: string; assignments: readonly Assignment[] }
): ReadonlyMap<string, TrChargeGuideMonth> {
  const byStaff = new Map<string, Map<string, string>>();
  const add = (record: {
    date: string;
    flightNo: string;
    position: string;
    staffId: string | null;
  }) => {
    if (
      !record.staffId ||
      record.date.slice(0, 7) !== month ||
      airlineCode(record.flightNo) !== "TR" ||
      normalizedPolicyValue(record.position).replaceAll(/\s+/g, "") !==
        "收费/引导"
    )
      return;
    const events = byStaff.get(record.staffId) ?? new Map<string, string>();
    events.set(
      [
        record.date,
        normalizedPolicyValue(record.flightNo).replaceAll(/\s+/g, ""),
        "收费/引导",
      ].join("\u0000"),
      record.date
    );
    byStaff.set(record.staffId, events);
  };
  for (const record of history) {
    if (record.date !== current?.date) add(record);
  }
  for (const assignment of current?.assignments ?? []) {
    if (assignment.status === "assigned")
      add({ ...assignment, date: current!.date });
  }
  return new Map(
    [...byStaff].map(([id, events]) => {
      const dates = [...events.values()].sort();
      return [id, { dates, credit: Math.floor(dates.length / 2) }];
    })
  );
}

/** Historical comparison excludes the target date; explicit live assignments
 * belong to that date and supersede any archived copy of it.
 */
export function trDeliveryRotationCredit(
  facts: ReadonlyMap<string, TrChargeGuideMonth>,
  staffId: string,
  date: string,
  assignments?: readonly Assignment[]
): number {
  if (!assignments?.length) return facts.get(staffId)?.credit ?? 0;
  const current = trChargeGuideMonthFacts([], date.slice(0, 7), {
    date,
    assignments,
  });
  return Math.floor(
    ((facts.get(staffId)?.dates.length ?? 0) +
      (current.get(staffId)?.dates.length ?? 0)) /
      2
  );
}
