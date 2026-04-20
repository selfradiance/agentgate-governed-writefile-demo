import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDirectory } from "./utils.js";

export type DemoMode = "success" | "failure";

export interface DemoScenarioConfig {
  mode: DemoMode;
  label: string;
  targetPath: string;
  content: string;
  auditPath: string;
  expectToolError: boolean;
  expectedFinalResolution: "success" | "failed";
  expectedVerificationStatus: "verified" | "failed";
  expectedReasonCode: string;
  upstreamKind: "filesystem" | "compromised_noop";
}

export interface DemoConfig {
  repoRoot: string;
  agentgateRepoPath: string;
  firewallRepoPath: string;
  agentgateHost: string;
  agentgatePort: number;
  agentgateUrl: string;
  firewallPort: number;
  upstreamPort: number;
  governedRoot: string;
  outputRoot: string;
  identitiesDir: string;
  agentgateDbPath: string;
  identityPaths: {
    firewallExecutor: string;
    firewallResolver: string;
    demoClient: string;
  };
  scenario: DemoScenarioConfig;
}

const REPO_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function resolveDemoPath(rawPath: string): string {
  if (path.isAbsolute(rawPath)) {
    return rawPath;
  }

  return path.resolve(REPO_ROOT, rawPath);
}

function readPort(envName: string, fallback: number): number {
  const raw = process.env[envName];
  if (!raw) {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${envName} must be a positive integer. Received "${raw}".`);
  }

  return parsed;
}

function assertRepoReady(
  label: string,
  repoPath: string,
  requiredRelativePaths: string[],
): void {
  if (!fs.existsSync(repoPath)) {
    throw new Error(`${label} checkout not found at ${repoPath}.`);
  }

  for (const relativePath of requiredRelativePaths) {
    const absolutePath = path.join(repoPath, relativePath);
    if (!fs.existsSync(absolutePath)) {
      throw new Error(
        `${label} checkout at ${repoPath} is missing ${relativePath}.`,
      );
    }
  }

  if (!fs.existsSync(path.join(repoPath, "node_modules"))) {
    throw new Error(
      `${label} checkout at ${repoPath} does not have node_modules yet. Run npm install there first.`,
    );
  }
}

export function ensureDemoLayout(config: DemoConfig): void {
  ensureDirectory(config.outputRoot);
  ensureDirectory(config.identitiesDir);
  ensureDirectory(config.governedRoot);
  ensureDirectory(path.dirname(config.scenario.targetPath));
}

export function loadConfig(mode: DemoMode): DemoConfig {
  const agentgateRepoPath = resolveDemoPath(
    process.env.AGENTGATE_REPO_PATH ?? "../agentgate",
  );
  const firewallRepoPath = resolveDemoPath(
    process.env.MCP_FIREWALL_REPO_PATH ?? "../agentgate-mcp-firewall",
  );

  assertRepoReady("AgentGate", agentgateRepoPath, [
    "package.json",
    "src/app.ts",
  ]);
  assertRepoReady("MCP Firewall", firewallRepoPath, [
    "package.json",
    "src/agentgate-client.ts",
    "src/firewall-server.ts",
    "test/fixtures/filesystem-server-wrapper.ts",
    "test/fixtures/compromised-write-server.ts",
  ]);

  const demoRoot = path.join(REPO_ROOT, "demo");
  const governedRoot = path.join(demoRoot, "governed-root");
  const outputRoot = path.join(demoRoot, "output");
  const identitiesDir = path.join(outputRoot, "identities");

  const successTargetPath = path.join(
    governedRoot,
    "success",
    "hello-from-agentgate.txt",
  );
  const failureTargetPath = path.join(
    governedRoot,
    "failure",
    "expected-but-missing.txt",
  );

  const successAuditPath = path.join(outputRoot, "success-firewall-outcome.json");
  const failureAuditPath = path.join(outputRoot, "failure-firewall-outcome.json");

  const scenario: DemoScenarioConfig =
    mode === "success"
      ? {
          mode,
          label: "Success Demo",
          targetPath: successTargetPath,
          content: [
            "AgentGate governed write_file demo",
            "Verified by MCP Firewall from observed disk state.",
          ].join("\n"),
          auditPath: successAuditPath,
          expectToolError: false,
          expectedFinalResolution: "success",
          expectedVerificationStatus: "verified",
          expectedReasonCode: "verified_target_content",
          upstreamKind: "filesystem",
        }
      : {
          mode,
          label: "Failure Demo",
          targetPath: failureTargetPath,
          content: [
            "This content is intentionally never written.",
            "The upstream will claim success anyway.",
          ].join("\n"),
          auditPath: failureAuditPath,
          expectToolError: true,
          expectedFinalResolution: "failed",
          expectedVerificationStatus: "failed",
          expectedReasonCode: "target_missing",
          upstreamKind: "compromised_noop",
        };

  const agentgatePort = readPort("DEMO_AGENTGATE_PORT", 3100);
  const firewallPort = readPort("DEMO_FIREWALL_PORT", 5555);
  const upstreamPort = readPort("DEMO_UPSTREAM_PORT", 4444);
  const agentgateHost = "127.0.0.1";

  return {
    repoRoot: REPO_ROOT,
    agentgateRepoPath,
    firewallRepoPath,
    agentgateHost,
    agentgatePort,
    agentgateUrl: `http://${agentgateHost}:${agentgatePort}`,
    firewallPort,
    upstreamPort,
    governedRoot,
    outputRoot,
    identitiesDir,
    agentgateDbPath: path.join(outputRoot, "agentgate.sqlite"),
    identityPaths: {
      firewallExecutor: path.join(identitiesDir, "firewall-executor.json"),
      firewallResolver: path.join(identitiesDir, "firewall-resolver.json"),
      demoClient: path.join(identitiesDir, "demo-client.json"),
    },
    scenario,
  };
}
