// Local browser + native PostgreSQL. Auth/mail transport is a synthetic fixture,
// not proof of hosted Supabase signup, real mail delivery or production rollout.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import XLSX from "xlsx-js-style";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import {
  postgresFixture,
  accountIds,
  literal,
} from "./group-collaboration-postgres-fixture.mjs";
const origin = "http://127.0.0.1:55483",
  api = "http://127.0.0.1:55482";
let db, server, browser, ssr;
const errors = [],
  calls = [],
  checks = {};
let failNextSave = false;
const previous = {
  url: process.env.VITE_SUPABASE_URL,
  key: process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
};
const prefix = "docs/acceptance/evidence/2026-12-01-collaboration-";
try {
  console.log("starting isolated source loader");
  ssr = await createServer({
    envDir: false,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  console.log("source loader ready");
  const { createDefaultState } = await ssr.ssrLoadModule("/src/defaults.ts");
  const model = createDefaultState();
  model.staff = model.staff.map((p, i) => ({
    ...p,
    name: `合成人员${i + 1}`,
    remark: "",
  }));
  model.groups.A.staff = model.staff;
  model.history = [
    {
      id: "readonly-history-record",
      date: "2026-11-30",
      flightNo: "OLD999",
      position: "历史测试岗位",
      staffId: model.staff[0].id,
      staffName: model.staff[0].name,
      startTime: "08:00",
      endTime: "09:00",
      workHours: 1,
      fatiguePoints: 1,
      remark: "隔离历史",
    },
  ];
  model.groups.A.history = model.history;
  model.groups.B.staff = structuredClone(model.staff).map((p) => ({
    ...p,
    name: `B组合成${p.id}`,
  }));
  console.log("model ready");
  await ssr.close();
  ssr = null;
  console.log("source loader closed");
  db = await postgresFixture(model);
  console.log("native database ready");
  for (let i = 1; i < 5; i++)
    await db.rpc(0, "cloud_manage_account", {
      p_session_id: "initial-device-0000",
      p_user_id: accountIds[i],
      p_group: i === 2 ? "B" : "A",
      p_write: i !== 3,
      p_status: "approved",
    });
  await db.rpc(0, "cloud_release_editor_session", {
    p_session_id: "initial-device-0000",
  });
  process.env.VITE_SUPABASE_URL = api;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY =
    "sb_publishable_isolated_browser_test";
  server = await createServer({
    envDir: false,
    server: {
      host: "127.0.0.1",
      port: 55483,
      strictPort: true,
      open: false,
      watch: { ignored: ["**/docs/**", "**/.tmp/**", "**/tests/**"] },
    },
  });
  await server.listen();
  console.log("browser server ready");
  browser = await chromium.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: true,
  });
  const token = (n) =>
    [
      Buffer.from('{"alg":"HS256","typ":"JWT"}').toString("base64url"),
      Buffer.from(
        JSON.stringify({
          sub: accountIds[n],
          role: "authenticated",
          exp: Math.floor(Date.now() / 1000) + 3600,
        })
      ).toString("base64url"),
      "synthetic-local-signature",
    ].join(".");
  const users = accountIds.map((id, n) => ({
    id,
    email: `user${n}@example.invalid`,
    aud: "authenticated",
    role: "authenticated",
    email_confirmed_at: "2026-01-01T00:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    app_metadata: {},
    user_metadata: {},
    identities: [],
  }));
  async function device(n) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      timezoneId: "Asia/Singapore",
      acceptDownloads: true,
    });
    context.setDefaultTimeout(15000);
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== api) return route.abort();
      const json = (body, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify(body),
        });
      if (request.method() === "OPTIONS") return json({});
      if (url.pathname === "/auth/v1/token")
        return json({
          access_token: token(n),
          refresh_token: `local-refresh-${n}`,
          token_type: "bearer",
          expires_in: 3600,
          user: users[n],
        });
      if (url.pathname === "/auth/v1/user") return json(users[n]);
      if (url.pathname === "/auth/v1/logout") return json({});
      if (url.pathname === "/auth/v1/signup")
        return json({ ...users[n], email_confirmed_at: null });
      const name = url.pathname.split("/rpc/")[1];
      if (!name) return route.abort();
      const args = JSON.parse(request.postData() || "{}");
      calls.push({ account: n, rpc: name });
      if (name === "cloud_save_scopes" && failNextSave) {
        failNextSave = false;
        return json(
          { code: "LOCAL_FAILURE", message: "synthetic unavailable" },
          503
        );
      }
      try {
        return json(await db.rpc(n, name, args));
      } catch (error) {
        return json(
          {
            code: error.stderr?.includes("permission denied")
              ? "42501"
              : "P0001",
            message: error.stderr || error.message,
          },
          400
        );
      }
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (d) => d.accept());
    await page.goto(origin);
    await page.locator('[name="email"]').fill(users[n].email);
    await page.locator('[name="password"]').fill("synthetic-password");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    console.log(`logged in account ${n}`);
    return { page, context, n };
  }
  const waitEditor = (d) =>
    d.page.locator("autoschedule-app").waitFor({ timeout: 25000 });
  const button = (d, name) => d.page.getByRole("button", { name, exact: true });
  async function edit(d, text) {
    await d.page.locator('button[title="配置"]').click();
    const section = d.page.locator("autoschedule-staff-config details").first();
    if (!(await section.getAttribute("open")))
      await section.locator("summary").first().click();
    const input = section.locator('input[aria-label="备注"]').first();
    await input.fill(text);
    await input.press("Tab");
    await d.page.waitForFunction(
      (text) =>
        document.querySelector("autoschedule-app")?.model.staff[0].remark ===
        text,
      text
    );
  }
  const admin = await device(0);
  await waitEditor(admin);
  const a = await device(1);
  await waitEditor(a);
  const b = await device(2);
  await waitEditor(b);
  const a2 = await device(4);
  await waitEditor(a2);
  const ro = await device(3);
  await ro.page.locator("autoschedule-readonly-workspace").waitFor();
  checks.concurrentAdminAB = true;
  console.log("concurrent accounts mounted");
  assert.equal(await a.page.locator("#active-group option").count(), 1);
  assert.equal(await b.page.locator("#active-group").inputValue(), "B");
  const pending = await device(5);
  await pending.page.getByRole("heading", { name: "等待管理员批准" }).waitFor();
  assert(!calls.some((c) => c.account === 5 && c.rpc === "cloud_load_scopes"));
  checks.pendingHasNoBusinessRead = true;
  await pending.page
    .locator('autoschedule-account-panel input[name="name"]')
    .fill("申请人");
  await pending.page
    .locator('autoschedule-account-panel select[name="group"]')
    .selectOption("B");
  await button(pending, "提交申请").click();
  await button(admin, "账号管理").click();
  const row = admin.page
    .locator("autoschedule-account-panel tr")
    .filter({ hasText: "user5@example.invalid" });
  await row.locator('[name="group"]').selectOption("B");
  await row.locator('[name="status"]').selectOption("approved");
  await row.getByRole("button", { name: "保存账号权限" }).click();
  await button(pending, "刷新申请状态").click();
  await pending.page.locator("autoschedule-readonly-workspace").waitFor();
  assert((await pending.page.textContent("body")).includes("B组 · 只读资料"));
  checks.webApproval = true;
  await admin.page.waitForFunction(
    () =>
      document
        .querySelector("[data-online]")
        ?.textContent.includes("当前还有5人在线"),
    undefined,
    { timeout: 40000 }
  );
  assert((await a.page.textContent("body")).includes("请先协调修改"));
  checks.presenceAutomaticJoin = true;
  console.log("web approval passed");
  await edit(a, "A-browser-save");
  await button(a, "保存到云端").click();
  await a.page
    .locator("[data-cloud-save-status]")
    .getByText("已保存", { exact: false })
    .waitFor();
  await edit(b, "B-browser-save");
  await button(b, "保存到云端").click();
  await b.page
    .locator("[data-cloud-save-status]")
    .getByText("已保存", { exact: false })
    .waitFor();
  checks.independentSaves = true;
  await edit(a2, "A-conflicting-input");
  await button(a2, "保存到云端").click();
  await a2.page.getByText("版本冲突", { exact: true }).waitFor();
  assert.equal(
    await a2.page
      .locator('autoschedule-staff-config input[aria-label="备注"]')
      .first()
      .inputValue(),
    "A-conflicting-input"
  );
  const download = a2.page.waitForEvent("download");
  await button(a2, "保留当前修改副本").click();
  const backup = await download;
  await backup.saveAs(`${prefix}conflict-backup.json`);
  await button(a2, "保留副本并读取最新资料").click();
  await a2.page.waitForFunction(
    () =>
      document.querySelector("autoschedule-app")?.model.staff[0].remark ===
      "A-browser-save"
  );
  checks.conflictKeepsInputAndDownload = true;
  // Reloaded A and B retain their independent cloud contents.
  await a.page.reload();
  await waitEditor(a);
  await b.page.reload();
  await waitEditor(b);
  assert.equal(
    await a.page
      .locator("autoschedule-app")
      .evaluate((e) => e.model.staff[0].remark),
    "A-browser-save"
  );
  assert.equal(
    await b.page
      .locator("autoschedule-app")
      .evaluate((e) => e.model.staff[0].remark),
    "B-browser-save"
  );
  checks.reloadPersistence = true;
  assert.equal(await ro.page.locator("autoschedule-app").count(), 0);
  assert.equal(
    await ro.page.locator('[data-cloud-action="save"]').isVisible(),
    false
  );
  const roSession = await ro.page.evaluate(
    (api) => localStorage.getItem(`autoschedule.editor-session:${api}`),
    api
  );
  const raw = await db.rpc(3, "cloud_load_scopes", { p_session_id: roSession });
  assert.deepEqual(Object.keys(raw.model.groups), ["A"]);
  await assert.rejects(
    () =>
      db.rpc(3, "cloud_save_scopes", {
        p_session_id: roSession,
        p_shared_revision: raw.versions.shared,
        p_changes: {
          A: { revision: raw.versions.A, document: raw.model.groups.A },
        },
      }),
    /WRITE_FORBIDDEN/
  );
  checks.readOnlyUiAndServer = true;
  assert.equal(
    await ro.page.locator('input[type="date"]').inputValue(),
    "2026-11-30"
  );
  const historyDownload = ro.page.waitForEvent("download");
  await button(ro, "导出所选日期班表").click();
  const historyFile = `${prefix}readonly-history.xlsx`;
  await (await historyDownload).saveAs(historyFile);
  const historyWorkbook = XLSX.read(readFileSync(historyFile), {
    type: "buffer",
  });
  const historyRows = XLSX.utils.sheet_to_json(
    historyWorkbook.Sheets["历史排班"],
    { header: 1 }
  );
  assert.equal(historyRows.length, 2);
  assert.deepEqual(historyRows[1].slice(0, 6), [
    "readonly-history-record",
    "2026-11-30",
    "OLD999",
    "历史测试岗位",
    model.staff[0].id,
    model.staff[0].name,
  ]);
  checks.readonlyHistoryWorkbookMatchesDisplayedDate = true;
  await ro.page.screenshot({ path: `${prefix}readonly.png`, fullPage: true });
  // A second page of the SAME device shares a lease and does not count twice.
  const tab = await a.context.newPage();
  await tab.goto(origin);
  await tab.locator("autoschedule-app").waitFor();
  await tab.close();
  const aSession = await a.page.evaluate(
    (api) => localStorage.getItem(`autoschedule.editor-session:${api}`),
    api
  );
  await db.rpc(1, "cloud_touch_editor_session", { p_session_id: aSession });
  checks.sameDeviceTabsSurviveClosure = true;
  // Different device: rejection, failed save, successful saved handoff.
  const other = await device(1);
  await other.page
    .getByText("等待原设备确认", { exact: false })
    .first()
    .waitFor();
  await a.page
    .getByRole("button", { name: "拒绝登录", exact: true })
    .waitFor({ timeout: 15000 });
  await button(a, "拒绝登录").click();
  await other.page
    .getByText("原设备已拒绝", { exact: false })
    .waitFor({ timeout: 15000 });
  await button(other, "重新申请登录").click();
  await edit(a, "handoff-pending-input");
  failNextSave = true;
  await a.page
    .getByRole("button", { name: "保存并允许交接", exact: true })
    .waitFor({ timeout: 15000 });
  await button(a, "保存并允许交接").click();
  await a.page
    .getByText("未确认交接，当前修改保留", { exact: false })
    .waitFor();
  assert.equal(
    await a.page
      .locator('autoschedule-staff-config input[aria-label="备注"]')
      .first()
      .inputValue(),
    "handoff-pending-input"
  );
  await button(a, "保存并允许交接").click();
  await waitEditor(other);
  assert.equal(
    await other.page
      .locator("autoschedule-app")
      .evaluate((e) => e.model.staff[0].remark),
    "handoff-pending-input"
  );
  checks.handoffRejectSaveFailAndApprove = true;
  // A fresh lease must never revive a page retaining the previous group's data.
  await db.rpc(0, "cloud_manage_account", {
    p_session_id: await admin.page.evaluate(
      (api) => localStorage.getItem(`autoschedule.editor-session:${api}`),
      api
    ),
    p_user_id: accountIds[4],
    p_group: "B",
    p_write: false,
    p_status: "approved",
  });
  await a2.page
    .getByRole("button", { name: "重新验证使用权", exact: true })
    .waitFor({ timeout: 40000 });
  await button(a2, "重新验证使用权").click();
  await a2.page.getByText("账号权限已变更", { exact: false }).first().waitFor();
  assert.equal(await a2.page.locator("autoschedule-app").count(), 1);
  let oldScopeDownloads = 0;
  a2.page.on("download", () => oldScopeDownloads++);
  // Exercise the cached editor's actual export command even while its UI is paused.
  await a2.page
    .locator("autoschedule-app")
    .evaluate((e) => e.commandHandler.handle({ type: "export-config" }));
  assert.equal(oldScopeDownloads, 0);
  const oldScopeSession = await a2.page.evaluate(
    (api) => localStorage.getItem(`autoschedule.editor-session:${api}`),
    api
  );
  await db.rpc(4, "cloud_acquire_editor_session", {
    p_session_id: oldScopeSession,
    p_takeover: false,
  });
  await assert.rejects(
    () =>
      db.rpc(4, "cloud_check_account_access", {
        p_session_id: oldScopeSession,
        p_group: "A",
        p_write: true,
        p_admin: false,
      }),
    /ACCOUNT_ACCESS_CHANGED/
  );
  await a2.page
    .locator("autoschedule-app")
    .evaluate((e) => e.commandHandler.handle({ type: "export-config" }));
  assert.equal(oldScopeDownloads, 0);
  await a2.page.reload();
  await a2.page.locator("autoschedule-readonly-workspace").waitFor();
  assert((await a2.page.textContent("body")).includes("B组 · 只读资料"));
  checks.reacquiredLeaseCannotResumeOrExportOldScope = true;
  // A permission change invalidates requests from the already-open old page.
  await button(admin, "收起账号管理").click();
  await button(admin, "账号管理").click();
  const target = admin.page
    .locator("autoschedule-account-panel tr")
    .filter({ hasText: "user3@example.invalid" });
  await target.locator('[name="status"]').selectOption("disabled");
  await target.getByRole("button", { name: "保存账号权限" }).click();
  await assert.rejects(
    () => db.rpc(3, "cloud_load_scopes", { p_session_id: roSession }),
    /ACCOUNT_FORBIDDEN/
  );
  checks.disableOldPageServer = true;
  let revokedDownloads = 0;
  ro.page.on("download", () => revokedDownloads++);
  await ro.page
    .getByRole("button", { name: "导出本组配置", exact: true })
    .click();
  await ro.page
    .getByText("账号尚未批准或已停用", { exact: false })
    .first()
    .waitFor();
  assert.equal(revokedDownloads, 0);
  checks.disabledPageExportDenied = true;
  // Presence refresh and expiry use server time; no fabricated "editing" status.
  const adminSession = await admin.page.evaluate(
    (api) => localStorage.getItem(`autoschedule.editor-session:${api}`),
    api
  );
  let online = await db.rpc(0, "cloud_online_accounts", {
    p_session_id: adminSession,
  });
  assert.equal(new Set(online.map((p) => p.id)).size, online.length);
  const logout = pending.page.locator('[data-cloud-action="logout"]');
  const menu = pending.page.locator("details").filter({ has: logout });
  if (!(await menu.getAttribute("open"))) await menu.locator("summary").click();
  await logout.click();
  await pending.page.locator('[name="email"]').waitFor();
  await admin.page.waitForFunction(
    () =>
      document
        .querySelector("[data-online]")
        ?.textContent.includes("当前还有3人在线"),
    undefined,
    { timeout: 40000 }
  );
  // Stop all requests from B, then expire its server lease. The displayed list
  // must remove the identity on its next heartbeat without reloading the page.
  await b.context.setOffline(true);
  await db.query(
    `update autoschedule_editor_sessions set expires_at=now()-interval '1 second' where user_id=${literal(accountIds[2])}`
  );
  online = await db.rpc(0, "cloud_online_accounts", {
    p_session_id: adminSession,
  });
  assert(!online.some((p) => p.id === accountIds[2]));
  await admin.page.waitForFunction(
    () =>
      document
        .querySelector("[data-online]")
        ?.textContent.includes("当前还有2人在线"),
    undefined,
    { timeout: 40000 }
  );
  checks.presenceDedupAndExpiry = true;
  checks.presenceAutomaticLogoutAndDisconnect = true;
  await admin.page.setViewportSize({ width: 390, height: 844 });
  assert(
    await admin.page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1
    )
  );
  checks.mobileNoPageOverflow = true;
  await admin.page.screenshot({ path: `${prefix}mobile.png`, fullPage: true });
  assert.deepEqual(errors, []);
  const result = {
    environment:
      "Real Chrome independent contexts, actual Vite entry and official SDK, native isolated PostgreSQL roles; intercepted synthetic Auth/mail transport; no production connection",
    checks,
    pageErrors: errors,
    limitations: [
      "Hosted Supabase Auth, real email verification and production migration are not verified.",
      "Native multi-device hardware and real production business files not used.",
    ],
  };
  writeFileSync(
    `${prefix}browser.json`,
    JSON.stringify(result, null, 2) + "\n"
  );
  console.log(JSON.stringify(result));
} catch (error) {
  for (const context of browser?.contexts() ?? [])
    for (const page of context.pages()) {
      console.log(
        "failed page",
        page.url(),
        (await page.textContent("body").catch(() => ""))?.slice(0, 2500)
      );
      await page
        .screenshot({ path: ".tmp/collaboration-browser-failure.png" })
        .catch(() => {});
    }
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  await ssr?.close();
  db?.close();
  if (previous.url === undefined) delete process.env.VITE_SUPABASE_URL;
  else process.env.VITE_SUPABASE_URL = previous.url;
  if (previous.key === undefined)
    delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = previous.key;
}
