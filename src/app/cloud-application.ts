import { mountAutoscheduleApp, type MountedAutoscheduleApp } from "../app";
import { CloudError, type CloudBackend } from "./cloud-contract";
import { CloudWorkspace } from "./cloud-workspace";
import {
  createBrowserCloudPersistence,
  editorSessionId,
  readCloudRecoveryFile,
  type BrowserCloudPersistence,
} from "../infrastructure/cloud-recovery-store";
import { downloadBlob } from "../utils";
import {
  CloudPanelElement,
  type CloudCommand,
  type CloudPanelState,
} from "../ui/components/cloud-panel";
import { PublicScheduleElement } from "../ui/components/public-schedule";
import { OperationAuditController } from "./operation-audit-controller";
import {
  OperationAuditPageElement,
  type AuditPageCommand,
} from "../ui/components/operation-audit-page";
import { WorkspaceVersionsController } from "./workspace-versions-controller";
import { EditorSessionPoller } from "./editor-session-poller";
import type { AccountAccess } from "./account-access";
import { AccountPanelElement } from "../ui/components/account-panel";
import { ReadonlyWorkspaceElement } from "../ui/components/readonly-workspace";
import {
  WorkspaceVersionsPageElement,
  type WorkspaceVersionsCommand,
} from "../ui/components/workspace-versions-page";

const TOKEN_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CloudApplicationOptions {
  persistence?: (scope: string, userId: string) => BrowserCloudPersistence;
  location?: Pick<Location, "href" | "hash">;
  confirm?: (message: string) => boolean;
  alert?: (message: string) => void;
  mountEditor?: typeof mountAutoscheduleApp;
  download?: (json: string) => void;
  now?: () => number;
}

