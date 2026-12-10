// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountAutoscheduleApp } from "../../src/app";
import { createDefaultState } from "../../src/defaults";
import { createTestAutoscheduleStore } from "../helpers/application";
import type { AutoscheduleAppElement } from "../../src/ui/components/autoschedule-app";
import "../../src/ui/components/readonly-workspace";
import { mountElement, settleLit } from "./lit-test-helpers";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function openHelp() {
  const root = document.createElement("div");
  document.body.append(root);
  const store = createTestAutoscheduleStore(createDefaultState());
  const mounted = mountAutoscheduleApp(root, { store });
  dispose = mounted.dispose;
  await settleLit();
  const app = root.querySelector<AutoscheduleAppElement>("autoschedule-app")!;
  const helpButton =
    root.querySelector<HTMLButtonElement>('button[title="帮助"]');
  expect(helpButton, "工作台必须有帮助入口").not.toBeNull();
  helpButton!.click();
  await settleLit();
  return { root, store, app };
}

async function search(root: ParentNode, query: string) {
  const input = root.querySelector<HTMLInputElement>(
    'input[aria-label="搜索设置说明"]'
  )!;
  expect(input).not.toBeNull();
  input.value = query;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settleLit();
}

const articles = (root: ParentNode) => [
  ...root.querySelectorAll<HTMLDetailsElement>("details[data-help-id]"),
];

