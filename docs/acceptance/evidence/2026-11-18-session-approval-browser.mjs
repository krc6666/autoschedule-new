// Run only after owner authorizes browser validation. Synthetic local data only.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { PGlite } from "@electric-sql/pglite";
import { createServer, preview } from "vite";

const prefix = "docs/acceptance/evidence/2026-11-18-session-approval-";
const admin = "00000000-0000-4000-8000-000000000001";
const email = "local-approval@example.invalid";
const origin = "http://127.0.0.1:55392";
const configuration = Object.fromEntries(
  readFileSync(".env.local", "utf8")
    .split(/\r?\n/)
    .filter(
      (line) =>
        line.trim() && !line.trim().startsWith("#") && line.includes("=")
    )
    .map((line) => {
      const i = line.indexOf("=");
      return [
        line.slice(0, i).trim(),
        line
          .slice(i + 1)
          .trim()
          .replace(/^["']|["']$/g, ""),
      ];
    })
);
const apiOrigin = new URL(configuration.VITE_SUPABASE_URL).origin;
const db = new PGlite();
let browser, server, ssr;
const pageErrors = [];
const calls = [];
let failNextSave = false;
const allowed = new Set([
  "cloud_acquire_editor_session",
  "cloud_touch_editor_session",
  "cloud_release_editor_session",
  "cloud_request_editor_session",
  "cloud_poll_editor_request",
  "cloud_decide_editor_request",
  "cloud_cancel_editor_request",
  "cloud_load_workspace",
  "cloud_save_workspace_locked",
  "cloud_list_audit",
  "cloud_list_workspace_versions",
]);
const user = {
  id: admin,
  aud: "authenticated",
  role: "authenticated",
  email,
  email_confirmed_at: "2026-01-01T00:00:00Z",
  created_at: "2026-01-01T00:00:00Z",
  app_metadata: {},
  user_metadata: {},
};
const token = () =>
  [
    Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
      "base64url"
    ),
    Buffer.from(
      JSON.stringify({
        sub: admin,
        role: "authenticated",
        aud: "authenticated",
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    ).toString("base64url"),
    "local-synthetic-signature",
  ].join(".");

async function setupDatabase() {
  ssr = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
  });
  const { createDefaultState } = await ssr.ssrLoadModule("/src/defaults.ts");
  const { createAutoscheduleStore } = await ssr.ssrLoadModule(
    "/src/app/store/autoschedule-store.ts"
  );
  const initial = createDefaultState();
  for (const workspace of [initial, ...Object.values(initial.groups)]) {
    workspace.staff = workspace.staff.map((person, i) => ({
      ...person,
      name: `测试人员${i + 1}`,
      remark: "",
    }));
    workspace.assignments = [];
    workspace.history = [];
  }
  const store = createAutoscheduleStore({
    initialState: initial,
    persistence: {
      load: () => initial,
      save: (state) => ({ state, sizeBytes: 0, nearCapacity: false }),
      clear() {},
    },
  });
  const model = JSON.stringify(store.getState().model);
  await ssr.close();
  ssr = null;
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    insert into auth.users values ('${admin}', '${email}');`);
  for (const path of [
    "202611150001_cloud_workspace.sql",
    "202611150002_operation_audit.sql",
    "202611170001_workspace_versions.sql",
  ])
    await db.exec(readFileSync(`supabase/migrations/${path}`, "utf8"));
  await db.query("insert into public.autoschedule_admin values(true,$1)", [
    admin,
  ]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
    admin,
  ]);
  await db.query("select public.cloud_save_workspace(0,$1::jsonb)", [model]);
  for (const path of [
    "202611170002_single_editor_session.sql",
    "202611180001_editor_session_approval.sql",
  ])
    await db.exec(readFileSync(`supabase/migrations/${path}`, "utf8"));
  await db.exec("set role authenticated");
}

async function device(name) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    timezoneId: "Asia/Singapore",
  });
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    if (url.origin !== apiOrigin) return route.abort();
    const json = (body, status = 200) =>
      route.fulfill({
        status,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
        body: JSON.stringify(body),
      });
    if (request.method() === "OPTIONS") return json({});
    if (url.pathname.includes("/auth/v1/token"))
      return json({
        access_token: token(),
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        refresh_token: `synthetic-refresh-${name}`,
        user,
      });
    if (url.pathname === "/auth/v1/user") return json(user);
    if (url.pathname === "/auth/v1/logout") return json({});
    const fn = url.pathname.split("/rpc/")[1];
    if (!allowed.has(fn))
      return json({ code: "PGRST202", message: "Unexpected local RPC" }, 404);
    const args = JSON.parse(request.postData() || "{}");
    calls.push({ device: name, rpc: fn });
    if (fn === "cloud_save_workspace_locked" && failNextSave) {
      failNextSave = false;
      return json(
        { code: "LOCAL_FAILURE", message: "Synthetic save failure" },
        503
      );
    }
    try {
      const keys = Object.keys(args);
      assert(keys.every((key) => /^p_[a-z_]+$/.test(key)));
      const result = await db.query(
        `select public.${fn}(${keys.map((key, i) => `${key} => $${i + 1}`).join(",")}) as value`,
        keys.map((key) =>
          args[key] !== null && typeof args[key] === "object"
            ? JSON.stringify(args[key])
            : args[key]
        )
      );
      return json(result.rows[0].value);
    } catch (error) {
      return json({ code: error.code || "P0001", message: error.message }, 400);
    }
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto(origin);
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill("local-synthetic-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  return { page, context };
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const waitText = (page, text) =>
  page.getByText(text, { exact: false }).first().waitFor({ timeout: 15000 });
const saves = () =>
  calls.filter((call) => call.rpc === "cloud_save_workspace_locked").length;

try {
  await setupDatabase();
  server = await preview({
    preview: { host: "127.0.0.1", port: 55392, strictPort: true, open: false },
  });
  browser = await chromium.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: true,
  });
  const a = await device("A");
  await a.page.locator("autoschedule-app").waitFor();
  await a.page.locator('.app-nav button[title="规则"]').click();
  const field = a.page.locator(
    '[data-policy-setting="maxTodayFatigueDifference"]'
  );
  await field.evaluate((input) => {
    input.closest("details").open = true;
  });
  await field.fill("8");
  await waitText(a.page, "规则未保存");
  const b = await device("B");
  await waitText(b.page, "等待原设备确认");
  await button(a.page, "拒绝登录").waitFor({ timeout: 15000 });
  const beforeReject = saves();
  await button(a.page, "拒绝登录").click();
  await waitText(b.page, "原设备已拒绝");
  assert.equal(await field.inputValue(), "8");
  assert.equal(await b.page.locator("autoschedule-app").count(), 0);
  assert.equal(saves(), beforeReject);
  await a.page.screenshot({
    path: `${prefix}browser-a-refused.png`,
    fullPage: false,
  });
  await b.page.screenshot({
    path: `${prefix}browser-b-rejected.png`,
    fullPage: false,
  });

  await button(b.page, "重新申请登录").click();
  await button(a.page, "保存并允许交接").waitFor({ timeout: 15000 });
  await button(a.page, "保存并允许交接").click();
  await waitText(a.page, "先结束排班计算");
  assert.equal(await field.inputValue(), "8");
  assert.equal(await b.page.locator("autoschedule-app").count(), 0);
  await a.page.locator(".policy-save-bar .btn-primary").click();
  await waitText(a.page, "有修改未上传");
  failNextSave = true;
  await button(a.page, "保存并允许交接").click();
  await waitText(a.page, "当前修改保留");
  assert.equal(await a.page.locator("autoschedule-app").count(), 1);
  assert.equal(await b.page.locator("autoschedule-app").count(), 0);
  await button(a.page, "保存并允许交接").click();
  await waitText(a.page, "本设备已结束编辑");
  await b.page.locator("autoschedule-app").waitFor({ timeout: 15000 });
  await b.page.locator('.app-nav button[title="规则"]').click();
  assert.equal(
    await b.page
      .locator('[data-policy-setting="maxTodayFatigueDifference"]')
      .inputValue(),
    "8"
  );
  await b.page.screenshot({
    path: `${prefix}browser-b-approved.png`,
    fullPage: false,
  });

  const c = await device("C");
  await waitText(c.page, "等待原设备确认");
  await button(b.page, "拒绝登录").waitFor({ timeout: 15000 });
  await button(c.page, "取消登录申请").click();
  await c.page.locator('input[name="password"]').waitFor();
  await button(b.page, "拒绝登录").waitFor({
    state: "detached",
    timeout: 15000,
  });
  await c.page.locator('input[name="email"]').fill(email);
  await c.page
    .locator('input[name="password"]')
    .fill("local-synthetic-password");
  await button(c.page, "登录").click();
  await waitText(c.page, "等待原设备确认");
  await db.exec(
    "reset role; update public.autoschedule_editor_requests set expires_at=now()-interval '1 second' where status='pending'; set role authenticated;"
  );
  await waitText(c.page, "申请已超时");
  assert.equal(await c.page.locator("autoschedule-app").count(), 0);
  assert.equal(await b.page.locator("autoschedule-app").count(), 1);
  assert.deepEqual(pageErrors, []);
  const report = {
    scope:
      "Actual local production page, official Supabase SDK, isolated Chrome contexts, shared synthetic PGlite database; all remote traffic intercepted",
    checks: {
      originalDraftKeptOnRejection: true,
      applicantRejectedWithoutEditor: true,
      rejectionDidNotUpload: true,
      dirtyRulesBlockHandoff: true,
      failedSaveDoesNotHandoff: true,
      saveThenHandoff: true,
      applicantReadsNewRules: true,
      cancelDoesNotHandoff: true,
      expiryDoesNotHandoff: true,
      noPageErrors: true,
    },
    rpcCalls: calls,
    realSupabase: false,
    realPhysicalDevices: false,
  };
  writeFileSync(
    `${prefix}browser.json`,
    JSON.stringify(report, null, 2) + "\n"
  );
  console.log(JSON.stringify(report.checks));
} finally {
  await browser?.close();
  await new Promise((resolve) =>
    server?.httpServer ? server.httpServer.close(resolve) : resolve()
  );
  await ssr?.close();
  await db.close();
}
