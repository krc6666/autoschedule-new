import { html } from "lit";
import { LightDomElement } from "./light-dom-element";
import { repeat } from "lit/directives/repeat.js";
import { dynamicSelectValue } from "./dynamic-select";
import type { AccountAccess, OnlineAccount } from "../../app/account-access";
import type { CloudCommand } from "./cloud-panel";

export class AccountPanelElement extends LightDomElement {
  static override properties = {
    access: { attribute: false },
    accounts: { attribute: false },
    online: { attribute: false },
    busy: { type: Boolean },
    open: { type: Boolean },
  };
  access: AccountAccess | null = null;
  accounts: AccountAccess[] = [];
  online: OnlineAccount[] | null = null;
  busy = false;
  open = false;
  private command(command: CloudCommand) {
    this.dispatchEvent(
      new CustomEvent("cloud-command", { detail: command, bubbles: true })
    );
  }
  protected override render() {
    const a = this.access;
    if (!a) return null;
    if (a.status !== "approved")
      return html`<section class="container py-3" aria-label="申请状态">
        <h2 class="h5">
          ${a.status === "disabled" ? "账号已停用" : "等待管理员批准"}
        </h2>
        <p>
          注册和邮箱验证不会自动授予排班资料权限。当前申请：${a.requestedGroup ? `${a.requestedGroup}组` : "尚未提交"}。
        </p>
        ${
          a.status === "pending"
            ? html`<form
                @submit=${(e: SubmitEvent) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget as HTMLFormElement);
                  this.command({
                    type: "apply-account",
                    name: String(f.get("name")),
                    group: String(f.get("group")) as "A" | "B",
                  });
                }}
              >
                <label
                  >显示姓名<input
                    name="name"
                    maxlength="80"
                    required
                    .value=${a.name}
                    ?disabled=${this.busy}
                /></label>
                <label
                  >申请班组<select name="group" ?disabled=${this.busy}>
                    <option value="A">A组</option>
                    <option value="B" ?selected=${a.requestedGroup === "B"}>
                      B组
                    </option>
                  </select></label
                >
                <button class="btn btn-primary btn-sm" ?disabled=${this.busy}>
                  提交申请
                </button>
              </form>`
            : null
        }
        <button
          class="btn btn-link"
          ?disabled=${this.busy}
          @click=${() => this.command({ type: "retry" })}
        >
          刷新申请状态
        </button>
        <button
          class="btn btn-link"
          ?disabled=${this.busy}
          @click=${() => this.command({ type: "logout" })}
        >
          退出登录
        </button>
      </section>`;
    const peers = this.online ?? [];
    const same = peers.some(
      (p) => p.canWrite && (p.admin || a.admin || p.groupId === a.groupId)
    );
    const onlineText =
      this.online === null
        ? "在线名单暂不可用"
        : peers.length
          ? `当前还有${peers.length}人在线：${peers.map((p) => `${p.name || "使用者"}（${p.admin ? "管理员" : `${p.groupId}组，${p.canWrite ? "可操作" : "只读"}`}）`).join("、")}`
          : "当前没有其他人在线";
    return html`<section class="cloud-panel" aria-label="账号与在线人员">
      <div class="d-flex flex-wrap gap-2 align-items-center">
        <span
          >${a.name || "当前账号"}（${a.admin ? "管理员" : `${a.groupId}组，${a.canWrite ? "可操作" : "只读"}`}）</span
        >
        <span role="status" data-online>${onlineText}</span>
        ${a.admin ? html`<button class="btn btn-outline-secondary btn-sm" ?disabled=${this.busy} @click=${() => this.command({ type: "accounts" })}>${this.open ? "收起账号管理" : "账号管理"}</button>` : null}
      </div>
      ${same ? html`<p class="small text-warning mb-0" role="status">同组还有其他可操作账号在线，请先协调修改；在线不代表正在修改。</p>` : null}
      ${
        this.open && a.admin
          ? html`<div class="table-responsive">
              <table class="table table-sm">
                <thead>
                  <tr>
                    <th>账号 / 申请</th>
                    <th>班组</th>
                    <th>权限</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${repeat(
                    this.accounts,
                    (u) => u.id,
                    (u) =>
                      html`<tr>
                        <td>
                          ${u.name} ${u.email ?? ""}
                          ${u.requestedGroup ? `申请${u.requestedGroup}组` : ""}
                        </td>
                        <td colspan="4">
                          ${
                          u.admin
                            ? html`原管理员（保留）`
                            : html`<form
                                class="d-flex flex-wrap gap-2"
                                @submit=${(e: SubmitEvent) => {
                        e.preventDefault();
                        const f = new FormData(
                          e.currentTarget as HTMLFormElement
                        );
                        this.command({
                          type: "manage-account",
                          id: u.id,
                          group: String(f.get("group")) as "A" | "B",
                          write: f.get("write") === "yes",
                          status: String(
                            f.get("status")
                          ) as AccountAccess["status"],
                        });
                      }}
                              >
                                <select
                                  ${dynamicSelectValue(u.groupId ?? u.requestedGroup ?? "A")}
                                  name="group"
                                  aria-label="所属组"
                                  ?disabled=${this.busy}
                                >
                                  <option value="A">A组</option>
                                  <option
                                    value="B"
                                    ?selected=${(u.groupId ?? u.requestedGroup) === "B"}
                                  >
                                    B组
                                  </option>
                                </select>
                                <select
                                  ${dynamicSelectValue(u.canWrite ? "yes" : "no")}
                                  name="write"
                                  aria-label="操作权限"
                                  ?disabled=${this.busy}
                                >
                                  <option value="no">只读</option>
                                  <option value="yes" ?selected=${u.canWrite}>
                                    可操作
                                  </option>
                                </select>
                                <select
                                  ${dynamicSelectValue(u.status)}
                                  name="status"
                                  aria-label="账号状态"
                                  ?disabled=${this.busy}
                                >
                                  <option
                                    value="pending"
                                    ?selected=${u.status === "pending"}
                                  >
                                    待批准
                                  </option>
                                  <option
                                    value="approved"
                                    ?selected=${u.status === "approved"}
                                  >
                                    批准
                                  </option>
                                  <option
                                    value="disabled"
                                    ?selected=${u.status === "disabled"}
                                  >
                                    停用
                                  </option>
                                </select>
                                <button
                                  class="btn btn-primary btn-sm"
                                  ?disabled=${this.busy}
                                >
                                  保存账号权限
                                </button>
                              </form>`
                        }
                        </td>
                      </tr>`
                  )}
                </tbody>
              </table>
            </div>`
          : null
      }
    </section>`;
  }
}
customElements.define("autoschedule-account-panel", AccountPanelElement);
