import { html } from "lit";
import type { AppState } from "../../model";
import { LightDomElement } from "./light-dom-element";
import { SCHEDULE_SETTING_DEFINITIONS } from "../../domain/rules/schedule-settings";
import { STRUCTURED_POLICY_DEFINITIONS } from "../../domain/rules/structured-policy-settings";
import { PRIORITY_POSITION_ROLES } from "../../domain/rules/priority-position-roles";
import "./help-page";

const fieldLabels: Record<string, string> = {
  enabled: "启用",
  name: "名称",
  flightNo: "航班",
  airlineCodes: "航司",
  sourceFlightNo: "来源航班",
  sourcePositions: "来源岗位",
  targetFlightNo: "目标航班",
  targetPosition: "目标岗位",
  minimumGapMinutes: "最短间隔(分钟)",
  mode: "方式",
  positionKeyword: "岗位关键字",
  matchField: "匹配项目",
  keyword: "关键字",
  nextWorkdayCutoffTime: "下班截止",
  sourcePositionKeyword: "来源岗位关键字",
  targetPositionKeyword: "目标岗位关键字",
  allowAutomatic: "允许自动",
  allowManual: "允许人工",
  requiresConfirmation: "需要确认",
  minimumStaffCount: "至少人数",
  staffIds: "人员",
  position: "岗位",
  movable: "可移动",
};

