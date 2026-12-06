import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

// Isolated browser and synthetic local state; never connects to the cloud workspace.
const evidence = "docs/acceptance/evidence/2026-12-06-settings-help";
const browser = await chromium.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--no-proxy-server"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
const errors = [];
const external = [];
page.on("pageerror", (error) => errors.push(error.message));
const report = {
  environment:
    "isolated Chrome; real mounted application; synthetic state; no cloud",
  checks: {},
};
try {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (url.pathname === "/src/main.ts") {
      await route.fulfill({
        contentType: "application/javascript",
        body: 'import "/node_modules/bootstrap/dist/css/bootstrap.min.css?import"; import "/node_modules/bootstrap-icons/font/bootstrap-icons.min.css?import"; import "/src/styles.css?import";',
      });
      return;
    }
    await route.continue();
  });
  await page.goto("http://127.0.0.1:55373/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    const { createDefaultState } = await import("/src/defaults.ts");
    const { createAutoscheduleStore } =
      await import("/src/app/store/autoschedule-store.ts");
    const { mountAutoscheduleApp } = await import("/src/app.ts");
    const state = createDefaultState();
    state.staff.forEach((person, index) => {
      person.name = `测试人员${index + 1}`;
    });
    let saved = 0;
    const store = createAutoscheduleStore({
      initialState: state,
      persistence: {
        load: () => structuredClone(state),
        save: (model) => {
          saved++;
          return { state: model, sizeBytes: 1, nearCapacity: false };
        },
        clear() {},
      },
    });
    const mounted = mountAutoscheduleApp(document.querySelector("#app"), {
      store,
      shouldWarnOnExit: () => false,
    });
    window.helpProbe = { store, mounted, saved: () => saved };
  });
  await page.locator('button[title="帮助"]').click();
  await page.locator(".help-page").waitFor();
  const total = await page.locator("details[data-help-id]").count();
  assert.ok(total > 30);
  assert.equal(await page.locator("details[data-help-id][open]").count(), 0);
  report.checks.navigationAndCollapsedDetails = {
    passed: true,
    articleCount: total,
  };
  const baseline = await page.evaluate(() => ({
    model: JSON.stringify(window.helpProbe.store.getState().model),
    storage: JSON.stringify(localStorage),
    saved: window.helpProbe.saved(),
  }));

  await page.locator('[data-help-id="balance-order"] > summary').click();
  await page
    .locator('[data-help-id="balance-order"] .help-article-body')
    .waitFor({ state: "visible" });
  assert.ok(
    (await page.locator('[data-help-id="balance-order"]').innerText()).includes(
      "不把所有要求混成一个总分"
    )
  );
  await page.screenshot({ path: `${evidence}-desktop.png` });
  report.checks.fairnessRelationshipExample = { passed: true };

  const search = page.getByRole("searchbox", { name: "搜索设置说明" });
  await search.fill("休息多久");
  await page.locator('[data-help-id="high-load-recovery"]').waitFor();
  await page.locator('[data-help-id="high-load-recovery"] > summary').click();
  assert.ok(
    (
      await page.locator('[data-help-id="high-load-recovery"]').innerText()
    ).includes("10:00")
  );
  await search.fill("ｔｒ１２１／ｈ０２　冷却");
  await page.locator('[data-help-id="tr-cooldown"]').waitFor();
  report.checks.spokenAndFullwidthSearch = { passed: true };
  await search.fill("10:00");
  assert.ok((await page.locator(".help-page mark").count()) > 0);
  await search.fill('<img src=x onerror="alert(1)">[');
  await page
    .getByText("没有找到相关说明，请缩短关键词或更换分类。", { exact: true })
    .waitFor();
  assert.equal(await page.locator(".help-page img").count(), 0);
  await page.getByRole("button", { name: "清除搜索和分类" }).click();
  assert.equal(await page.locator("details[data-help-id]").count(), total);
  report.checks.highlightAndSafeEmptyState = { passed: true };

  await page.getByLabel("说明分类", { exact: true }).selectOption("负荷与恢复");
  await search.fill("高负荷");
  assert.ok((await page.locator("details[data-help-id]").count()) > 0);
  assert.equal(
    await page
      .locator('details[data-help-id]:not([data-help-category="负荷与恢复"])')
      .count(),
    0
  );
  await search.fill("");
  await page.getByLabel("说明分类", { exact: true }).selectOption("");
  await page.setViewportSize({ width: 390, height: 844 });
  await search.fill("近期互补");
  await page.locator('[data-help-id="today-versus-recent"] > summary').click();
  await page.screenshot({ path: `${evidence}-mobile.png` });
  const width = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  assert.ok(width.content <= width.viewport + 1, JSON.stringify(width));
  const helpBounds = await page.locator('button[title="帮助"]').boundingBox();
  assert.ok(
    helpBounds &&
      helpBounds.y + helpBounds.height <= 844 &&
      helpBounds.x + helpBounds.width <= 390,
    "手机底部帮助入口必须完整可见"
  );
  await page.locator('button[title="帮助"]').click();
  report.checks.categoryAndMobileLayout = { passed: true, width };
  const after = await page.evaluate(() => ({
    model: JSON.stringify(window.helpProbe.store.getState().model),
    storage: JSON.stringify(localStorage),
    saved: window.helpProbe.saved(),
  }));
  assert.deepEqual(after, baseline);
  report.checks.noModelOrStorageChanges = { passed: true };

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('button[title="规则"]').click();
  await page.locator(".policy-save-bar").waitFor();
  await page.evaluate(async () => {
    const app = document.querySelector("autoschedule-app");
    await app.commandHandler.handle({
      type: "edit-policy-input",
      input: { maxDailyHours: 15 },
    });
  });
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.locator('button[title="帮助"]').click();
  assert.equal(await page.locator(".help-page").count(), 0);
  assert.ok(
    (await page.locator(".policy-save-bar").innerText()).includes("未保存")
  );
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('button[title="帮助"]').click();
  await page.locator(".help-page").waitFor();
  report.checks.unsavedRulesLeaveGuard = { passed: true };

  await page.evaluate(async () => {
    const model = window.helpProbe.store.getState().model;
    window.helpProbe.mounted.dispose();
    await import("/src/ui/components/readonly-workspace.ts");
    const view = document.createElement("autoschedule-readonly-workspace");
    view.model = model;
    document.querySelector("#app").replaceChildren(view);
  });
  await page.getByRole("button", { name: "帮助", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索设置说明" }).fill("冷却");
  await page.locator('[data-help-id="tr-cooldown"]').waitFor();
  await page.getByRole("button", { name: "返回只读资料" }).click();
  await page.getByRole("heading", { name: /只读资料/ }).waitFor();
  report.checks.readonlyHelpAndReturn = { passed: true };
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  report.errors = errors;
  report.externalRequests = external;
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.failure = error.stack;
  report.errors = errors;
  process.exitCode = 1;
} finally {
  writeFileSync(
    `${evidence}-browser.json`,
    JSON.stringify(report, null, 2) + "\n"
  );
  await browser.close();
}
console.log(JSON.stringify(report, null, 2));
