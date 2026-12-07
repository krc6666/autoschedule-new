import { html, nothing, type PropertyValues } from "lit";
import type { AppState, LatePriorityPosition } from "../../model";
import {
  flightIdentityKey,
  flightIdentityLabel,
  flightRuleMatches,
} from "../../domain/flights/flight-identities";
import {
  canSelectLatePriorityPosition,
  latePriorityFrequencyKinds,
  latePriorityScopeFlights,
  normalizeLatePriorityPositions,
} from "../../domain/reviews/late-priority-policy";
import { latePriorityFlightInScope } from "../../domain/statistics/late-priority-flight-scope";
import { dispatchUiCommand } from "../events/ui-command";
import { LightDomElement } from "./light-dom-element";

export class LatePriorityPositionScopeElement extends LightDomElement {
  static override properties = {
    model: { attribute: false },
    addedFlights: { state: true },
    adding: { state: true },
  };
  model!: AppState;
  private addedFlights: string[] = [];
  private adding = false;

  protected override willUpdate(changes: PropertyValues) {
    const previous = changes.get("model") as AppState | undefined;
    if (previous && previous.activeGroupId !== this.model.activeGroupId) {
      this.addedFlights = [];
      this.adding = false;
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
      ]),
    ];
    return html`<div class="late-priority-position-scope">
      <p class="small text-muted">
        按航班勾选具体岗位，联动末班次数统计与公平轮换；恢复保护请在下方单独设置。保存规则后重新排班生效。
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
      ${flights.map((no) => {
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
          ]),
        ];
        return html`<fieldset
          class="border rounded p-2 mb-2"
          data-late-flight=${no}
        >
          <legend class="float-none w-auto fs-6 mb-1">
            ${flightIdentityLabel(this.model, no)}
          </legend>
          <button
            type="button"
            class="btn btn-sm btn-outline-danger mb-2"
            aria-label=${`移除末班重点航班 ${flightIdentityLabel(this.model, no)}`}
            @click=${() => {
              this.addedFlights = this.addedFlights.filter(
                (item) => item !== no
              );
              this.save(
                selected.filter(
                  (item) => !flightRuleMatches(this.model, item.flightNo, no)
                )
              );
            }}
          >
            移除本航班
          </button>
          ${!names.length && this.model.settings.latePriorityPositions == null ? html`<label class="form-check"><input class="form-check-input" type="checkbox" .checked=${true} @change=${() => this.save(selected.filter((item) => !flightRuleMatches(this.model, item.flightNo, no)))} /><span>${no}（原已选航班，当前无匹配岗位）</span></label>` : nothing}
          <div class="d-flex flex-wrap gap-3">
            ${names.map((name) => {
              const rule = rules.find((item) => item.name === name);
              const checked = selected.some(
                (item) =>
                  flightRuleMatches(this.model, item.flightNo, no) &&
                  item.position === name
              );
              return html`<label class="form-check"
                ><input
                  class="form-check-input"
                  type="checkbox"
                  aria-label=${`末班重点岗位 ${flightIdentityLabel(this.model, no)} / ${name}`}
                  .checked=${checked}
                  @change=${(event: Event) => {
                    this.addedFlights = [
                      ...new Set([...this.addedFlights, no]),
                    ];
                    const kept = selected.filter(
                      (item) =>
                        !(
                          flightRuleMatches(this.model, item.flightNo, no) &&
                          item.position === name
                        )
                    );
                    this.save(
                      (event.currentTarget as HTMLInputElement).checked
                        ? [...kept, { flightNo: no, position: name }]
                        : kept
                    );
                  }}
                /><span
                  >${name}${rule?.remark ? `（${rule.remark}）` : ""}${rule?.manual ? "（人工安排保留）" : ""}${rule ? "" : "（当前岗位配置不存在，请核对）"}</span
                ></label
              >`;
            })}
          </div>
          ${names.length ? nothing : html`<small>当前没有可选岗位，请先检查岗位配置。</small>`}
        </fieldset>`;
      })}
      ${flights.length ? nothing : html`<small class="text-muted">未选择航班和岗位，末班重点统计和轮换已停用；可点击“新增航班”选择。</small>`}
    </div>`;
  }
}

customElements.define(
  "autoschedule-late-priority-position-scope",
  LatePriorityPositionScopeElement
);
