import type {
  ApplicationContext,
  UiCommandController,
} from "../application-context";
import type { ApplicationDialog } from "../application-view-state";
import type { UiCommand } from "../../ui/events/ui-command";
import {
  temporaryDesignationTasks,
  temporaryDesignationCandidates,
} from "../../domain/reviews/temporary-designation-preview";
import { normalizeTemporaryDesignations } from "../../domain/rules/temporary-designations";
import { fnv64Fingerprint } from "../../domain/rules/schedule-rule-fingerprint";
import { installGeneratedSchedule } from "../../domain/kernel/schedule-lifecycle";
import { presentScheduleFailure } from "../schedule-failure-presentation";

type Dialog = Extract<ApplicationDialog, { kind: "temporary-designations" }>;

export class TemporaryDesignationController implements UiCommandController {
  constructor(private readonly context: ApplicationContext) {}
  private fingerprint(dialog: Dialog): string {
    const view = this.context.view();
    return fnv64Fingerprint(
      {
        model: this.context.model(),
        date: view.date,
        halfRestStaffIds: view.halfRestStaffIds,
        halfRestModes: view.halfRestModes,
        requests: dialog.requests,
      },
      "temporary-preview-v1"
    );
  }
  private current(dialog: Dialog): boolean {
    return (
      dialog.date === this.context.view().date &&
      dialog.groupId === this.context.model().activeGroupId
    );
  }
  async handle(command: UiCommand): Promise<boolean> {
    if (command.type === "open-temporary-designations") {
      this.context.updateView({
        dialog: {
          kind: "temporary-designations",
          date: this.context.view().date,
          groupId: this.context.model().activeGroupId,
          requests: [],
          planning: false,
          error: "",
          preview: null,
        },
      });
      return true;
    }
    if (
      ![
        "set-temporary-designation",
        "remove-temporary-designation",
        "preview-temporary-designations",
        "apply-temporary-designations",
      ].includes(command.type)
    )
      return false;
    const dialog = this.context.view().dialog;
    if (dialog?.kind !== "temporary-designations") return true;
    if (!this.current(dialog)) {
      this.context.updateView({ dialog: null });
      this.context.toast("日期或班组已变化，请重新打开当天临时指定", "warning");
      return true;
    }
    if (command.type === "set-temporary-designation") {
      const { request } = command;
      const state = this.context.model();
      const task = temporaryDesignationTasks(state).find(
        (t) =>
          t.flight.id === request.flightId &&
          t.rule.id === request.positionRuleId
      );
      if (
        !task ||
        !temporaryDesignationCandidates(state, task).some(
          (p) => p.id === request.staffId
        )
      ) {
        this.context.toast(
          "该岗位或人员不满足当前资质、状态等条件，请重新选择",
          "warning"
        );
        return true;
      }
      const requests = normalizeTemporaryDesignations({
        date: dialog.date,
        assignments: [
          ...dialog.requests.filter(
            (r) =>
              r.flightId !== request.flightId ||
              r.positionRuleId !== request.positionRuleId
          ),
          request,
        ],
      })!.assignments;
      if (JSON.stringify(requests) !== JSON.stringify(dialog.requests))
        this.context.updateView({
          dialog: {
            ...dialog,
            requests: [...requests],
            preview: null,
            error: "",
          },
        });
    }
    if (command.type === "remove-temporary-designation")
      this.context.updateView({
        dialog: {
          ...dialog,
          requests: dialog.requests.filter(
            (r) =>
              r.flightId !== command.flightId ||
              r.positionRuleId !== command.positionRuleId
          ),
          preview: null,
          error: "",
        },
      });
    if (command.type === "preview-temporary-designations")
      await this.preview(dialog);
    if (command.type === "apply-temporary-designations") this.apply(dialog);
    return true;
  }
  private async preview(dialog: Dialog): Promise<void> {
    if (!dialog.requests.length)
      return this.context.toast("请先增加至少一个指定岗位", "warning");
    const fingerprint = this.fingerprint(dialog);
    this.context.updateView({
      dialog: { ...dialog, planning: true, preview: null, error: "" },
    });
    const state = structuredClone(this.context.model());
    state.assignments = [];
    state.activeScheduleDate = null;
    try {
      const view = this.context.view();
      const outcome = await this.context.scheduleRunner.calculate(
        state,
        dialog.date,
        {
          halfRestStaffIds: view.halfRestStaffIds,
          halfRestModes: view.halfRestModes,
          temporaryDesignations: {
            date: dialog.date,
            assignments: dialog.requests,
          },
        }
      );
      const active = this.context.view().dialog;
      if (active?.kind !== "temporary-designations") return;
      if (!this.current(dialog) || this.fingerprint(dialog) !== fingerprint) {
        this.context.updateView({
          dialog: {
            ...active,
            planning: false,
            preview: null,
            error: "计算期间资料已变化，请重新打开并预览。",
          },
        });
        return;
      }
      this.context.updateView({
        dialog: {
          ...dialog,
          planning: false,
          preview:
            outcome.kind === "stopped-without-result"
              ? null
              : { fingerprint, result: outcome.result },
          error:
            outcome.kind === "stopped-without-result"
              ? "排班已停止，原班表保持不变，可以调整后重新预览。"
              : "",
        },
      });
    } catch (error) {
      if (
        this.context.view().dialog?.kind === "temporary-designations" &&
        this.current(dialog)
      )
        this.context.updateView({
          dialog: {
            ...dialog,
            planning: false,
            preview: null,
            error: `${presentScheduleFailure(error).summary}，原班表保持不变。`,
          },
        });
    }
  }
  private apply(dialog: Dialog): void {
    if (!dialog.preview) return;
    if (this.fingerprint(dialog) !== dialog.preview.fingerprint) {
      this.context.updateView({
        dialog: {
          ...dialog,
          preview: null,
          error: "班表、人员或规则已变化，请重新预览后采用。",
        },
      });
      return;
    }
    const state = structuredClone(this.context.model());
    installGeneratedSchedule(state, dialog.date, dialog.preview.result);
    this.context.store.getState().replaceModel(state);
    this.context.updateView({ dialog: null, section: "schedule" });
    this.context.commit("已采用当天临时指定的排班预览");
  }
}
