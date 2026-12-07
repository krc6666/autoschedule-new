import { html, nothing, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { AppState, LatePriorityPosition } from "../../model";
import {
  flightIdentityKey,
  flightIdentityLabel,
  flightRuleMatches,
} from "../../domain/flights/flight-identities";
import {
  canSelectLatePriorityPosition,
  latePriorityFrequencyKinds,
  latePriorityKindDefinition,
  latePriorityScopeFlights,
  normalizeLatePriorityPositions,
} from "../../domain/reviews/late-priority-policy";
import { latePriorityFlightInScope } from "../../domain/statistics/late-priority-flight-scope";
import {
  PRIORITY_POSITION_ROLES,
  normalizePriorityPositionRoles,
  priorityPositionRole,
  isPriorityPositionRole,
} from "../../domain/rules/priority-position-roles";
import { normalizedRotationPosition } from "../../domain/rules/airline-rotation";
import { dispatchUiCommand } from "../events/ui-command";
import { normalizePolicySearchQuery } from "../projections/policy-search";
import { LightDomElement } from "./light-dom-element";
import { dynamicSelectValue } from "./dynamic-select";

export class LatePriorityPositionScopeElement extends LightDomElement {
  static override properties = {
    model: { attribute: false },
    query: { type: String },
    addedFlights: { state: true },
    adding: { state: true },
    addingPositionsFor: { state: true },
  };
  model!: AppState;
  query = "";
  private addedFlights: string[] = [];
  private adding = false;
  private addingPositionsFor = "";

  protected override willUpdate(changes: PropertyValues) {
    const previous = changes.get("model") as AppState | undefined;
    if (previous && previous.activeGroupId !== this.model.activeGroupId) {
      this.addedFlights = [];
      this.adding = false;
      this.addingPositionsFor = "";
    }
  }

  private selection(): LatePriorityPosition[] {
    return (
      this.model.settings.latePriorityPositions ??
      this.model.positionRules
        .filter(
          (rule) =>
            rule.category === "常规" &&
            latePriorityFrequencyKinds(rule).length > 0 &&
            latePriorityFlightInScope(
              this.model.settings.latePriorityFlightNumbers,
              rule.flightNo,
              this.model
            )
        )
        .map((rule) => ({
          flightNo: flightIdentityKey(this.model, rule.flightNo),
          position: rule.name,
        }))
    );
  }

  private save(items: LatePriorityPosition[]) {
    const positions = normalizeLatePriorityPositions(items);
    dispatchUiCommand(this, {
      type: "edit-policy-input",
      input: {
        latePriorityPositions: positions,
      },
    });
  }

  private changePosition(no: string, name: string, add: boolean) {
    this.addedFlights = [...new Set([...this.addedFlights, no])];
    const kept = this.selection().filter(
      (item) =>
        !(
          flightRuleMatches(this.model, item.flightNo, no) &&
          item.position === name
        )
    );
    this.addingPositionsFor = "";
    this.save(add ? [...kept, { flightNo: no, position: name }] : kept);
  }

  private changeRole(no: string, name: string, value: string) {
    const kept = this.model.settings.priorityPositionRoles.filter(
      (item) =>
        !(
          flightRuleMatches(this.model, item.flightNo, no) &&
          item.position === name
        )
    );
    dispatchUiCommand(this, {
      type: "edit-policy-input",
      input: {
        priorityPositionRoles: normalizePriorityPositionRoles(
          isPriorityPositionRole(value)
            ? [...kept, { flightNo: no, position: name, role: value }]
            : kept
        ),
      },
    });
  }

  private renderPosition(no: string, name: string, selected: boolean) {
    const flight = flightIdentityLabel(this.model, no);
    const rule = this.model.positionRules.find(
      (item) =>
        canSelectLatePriorityPosition(item) &&
        flightRuleMatches(this.model, no, item.flightNo) &&
        item.name === name
    );
    const inferredKinds = rule ? latePriorityFrequencyKinds(rule) : [];
    const inferred = inferredKinds.length
      ? inferredKinds
          .map((kind) => latePriorityKindDefinition(kind).label)
          .join("、")
      : normalizedRotationPosition(name, "").replaceAll(/\s+/g, "") ===
          "收费/引导"
        ? "收费/引导"
        : "独立岗位";
    const explicit = priorityPositionRole({ flightNo: no, name }, this.model);
    const label =
      explicit === "separate"
        ? "独立岗位"
        : (PRIORITY_POSITION_ROLES.find((item) => item.value === explicit)
            ?.label ?? inferred);
    const inferredValue =
      inferredKinds.length === 1
        ? inferredKinds[0]!
        : inferred === "收费/引导"
          ? "charge-guide"
          : inferred === "独立岗位"
            ? "separate"
            : "";
    const currentValue = explicit ?? inferredValue;
    return html`<div
      class="d-flex align-items-center flex-wrap gap-2 py-1"
      data-late-position=${name}
      data-late-selected=${String(selected)}
    >
      <span title=${rule?.remark ?? ""}
        >${name}${rule?.remark && rule.remark !== label ? html`<small class="text-muted ms-1">（${rule.remark}）</small>` : nothing}${rule?.manual ? "（人工安排保留）" : ""}${rule ? "" : "（当前岗位配置不存在，请核对）"}</span
      >
      <select
        class="form-select form-select-sm w-auto"
        aria-label=${`岗位类别 ${flight} / ${name}`}
        ${dynamicSelectValue(currentValue)}
        @change=${(event: Event) => {
          const value = (event.currentTarget as HTMLSelectElement).value;
          if (value !== currentValue)
            this.changeRole(no, name, value === inferredValue ? "" : value);
        }}
      >
        ${inferredValue ? nothing : html`<option value="">${inferred}</option>`}
        ${PRIORITY_POSITION_ROLES.map((item) => html`<option value=${item.value}>${item.value === "separate" ? "独立岗位" : item.label}</option>`)}
        ${explicit && inferredValue ? html`<option value="">按岗位备注（${inferred}）</option>` : nothing}
      </select>
      <button
        type="button"
        class=${`btn btn-sm ${selected ? "btn-outline-danger" : "btn-outline-primary"}`}
        aria-label=${`${selected ? "删除" : "增加"}末班重点岗位 ${flight} / ${name}`}
        @click=${() => this.changePosition(no, name, !selected)}
      >
        ${selected ? "删除" : "增加"}
      </button>
    </div>`;
  }

  protected override render() {
    const selected = this.selection();
    const candidates = [
      ...new Set(
        this.model.positionRules
          .filter(canSelectLatePriorityPosition)
          .map((rule) => flightIdentityKey(this.model, rule.flightNo))
      ),
    ];
    const flights = [
      ...new Set([
        ...latePriorityScopeFlights(this.model).map((no) =>
          flightIdentityKey(this.model, no)
        ),
        ...this.addedFlights,
        ...this.model.settings.priorityPositionRoles.map((item) =>
          flightIdentityKey(this.model, item.flightNo)
        ),
      ]),
    ];
    return html`<div class="late-priority-position-scope">
      <p class="small text-muted">
        只显示已加入的末班重点岗位；点击类别可修改。修改后统一保存规则，重新排班生效。
      </p>
      <div class="d-flex gap-2 mb-2">
        <button
          type="button"
          class="btn btn-sm btn-outline-primary"
          @click=${() => {
            this.adding = true;
          }}
        >
          ＋新增航班
        </button>
        <button
          type="button"
          class="btn btn-sm btn-outline-secondary"
          @click=${() => {
            this.addedFlights = [];
            this.addingPositionsFor = "";
            this.save([]);
          }}
        >
          清空岗位范围
        </button>
      </div>
      ${
        this.adding
          ? html`<select
              class="form-select form-select-sm mb-2"
              aria-label="新增末班重点航班"
              @change=${(event: Event) => {
                const value = (event.currentTarget as HTMLSelectElement).value;
                if (value)
                  this.addedFlights = [
                    ...new Set([...this.addedFlights, value]),
                  ];
                this.adding = false;
              }}
            >
              <option value="">请选择航班</option>
              ${candidates.map((no) => html`<option value=${no}>${flightIdentityLabel(this.model, no)}</option>`)}
            </select>`
          : nothing
      }
      ${repeat(
        flights,
        (no) => `${this.model.activeGroupId}:${no}`,
        (no) => {
          const rules = this.model.positionRules.filter(
            (rule) =>
              canSelectLatePriorityPosition(rule) &&
              flightRuleMatches(this.model, no, rule.flightNo)
          );
          const names = [
            ...new Set([
              ...rules.map((rule) => rule.name),
              ...selected
                .filter((item) =>
                  flightRuleMatches(this.model, item.flightNo, no)
                )
                .map((item) => item.position),
              ...this.model.settings.priorityPositionRoles
                .filter((item) =>
                  flightRuleMatches(this.model, item.flightNo, no)
                )
                .map((item) => item.position),
            ]),
          ];
          const selectedNames = new Set(
            selected
              .filter((item) =>
                flightRuleMatches(this.model, item.flightNo, no)
              )
              .map((item) => item.position)
          );
          const availableNames = names.filter(
            (name) => !selectedNames.has(name)
          );
          const selectedCount = selectedNames.size;
          return html`<details
            class="border rounded p-2 mb-2"
            data-late-flight=${no}
            ?open=${Boolean(normalizePolicySearchQuery(this.query))}
          >
            <summary class="fw-semibold">
              ${flightIdentityLabel(this.model, no)}
              <span class="small text-muted ms-2"
                >已选 ${selectedCount} 个岗位</span
              >
            </summary>
            <div class="mt-2">
              <button
                type="button"
                class="btn btn-sm btn-outline-danger mb-2"
                aria-label=${`移除末班重点航班 ${flightIdentityLabel(this.model, no)}`}
                @click=${() => {
                  this.addedFlights = this.addedFlights.filter(
                    (item) => item !== no
                  );
                  if (this.addingPositionsFor === no)
                    this.addingPositionsFor = "";
                  this.save(
                    selected.filter(
                      (item) =>
                        !flightRuleMatches(this.model, item.flightNo, no)
                    )
                  );
                }}
              >
                移除本航班
              </button>
              <div class="d-flex flex-column gap-1">
                ${[...selectedNames].map((name) => this.renderPosition(no, name, true))}
              </div>
              ${selectedCount ? nothing : html`<small class="text-muted">尚未增加岗位。</small>`}
              ${!names.length && this.model.settings.latePriorityPositions == null ? html`<p class="small text-muted">原已选航班当前无匹配岗位，请检查岗位配置。</p>` : nothing}
              <div class="mt-2">
                <button
                  type="button"
                  class="btn btn-sm btn-outline-primary"
                  aria-label=${`增加岗位 ${flightIdentityLabel(this.model, no)}`}
                  aria-expanded=${this.addingPositionsFor === no}
                  @click=${() => {
                    this.addingPositionsFor =
                      this.addingPositionsFor === no ? "" : no;
                  }}
                >
                  ${this.addingPositionsFor === no ? "取消增加" : "＋增加岗位"}
                </button>
              </div>
              ${
                this.addingPositionsFor === no
                  ? html`<div
                      class="border rounded p-2 mt-2"
                      aria-label=${`可增加岗位 ${flightIdentityLabel(this.model, no)}`}
                    >
                      ${availableNames.map((name) => this.renderPosition(no, name, false))}
                      ${availableNames.length ? nothing : html`<small class="text-muted">当前没有可增加的岗位。</small>`}
                    </div>`
                  : nothing
              }
            </div>
          </details>`;
        }
      )}
      ${flights.length ? nothing : html`<small class="text-muted">未选择航班和岗位，末班重点统计和轮换已停用；可点击“新增航班”选择。</small>`}
    </div>`;
  }
}

customElements.define(
  "autoschedule-late-priority-position-scope",
  LatePriorityPositionScopeElement
);
