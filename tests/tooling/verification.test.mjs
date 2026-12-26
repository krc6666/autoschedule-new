import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  cpSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import {
  performanceTestsForChanges,
  verificationInput,
} from "../../scripts/verification-policy.mjs";

const fixtures = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(root.startsWith(join(tmpdir(), "autoschedule verification ")));
    rmSync(root, { recursive: true, force: true });
  }
});

const allPerformance = [
  "tests/performance/history-page.performance.test.ts",
  "tests/performance/scheduling-kernel.performance.test.ts",
];
for (const [name, paths, expected] of [
  ["普通页面不跑排班压力", ["src/ui/components/statistics-page.ts"], []],
  [
    "历史显示只跑历史性能",
    ["src/ui/components/history-page.ts"],
    [allPerformance[0]],
  ],
  ["排班规则保留全部压力", ["src/domain/rules/policy.ts"], allPerformance],
  ["共享数据保留全部压力", ["src/model.ts"], allPerformance],
  ["依赖保留全部压力", ["package-lock.json"], allPerformance],
  ["验证工具自改保留全部压力", ["scripts/verify.mjs"], allPerformance],
  ["普通测试不强制压力", ["tests/domain/example.test.ts"], []],
  [
    "修改性能夹具跑全部压力",
    ["tests/performance/fixtures/example.ts"],
    allPerformance,
  ],
  ["未知路径保守全套", ["new-runtime/unknown.js"], allPerformance],
  ["协作文档不跑压力", ["AGENTS.md", "history.md"], []],
]) {
  test(name, () =>
    assert.deepEqual(
      performanceTestsForChanges(paths, allPerformance),
      expected
    )
  );
}
test("环境文件保留指纹，证据和本地备份不进入运行输入", () => {
  assert.equal(verificationInput(".env.local"), true);
  assert.equal(verificationInput("src/model.ts"), true);
  assert.equal(
    verificationInput("docs/acceptance/evidence/output.json"),
    false
  );
  assert.equal(verificationInput("backups/old/src/model.ts"), false);
});

function git(root, ...args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "autoschedule verification "));
  fixtures.push(root);
  mkdirSync(join(root, "scripts"));
  for (const file of ["verification-policy.mjs", "verify.mjs"])
    cpSync(resolve("scripts", file), join(root, "scripts", file));
  mkdirSync(join(root, "src/ui"), { recursive: true });
  mkdirSync(join(root, "src/domain"), { recursive: true });
  mkdirSync(join(root, "tests/performance"), { recursive: true });
  for (const file of allPerformance)
    writeFileSync(join(root, file), "// synthetic pressure entry\n");
  writeFileSync(join(root, "src/ui/page.ts"), "export const page = 1;\n");
  writeFileSync(join(root, "src/domain/rule.ts"), "export const rule = 1;\n");
  writeFileSync(join(root, ".gitignore"), ".env*\nnode_modules/\n");
  writeFileSync(
    join(root, "task.cjs"),
    `const fs=require('fs');const step=process.argv[2];fs.appendFileSync('.git/task-log',step+'\\n');if(process.env.MUTATE_STEP===step)fs.appendFileSync('src/domain/rule.ts','// changed\\n');if(process.env.FAIL_STEP===step)process.exit(7);`
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      type: "module",
      scripts: {
        "verify:functional": "node scripts/verify.mjs functional",
        "verify:commit": "node scripts/verify.mjs commit",
        typecheck: "node task.cjs typecheck",
        test: "node task.cjs test",
        build: "node task.cjs build",
        "test:performance": "node task.cjs performance",
      },
    })
  );
  git(root, "init", "--quiet");
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.name=Verification Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "fixture"
  );
  return root;
}
function run(root, mode, args = [], env = {}) {
  return spawnSync(
    process.execPath,
    [resolve("scripts/verify.mjs"), mode, ...args],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
      env: { ...process.env, FAIL_STEP: "", MUTATE_STEP: "", ...env },
    }
  );
}
function steps(root) {
  return readFileSync(join(root, ".git/task-log"), "utf8").trim().split("\n");
}
function pass(result) {
  const details = [
    result.error?.stack,
    result.signal ? `signal=${result.signal}` : "",
    result.stdout,
    result.stderr,
  ]
    .filter(Boolean)
    .join("\n");
  assert.equal(result.status, 0, details);
}

