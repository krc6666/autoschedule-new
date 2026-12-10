import { html } from "lit";

import type { AppState } from "../../model";
import type { HalfRestMode } from "../../domain/shared/schedule-run-preferences";
import { dispatchUiCommand } from "../events/ui-command";
import { LightDomElement } from "./light-dom-element";
import "./half-rest-selector";

export class ScheduleToolbarElement extends LightDomElement {
  static override properties = {
    model: { attribute: false },
    date: { type: String },
    zoom: { type: Number },
    cellSize: { type: Number },
    previousScheduleDate: { type: String },
    previousScheduleVisible: { type: Boolean },
    halfRestStaffIds: { attribute: false },
    halfRestModes: { attribute: false },
    historyEditDate: { attribute: false },
  };
  model!: AppState;
  date = "";
  zoom = 1;
  cellSize = 1;
  previousScheduleDate = "";
  previousScheduleVisible = false;
  halfRestStaffIds: string[] = [];
  halfRestModes: Record<string, HalfRestMode> = {};
  historyEditDate: string | null = null;

  protected override render() {
    return html`<section class="toolbar-band schedule-toolbar">
      <div class="d-flex gap-1 flex-wrap">
        ${
          this.historyEditDate === this.date
            ? html`<button
                  class="btn btn-sm btn-success"
                  type="button"
                  @click=${() => dispatchUiCommand(this, { type: "save-history-edit" })}
                >
                  <i class="bi bi-check2 me-1"></i>保存并更新历史
                </button>
                <button
                  class="btn btn-sm btn-outline-secondary"
                  type="button"
                  @click=${() => dispatchUiCommand(this, { type: "cancel-history-edit" })}
                >
                  <i class="bi bi-x-lg me-1"></i>取消编辑
                </button>`
            : null
        }
        ${this.command("arrow-repeat", "重新排班", "open-reschedule-flight-picker", "btn-primary")}
        ${this.historyEditDate === this.date ? null : this.command("person-check", "当天临时指定", "open-temporary-designations", "btn-outline-primary")}
        ${
          this.historyEditDate === this.date
            ? null
            : this.command(
                "person-fill-add",
                "分队长补差",
                "open-team-leader-gap-fill",
                "btn-outline-primary"
              )
        }
        ${this.historyEditDate === this.date ? null : this.command("calendar2-plus", "归档并排后天", "archive-next-duty-day", "btn-success")}
        ${this.command("file-earmark-excel", "导出结果", "export-schedule", "btn-outline-success")}
        ${this.historyEditDate === this.date ? null : this.command("archive", "仅归档", "archive-schedule", "btn-outline-secondary")}
        ${this.previousScheduleCommand()}
        ${this.iconCommand("x-circle", "清空全部人员", "clear-schedule", "btn-outline-danger")}
      </div>
      <div class="schedule-toolbar-meta">
        <autoschedule-half-rest-selector
          .model=${this.model}
          .selectedStaffIds=${this.halfRestStaffIds}
          .selectedModes=${this.halfRestModes}
        ></autoschedule-half-rest-selector>
        <details class="schedule-display-settings">
          <summary class="btn btn-sm btn-outline-secondary">显示</summary>
          <div class="schedule-display-settings-body">
            <div
              class="schedule-size-control"
              role="group"
              aria-label="表格缩放"
            >
              <span>表格缩放</span>
              ${this.zoomButton("zoom-out", "缩小排班表", this.zoom - 0.1, this.zoom <= 0.7)}
              <output aria-label="当前表格比例"
                >${Math.round(this.zoom * 100)}%</output
              >
              ${this.zoomButton("arrow-counterclockwise", "恢复 100%", 1, false)}
              ${this.zoomButton("zoom-in", "放大排班表", this.zoom + 0.1, this.zoom >= 1.6)}
            </div>
            <div
              class="schedule-size-control"
              role="group"
              aria-label="格内大小"
            >
              <span>格内大小</span>
              ${this.cellSizeButton("dash", "格内缩小", this.cellSize - 0.1, this.cellSize <= 0.8)}
              <output aria-label="当前格内大小"
                >${Math.round(this.cellSize * 100)}%</output
              >
              ${this.cellSizeButton("arrow-counterclockwise", "格内恢复100%", 1, false)}
              ${this.cellSizeButton("plus", "格内放大", this.cellSize + 0.1, this.cellSize >= 1.3)}
            </div>
          </div>
        </details>
        <label
          class="form-check form-switch admin-support-switch"
          title="切换后会按当前模式重新排班"
        >
          <input
            class="form-check-input"
            type="checkbox"
            .checked=${this.model.settings.adminSupportEnabled}
            @change=${this.toggleAdministrativeMode}
          />
          <span class="form-check-label">是否启用行政支援模式</span>
        </label>
        <span class="small text-secondary">${this.date}</span>
      </div>
    </section>`;
  }

