import { html } from "lit";
import { styleMap } from "lit/directives/style-map.js";

import { assignmentRule } from "../../domain/flights/schedule-position-rules";
import {
  isKe166MobileSupervisor,
  meetsPassengerThreshold,
} from "../../domain/flights/schedule-tasks";
import { isHalfRestWarning } from "../../domain/rules/half-rest";
import type { AppState, Assignment } from "../../model";
import { visiblePositionRemark } from "../../utils";
import type {
  ScheduleFlightGroup,
  SchedulePageModel,
} from "../projections/schedule-page-model";
import { dispatchUiCommand } from "../events/ui-command";
import { LightDomElement } from "./light-dom-element";

const CELL_WARNING_HOVER_DELAY_MS = 2000;

interface DragPayload {
  staffId?: string;
  assignmentId?: string;
}

export class ScheduleGridElement extends LightDomElement {
  static override properties = {
    model: { attribute: false },
    view: { attribute: false },
    hoveredStaffId: { type: String },
  };
  model!: AppState;
  view!: SchedulePageModel;
  hoveredStaffId = "";
  private readonly temporaryDrafts = new Map<
    string,
    { position: string; staffName: string }
  >();
  private warningCell: HTMLElement | null = null;
  private warningTimer: ReturnType<typeof setTimeout> | undefined;
  private candidateAssignmentId: string | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.ownerDocument.addEventListener(
      "click",
      this.outsideCandidateClick,
      true
    );
  }

  override disconnectedCallback(): void {
    this.hideCellWarning();
    super.disconnectedCallback();
    this.ownerDocument.removeEventListener(
      "click",
      this.outsideCandidateClick,
      true
    );
    this.candidateAssignmentId = null;
    this.requestUpdate();
  }

  private readonly outsideCandidateClick = (event: MouseEvent): void => {
    if (this.candidateAssignmentId === null) return;
    const inside = event
      .composedPath()
      .some(
        (node) =>
          node instanceof Element &&
          this.contains(node) &&
          (node.classList.contains("schedule-candidate-menu") ||
            node.getAttribute("data-candidate-assignment-id") ===
              this.candidateAssignmentId)
      );
    if (inside) return;
    this.candidateAssignmentId = null;
    this.requestUpdate();
  };

  protected override render() {
    const groups = this.view.groups;
    return html`<div class="table-responsive schedule-board">
      <table
        class="table table-sm table-bordered align-middle mb-0 schedule-grid-table"
        style=${styleMap(this.view.tableStyles)}
      >
        <colgroup>
          ${groups.flatMap(() => [html`<col class="schedule-position-column" />`, html`<col class="schedule-person-column" />`])}
        </colgroup>
        <thead>
          <tr>
            ${groups.map(
              ({ flight }) =>
                html`<th scope="col" colspan="2">
                  <div class="schedule-flight-head">
                    <div>
                      <strong>${flight.flightNo}</strong
                      ><span>${flight.startTime}–${flight.endTime}</span
                      >${flight.remark ? html`<small>${flight.remark}</small>` : null}
                    </div>
                  </div>
                </th>`
            )}
          </tr>
          <tr class="schedule-subhead-row">
            ${groups.flatMap(() => [html`<th scope="col" class="schedule-subhead-position">岗位</th>`, html`<th scope="col" class="schedule-subhead-person">人员</th>`])}
          </tr>
        </thead>
        <tbody>
          ${Array.from(
            { length: this.view.primaryRowCount },
            (_, rowIndex) =>
              html`<tr>
                ${groups.map((group) => this.cells(group, group.primary[rowIndex], "primary", rowIndex))}
              </tr>`
          )}
          <tr class="schedule-divider-row">
            ${groups.map(
              () =>
                html`<td colspan="2">
                  <div class="support-divider"><span>引导岗位</span></div>
                </td>`
            )}
          </tr>
          ${Array.from(
            { length: this.view.bottomRowCount },
            (_, rowIndex) =>
              html`<tr>
                ${groups.map((group) => this.cells(group, group.bottom[rowIndex], "bottom", rowIndex))}
              </tr>`
          )}
        </tbody>
      </table>
      <datalist id="schedule-staff-names">
        ${this.model.staff.filter((person) => person.status === "正常" && (this.model.settings.adminSupportEnabled || person.staffType !== "行政支援")).map((person) => html`<option .value=${person.name}></option>`)}
      </datalist>
      ${groups.map((group) => html`<datalist id=${group.guideListId}>${group.guideCandidates.map((person) => html`<option .value=${person.name}></option>`)}</datalist>`)}
    </div>`;
  }

  private cells(
    group: ScheduleFlightGroup,
    assignment: Assignment | undefined,
    layoutGroup: "primary" | "bottom",
    layoutIndex: number
  ) {
    return assignment
      ? this.assignmentCells(assignment, group.guideListId)
      : this.emptyCells(group.flight.id, layoutGroup, layoutIndex);
  }

  private assignmentCells(assignment: Assignment, guideListId: string) {
    const rule = assignmentRule(this.model, assignment);
    const flight = this.model.flights.find(
      (item) => item.id === assignment.flightId
    );
    const temporary = !rule && Boolean(assignment.layoutGroup);
    const guide = rule?.category === "引导";
    const administrative = rule?.category === "行政支援";
    const diversion = rule?.category === "分流";
    const auxiliary = administrative || !rule;
    const earlyDepartureLast = this.view.earlyDepartureLastAssignmentIds.has(
      assignment.id
    );
    const warning =
      assignment.decisionTrace?.find(
        (decision) =>
          decision.ruleId === "position-rotation" &&
          decision.outcome === "fallback" &&
          decision.message.includes("\n")
      ) ??
      assignment.decisionTrace?.find(
        (decision) =>
          decision.outcome === "fallback" &&
          decision.ruleId !== "cross-workday-load"
      );
    const manualWarning = assignment.manualOverrideWarnings?.[0];
    const halfRestUnfilled =
      assignment.status === "unfilled" &&
      assignment.systemNotes?.some(isHalfRestWarning);
    const ke166Unfilled =
      assignment.status === "unfilled" &&
      Boolean(
        flight && rule && isKe166MobileSupervisor(flight, rule, this.model)
      );
    const timeConflict = this.view.timeConflictAssignmentIds.has(assignment.id);
    const belowPassengerThreshold = Boolean(
      flight && rule && !meetsPassengerThreshold(flight, rule)
    );
    const visiblyUnfilled =
      !assignment.staffName &&
      (!belowPassengerThreshold ||
        halfRestUnfilled ||
        ke166Unfilled ||
        Boolean(warning) ||
        Boolean(manualWarning));
    const stateClasses = [
      this.hoveredStaffId && assignment.staffId === this.hoveredStaffId
        ? "is-person-hovered"
        : "",
      assignment.staffName
        ? "is-assigned"
        : visiblyUnfilled
          ? "is-unfilled"
          : "",
      guide ? "is-guide" : "",
      administrative ? "is-admin-support" : "",
      diversion ? "is-diversion" : "",
      warning ? "is-soft-rule-warning" : "",
      manualWarning ? "is-manual-override-warning" : "",
      timeConflict ? "is-time-conflict" : "",
      halfRestUnfilled ? "is-half-rest-unfilled" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const personStateClasses = [
      stateClasses,
      earlyDepartureLast ? "is-early-departure-last" : "",
      ke166Unfilled ? "is-ke166-unfilled" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const remark = visiblePositionRemark(assignment.remark);
    return [
      html`<td class="schedule-grid-slot schedule-position-slot">
        <article class="schedule-cell schedule-position-cell ${stateClasses}">
          <div class="position-code-row">
            ${
              temporary
                ? html`<input
                    class="schedule-position-input"
                    .value=${assignment.position}
                    aria-label="临时岗位名称"
                    @change=${(event: Event) => this.updateAssignment(assignment.id, "position", event)}
                  />`
                : html`<button
                    class="schedule-position schedule-position-button"
                    type="button"
                    title=${assignment.position + " · 查看可用人员"}
                    aria-label="查看${assignment.position}可用人员"
                    data-candidate-assignment-id=${assignment.id}
                    @click=${() => this.toggleCandidates(assignment.id)}
                  >
                    ${guide ? html`<span class="guide-tag">引</span>` : administrative ? html`<span class="admin-support-tag">行</span>` : diversion ? html`<span class="diversion-tag">流</span>` : null}${assignment.position}
                  </button>`
            }
            <button
              type="button"
              class="schedule-candidate-trigger icon-btn position-action"
              title="查看当前合格空闲人员"
              aria-label="查看${assignment.position}当前合格空闲人员"
              data-candidate-assignment-id=${assignment.id}
              @click=${() => this.toggleCandidates(assignment.id)}
            >
              <i class="bi bi-person-plus" aria-hidden="true"></i>
            </button>
          </div>
          ${
            remark
              ? html`<div class="position-remark-row">
                  <span class="position-remark" title=${remark}>${remark}</span>
                </div>`
              : null
          }
        </article>
      </td>`,
      html`<td class="schedule-grid-slot schedule-person-slot">
        <article
          class="schedule-cell schedule-person-cell ${personStateClasses}"
          data-assignment-id=${assignment.id}
          title=${earlyDepartureLast ? "今日提前下班人员的最后岗位" : ""}
          @dragover=${(event: DragEvent) => {
            event.preventDefault();
            this.hideCellWarning();
          }}
          @drop=${(event: DragEvent) => this.drop(event, assignment.id)}
          @pointerenter=${(event: PointerEvent) => {
            this.pointerTarget(assignment.id);
            if (
              (manualWarning || warning) &&
              event.buttons === 0 &&
              event.pointerType !== "touch"
            ) {
              this.scheduleCellWarning(event.currentTarget as HTMLElement);
            }
          }}
          @pointerleave=${this.hideCellWarning}
          @pointercancel=${this.hideCellWarning}
          @dragstart=${this.hideCellWarning}
        >
          <div class="schedule-name-row">
            <div
              class="schedule-person-edit"
              draggable=${String(Boolean(assignment.staffId))}
              title=${assignment.staffId ? "按住姓名可拖动调整岗位" : ""}
              @dragstart=${(event: DragEvent) => this.dragAssignment(event, assignment)}
              @pointerdown=${() => this.pointerSource(assignment)}
            >
              ${assignment.staffId ? html`<i class="bi bi-grip-vertical assignment-drag-handle" aria-hidden="true"></i>` : null}
              <button
                type="button"
                class="schedule-candidate-trigger legacy-hidden-trigger"
                title="查看当前合格空闲人员"
                aria-label="查看${assignment.position}当前合格空闲人员"
                data-candidate-assignment-id=${assignment.id}
                @pointerdown=${(event: Event) => event.stopPropagation()}
                @click=${() => this.toggleCandidates(assignment.id)}
              >
                <i class="bi bi-person-plus" aria-hidden="true"></i>
              </button>
              <input
                class="schedule-name-input"
                list=${guide ? guideListId : auxiliary ? "" : "schedule-staff-names"}
                .value=${assignment.staffName}
                placeholder=${ke166Unfilled ? "KE166机动督导未安排" : ""}
                aria-label="${assignment.position}人员"
                @change=${(event: Event) => this.updateAssignment(assignment.id, "staffName", event)}
              />
            </div>
            <div class="person-row-actions">
              ${
                temporary
                  ? html`<button
                      class="btn btn-sm btn-light icon-btn"
                      type="button"
                      title="删除本次临时岗位"
                      aria-label="删除本次临时岗位"
                      @click=${() => dispatchUiCommand(this, { type: "delete-temporary-assignment", id: assignment.id })}
                    >
                      <i class="bi bi-x-lg"></i>
                    </button>`
                  : null
              }
              <button
                class="btn btn-sm btn-light icon-btn"
                type="button"
                title="清空人员"
                aria-label="清空人员"
                @click=${() => dispatchUiCommand(this, { type: "assign-staff", assignmentId: assignment.id, staffId: "" })}
              >
                <i class="bi bi-eraser"></i>
              </button>
            </div>
          </div>
          <input
            class="schedule-manual-remark"
            .value=${assignment.manualRemark}
            placeholder=" "
            title="输入临时备注"
            aria-label="${assignment.position}临时备注"
            @change=${(event: Event) => this.updateAssignment(assignment.id, "manualRemark", event)}
          />
          ${
            manualWarning || warning
              ? html`<div class="schedule-cell-warning">
                  <div class="schedule-cell-warning-message">
                    ${
                      manualWarning
                        ? assignment.manualOverrideWarnings
                            ?.map((item) => item.message)
                            .join("；")
                        : warning?.message
                    }
                  </div>
                  ${
                    !manualWarning && warning
                      ? html`<button
                          class="btn btn-sm btn-outline-secondary"
                          type="button"
                          aria-label="分析这个岗位的调换方案"
                          @click=${() =>
                            dispatchUiCommand(this, {
                              type: "open-swap-analysis",
                              assignmentId: assignment.id,
                            })}
                        >
                          查看调换方案
                        </button>`
                      : null
                  }
                </div>`
              : null
          }
          ${this.candidateMenu(assignment)}
        </article>
      </td>`,
    ];
  }

  private toggleCandidates(assignmentId: string): void {
    this.candidateAssignmentId =
      this.candidateAssignmentId === assignmentId ? null : assignmentId;
    this.requestUpdate();
  }

  private candidateMenu(assignment: Assignment) {
    if (this.candidateAssignmentId !== assignment.id) return null;
    const candidates =
      this.view.candidateStaffByAssignmentId.get(assignment.id) ?? [];
    return html`<div
      class="schedule-candidate-menu"
      role="listbox"
      aria-label="${assignment.position}可用人员"
    >
      ${
        candidates.length
          ? candidates.map(
              (person) =>
                html`<button
                  type="button"
                  class="schedule-candidate-option"
                  role="option"
                  @click=${() => this.selectCandidate(assignment.id, person.id)}
                >
                  ${person.name}
                </button>`
            )
          : html`<span class="schedule-candidate-empty">暂无可用人员</span>`
      }
    </div>`;
  }

  private selectCandidate(assignmentId: string, staffId: string): void {
    this.candidateAssignmentId = null;
    this.requestUpdate();
    dispatchUiCommand(this, {
      type: "assign-staff",
      assignmentId,
      staffId,
    });
  }

  private emptyCells(
    flightId: string,
    layoutGroup: "primary" | "bottom",
    layoutIndex: number
  ) {
    const key = `${flightId}:${layoutGroup}:${layoutIndex}`;
    return [
      html`<td class="schedule-grid-slot schedule-position-slot">
        <div
          class="schedule-cell schedule-cell-placeholder schedule-position-cell"
        >
          <input
            class="schedule-empty-input schedule-empty-position"
            placeholder="岗位"
            aria-label="新增临时岗位"
            @input=${(event: Event) => this.updateDraft(key, "position", event)}
            @change=${() => this.createTemporary(key, flightId, layoutGroup, layoutIndex)}
          />
        </div>
      </td>`,
      html`<td class="schedule-grid-slot schedule-person-slot">
        <div
          class="schedule-cell schedule-cell-placeholder schedule-person-cell"
        >
          <input
            class="schedule-empty-input schedule-empty-name"
            placeholder="人员"
            aria-label="新增临时人员"
            @input=${(event: Event) => this.updateDraft(key, "staffName", event)}
            @change=${() => this.createTemporary(key, flightId, layoutGroup, layoutIndex)}
          />
        </div>
      </td>`,
    ];
  }

  private updateAssignment(id: string, field: string, event: Event): void {
    dispatchUiCommand(this, {
      type: "update-assignment",
      id,
      field,
      value: (event.currentTarget as HTMLInputElement).value,
    });
  }

  private updateDraft(
    key: string,
    field: "position" | "staffName",
    event: Event
  ): void {
    const draft = this.temporaryDrafts.get(key) ?? {
      position: "",
      staffName: "",
    };
    draft[field] = (event.currentTarget as HTMLInputElement).value;
    this.temporaryDrafts.set(key, draft);
  }

  private createTemporary(
    key: string,
    flightId: string,
    layoutGroup: "primary" | "bottom",
    layoutIndex: number
  ): void {
    const draft = this.temporaryDrafts.get(key) ?? {
      position: "",
      staffName: "",
    };
    if (!draft.position.trim() && !draft.staffName.trim()) return;
    dispatchUiCommand(this, {
      type: "create-temporary-assignment",
      flightId,
      position: draft.position.trim() || "临时岗位",
      staffName: draft.staffName.trim(),
      layoutGroup,
      layoutIndex,
    });
    this.temporaryDrafts.delete(key);
  }

  private scheduleCellWarning(cell: HTMLElement): void {
    this.hideCellWarning();
    this.warningCell = cell;
    this.warningTimer = setTimeout(() => {
      cell.classList.add("shows-cell-warning");
    }, CELL_WARNING_HOVER_DELAY_MS);
  }

  private hideCellWarning(): void {
    clearTimeout(this.warningTimer);
    this.warningTimer = undefined;
    this.warningCell?.classList.remove("shows-cell-warning");
    this.warningCell = null;
  }

  private dragAssignment(event: DragEvent, assignment: Assignment): void {
    if (!event.dataTransfer || !assignment.staffId) return;
    event.dataTransfer.setData(
      "application/x-autoschedule",
      JSON.stringify({
        assignmentId: assignment.id,
        staffId: assignment.staffId,
      })
    );
  }

  private drop(event: DragEvent, assignmentId: string): void {
    event.preventDefault();
    try {
      const payload = JSON.parse(
        event.dataTransfer?.getData("application/x-autoschedule") ?? "{}"
      ) as DragPayload;
      if (payload.staffId)
        dispatchUiCommand(this, {
          type: "assign-staff",
          assignmentId,
          staffId: payload.staffId,
          sourceAssignmentId: payload.assignmentId,
        });
    } catch {
      return;
    }
  }

  private pointerSource(assignment: Assignment): void {
    if (!assignment.staffId) return;
    this.dispatchEvent(
      new CustomEvent("autoschedule-pointer-drag-start", {
        detail: { assignmentId: assignment.id, staffId: assignment.staffId },
        bubbles: true,
        composed: true,
      })
    );
  }

  private pointerTarget(assignmentId: string): void {
    this.dispatchEvent(
      new CustomEvent("autoschedule-pointer-drag-target", {
        detail: { assignmentId },
        bubbles: true,
        composed: true,
      })
    );
  }
}

customElements.define("autoschedule-schedule-grid", ScheduleGridElement);

declare global {
  interface HTMLElementTagNameMap {
    "autoschedule-schedule-grid": ScheduleGridElement;
  }
}