test("同一npm路径的不同斜杠表示不应触发重复验证", { timeout: 30_000 }, () => {
  const root = fixture();
  const npmCli =
    process.env.npm_execpath ??
    resolve(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  const slashPath = npmCli.replaceAll("\\", "/");
  pass(run(root, "functional", [], { npm_execpath: slashPath }));
  const count = steps(root).length;
  pass(run(root, "functional", [], { npm_execpath: resolve(slashPath) }));
  assert.equal(steps(root).length, count);
});

test(
  "npm启动脚本的NODE_EXE与实际Node执行路径重复，不应使记录失效",
  { timeout: 30_000 },
  () => {
    const root = fixture();
    pass(run(root, "functional", [], { NODE_EXE: "" }));
    const count = steps(root).length;
    pass(run(root, "functional", [], { NODE_EXE: process.execPath }));
    assert.equal(steps(root).length, count);
  }
);

test(
  "Windows实际cmd验证后Git Bash提交入口复用同版结果",
  { skip: process.platform !== "win32", timeout: 30_000 },
  () => {
    const root = fixture();
    const env = { ...process.env, FAIL_STEP: "", MUTATE_STEP: "" };
    pass(
      spawnSync(
        process.env.ComSpec,
        ["/d", "/s", "/c", "npm.cmd run verify:functional"],
        { cwd: root, env, encoding: "utf8", windowsHide: true }
      )
    );
    const count = steps(root).length;
    const bash = resolve(
      dirname(
        spawnSync("where.exe", ["git"], { encoding: "utf8" }).stdout.split(
          /\r?\n/
        )[0]
      ),
      "../bin/sh.exe"
    );
    pass(
      spawnSync(bash, ["-c", "npm run verify:commit"], {
        cwd: root,
        env,
        encoding: "utf8",
        windowsHide: true,
      })
    );
    assert.equal(steps(root).length, count);
  }
);

test(
  "真实CLI功能与性能分开，同版提交复用；代码和环境变化自动失效",
  { timeout: 30_000 },
  () => {
    const root = fixture();
    pass(run(root, "functional"));
    assert.deepEqual(steps(root), ["typecheck", "test", "build"]);
    pass(run(root, "full"));
    assert.deepEqual(steps(root), [
      "typecheck",
      "test",
      "build",
      "performance",
    ]);
    writeFileSync(join(root, "src/ui/page.ts"), "export const page = 2;\n");
    git(root, "add", ".");
    pass(run(root, "commit"));
    assert.deepEqual(steps(root).slice(4), ["typecheck", "test", "build"]);
    const before = steps(root).length;
    pass(run(root, "commit"));
    assert.equal(steps(root).length, before);
    writeFileSync(join(root, ".env.local"), "VITE_TEST_VALUE=changed\n");
    pass(run(root, "functional"));
    assert.equal(steps(root).length, before + 3);
    writeFileSync(join(root, "src/domain/rule.ts"), "export const rule = 2;\n");
    git(root, "add", ".");
    pass(run(root, "commit"));
    assert.deepEqual(steps(root).slice(-4), [
      "typecheck",
      "test",
      "build",
      "performance",
    ]);
    git(
      root,
      "-c",
      "user.name=Verification Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "runtime"
    );
    writeFileSync(join(root, "README.md"), "Documentation only.\n");
    git(root, "add", "README.md");
    const documented = run(root, "commit");
    pass(documented);
    assert.match(documented.stdout, /仅文档/);
  }
);

test(
  "失败和执行期间输入改变不能生成可复用成功记录",
  { timeout: 30_000 },
  () => {
    const root = fixture();
    pass(run(root, "functional"));
    assert.notEqual(
      run(root, "functional", ["--force"], { FAIL_STEP: "test" }).status,
      0
    );
    const before = steps(root).length;
    pass(run(root, "functional"));
    assert.equal(steps(root)[before], "test");
    assert.notEqual(
      run(root, "functional", ["--force"], { MUTATE_STEP: "test" }).status,
      0
    );
    const afterMutation = steps(root).length;
    pass(run(root, "functional"));
    assert.deepEqual(steps(root).slice(afterMutation), [
      "typecheck",
      "test",
      "build",
    ]);
  }
);

test(
  "部分暂存代码不能冒充已验证提交；损坏记录保守重验",
  { timeout: 30_000 },
  () => {
    const root = fixture();
    pass(run(root, "functional"));
    writeFileSync(join(root, "src/domain/rule.ts"), "export const rule = 2;\n");
    const rejected = run(root, "commit");
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /暂存/);
    git(root, "add", ".");
    writeFileSync(join(root, ".git/autoschedule-verification.json"), "broken");
    pass(run(root, "functional"));
    assert.deepEqual(steps(root).slice(-3), ["typecheck", "test", "build"]);
  }
);

test("CI发布和缺失基准保守全套，PR普通页面不跑排班压力", () => {
  const root = fixture();
  const base = git(root, "rev-parse", "HEAD").trim();
  writeFileSync(join(root, "src/ui/page.ts"), "export const page = 2;\n");
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.name=Verification Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "page"
  );
  const event = join(root, ".git/event.json");
  writeFileSync(
    event,
    JSON.stringify({ pull_request: { base: { sha: base } } })
  );
  const pr = run(root, "plan", ["--ci"], {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: event,
  });
  pass(pr);
  assert.equal(JSON.parse(pr.stdout).allPerformance, false);
  assert.deepEqual(JSON.parse(pr.stdout).performance, []);
  writeFileSync(
    event,
    JSON.stringify({ ref: "refs/heads/main", before: base })
  );
  const main = run(root, "plan", ["--ci"], {
    GITHUB_EVENT_NAME: "push",
    GITHUB_EVENT_PATH: event,
  });
  pass(main);
  assert.equal(JSON.parse(main.stdout).allPerformance, true);
  assert.deepEqual(JSON.parse(main.stdout).performance, allPerformance);
  writeFileSync(
    event,
    JSON.stringify({ ref: "refs/heads/topic", before: base })
  );
  const topic = run(root, "plan", ["--ci"], {
    GITHUB_EVENT_NAME: "push",
    GITHUB_EVENT_PATH: event,
  });
  pass(topic);
  assert.deepEqual(JSON.parse(topic.stdout).performance, []);
  for (const eventName of ["schedule", "workflow_dispatch"]) {
    const scheduled = run(root, "plan", ["--ci"], {
      GITHUB_EVENT_NAME: eventName,
      GITHUB_EVENT_PATH: event,
    });
    pass(scheduled);
    assert.deepEqual(JSON.parse(scheduled.stdout).performance, allPerformance);
  }
  const missing = run(root, "plan", ["--base", "missing-reference"]);
  pass(missing);
  assert.equal(JSON.parse(missing.stdout).allPerformance, true);
});