  private command(
    icon: string,
    label: string,
    type:
      | "generate-schedule"
      | "open-temporary-designations"
      | "open-reschedule-flight-picker"
      | "open-team-leader-gap-fill"
      | "archive-next-duty-day"
      | "export-schedule"
      | "archive-schedule",
    style: string
  ) {
    return html`<button
      class="btn btn-sm ${style}"
      type="button"
      @click=${() => dispatchUiCommand(this, { type })}
    >
      <i class="bi bi-${icon} me-1"></i>${label}
    </button>`;
  }

  private iconCommand(
    icon: string,
    label: string,
    type: "clear-schedule",
    style = "btn-outline-primary"
  ) {
    return html`<button
      class="btn btn-sm ${style} icon-btn"
      type="button"
      title=${label}
      aria-label=${label}
      @click=${() => dispatchUiCommand(this, { type })}
    >
      <i class="bi bi-${icon}"></i>
    </button>`;
  }

  private previousScheduleCommand() {
    const available = Boolean(this.previousScheduleDate);
    const label = !available
      ? "暂无上一班记录"
      : this.previousScheduleVisible
        ? "收起上一班"
        : "对比上一班";
    return html`<button
      class="btn btn-sm btn-outline-secondary"
      type="button"
      title=${available ? `${this.previousScheduleDate} 已归档班表` : "当前日期之前没有已归档班表"}
      ?disabled=${!available}
      @click=${this.togglePreviousSchedule}
    >
      <i class="bi bi-layout-split me-1"></i>${label}
    </button>`;
  }

  private zoomButton(
    icon: string,
    label: string,
    value: number,
    disabled: boolean
  ) {
    return html`<button
      class="btn btn-sm icon-btn"
      type="button"
      title=${label}
      aria-label=${label}
      ?disabled=${disabled}
      @click=${() => dispatchUiCommand(this, { type: "set-schedule-zoom", value })}
    >
      <i class="bi bi-${icon}"></i>
    </button>`;
  }

  private cellSizeButton(
    icon: string,
    label: string,
    value: number,
    disabled: boolean
  ) {
    return html`<button
      class="btn btn-sm icon-btn"
      type="button"
      title=${label}
      aria-label=${label}
      ?disabled=${disabled}
      @click=${() => dispatchUiCommand(this, { type: "set-schedule-cell-size", value })}
    >
      <i class="bi bi-${icon}"></i>
    </button>`;
  }

  private toggleAdministrativeMode(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    const enabled = input.checked;
    input.checked = this.model.settings.adminSupportEnabled;
    dispatchUiCommand(this, {
      type: "toggle-administrative-mode",
      enabled,
    });
  }

  private togglePreviousSchedule(): void {
    this.dispatchEvent(
      new Event("autoschedule-toggle-previous-schedule", {
        bubbles: true,
        composed: true,
      })
    );
  }
}

customElements.define("autoschedule-schedule-toolbar", ScheduleToolbarElement);

declare global {
  interface HTMLElementTagNameMap {
    "autoschedule-schedule-toolbar": ScheduleToolbarElement;
  }
}
