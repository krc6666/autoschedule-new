import { html, nothing } from "lit";
import type { AppState } from "../../model";
import type { ApplicationDialog } from "../../app/application-view-state";
import {
  temporaryDesignationTasks,
  temporaryDesignationCandidates,
  temporaryDesignationStatuses,
} from "../../domain/reviews/temporary-designation-preview";
import { dispatchUiCommand } from "../events/ui-command";
import { LightDomElement } from "./light-dom-element";

type Dialog = Extract<ApplicationDialog, { kind: "temporary-designations" }>;
export class TemporaryDesignationDialogElement extends LightDomElement {
  static override properties = {
    model: { attribute: false },
    dialog: { attribute: false },
    selectedTaskKey: { state: true },
    selectedStaffId: { state: true },
  };
  model!: AppState;
  dialog!: Dialog;
  private selectedTaskKey = "";
  private selectedStaffId = "";

  protected override render() {
    const { dialog, model } = this;
    const tasks = temporaryDesignationTasks(model);
    const task = tasks.find((t) => t.key === this.selectedTaskKey);
    const people = task ? temporaryDesignationCandidates(model, task) : [];
    const result = dialog.preview?.result;
    const statuses = temporaryDesignationStatuses(
      model,
      dialog.requests,
      result?.assignments ?? []
    );
    const missing = statuses.filter((s) => !s.fulfilled).length;
    return html` <div class="modal-body">
        <p>
          仅用于 ${dialog.date} 的本次排班，不自动沿用其他日期。资质等硬限制及
          KE166 特殊保障继续保留。
        </p>
        <fieldset ?disabled=${dialog.planning}>
          <div class="row g-2 align-items-end">
            <label class="col-sm-6"
              >选择岗位
              <select
                class="form-select form-select-sm"
                aria-label="选择岗位"
                .value=${this.selectedTaskKey}
                @change=${(event: Event) => {
                  this.selectedTaskKey = (
                    event.target as HTMLSelectElement
                  ).value;
                  this.selectedStaffId = "";
                }}
              >
                <option value="">请选择当天航班与岗位</option>
                ${tasks.map((t) => html`<option value=${t.key}>${t.flight.flightNo} / ${t.rule.name}${t.rule.remark ? `（${t.rule.remark}）` : ""} ${t.flight.startTime}–${t.flight.endTime}</option>`)}
              </select>
            </label>
            <label class="col-sm-4"
              >指定人员
              <select
                class="form-select form-select-sm"
                aria-label="指定人员"
                .value=${this.selectedStaffId}
                @change=${(event: Event) => {
                  this.selectedStaffId = (
                    event.target as HTMLSelectElement
                  ).value;
                }}
              >
                <option value="">
                  ${task && !people.length ? "暂无符合资质和状态的人员" : "请选择合格人员"}
                </option>
                ${people.map((p) => html`<option value=${p.id}>${p.name}</option>`)}
              </select>
            </label>
            <div class="col-sm-2">
              <button
                class="btn btn-sm btn-outline-primary"
                type="button"
                ?disabled=${!task || !people.some((p) => p.id === this.selectedStaffId)}
                @click=${() => {
                  if (!task) return;
                  dispatchUiCommand(this, {
                    type: "set-temporary-designation",
                    request: {
                      flightId: task.flight.id,
                      positionRuleId: task.rule.id,
                      staffId: this.selectedStaffId,
                    },
                  });
                  this.selectedTaskKey = "";
                  this.selectedStaffId = "";
                }}
              >
                增加岗位
              </button>
            </div>
          </div>
          <p class="small text-secondary mt-2">
            只列当天已启用的自动岗位。添加指定不会修改资质名单；组合冲突和工时在整体排班时检查。
          </p>
          ${
            dialog.requests.length
              ? html`<ul class="list-group my-3">
                  ${statuses.map(
                    (s) =>
                      html`<li
                        class="list-group-item d-flex justify-content-between align-items-start gap-2"
                      >
                        <div>
                          ${s.flightNo} / ${s.position} → ${s.staffName}
                          ${result ? html`<div class=${s.fulfilled ? "small text-success" : "small text-warning-emphasis"}>${s.fulfilled ? "已落实" : "未落实"}${s.reasons.map((reason) => html`<div>${reason}</div>`)}</div>` : nothing}
                        </div>
                        <button
                          type="button"
                          class="btn btn-sm btn-outline-secondary"
                          @click=${() => dispatchUiCommand(this, { type: "remove-temporary-designation", flightId: s.flightId, positionRuleId: s.positionRuleId })}
                        >
                          删除
                        </button>
                      </li>`
                  )}
                </ul>`
              : html`<p class="text-secondary my-3">尚未增加指定岗位。</p>`
          }
        </fieldset>
        ${dialog.planning ? html`<p role="status">正在围绕指定人员重新安排当天班表…</p>` : nothing}
        ${dialog.error ? html`<p class="alert alert-warning" role="alert">${dialog.error}</p>` : nothing}
        ${
          result
            ? html`
                <h3 class="fs-6">排班预览</h3>
                <p>
                  已落实 ${statuses.length - missing} / ${statuses.length}
                  条指定；${result.unfilledCount}
                  个常规岗位待补位。确认采用前，原班表保持不变。
                </p>
                <div class="table-responsive">
                  <table class="table table-sm align-middle">
                    <thead>
                      <tr>
                        <th>航班</th>
                        <th>岗位</th>
                        <th>原人员</th>
                        <th>预览人员</th>
                        <th>工时</th>
                        <th>疲劳</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${result.assignments.map((row) => {
                        const original = model.assignments.find(
                          (a) =>
                            a.flightId === row.flightId &&
                            a.positionRuleId === row.positionRuleId &&
                            a.position === row.position
                        );
                        return html`<tr
                          class=${original?.staffId !== row.staffId ? "table-primary" : ""}
                        >
                          <td>${row.flightNo}</td>
                          <td>
                            ${row.position}${row.remark ? `（${row.remark}）` : ""}
                          </td>
                          <td>${original?.staffName || "—"}</td>
                          <td>
                            ${row.staffName || (row.status === "unfilled" ? "待补位" : "—")}
                          </td>
                          <td>${row.workHours}</td>
                          <td>${row.fatiguePoints}</td>
                        </tr>`;
                      })}
                    </tbody>
                  </table>
                </div>
                ${
                  result.warnings.length
                    ? html`<details>
                        <summary>
                          查看排班提醒（${result.warnings.length}）
                        </summary>
                        <ul>
                          ${result.warnings.map((w) => html`<li>${w}</li>`)}
                        </ul>
                      </details>`
                    : nothing
                }
              `
            : nothing
        }
      </div>
      <div class="modal-footer">
        <button
          type="button"
          class="btn btn-sm btn-outline-secondary"
          @click=${() => dispatchUiCommand(this, { type: "close-dialog" })}
        >
          关闭
        </button>
        <button
          type="button"
          class="btn btn-sm btn-outline-primary"
          ?disabled=${dialog.planning || !dialog.requests.length}
          @click=${() => dispatchUiCommand(this, { type: "preview-temporary-designations" })}
        >
          ${result ? "重新预览" : "生成预览"}
        </button>
        ${result ? html`<button type="button" class="btn btn-sm btn-primary" ?disabled=${dialog.planning} @click=${() => dispatchUiCommand(this, { type: "apply-temporary-designations" })}>${missing ? `采用预览（${missing}条指定未落实）` : "采用此预览"}</button>` : nothing}
      </div>`;
  }
}
customElements.define(
  "autoschedule-temporary-designation-dialog",
  TemporaryDesignationDialogElement
);
