import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, resolve } from "node:path";
import {
  performanceTestsForChanges,
  verificationInput,
} from "./verification-policy.mjs";

const root = process.cwd();
const [mode = "full", ...flags] = process.argv.slice(2);
const force = flags.includes("--force");
const modes = ["full", "functional", "commit", "performance", "plan"];
const npmCli = [
  process.env.npm_execpath,
  resolve(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
  resolve(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js"),
  ...(process.env.PATH ?? process.env.Path ?? "")
    .split(delimiter)
    .map((dir) => resolve(dir, "node_modules/npm/bin/npm-cli.js")),
]
  .filter(Boolean)
  .map((file) => resolve(file))
  .find((file) => existsSync(file));
function git(...args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`无法读取Git验证输入：${args[0]}`);
  return result.stdout.trimEnd();
}
function paths(output) {
  return output.split("\0").filter(Boolean);
}
function inputFiles() {
  return [
    ...new Set([
      ...paths(
        git("ls-files", "--cached", "--others", "--exclude-standard", "-z")
      ),
      ...readdirSync(root).filter((file) => /^\.env(?:\.|$)/.test(file)),
      "node_modules/.package-lock.json",
    ]),
  ]
    .filter(verificationInput)
    .filter((file) => existsSync(resolve(root, file)))
    .sort();
}
function fingerprint() {
  const hash = createHash("sha256");
  const environment = Object.entries(process.env)
    .filter(
      ([key]) =>
        key !== "NODE_EXE" &&
        /^(?:VITE_|VITEST_|NODE_|CI$|TZ$|BROWSERSLIST_)/.test(key)
    )
    .sort();
  hash.update(
    JSON.stringify([
      process.version,
      process.platform,
      process.arch,
      process.execPath,
      root,
      npmCli ?? "npm",
      environment,
    ])
  );
  if (npmCli && existsSync(npmCli)) hash.update(readFileSync(npmCli));
  for (const file of inputFiles()) {
    const data = readFileSync(resolve(root, file));
    hash.update(file + "\0" + data.length + "\0").update(data);
  }
  return hash.digest("hex");
}
function changedFiles() {
  const baseIndex = flags.indexOf("--base");
  let base = baseIndex >= 0 ? flags[baseIndex + 1] : "HEAD";
  let mergeBase = false;
  let allPerformance = false;
  if (flags.includes("--ci")) {
    try {
      const event = JSON.parse(
        readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")
      );
      const eventName = process.env.GITHUB_EVENT_NAME;
      allPerformance =
        ["schedule", "workflow_dispatch"].includes(eventName) ||
        (eventName === "push" &&
          [
            "refs/heads/main",
            `refs/heads/${event.repository?.default_branch}`,
          ].includes(event.ref));
      base = event.pull_request?.base?.sha ?? event.before;
      mergeBase = eventName === "pull_request";
    } catch {
      allPerformance = true;
    }
  }
  try {
    if (!base || /^0+$/.test(base)) throw new Error("no base");
    const range = mergeBase ? [base + "...HEAD"] : [base, "HEAD"];
    const files = [
      ...new Set([
        ...paths(git("diff", "--name-only", "--no-renames", "-z", ...range)),
        ...paths(git("diff", "--name-only", "--no-renames", "-z", "HEAD")),
        ...paths(git("ls-files", "--others", "--exclude-standard", "-z")),
      ]),
    ].filter((file) => !file.startsWith("backups/"));
    return { files, allPerformance };
  } catch {
    return { files: [], allPerformance: true };
  }
}
function npm(args) {
  if (!npmCli) throw new Error("无法定位npm入口，请通过npm run运行验证。");
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.status !== 0)
    throw new Error(
      `验证失败：${args.join(" ")}（退出 ${result.status ?? result.error?.code ?? "signal"}）`
    );
}

try {
  if (
    !modes.includes(mode) ||
    flags.some(
      (flag) =>
        flag.startsWith("--") && !["--force", "--ci", "--base"].includes(flag)
    )
  )
    throw new Error(
      "用法：node scripts/verify.mjs full|functional|commit|performance|plan [--force] [--ci] [--base ref]"
    );
  const changes = changedFiles();
  const allTests = inputFiles().filter((file) =>
    /^tests\/performance\/.*\.test\.ts$/.test(file)
  );
  const selected = changes.allPerformance
    ? allTests
    : performanceTestsForChanges(changes.files, allTests);
  if (mode === "plan") {
    console.log(JSON.stringify({ ...changes, performance: selected }));
  } else {
    if (mode === "commit") {
      const unstaged = [
        ...paths(git("diff", "--name-only", "-z")),
        ...paths(git("ls-files", "--others", "--exclude-standard", "-z")),
      ].filter(verificationInput);
      if (unstaged.length)
        throw new Error(
          "存在未暂存的运行输入；请先暂存本次代码，或把临时探针移至被忽略的.tmp，再验证提交版本。"
        );
      git("diff", "--cached", "--check");
    }
    const receiptPath = resolve(
      root,
      git("rev-parse", "--git-path", "autoschedule-verification.json")
    );
    let receipt = { schemaVersion: 1, steps: {} };
    if (!force) {
      try {
        const saved = JSON.parse(readFileSync(receiptPath, "utf8"));
        if (
          saved.schemaVersion === 1 &&
          saved.steps &&
          typeof saved.steps === "object"
        )
          receipt = saved;
      } catch {
        /* Missing or damaged local records require real checks. */
      }
    }
    const save = () => {
      mkdirSync(dirname(receiptPath), { recursive: true });
      writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
    };
    save();
    const version = fingerprint();
    const step = (key, args, coveredBy) => {
      if (fingerprint() !== version)
        throw new Error("验证期间输入已变化，请检查后重验；不采用旧成功记录。");
      if (
        !force &&
        (receipt.steps[key] === version ||
          (coveredBy && receipt.steps[coveredBy] === version))
      ) {
        console.log(`[验证复用] ${key}`);
        return;
      }
      delete receipt.steps[key];
      save();
      console.log(`[验证执行] ${key}`);
      npm(args);
      if (fingerprint() !== version)
        throw new Error("验证期间输入已变化，本步骤不记为通过。");
      receipt.steps[key] = version;
      save();
    };
    const documentationOnly =
      mode === "commit" &&
      !changes.allPerformance &&
      changes.files.every((file) => !verificationInput(file));
    if (["full", "functional", "commit"].includes(mode) && !documentationOnly)
      for (const name of ["typecheck", "test", "build"])
        step(name, ["run", name]);
    if (
      ["full", "performance", "commit"].includes(mode) &&
      !documentationOnly
    ) {
      const tests = mode === "full" ? allTests : selected;
      const wholeSuite =
        mode === "full" ||
        changes.allPerformance ||
        (allTests.length > 0 && tests.length === allTests.length);
      if (wholeSuite) step("performance:all", ["run", "test:performance"]);
      else if (tests.length)
        step(
          `performance:${tests.join(",")}`,
          ["exec", "vitest", "--", "run", ...tests],
          "performance:all"
        );
      else console.log("[验证范围] 本次改动不涉及性能路径，未运行性能套件。");
    }
    if (documentationOnly)
      console.log(
        "[验证范围] 仅文档/证据，差异检查已通过；内容与引用仍须人工核对。"
      );
    console.log("[验证完成] 当前所需检查全部通过。");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