export function mountCloudApplication(
  root: HTMLElement,
  backend: CloudBackend,
  scope: string,
  options: CloudApplicationOptions = {}
): { dispose(): void } {
  const location = options.location ?? window.location;
  const now = options.now ?? Date.now;
  const token = new URLSearchParams(location.hash.slice(1)).get("schedule");
  let disposed = false;
  if (token !== null && !backend.accounts) {
    const view = new PublicScheduleElement();
    root.replaceChildren(view);
    if (!TOKEN_PATTERN.test(token))
      view.message = "查看链接不完整，请向管理员索取有效链接。";
    else
      void backend
        .readPublication(token)
        .then((schedule) => {
          if (disposed) return;
          view.schedule = schedule;
          if (!schedule) view.message = "未找到已发布班表，请核对查看链接。";
        })
        .catch(() => {
          if (!disposed)
            view.message = "班表暂时无法读取，请检查网络或稍后刷新。";
        });
    return {
      dispose: () => {
        disposed = true;
        view.remove();
      },
    };
  }

  const panel = new CloudPanelElement();
  const accountPanel = new AccountPanelElement();
  const editorRoot = document.createElement("div");
  const auditRoot = document.createElement("div");
  const versionsRoot = document.createElement("div");
  versionsRoot.hidden = true;
  auditRoot.hidden = true;
  root.replaceChildren(
    panel,
    accountPanel,
    editorRoot,
    auditRoot,
    versionsRoot
  );
  let access: AccountAccess | null = null;
  let audit: OperationAuditController | null = null;
  let versions: WorkspaceVersionsController | null = null;
  let workspace: CloudWorkspace | null = null;
  let editor: MountedAutoscheduleApp | null = null;
  let epoch = 0;
  let pendingCommand: CloudCommand["type"] | null = null;
  let persistence: BrowserCloudPersistence | null = null;
  const sessionId = editorSessionId(scope);
  let sessionHeld = false;
  let heartbeatTimer: number | undefined;
  let state: CloudPanelState = {
    phase: "loading",
    busy: true,
    message: "正在验证登录与读取云端数据…",
    notice: null,
    saveFeedback: { phase: "idle" },
    dirty: false,
    version: 0,
    conflict: false,
    canImport: false,
    cacheWarning: "",
    shareUrl: "",
    sessionActive: false,
  };
  const render = (patch: Partial<CloudPanelState> = {}) => {
    if (disposed) return;
    state = { ...state, ...patch };
    if (workspace)
      state = {
        ...state,
        dirty:
          workspace.hasUnsavedChanges || Boolean(editor?.hasUnsavedRules()),
        version: workspace.cloudVersion,
        conflict: workspace.recoveryConflict,
        cacheWarning: workspace.cacheWarning,
        canImport: workspace.cloudVersion === 0,
      };
    editorRoot.inert =
      state.busy || state.conflict || Boolean(state.sessionPaused);
    editorRoot.hidden =
      state.conflict || Boolean(state.auditOpen) || Boolean(state.versionsOpen);
    auditRoot.hidden = state.phase !== "editor" || !state.auditOpen;
    versionsRoot.hidden = state.phase !== "editor" || !state.versionsOpen;
    const versionsPage =
      versionsRoot.firstElementChild as WorkspaceVersionsPageElement | null;
    if (versionsPage) {
      versionsPage.busy = state.busy;
      versionsPage.canRestore = !state.conflict;
    }
    panel.state = state;
    accountPanel.access = access;
    accountPanel.busy = state.busy;
  };
  const closeEditor = () => {
    sessionPoller.stop();
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
    if (sessionHeld) {
      sessionHeld = false;
      // Other tabs on the same device share this id. Closing one tab must not
      // release their lease; explicit logout releases, abnormal closure expires.
    }
    versions?.dispose();
    versions = null;
    versionsRoot.replaceChildren();
    audit?.dispose();
    audit = null;
    auditRoot.replaceChildren();
    state = {
      ...state,
      auditOpen: false,
      versionsOpen: false,
      incomingRequest: null,
      sessionPaused: false,
    };
    editor?.dispose();
    workspace?.dispose();
    editor = null;
    workspace = null;
    editorRoot.replaceChildren();
  };
  const authorizeRead = async () => {
    if (backend.accounts && access)
      await backend.accounts.check(access, sessionId);
    await backend.touchSession(sessionId);
  };
  const mountEditor = (current: CloudWorkspace) => {
    if (access && !access.canWrite) {
      const view = new ReadonlyWorkspaceElement();
      view.model = current.store.getState().model;
      view.addEventListener("readonly-export", (event) => {
        const { kind, date } = (
          event as CustomEvent<{ kind: "config" | "schedule"; date: string }>
        ).detail;
        void (async () => {
          try {
            await authorizeRead();
            if (disposed || workspace !== current || state.sessionPaused)
              return;
            const { buildConfigWorkbook, writeWorkbook } =
              await import("../infrastructure/excel");
            const { buildReadonlyScheduleWorkbook } =
              await import("../infrastructure/readonly-workbook");
            if (disposed || workspace !== current) return;
            const model = current.store.getState().model;
            writeWorkbook(
              kind === "config"
                ? buildConfigWorkbook(model)
                : buildReadonlyScheduleWorkbook(model, date),
              `${model.activeGroupId}组_${kind === "config" ? "配置" : date + "班表"}.xlsx`
            );
          } catch (error) {
            pauseSession(error);
          }
        })();
      });
      editorRoot.replaceChildren(view);
      editor = {
        dispose: () => view.remove(),
        canTransferWorkspace: () => true,
        hasUnsavedRules: () => false,
        confirmLeaveRules: () => true,
      };
      return;
    }
    editor = (options.mountEditor ?? mountAutoscheduleApp)(editorRoot, {
      store: current.store,
      cloud: true,
      access: access ?? undefined,
      authorizeRead: backend.accounts ? authorizeRead : undefined,
      preferences: persistence!.preferences,
      onRulesChange: () => render(),
      shouldWarnOnExit: () =>
        current.hasUnsavedChanges ||
        pendingCommand === "save" ||
        pendingCommand === "decide-login" ||
        pendingCommand === "restore-version",
    });
  };
  const pauseSession = (error: unknown) => {
    if (disposed || !workspace) return;
    sessionPoller.stop();
    render({
      sessionPaused: true,
      message:
        error instanceof Error
          ? error.message
          : "暂时无法验证编辑使用权，当前输入保留。",
      notice: "error",
    });
  };
  const sessionPoller = new EditorSessionPoller(
    backend,
    sessionId,
    (request) => {
      if (disposed) return;
      if (workspace) {
        render({
          incomingRequest: request?.status === "pending" ? request : null,
        });
        return;
      }
      if (!state.outgoingRequest || !request) return;
      if (request.id !== state.outgoingRequest.id) return;
      render({ outgoingRequest: request });
      if (request.status === "pending") return;
      sessionPoller.stop();
      if (request.status === "approved") void connect();
      else
        render({
          phase: "error",
          busy: false,
          sessionActive: true,
          notice: "error",
          message:
            request.status === "rejected"
              ? "原设备已拒绝，本次登录未获允许。"
              : request.status === "cancelled"
                ? "本次登录申请已取消。"
                : "原设备未确认，登录申请已超时，请稍后重新申请。",
        });
    },
    (error) => {
      if (workspace) pauseSession(error);
      else
        render({
          message: "暂时无法查询登录申请结果，尚未获准进入，请检查网络。",
          notice: "error",
        });
    }
  );
  const connect = async () => {
    const request = ++epoch;
    closeEditor();
    access = null;
    accountPanel.online = null;
    accountPanel.open = false;
    accountPanel.accounts = [];
    render({
      phase: "loading",
      busy: true,
      message: "正在验证登录与读取云端数据…",
      shareUrl: "",
      notice: null,
      saveFeedback: { phase: "idle" },
      outgoingRequest: null,
      access: null,
    });
    try {
      const userId = await backend.currentUser();
      if (disposed || request !== epoch) return;
      if (!userId) {
        render({
          phase: "login",
          busy: false,
          message: "",
          dirty: false,
          conflict: false,
          cacheWarning: "",
          sessionActive: false,
        });
        return;
      }
      if (backend.accounts) {
        access = await backend.accounts.status();
        if (disposed || request !== epoch) return;
        render({ access });
        if (access.status !== "approved") {
          render({
            phase: "account",
            busy: false,
            message: "",
            dirty: false,
            conflict: false,
          });
          return;
        }
      }
      await backend.acquireSession(sessionId);
      if (disposed || request !== epoch) {
        void backend.releaseSession(sessionId).catch(() => {});
        return;
      }
      sessionHeld = true;
      const remote = await backend.load();
      if (disposed || request !== epoch) return;
      persistence = (options.persistence ?? createBrowserCloudPersistence)(
        scope,
        access
          ? `${userId}:${access.admin ? "admin" : access.groupId}:${access.canWrite ? "write" : "read"}`
          : userId
      );
      let recoveryFailure = "";
      try {
        await persistence.recovery.initialize?.();
      } catch (error) {
        // Keep an existing raw copy available through the original backup/conflict UI.
        if (persistence.recovery.raw() === null) throw error;
        recoveryFailure =
          error instanceof Error
            ? error.message
            : "本机副本迁移未完成，原副本保留。";
      }
      if (disposed || request !== epoch) return;
      workspace = new CloudWorkspace(
        backend,
        remote,
        persistence.recovery,
        sessionId,
        access ?? undefined
      );
      if (recoveryFailure) workspace.cacheWarning = recoveryFailure;
      const current = workspace;
      current.onChange = () => render();
      mountEditor(current);
      const refreshOnline = async () => {
        if (!backend.accounts) return;
        try {
          const peers = await backend.accounts.online(sessionId);
          if (!disposed && workspace === current) accountPanel.online = peers;
        } catch {
          if (!disposed && workspace === current) accountPanel.online = null;
        }
      };
      void refreshOnline();
      if (token !== null && backend.accounts) {
        if (!TOKEN_PATTERN.test(token)) throw new Error("查看链接不完整。");
        const publicView = new PublicScheduleElement();
        publicView.schedule = await backend.readPublication(token);
        if (disposed || workspace !== current) return;
        editor?.dispose();
        editorRoot.replaceChildren(publicView);
        editor = {
          dispose: () => publicView.remove(),
          canTransferWorkspace: () => true,
          hasUnsavedRules: () => false,
          confirmLeaveRules: () => true,
        };
      }
      heartbeatTimer = window.setInterval(() => {
        void authorizeRead()
          .then(() => {
            void refreshOnline();
            if (!disposed && workspace === current && state.sessionPaused) {
              render({
                sessionPaused: false,
                message: "使用权已恢复，可以继续操作。",
                notice: "info",
              });
              sessionPoller.start(null);
            }
          })
          .catch((error) => {
            if (disposed || !sessionHeld) return;
            if (workspace === current) pauseSession(error);
          });
      }, 30_000);
      render({
        phase: "editor",
        busy: false,
        message: "",
        sessionActive: false,
      });
      sessionPoller.start(null);
    } catch (error) {
      if (sessionHeld && !workspace) {
        sessionHeld = false;
        void backend.releaseSession(sessionId).catch(() => {});
      }
      if (
        !disposed &&
        request === epoch &&
        error instanceof CloudError &&
        error.kind === "session" &&
        !workspace
      ) {
        const requestId = globalThis.crypto.randomUUID();
        try {
          const loginRequest = await backend.requestSession(
            sessionId,
            requestId
          );
          if (disposed || request !== epoch) {
            void backend
              .cancelSessionRequest(sessionId, requestId)
              .then(() => backend.releaseSession(sessionId))
              .catch(() => {});
            return;
          }
          render({
            phase: "error",
            busy: false,
            sessionActive: true,
            outgoingRequest: loginRequest,
            message: "已向原设备申请登录，等待原设备确认。",
            notice: "info",
          });
          sessionPoller.start(requestId);
          return;
        } catch (requestError) {
          if (disposed || request !== epoch) return;
          error = requestError;
        }
      }
      if (!disposed && request === epoch)
        render({
          phase: "error",
          busy: false,
          sessionActive:
            error instanceof CloudError && error.kind === "session",
          message:
            error instanceof Error
              ? error.message
              : "云端连接失败，未打开编辑页面。",
        });
    }
  };
  const confirm = options.confirm ?? globalThis.confirm;
  const alert = options.alert ?? ((message: string) => window.alert(message));
  const download =
    options.download ??
    ((json: string) =>
      downloadBlob(
        new Blob([json], { type: "application/json" }),
        "排班云端恢复副本.json"
      ));
  const cancelLoginRequest = async () => {
    const request = state.outgoingRequest;
    if (!request) return;
    sessionPoller.stop();
    await backend.cancelSessionRequest(sessionId, request.id);
    // Approval and cancellation can cross on the network. Release only our id.
    await backend.releaseSession(sessionId);
    if (state.outgoingRequest?.id === request.id)
      render({ outgoingRequest: null });
  };
  const handle = async (command: CloudCommand) => {
    if (pendingCommand !== null || disposed) return;
    if (
      command.type === "accounts" ||
      command.type === "manage-account" ||
      command.type === "apply-account"
    ) {
      if (!backend.accounts) return;
      if (command.type !== "apply-account" && !access?.admin) return;
      pendingCommand = command.type;
      render({ busy: true });
      try {
        if (command.type === "apply-account") {
          access = await backend.accounts.apply(command.group, command.name);
          render({
            access,
            message: "申请已提交，等待管理员批准。",
            notice: "info",
          });
        } else if (command.type === "accounts") {
          accountPanel.open = !accountPanel.open;
          if (accountPanel.open)
            accountPanel.accounts = await backend.accounts.list(sessionId);
        } else {
          await backend.accounts.manage(
            sessionId,
            command.id,
            command.group,
            command.write,
            command.status
          );
          accountPanel.accounts = await backend.accounts.list(sessionId);
          render({
            message: "账号权限已在服务器更新，旧页面后续请求将按新权限执行。",
            notice: "info",
          });
        }
      } catch (error) {
        render({
          message: error instanceof Error ? error.message : "账号操作未成功",
          notice: "error",
        });
      } finally {
        pendingCommand = null;
        render({ busy: false });
      }
      return;
    }
    if (
      access &&
      !access.canWrite &&
      [
        "save",
        "restore",
        "restore-version",
        "import-local",
        "publish",
      ].includes(command.type)
    ) {
      render({ message: "当前账号只有查看权限。", notice: "error" });
      return;
    }
    if (
      access &&
      !access.admin &&
      ["audit", "versions", "restore-version"].includes(command.type)
    )
      return;
    if (command.type === "decide-login") {
      const current = workspace;
      if (
        !current ||
        state.sessionPaused ||
        state.incomingRequest?.id !== command.id ||
        state.incomingRequest.status !== "pending"
      )
        return;
      if (
        command.allow &&
        (!editor?.canTransferWorkspace() || editor.hasUnsavedRules())
      ) {
        render({
          message:
            "请先结束排班计算、保存或取消历史编辑，并保存规则及航班档案，再允许交接。当前修改保留。",
          notice: "error",
        });
        return;
      }
      pendingCommand = command.type;
      sessionPoller.stop();
      render({ busy: true });
      try {
        if (command.allow && current.hasUnsavedChanges) {
          render({ saveFeedback: { phase: "saving" } });
          await current.save();
          if (disposed || workspace !== current) return;
          render({ saveFeedback: { phase: "saved", savedAt: now() } });
        }
        await backend.decideSessionRequest(
          sessionId,
          command.id,
          command.allow
        );
        if (disposed || workspace !== current) return;
        if (command.allow) {
          ++epoch;
          closeEditor();
          render({
            phase: "error",
            busy: false,
            sessionActive: false,
            outgoingRequest: null,
            dirty: false,
            message: "已允许另一台设备登录，本设备已结束编辑。",
            notice: "info",
          });
        } else
          render({
            incomingRequest: null,
            message: "已拒绝另一台设备登录，你可以继续操作。",
            notice: "info",
          });
      } catch (error) {
        if (!disposed && workspace === current) {
          if (state.saveFeedback.phase === "saving") {
            const message =
              error instanceof Error ? error.message : "云端保存未成功";
            render({
              saveFeedback: {
                phase: "failed",
                kind: error instanceof CloudError ? error.kind : "unknown",
                message,
              },
            });
            alert(`云端保存失败\n${message}\n\n未交接，当前修改保留，请重试。`);
          }
          render({
            message: `${error instanceof Error ? error.message : "操作失败"}；未确认交接，当前修改保留。`,
            notice: "error",
          });
          if (error instanceof CloudError && error.kind === "session")
            pauseSession(error);
        }
      } finally {
        pendingCommand = null;
        render({ busy: false });
        if (!disposed && workspace === current && !state.sessionPaused)
          sessionPoller.start(null);
      }
      return;
    }
    if (command.type === "versions") {
      if (!workspace || state.phase !== "editor") return;
      if (!state.versionsOpen && editor && !editor.confirmLeaveRules(confirm))
        return;
      if (!versions) {
        versions = new WorkspaceVersionsController(backend);
        const page = new WorkspaceVersionsPageElement();
        page.view = versions.view;
        const currentVersions = versions;
        versions.onChange = (view) => {
          page.view = view;
        };
        page.addEventListener("versions-command", (event) => {
          if (
            disposed ||
            currentVersions !== versions ||
            pendingCommand !== null
          )
            return;
          const action = (event as CustomEvent<WorkspaceVersionsCommand>)
            .detail;
          if (action.type === "back") void handle({ type: "workspace" });
          else if (action.type === "refresh") void currentVersions.load();
          else if (action.type === "restore")
            void handle({ type: "restore-version", id: action.id });
        });
        versionsRoot.replaceChildren(page);
      }
      render({ versionsOpen: true, auditOpen: false });
      await versions.load();
      return;
    }
    if (command.type === "audit" || command.type === "workspace") {
      if (!workspace || state.phase !== "editor") return;
      if (command.type === "workspace") {
        render({ auditOpen: false, versionsOpen: false });
      } else {
        if (editor && !editor.confirmLeaveRules(confirm)) return;
        if (!audit) {
          audit = new OperationAuditController(backend);
          const page = new OperationAuditPageElement();
          page.view = audit.view;
          const currentAudit = audit;
          audit.onChange = (view) => {
            page.view = view;
          };
          page.addEventListener("audit-command", (event) => {
            if (disposed || currentAudit !== audit) return;
            const action = (event as CustomEvent<AuditPageCommand>).detail;
            if (action.type === "back") void handle({ type: "workspace" });
            else if (action.type === "refresh" || action.type === "more")
              void currentAudit.load(action.type === "more");
            else if ("id" in action)
              void currentAudit.expand(
                action.id,
                action.type === "details-more"
              );
          });
          auditRoot.replaceChildren(page);
        }
        render({ auditOpen: true, versionsOpen: false });
        await audit.load();
      }
      return;
    }
    if (command.type === "restore-version") {
      if (
        !workspace ||
        !state.versionsOpen ||
        !versions ||
        versions.view.loading ||
        workspace.recoveryConflict
      )
        return;
      const entry = versions.view.entries.find(
        (entry) => entry.id === command.id
      );
      if (!entry) return;
      if (!editor?.canTransferWorkspace()) {
        render({
          message: "请先结束排班计算，或保存/取消历史编辑，再进行云端操作。",
          notice: "error",
        });
        return;
      }
      if (
        !confirm(
          `将云端完整资料恢复到 ${new Date(entry.createdAt).toLocaleString("zh-CN")}（版本${entry.version}，上传账号：${entry.actor ?? "未知"}）。\n包含A/B两组及共用资料；当前云端资料会先自动备份，已发布班表不变。${workspace.hasUnsavedChanges || editor.hasUnsavedRules() ? "\n本机尚有未上传修改或未保存规则，成功恢复后将放弃这些修改；取消或失败仍保留。" : ""}\n是否继续？`
        )
      )
        return;
    }
    pendingCommand = command.type;
    const actionWorkspace = workspace;
    render({
      busy: true,
      message: "",
      notice: null,
      ...(command.type === "save"
        ? { saveFeedback: { phase: "saving" as const } }
        : {}),
    });
    try {
      if (command.type === "register") {
        if (!backend.accounts) throw new Error("账号注册服务未启用。");
        await backend.accounts.register(command.email, command.password);
        render({
          phase: "login",
          message:
            "注册申请已发送，请查收验证邮件；完成邮箱验证后登录并申请班组。批准前不能读取排班资料。",
          notice: "info",
        });
      } else if (command.type === "login") {
        await backend.signIn(command.email, command.password);
        await connect();
      } else if (command.type === "retry") {
        await connect();
      } else if (command.type === "logout" && !workspace) {
        sessionPoller.stop();
        await cancelLoginRequest();
        await backend.signOut();
        await connect();
      } else if (workspace) {
        if (command.type === "resume-session") {
          if (backend.accounts && access)
            await backend.accounts.check(access, null);
          await backend.acquireSession(sessionId);
          if (disposed || workspace !== actionWorkspace) return;
          render({
            sessionPaused: false,
            message: "使用权已恢复，可以继续操作。",
            notice: "info",
          });
          sessionPoller.start(null);
          return;
        }
        if (command.type === "reload-latest") {
          if (editor?.hasUnsavedRules() || !editor?.canTransferWorkspace())
            throw new Error(
              "请先保存规则、航班档案或结束当前编辑，再保留副本读取最新资料。"
            );
          if (
            !confirm(
              "将下载当前修改副本，再读取云端最新资料。请保留下载文件并自行核对，不会自动合并。是否继续？"
            )
          )
            return;
          if (backend.accounts) await authorizeRead();
          if (disposed || workspace !== actionWorkspace) return;
          download(workspace.recoveryJson());
          await workspace.discardRecovery();
          if (disposed || workspace !== actionWorkspace) return;
          await connect();
          return;
        }
        if (
          state.sessionPaused &&
          command.type !== "download" &&
          command.type !== "logout"
        )
          throw new Error("编辑已暂停，请先重新验证使用权。当前输入保留。");
        if (!editor?.canTransferWorkspace())
          throw new Error(
            "请先结束排班计算，或保存/取消历史编辑，再进行云端操作。"
          );
        if (
          editor.hasUnsavedRules() &&
          (command.type === "save" ||
            command.type === "publish" ||
            command.type === "download")
        )
          throw new Error(
            "规则或航班档案有未保存的修改，请先点击“保存规则”或配置页的“确认并保存航班档案”，再进行云端保存、发布或下载。"
          );
        if (command.type === "download") {
          if (backend.accounts) await authorizeRead();
          download(workspace.recoveryJson());
          render({
            message: "恢复副本已下载。",
            notice: "info",
          });
        } else {
          switch (command.type) {
            case "restore-version":
              await workspace.restoreVersion(command.id);
              if (workspace !== actionWorkspace || disposed) return;
              // Dispose old editor drafts only after a successful restore receipt.
              editor.dispose();
              editorRoot.replaceChildren();
              mountEditor(workspace);
              render({
                versionsOpen: false,
                auditOpen: false,
                message: "已恢复所选历史版本，云端和本机工作区已同步。",
                notice: "info",
                saveFeedback: { phase: "saved", savedAt: now() },
              });
              break;
            case "save":
              await workspace.save();
              if (workspace !== actionWorkspace) return;
              render({ saveFeedback: { phase: "saved", savedAt: now() } });
              break;
            case "publish": {
              const publication = await workspace.publish();
              if (workspace !== actionWorkspace) return;
              const url = new URL(location.href);
              url.hash = `schedule=${publication.token}`;
              render({
                shareUrl: url.href,
                message: `已发布 ${publication.snapshot.groupId} 组 ${publication.snapshot.date} 班表。`,
                notice: "info",
              });
              break;
            }
            case "import-local":
              if (
                confirm(
                  "只把当前浏览器的完整两组资料带入编辑区，不立即上传。确认后请核对并点击保存到云端；原本地资料保留。"
                )
              ) {
                if (!editor.confirmLeaveRules(confirm)) break;
                const local = persistence?.loadLocalModel();
                if (!local)
                  throw new Error(
                    "当前浏览器没有旧本地数据，可通过现有Excel导入入口恢复配置。"
                  );
                await workspace.importLocal(local);
                if (disposed || workspace !== actionWorkspace) return;
                render({
                  message: "已导入，尚未保存到云端。",
                  notice: "info",
                  saveFeedback: { phase: "idle" },
                });
              }
              break;
            case "discard":
              if (
                confirm(
                  "放弃当前设备尚未保存到云端的修改，改用已保存的云端内容？此操作不会改写云端。"
                )
              ) {
                if (!editor.confirmLeaveRules(confirm)) break;
                await workspace.discardRecovery();
                if (disposed || workspace !== actionWorkspace) return;
                render({ saveFeedback: { phase: "idle" } });
              }
              break;
            case "restore": {
              const restored = await readCloudRecoveryFile(command.file);
              if (workspace !== actionWorkspace) return;
              if (
                confirm(
                  "用此恢复副本替换当前编辑区的两组资料？不会立即改写云端，确认后请核对并重新保存。"
                )
              ) {
                if (!editor.confirmLeaveRules(confirm)) break;
                await workspace.restoreRecovery(restored);
                if (disposed || workspace !== actionWorkspace) return;
                render({
                  message: "已导入，尚未保存到云端。",
                  notice: "info",
                  saveFeedback: { phase: "idle" },
                });
              }
              break;
            }
            case "logout":
              if (
                workspace.hasUnsavedChanges &&
                !confirm(
                  "还有修改未保存到云端。\n请点“取消”，回到工作台点击“保存到云端”，保存成功后再退出。\n点“确定”将直接退出，未保存的修改无法从云端读取。确定仍要退出？"
                )
              ) {
                render({
                  message:
                    "已取消退出，请先点击“保存到云端”，保存成功后再退出。",
                  notice: "info",
                });
                break;
              }
              if (!editor.confirmLeaveRules(confirm)) break;
              if (!workspace.recoveryConflict) await workspace.stash();
              if (disposed || workspace !== actionWorkspace) return;
              await backend.releaseSession(sessionId);
              if (disposed || workspace !== actionWorkspace) return;
              closeEditor();
              await backend.signOut();
              ++epoch;
              render({
                phase: "login",
                dirty: false,
                conflict: false,
                canImport: false,
                cacheWarning: "",
                shareUrl: "",
                message: "已退出当前设备。",
                saveFeedback: { phase: "idle" },
              });
              break;
          }
        }
      }
    } catch (error) {
      if (!disposed && (!actionWorkspace || workspace === actionWorkspace)) {
        const message =
          error instanceof Error ? error.message : "操作未成功，请重试。";
        if (error instanceof CloudError && error.kind === "session") {
          if (command.type === "save") {
            render({
              saveFeedback: { phase: "failed", kind: "session", message },
            });
            alert(
              `云端保存失败\n${message}\n\n当前修改保留，请重新验证使用权后重试。`
            );
          }
          pauseSession(error);
          return;
        }
        render(
          command.type === "save"
            ? {
                message: "",
                saveFeedback: {
                  phase: "failed",
                  kind: error instanceof CloudError ? error.kind : "unknown",
                  message,
                },
              }
            : { message, notice: "error" }
        );
        if (command.type === "save")
          alert(
            `云端保存失败\n${message}\n\n尚未确认保存到云端，请不要关闭页面，核对后重新点击“保存到云端”。`
          );
        if (!workspace && state.outgoingRequest?.status === "pending")
          sessionPoller.start(state.outgoingRequest.id);
      }
    } finally {
      pendingCommand = null;
      render({ busy: false });
    }
  };
  const listener = (event: Event) => {
    void handle((event as CustomEvent<CloudCommand>).detail);
  };
  panel.addEventListener("cloud-command", listener);
  accountPanel.addEventListener("cloud-command", listener);
  const unsubscribeAuth = backend.onSignedOut(() => {
    // Never await another Auth operation inside Supabase's synchronous callback.
    queueMicrotask(() => {
      if (disposed) return;
      ++epoch;
      void cancelLoginRequest().catch(() => {});
      try {
        if (
          workspace &&
          !workspace.recoveryConflict &&
          editor?.canTransferWorkspace()
        )
          void Promise.resolve(workspace.stash()).catch(() => {});
      } catch {
        /* Existing committed recovery copy remains. */
      }
      closeEditor();
      access = null;
      accountPanel.accounts = [];
      accountPanel.online = null;
      accountPanel.open = false;
      render({
        phase: "login",
        busy: false,
        dirty: false,
        conflict: false,
        canImport: false,
        cacheWarning: "",
        shareUrl: "",
        message: "登录已结束，请重新登录。",
        notice: null,
        saveFeedback: { phase: "idle" },
        outgoingRequest: null,
      });
    });
  });
  render();
  void connect();
  return {
    dispose: () => {
      ++epoch;
      try {
        if (
          workspace &&
          !workspace.recoveryConflict &&
          editor?.canTransferWorkspace()
        )
          void Promise.resolve(workspace.stash()).catch(() => {});
      } catch {
        /* Exit warning also protects unsaved editor changes. */
      }
      disposed = true;
      void cancelLoginRequest().catch(() => {});
      unsubscribeAuth();
      panel.removeEventListener("cloud-command", listener);
      accountPanel.removeEventListener("cloud-command", listener);
      closeEditor();
      panel.remove();
      accountPanel.remove();
    },
  };
}
