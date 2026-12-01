// @vitest-environment happy-dom
import { afterEach, describe, it, expect, vi } from "vitest";
import { mountCloudApplication } from "../../src/app/cloud-application";
import type {
  AccountAccess,
  AccountService,
} from "../../src/app/account-access";
import type { CloudBackend } from "../../src/app/cloud-contract";
import { CloudError } from "../../src/app/cloud-contract";
import {
  cloudFixture,
  publishableCloudModel,
  MemoryCloudStorage,
} from "../helpers/cloud";
import { createBrowserCloudPersistence } from "../../src/infrastructure/cloud-recovery-store";
import { settleLit } from "./lit-test-helpers";
import { AccountPanelElement } from "../../src/ui/components/account-panel";
import { ReadonlyWorkspaceElement } from "../../src/ui/components/readonly-workspace";
const access: AccountAccess = {
  id: "account-a",
  name: "甲",
  status: "approved",
  groupId: "A" as const,
  requestedGroup: "A",
  canWrite: false,
  admin: false,
};
let dispose: () => void = () => {};
afterEach(() => {
  dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
});
async function settle() {
  for (let i = 0; i < 14; i++) {
    await Promise.resolve();
    await settleLit();
  }
}
function setup(account = access) {
  const fixture = cloudFixture();
  const accounts: AccountService = {
    status: vi.fn(async () => account),
    check: vi.fn(async () => {}),
    register: vi.fn(async () => {}),
    apply: vi.fn(async () => account),
    list: vi.fn(async () => []),
    manage: vi.fn(async () => {}),
    online: vi.fn(async () => [
      {
        id: "other",
        name: "乙",
        groupId: "A" as const,
        canWrite: true,
        admin: false,
      },
    ]),
  };
  const backend: CloudBackend = { ...fixture.backend, accounts };
  const root = document.createElement("div");
  document.body.append(root);
  const storage = new MemoryCloudStorage();
  const mountEditor = vi.fn(() => ({
    dispose: () => {},
    canTransferWorkspace: () => true,
    hasUnsavedRules: () => false,
    confirmLeaveRules: () => true,
  }));
  dispose = mountCloudApplication(root, backend, "isolated-ui", {
    persistence: (s, u) => createBrowserCloudPersistence(s, u, storage),
    location: { href: "https://example.invalid", hash: "" },
    mountEditor,
  }).dispose;
  return { root, backend, accounts, fixture, mountEditor };
}
describe("account collaboration surfaces", () => {
  it("refuses to resume an old scope after permission changes, preserving the current page", async () => {
    const f = setup();
    await settle();
    const check = vi.fn(async () => {
      throw new CloudError(
        "unauthorized",
        "账号权限已变更，请退出并重新登录。"
      );
    });
    Object.assign(f.accounts, { check });
    f.root.querySelector("autoschedule-cloud-panel")!.dispatchEvent(
      new CustomEvent("cloud-command", {
        detail: { type: "resume-session" },
        bubbles: true,
      })
    );
    await settle();
    expect(check).toHaveBeenCalled();
    expect(f.fixture.backend.acquireSession).toHaveBeenCalledTimes(1);
    expect(
      f.root.querySelector("autoschedule-readonly-workspace")
    ).not.toBeNull();
    expect(f.root.textContent).toContain("账号权限已变更");
  });
  it("exports the history date currently displayed when no active schedule exists", async () => {
    const view = new ReadonlyWorkspaceElement();
    const model = publishableCloudModel();
    model.activeScheduleDate = null;
    model.history = [
      { ...model.assignments[0]!, staffId: "", date: "2026-11-30" },
    ];
    view.model = model;
    document.body.append(view);
    await settle();
    const exported = vi.fn();
    view.addEventListener("readonly-export", exported);
    const button = Array.from(view.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "导出所选日期班表"
    )!;
    button.click();
    expect(exported).toHaveBeenCalledTimes(1);
    expect((exported.mock.calls[0]![0] as CustomEvent).detail).toEqual({
      kind: "schedule",
      date: "2026-11-30",
    });
  });
  it("keeps account forms bound to the correct person after server list reordering", async () => {
    const panel = new AccountPanelElement();
    document.body.append(panel);
    panel.access = { ...access, admin: true, canWrite: true };
    panel.open = true;
    const other = {
      ...access,
      id: "other",
      name: "乙",
      groupId: "B" as const,
      canWrite: true,
    };
    panel.accounts = [access, other];
    await settle();
    const first = panel.querySelector(
      'select[name="status"]'
    ) as HTMLSelectElement;
    first.value = "disabled";
    panel.accounts = [other, { ...access, status: "disabled" }];
    await settle();
    const rows = panel.querySelectorAll("tbody tr");
    expect(
      (rows[0]!.querySelector('[name="group"]') as HTMLSelectElement).value
    ).toBe("B");
    expect(
      (rows[0]!.querySelector('[name="status"]') as HTMLSelectElement).value
    ).toBe("approved");
    expect(
      (rows[1]!.querySelector('[name="status"]') as HTMLSelectElement).value
    ).toBe("disabled");
  });
  it("does not acquire or load any business data before approval; status and group request remain available", async () => {
    const f = setup({ ...access, status: "pending", groupId: null });
    await settle();
    expect(f.fixture.backend.load).not.toHaveBeenCalled();
    expect(f.fixture.backend.acquireSession).not.toHaveBeenCalled();
    expect(f.root.textContent).toContain("等待管理员批准");
    expect(f.root.querySelector("autoschedule-app")).toBeNull();
  });
  it("mounts a separate readonly surface without editable app; shows deduplicated presence and coordination", async () => {
    const f = setup();
    await settle();
    expect(f.mountEditor).not.toHaveBeenCalled();
    expect(
      f.root.querySelector("autoschedule-readonly-workspace")
    ).not.toBeNull();
    expect(
      f.root.querySelector('[data-cloud-action="save"]')?.hasAttribute("hidden")
    ).toBe(true);
    expect(f.root.textContent).toContain("当前还有1人在线：乙");
    expect(f.root.textContent).toContain("请先协调修改");
    expect(
      f.root
        .querySelector('button[data-cloud-action="audit"]')
        ?.hasAttribute("hidden")
    ).toBe(true);
  });
  it("allows signup through the account service and clears submitted passwords", async () => {
    const f = setup();
    dispose();
    f.fixture.setUser(null);
    const root = f.root;
    dispose = mountCloudApplication(root, f.backend, "register", {
      location: { href: "https://example.invalid", hash: "" },
    }).dispose;
    await settle();
    const toggle = Array.from(root.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "注册账号"
    )!;
    toggle.click();
    await settle();
    (root.querySelector('[name="email"]') as HTMLInputElement).value =
      "new@example.invalid";
    (root.querySelector('[name="password"]') as HTMLInputElement).value =
      "test-only-password";
    root
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
    expect(f.accounts.register).toHaveBeenCalledWith(
      "new@example.invalid",
      "test-only-password"
    );
    expect(
      (root.querySelector('[name="password"]') as HTMLInputElement).value
    ).toBe("");
    expect(root.textContent).toContain("请查收验证邮件");
  });
});