describe("设置选项帮助", () => {
  it("searches temporary designation priority and its safety limits", async () => {
    const { root, store } = await openHelp();
    const original = structuredClone(store.getState().model);
    await search(root, "当天临时指定");
    const article = root.querySelector(
      '[data-help-id="temporary-designations"]'
    );
    expect(article).not.toBeNull();
    for (const text of [
      "KE166特殊保障优先",
      "硬安全条件",
      "整班预览",
      "航班数差距",
      "当前日期",
    ])
      expect(article!.textContent).toContain(text);
    expect(store.getState().model).toEqual(original);
  });

  it("searches manual role selection and explains remarks, old records and independent scope", async () => {
    const { root, store } = await openHelp();
    const original = structuredClone(store.getState().model);
    await search(root, "备注不标准");
    const article = root.querySelector(
      '[data-help-id="priority-position-role"]'
    );
    expect(article).not.toBeNull();
    for (const text of [
      "一号",
      "收费/引导",
      "显式选择优先",
      "同岗位已有历史",
      "按岗位备注",
      "增加岗位",
      "恢复保护仍需单独设置",
      "原人工次数留在原分类账本",
    ])
      expect(article!.textContent).toContain(text);
    expect(store.getState().model).toEqual(original);
    for (const query of ["岗位类别", "按岗位备注"]) {
      await search(root, query);
      expect(
        root.querySelector('[data-help-id="priority-position-role"]')
      ).not.toBeNull();
    }
  });
  it("searches the TR charge credit exception and explains month boundaries, actual counts and fallback", async () => {
    const { root, store } = await openHelp();
    const before = structuredClone(store.getState().model);
    await search(root, "送资料抵扣");
    const article = root.querySelector(
      '[data-help-id="tr-delivery-charge-credit"]'
    );
    expect(article).not.toBeNull();
    const text = article!.textContent!;
    for (const expected of [
      "2或3次抵1轮",
      "月末余次不带到下月",
      "页面送资料仍显示0",
      "仍可安排甲",
      "恢复保护仍按独立来源规则",
      "当前班表替代同日历史",
    ])
      expect(text).toContain(expected);
    expect(store.getState().model).toEqual(before);
  });
  it("finds manual late job setup and explains its separate recovery and ordinary scope", async () => {
    const { root } = await openHelp();
    await search(root, "手动添加");
    const scope = root.querySelector('[data-help-id="late-scope"]')!;
    expect(scope).not.toBeNull();
    expect(scope.textContent).toContain("增加岗位");
    expect(scope.textContent).toContain("默认选中实际类别");
    expect(scope.textContent).toContain("打开查看不算修改");
    expect(scope.textContent).toContain("恢复保护只认单独启用的来源规则");
    expect(scope.textContent).toContain("普通重点仍按航司＋岗位独立设置");
    expect(scope.textContent).toContain("历史和未选岗位的人工次数保留");
    await search(root, "分类公平");
    expect(
      root.querySelector('[data-help-id="late-fairness"]')?.textContent
    ).toContain("沿用现有逐项轮换及安全回退");
  });
  it("opens from the real navigation and explains settings without changing business data", async () => {
    const { root, store, app } = await openHelp();
    const before = structuredClone(store.getState().model);
    expect(
      root.querySelector('button[title="帮助"]')?.classList.contains("active")
    ).toBe(true);
    expect(articles(root).length).toBeGreaterThan(20);
    expect(articles(root).every((article) => !article.open)).toBe(true);
    for (const article of articles(root)) {
      expect(article.textContent).toContain("管什么");
      expect(article.textContent).toContain("调整影响");
      expect(article.textContent).toContain("举个例子");
      expect(article.textContent).toContain("注意事项");
    }
    expect(
      articles(root).some((article) =>
        /新增人员|导入配置|导出班表/.test(
          article.querySelector("summary")?.textContent ?? ""
        )
      )
    ).toBe(false);
    articles(root)[0]!.open = true;
    await search(root, "休息多久");
    expect(root.textContent).toContain("高负荷岗位恢复");
    await app.commandHandler.handle({ type: "navigate", section: "schedule" });
    await app.commandHandler.handle({ type: "navigate", section: "help" });
    await settleLit();
    expect(
      root.querySelector<HTMLInputElement>('input[aria-label="搜索设置说明"]')
        ?.value
    ).toBe("");
    expect(store.getState().model).toEqual(before);
  });

  it("searches names, examples and spoken keywords with full-width and case normalization", async () => {
    const { root } = await openHelp();
    await search(root, "早点下班");
    expect(
      articles(root)
        .map((a) => a.textContent)
        .join(" ")
    ).toContain("提前下班");
    await search(root, "ｔｒ１２１／ｈ０２　冷却");
    expect(root.querySelector('[data-help-id="tr-cooldown"]')).not.toBeNull();
    expect(root.querySelector('[data-help-id="night-window"]')).toBeNull();
    expect(root.textContent).toContain("工作班");
    await search(root, "10:00");
    expect(articles(root).length).toBeGreaterThan(0);
    expect(root.querySelectorAll("mark").length).toBeGreaterThan(0);
    await search(root, "历史统计天数");
    const history = root.querySelector('[data-help-id="history-window"]')!;
    expect(history.textContent).toContain("自然日");
    expect(root.textContent).toContain("跨月");
  });

  it("combines category and keywords, then clears both from the empty state", async () => {
    const { root } = await openHelp();
    const category = root.querySelector<HTMLSelectElement>(
      'select[aria-label="说明分类"]'
    )!;
    category.value = "负荷与恢复";
    category.dispatchEvent(new Event("change", { bubbles: true }));
    await search(root, "高负荷");
    expect(articles(root).length).toBeGreaterThan(0);
    expect(
      articles(root).every(
        (article) => article.dataset.helpCategory === "负荷与恢复"
      )
    ).toBe(true);
    await search(root, "根本没有的选项");
    expect(articles(root)).toHaveLength(0);
    expect(root.textContent).toContain("没有找到相关说明");
    root.querySelector<HTMLButtonElement>("[data-help-reset]")!.click();
    await settleLit();
    expect(articles(root).length).toBeGreaterThan(20);
    expect(category.value).toBe("");
  });

  it("keeps soft goals and automatic hard limits distinct and renders query text safely", async () => {
    const { root } = await openHelp();
    await search(root, "同一班表一号岗位单人限一次");
    expect(root.querySelector('[data-help-id="daily-primary"]')).not.toBeNull();
    expect(root.textContent).toContain("留空");
    expect(root.textContent).toContain("跳过督导");
    await search(root, "备注岗位视为高负荷");
    expect(root.textContent).toContain("非空");
    await search(root, "提前下班本月次数目标差距");
    expect(root.textContent).toContain("不保证");
    await search(root, '<img src=x onerror="alert(1)">[');
    expect(articles(root)).toHaveLength(0);
    expect(root.querySelector(".help-page img")).toBeNull();
    expect(root.textContent).toContain("没有找到相关说明");
  });

  it("uses the existing leave confirmation when opening help with unsaved rules", async () => {
    const { root, app, store } = await openHelp();
    await app.commandHandler.handle({ type: "navigate", section: "policy" });
    await app.commandHandler.handle({
      type: "edit-policy-input",
      input: { maxDailyHours: 15 },
    });
    await settleLit();
    const before = structuredClone(store.getState().model);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    root.querySelector<HTMLButtonElement>('button[title="帮助"]')!.click();
    await settleLit();
    expect(confirm).toHaveBeenCalledOnce();
    expect(root.querySelector("autoschedule-help-page")).toBeNull();
    expect(root.querySelector(".policy-save-bar")?.textContent).toContain(
      "未保存"
    );
    expect(
      root.querySelector<HTMLInputElement>(
        '[data-policy-setting="maxDailyHours"]'
      )?.value
    ).toBe("15");
    expect(store.getState().model).toEqual(before);
    confirm.mockReturnValue(true);
    root.querySelector<HTMLButtonElement>('button[title="帮助"]')!.click();
    await settleLit();
    expect(root.querySelector("autoschedule-help-page")).not.toBeNull();
    expect(store.getState().model).toEqual(before);
  });

  it("explains interacting settings and the limits of fairness with concrete examples", async () => {
    const { root } = await openHelp();
    await search(root, "公平逻辑");
    const order = root.querySelector('[data-help-id="balance-order"]')!;
    expect(order.textContent).toContain("先检查资质");
    expect(order.textContent).toContain("不把所有要求混成一个总分");
    await search(root, "近期互补");
    const recent = root.querySelector('[data-help-id="today-versus-recent"]')!;
    expect(recent.textContent).toContain("合计都是16点");
    expect(recent.textContent).toContain("不破坏岗位公平和安全");
    await search(root, "统计时段设置");
    expect(root.textContent).toContain("不改变半休限制或夜班资格");
    expect(root.textContent).toContain("不算“下午空”");
    expect(root.textContent).toContain("下午半休");
    expect(root.textContent).toContain("不重复计入");
    await search(root, "下午半休");
    expect(
      root.querySelector('[data-help-id="statistics-windows"]')
    ).not.toBeNull();
    expect(
      root.querySelector('[data-help-id="afternoon-balance"]')?.textContent
    ).toContain("均衡");
    await search(root, "督导补位关系");
    expect(root.textContent).toContain("配置补位柜台不重复计工时疲劳");
    expect(root.textContent).toContain("通用兼任工时不重复、两岗疲劳分别累计");
  });

  it("offers the same help to readonly accounts without exposing write commands", async () => {
    const model = createDefaultState();
    const before = structuredClone(model);
    const root = await mountElement("autoschedule-readonly-workspace", {
      model,
    });
    const writes = vi.fn();
    root.addEventListener("autoschedule-command", writes);
    root.querySelector<HTMLButtonElement>("[data-readonly-help]")!.click();
    await settleLit();
    await search(root, "冷却");
    expect(root.querySelector('[data-help-id="tr-cooldown"]')).not.toBeNull();
    expect(root.querySelector(".policy-save-bar")).toBeNull();
    root.querySelector<HTMLButtonElement>("[data-readonly-back]")!.click();
    await settleLit();
    expect(root.textContent).toContain("只读资料");
    expect(model).toEqual(before);
    expect(writes).not.toHaveBeenCalled();
  });
});
