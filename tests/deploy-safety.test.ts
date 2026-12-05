import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const script = path.join(process.cwd(), "scripts", "validate-deploy-config.sh");
const deployScript = readFileSync(path.join(process.cwd(), "deploy.sh"), "utf8");
const stagingWorkflow = readFileSync(path.join(process.cwd(), ".github", "workflows", "deploy-staging.yml"), "utf8");
const verifiedDeployment = readFileSync(path.join(process.cwd(), ".github", "workflows", "audit-checks.yml"), "utf8");
const nextEnvironment = readFileSync(path.join(process.cwd(), "next-env.d.ts"), "utf8");
const valid = {
  DEPLOY_PATH: "/var/www/hekmat-atelier-staging",
  PM2_APP_NAME: "hekmat-atelier-staging",
  APP_PORT: "4100",
  READINESS_URL: "https://staging.example.invalid/api/readiness",
  DEPLOY_REPOSITORY_URL: "https://github.com/Nima-Aini/hekmat-atelier-erp.git",
  EXPECTED_REPOSITORY_URL: "https://github.com/Nima-Aini/hekmat-atelier-erp.git",
};

function validate(overrides: Record<string, string>) {
  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  const bash = process.env.TEST_BASH_BIN || (process.platform === "win32" && existsSync(gitBash) ? gitBash : "bash");
  return spawnSync(bash, [script.replace(/\\/g, "/")], { env: { ...process.env, ...valid, ...overrides }, encoding: "utf8" });
}

describe("deployment target safety", () => {
  it("accepts an explicit isolated Atelier target", () => {
    expect(validate({}).status).toBe(0);
  });

  it.each([
    ["broad path", { DEPLOY_PATH: "/var/www" }],
    ["legacy path", { DEPLOY_PATH: "/var/www/project2" }],
    ["legacy PM2 name", { PM2_APP_NAME: "akma-accounting" }],
    ["invalid port", { APP_PORT: "not-a-port" }],
    ["legacy repository", { DEPLOY_REPOSITORY_URL: "https://github.com/Nima-Aini/hekmat.git" }],
  ])("rejects %s", (_label, values) => {
    expect(validate(values).status).not.toBe(0);
  });

  it("uses a single gated automatic staging deployment and routes manual dispatch through the same checks", () => {
    expect(stagingWorkflow).toContain("workflow_dispatch:");
    expect(stagingWorkflow).not.toContain("  push:");
    expect(stagingWorkflow).toContain("uses: ./.github/workflows/audit-checks.yml");
    expect(stagingWorkflow).toContain("github.ref == 'refs/heads/codex/phase2-hardening'");
    expect(verifiedDeployment).toMatch(/push:\s*\n\s*branches: \[codex\/phase2-hardening\]/);
    expect(verifiedDeployment).toContain("github.event_name != 'pull_request' && github.ref == 'refs/heads/codex/phase2-hardening'");
    expect(verifiedDeployment).toContain("needs: [verify, restore-drill, dedicated-atelier-drill, atelier-live-services]");
    expect(verifiedDeployment).toContain("cancel-in-progress: false");
    expect(verifiedDeployment).toContain('bash /tmp/hekmat-atelier-staging-deploy.sh "${{ github.sha }}"');
  });

  it("creates a verified native backup before applying migrations", () => {
    const backup = deployScript.indexOf("npm run backup:create");
    const targetCheckout = deployScript.indexOf('git checkout --detach "$TARGET_SHA"');
    const migration = deployScript.indexOf("npm run db:migrate");
    expect(backup).toBeGreaterThan(-1);
    expect(targetCheckout).toBeGreaterThan(backup);
    expect(migration).toBeGreaterThan(backup);
  });

  it("only tolerates Next generated state when it exactly matches the target SHA", () => {
    expect(deployScript).toContain('DIRTY_TRACKED_PATHS" != "next-env.d.ts"');
    expect(deployScript).toContain('git show "${TARGET_SHA}:next-env.d.ts" | cmp -s - next-env.d.ts');
    expect(deployScript).toContain('git restore --source="$TARGET_SHA" --staged --worktree -- next-env.d.ts');
    expect(deployScript).toContain("git diff --cached --quiet");
    expect(nextEnvironment).toContain('import "./.next/types/routes.d.ts";');
    expect(nextEnvironment).not.toContain("/.next/dev/types/");
  });
});