/** Separate read surface: no editing controls or mutating application commands. */
export class ReadonlyWorkspaceElement extends LightDomElement {
  static override properties = {
    model: { attribute: false },
    date: { state: true },
    showHelp: { state: true },
  };
  model!: AppState;
  date = "";
  private showHelp = false;
  private get selectedDate(): string {
    return (
      this.date ||
      this.model.activeScheduleDate ||
      [...this.model.history]
        .map((r) => r.date)
        .sort()
        .at(-1) ||
      ""
    );
  }
  private export(kind: "config" | "schedule") {
    this.dispatchEvent(
      new CustomEvent("readonly-export", {
        detail: { kind, date: this.selectedDate },
        bubbles: true,
      })
    );
  }
  private value(value: unknown, key = ""): string {
    if (typeof value === "boolean") return value ? "是" : "否";
    if (Array.isArray(value))
      return value
        .map((v) =>
          key === "staffIds"
            ? (this.model.staff.find((p) => p.id === v)?.name ?? "未匹配人员")
            : this.value(v)
        )
        .join("、");
    const modes: Record<string, string> = {
      prefer: "优先",
      forbid: "禁止",
      allow: "允许",
      position: "岗位",
      remark: "备注",
    };
    return modes[String(value)] ?? String(value ?? "");
  }
  protected override render() {
    const m = this.model;
    if (!m) return null;
    if (this.showHelp)
      return html`<section class="container-fluid py-3">
        <button
          class="btn btn-outline-secondary mb-3"
          type="button"
          data-readonly-back
          @click=${() => {
            this.showHelp = false;
          }}
        >
          返回只读资料
        </button>
        <autoschedule-help-page></autoschedule-help-page>
      </section>`;
    const date = this.selectedDate;
    const rows =
      date === m.activeScheduleDate
        ? m.assignments
        : m.history.filter((r) => r.date === date);
    return html`<section class="container-fluid py-3" aria-label="班组只读资料">
      <h1 class="h4">${m.activeGroupId}组 · 只读资料</h1>
      <div class="d-flex flex-wrap gap-2">
        <button
          class="btn btn-outline-secondary btn-sm"
          type="button"
          data-readonly-help
          @click=${() => {
            this.showHelp = true;
          }}
        >
          帮助
        </button>
        <label
          >查看日期<input
            type="date"
            .value=${date}
            @change=${(e: Event) => {
              this.date = (e.target as HTMLInputElement).value;
            }}
        /></label>
        <button
          class="btn btn-outline-secondary btn-sm"
          @click=${() => this.export("config")}
        >
          导出本组配置
        </button>
        <button
          class="btn btn-outline-secondary btn-sm"
          ?disabled=${!date}
          @click=${() => this.export("schedule")}
        >
          导出所选日期班表
        </button>
      </div>
      <h2 class="h5 mt-3">${date || "尚无日期"}班表</h2>
      <div class="table-responsive">
        <table class="table table-sm">
          <thead>
            <tr>
              <th>航班</th>
              <th>岗位</th>
              <th>人员</th>
              <th>开始</th>
              <th>结束</th>
              <th>备注</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(
              (r) =>
                html`<tr>
                  <td>${r.flightNo}</td>
                  <td>${r.position}</td>
                  <td>${r.staffName}</td>
                  <td>${r.startTime}</td>
                  <td>${r.endTime}</td>
                  <td>${r.remark}</td>
                </tr>`
            )}
          </tbody>
        </table>
      </div>
      <details>
        <summary>本组人员（${m.staff.length}人）</summary>
        <table class="table table-sm">
          <tbody>
            ${m.staff.map(
              (p) =>
                html`<tr>
                  <th>${p.name}</th>
                  <td>${p.staffType}</td>
                  <td>${p.status}</td>
                  <td>${p.remark}</td>
                </tr>`
            )}
          </tbody>
        </table>
      </details>
      <details>
        <summary>本组岗位与规则</summary>
        <div class="table-responsive">
          <table class="table table-sm">
            <thead>
              <tr>
                <th>航班</th>
                <th>岗位</th>
                <th>性质</th>
                <th>有资格人员</th>
              </tr>
            </thead>
            <tbody>
              ${m.positionRules.map(
                (p) =>
                  html`<tr>
                    <td>${p.flightNo}</td>
                    <td>${p.name} ${p.remark}</td>
                    <td>${p.category}</td>
                    <td>${this.value(p.qualifiedStaffIds, "staffIds")}</td>
                  </tr>`
              )}
            </tbody>
          </table>
        </div>
        <table class="table table-sm">
          <tbody>
            ${SCHEDULE_SETTING_DEFINITIONS.map(
              (d) =>
                html`<tr>
                  <th>${d.label}</th>
                  <td>${this.value(m.settings[d.key])}</td>
                </tr>`
            )}
          </tbody>
        </table>
        ${Object.values(STRUCTURED_POLICY_DEFINITIONS).map(
          (d) =>
            html`<details>
              <summary>
                ${d.excelSheet}（${m.settings[d.key].length}条）
              </summary>
              ${m.settings[d.key].map(
                (row) =>
                  html`<p>
                    ${Object.entries(row)
                      .filter(([k]) => k !== "id")
                      .map(
                        ([k, v]) =>
                          html`<span class="me-3"
                            >${fieldLabels[k] ?? "配置"}：${this.value(v, k)}</span
                          >`
                      )}
                  </p>`
              )}
            </details>`
        )}
        <p>
          末班重点航班：${(m.settings.latePriorityPositions == null ? m.settings.latePriorityFlightNumbers : m.settings.latePriorityPositions.map((item) => `${item.flightNo} / ${item.position}`)).join("、") || "未设置"}；轻松班次航班：${m.settings.relaxedShiftFlightNumbers === null ? "沿用默认范围" : m.settings.relaxedShiftFlightNumbers.join("、") || "未设置"}
        </p>
        <p>
          普通重点岗位：${m.settings.ordinaryPriorityPositions.map((p) => `${p.airlineCode} ${p.position}`).join("、") || "未设置"}
        </p>
        <p>
          岗位统一识别：${m.settings.priorityPositionRoles.map((item) => `${item.flightNo} / ${item.position} → ${PRIORITY_POSITION_ROLES.find((role) => role.value === item.role)?.label}`).join("；") || "自动识别（沿用岗位及备注）"}
        </p>
        <p>
          航班负责人人数：${(m.settings.flightLeaderRequirements ?? []).map((p) => `${p.flightNo} 至少${p.minimum}人`).join("、") || "沿用默认人数"}
        </p>
      </details>
      <details>
        <summary>公共航班配置</summary>
        <table class="table table-sm">
          <tbody>
            ${m.templates.map(
              (t) =>
                html`<tr>
                  <th>${t.flightNo}</th>
                  <td>${t.startTime}–${t.endTime}</td>
                  <td>${t.remark}</td>
                </tr>`
            )}
          </tbody>
        </table>
        ${m.weeklyFlightPlans.map((p) => html`<p>周${["", "一", "二", "三", "四", "五", "六", "日"][p.weekday]}：${p.flightNos.join("、") || "未指定"}</p>`)}
        ${(m.shared.flightIdentities ?? []).map((f) => html`<p>${f.displayName}：${f.aliases.map((a) => a.flightNo).join("、")}</p>`)}
      </details>
      <p>这里只提供查看与导出；如需修改，请联系管理员调整操作权限。</p>
    </section>`;
  }
}
customElements.define(
  "autoschedule-readonly-workspace",
  ReadonlyWorkspaceElement
);
