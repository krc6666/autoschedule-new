import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

describe("CI workflow", () => {
  it("runs functional validation and centrally selected performance for PRs and pushes", () => {
    const validation = readFileSync(
      join(process.cwd(), ".github", "workflows", "validate.yml"),
      "utf8"
    );
    expect(validation).toMatch(/\n\s*push:\s*(?:\n|$)/);
    expect(validation).toMatch(/\n\s*pull_request:\s*(?:\n|$)/);
    expect(validation).toContain("npm run verify:functional");
    expect(validation).toContain("npm run verify:performance -- --ci");
    expect(validation).toContain("fetch-depth: 0");
    expect(validation).toContain("schedule:");
    expect(validation).not.toContain("continue-on-error:");
    const hook = readFileSync(
      join(process.cwd(), ".husky", "pre-commit"),
      "utf8"
    );
    expect(hook.indexOf("lint-staged")).toBeLessThan(
      hook.indexOf("npm run verify:commit")
    );
    expect(hook).not.toContain("npm run test\n");
  });

  it("only lets a successful main validation run publish Pages", () => {
    const deployment = readFileSync(
      join(process.cwd(), ".github", "workflows", "deploy-pages.yml"),
      "utf8"
    );
    expect(deployment).toContain("workflow_run:");
    expect(deployment).toContain(
      "github.event.workflow_run.conclusion == 'success'"
    );
    expect(deployment).toContain(
      "github.event.workflow_run.head_branch == 'main'"
    );
    expect(deployment).toContain(
      "node scripts/check-acceptance.mjs --fingerprint"
    );
    expect(deployment).not.toContain("npm run verify");
  });
});
