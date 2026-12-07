import type { Staff } from "../../model";
import {
  baselineStaffId,
  hasQualificationOverride,
  monthlyCountRecords,
} from "./manual-count-evidence";
import {
  ordinaryPriorityConfigurationKey,
  ordinaryPriorityPositionKey,
} from "../reviews/position-rotation-policy";
import type { SchedulingFacts } from "../shared/scheduling-facts";
import {
  isTrDeliveryTarget,
  trChargeGuideMonthFacts,
} from "./tr-delivery-credit";

export interface OrdinaryPriorityStatisticsRow {
  staff: Staff;
  airlineCode: string;
  position: string;
  qualified: boolean;
  actualCount: number;
  manualCorrection: number;
  effectiveCount: number;
  dates: string[];
  trChargeGuideDates?: readonly string[];
  qualificationOverrideCount: number;
  qualificationUnrecordedCount: number;
}

export function buildOrdinaryPriorityStatistics(
  state: SchedulingFacts,
  date: string
): OrdinaryPriorityStatisticsRow[] {
  const month = date.slice(0, 7);
  const rows: OrdinaryPriorityStatisticsRow[] = [];
  const monthRecords = monthlyCountRecords(state, date);
  const chargeGuide = trChargeGuideMonthFacts(
    state.history,
    month,
    state.activeScheduleDate?.startsWith(month) && state.assignments.length
      ? { date: state.activeScheduleDate, assignments: state.assignments }
      : undefined,
    state
  );
  for (const item of state.settings.ordinaryPriorityPositions) {
    const configuredKey = ordinaryPriorityConfigurationKey(
      item.airlineCode,
      item.position
    );
    const qualifiedStaffIds = new Set(
      state.positionRules
        .filter(
          (rule) =>
            ordinaryPriorityPositionKey(
              rule.flightNo,
              rule.name,
              rule.remark
            ) === configuredKey
        )
        .flatMap((rule) => rule.qualifiedStaffIds)
    );
    const records = monthRecords.filter(
      (record) =>
        ordinaryPriorityPositionKey(
          record.flightNo,
          record.position,
          record.assignmentRemarks?.remark ?? record.remark
        ) === configuredKey
    );
    for (const staff of state.staff.filter(
      (person) => person.staffType === "常规"
    )) {
      const actual = records.filter(
        (r) => baselineStaffId(r) === staff.id
      ).length;
      const finalRecords = records.filter((r) => r.staffId === staff.id);
      const manualCorrection =
        finalRecords.length -
        actual +
        (state.ordinaryPriorityFrequencyAdjustments ?? [])
          .filter(
            (adjustment) =>
              adjustment.month === month &&
              adjustment.staffId === staff.id &&
              ordinaryPriorityConfigurationKey(
                adjustment.airlineCode,
                adjustment.position
              ) === configuredKey
          )
          .reduce(
            (sum, adjustment) =>
              sum + adjustment.delta + (adjustment.resetBaseline ?? 0),
            0
          );
      rows.push({
        staff,
        airlineCode: item.airlineCode,
        position: item.position,
        qualified: staff.status === "正常" && qualifiedStaffIds.has(staff.id),
        actualCount: actual,
        manualCorrection,
        effectiveCount: Math.max(0, actual + manualCorrection),
        dates: finalRecords.map((record) => record.date),
        ...(chargeGuide.has(staff.id) &&
        state.positionRules.some(
          (rule) =>
            ordinaryPriorityPositionKey(
              rule.flightNo,
              rule.name,
              rule.remark
            ) === configuredKey && isTrDeliveryTarget(rule, state)
        )
          ? { trChargeGuideDates: chargeGuide.get(staff.id)?.dates ?? [] }
          : {}),
        qualificationOverrideCount: finalRecords.filter(
          hasQualificationOverride
        ).length,
        qualificationUnrecordedCount: finalRecords.filter(
          (r) => !r.countBaseline && !r.manualOverrideWarnings
        ).length,
      });
    }
  }
  return rows;
}
