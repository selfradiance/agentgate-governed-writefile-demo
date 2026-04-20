import fs from "node:fs";
import { loadConfig, ensureDemoLayout, type DemoMode } from "./config.js";
import {
  registerOrLoadIdentity,
  startLocalAgentGate,
  type DemoAgentGateClient,
} from "./agentgate.js";
import {
  connectAuthenticatedClient,
  startFirewall,
  startScenarioUpstream,
  type StartedFirewall,
  type StartedUpstream,
} from "./firewall.js";
import {
  canonicalTargetPath,
  formatPaths,
  printDetail,
  printStep,
  removeIfExists,
  resultText,
  sha256Utf8,
  type FirewallOutcomeEntry,
} from "./utils.js";

function findWriteFileOutcome(entries: FirewallOutcomeEntry[]): FirewallOutcomeEntry | undefined {
  return [...entries]
    .reverse()
    .find((entry) => entry.requestedToolCall.name === "write_file");
}

export async function runDemo(mode: DemoMode): Promise<void> {
  const config = loadConfig(mode);
  ensureDemoLayout(config);

  let localAgentGate:
    | Awaited<ReturnType<typeof startLocalAgentGate>>
    | undefined;
  let upstream: StartedUpstream | undefined;
  let firewall: StartedFirewall | undefined;
  let connectedClient:
    | Awaited<ReturnType<typeof connectAuthenticatedClient>>
    | undefined;

  console.log(config.scenario.label);
  printDetail("governed root", config.governedRoot);
  printDetail("target file", config.scenario.targetPath);
  printDetail("audit JSON", config.scenario.auditPath);

  removeIfExists(config.scenario.targetPath);
  removeIfExists(config.scenario.auditPath);

  try {
    localAgentGate = await startLocalAgentGate(config);
    const AgentGateClient = localAgentGate.clientConstructor;

    const firewallExecutorClient = new AgentGateClient({
      agentgateUrl: config.agentgateUrl,
      identityPath: config.identityPaths.firewallExecutor,
    });
    const firewallResolverClient = new AgentGateClient({
      agentgateUrl: config.agentgateUrl,
      identityPath: config.identityPaths.firewallResolver,
    });
    const demoClient = new AgentGateClient({
      agentgateUrl: config.agentgateUrl,
      identityPath: config.identityPaths.demoClient,
    });

    printStep(1, "Create or load identities");
    const firewallExecutorIdentity = await registerOrLoadIdentity(
      "firewall executor",
      config.identityPaths.firewallExecutor,
      firewallExecutorClient,
    );
    const firewallResolverIdentity = await registerOrLoadIdentity(
      "firewall resolver",
      config.identityPaths.firewallResolver,
      firewallResolverClient,
    );
    const demoCallerIdentity = await registerOrLoadIdentity(
      "demo caller",
      config.identityPaths.demoClient,
      demoClient,
    );
    printDetail(
      "firewall executor",
      `${firewallExecutorIdentity.identityId} (${firewallExecutorIdentity.source})`,
    );
    printDetail(
      "firewall resolver",
      `${firewallResolverIdentity.identityId} (${firewallResolverIdentity.source})`,
    );
    printDetail(
      "demo caller",
      `${demoCallerIdentity.identityId} (${demoCallerIdentity.source})`,
    );

    printStep(2, "Lock small bonds in AgentGate");
    const firewallBond = await firewallExecutorClient.lockBond(
      firewallExecutorIdentity.identityId,
      100,
      "USD",
      3600,
      `${mode} demo firewall bond`,
    );
    const demoCallerBond = await demoClient.lockBond(
      demoCallerIdentity.identityId,
      100,
      "USD",
      3600,
      `${mode} demo client bond`,
    );
    printDetail("firewall bond", firewallBond.bondId);
    printDetail("demo caller bond", demoCallerBond.bondId);

    printStep(
      3,
      mode === "success"
        ? "Start the real filesystem upstream"
        : "Start the compromised upstream",
    );
    upstream = await startScenarioUpstream(config);
    printDetail("upstream", upstream.description);
    printDetail("upstream URL", upstream.url);

    printStep(4, "Start MCP Firewall");
    firewall = await startFirewall(
      config,
      upstream.url,
      firewallExecutorClient,
      firewallResolverClient,
      firewallBond.bondId,
    );
    printDetail("firewall URL", firewall.url);

    printStep(5, "Authenticate through MCP Firewall");
    connectedClient = await connectAuthenticatedClient(
      firewall.url,
      demoClient,
      demoCallerIdentity.identityId,
      demoCallerBond.bondId,
    );
    printDetail("session", connectedClient.sessionId);
    printDetail("authenticate", connectedClient.authenticationText);

    printStep(6, "Make the governed write_file call");
    const writeResult = await connectedClient.client.callTool({
      name: "write_file",
      arguments: {
        path: config.scenario.targetPath,
        content: config.scenario.content,
      },
    });
    printDetail("firewall response", resultText(writeResult));

    if (config.scenario.expectToolError && !writeResult.isError) {
      throw new Error(
        "The failure demo was expected to return a non-success tool result, but the call looked successful.",
      );
    }

    if (!config.scenario.expectToolError && writeResult.isError) {
      throw new Error(
        "The success demo was expected to succeed, but the firewall returned an error.",
      );
    }

    printStep(7, "Inspect the governed root on disk");
    let observedSha256: string | undefined;
    if (mode === "success") {
      if (!fs.existsSync(config.scenario.targetPath)) {
        throw new Error(
          `Expected file was not created at ${config.scenario.targetPath}.`,
        );
      }

      const observedContent = fs.readFileSync(config.scenario.targetPath, "utf-8");
      if (observedContent !== config.scenario.content) {
        throw new Error("Observed file content did not match the requested content.");
      }

      observedSha256 = sha256Utf8(observedContent);
      printDetail("target exists", "yes");
      printDetail("bytes", String(Buffer.byteLength(observedContent, "utf-8")));
      printDetail("sha256", observedSha256);
      printDetail("content matches", "yes");
    } else {
      if (fs.existsSync(config.scenario.targetPath)) {
        throw new Error(
          `The failure demo expected ${config.scenario.targetPath} to stay missing, but the file exists.`,
        );
      }

      printDetail("target exists", "no");
      printDetail("missing is expected", "yes");
    }

    printStep(8, "Inspect the firewall outcome artifact");
    const outcome = findWriteFileOutcome(firewall.outcomeCapture.entries);
    if (!outcome) {
      throw new Error(
        "The firewall never emitted a FIREWALL_OUTCOME entry for the write_file call.",
      );
    }

    fs.writeFileSync(
      config.scenario.auditPath,
      `${JSON.stringify(outcome, null, 2)}\n`,
      "utf-8",
    );

    if (outcome.upstreamReported.status !== "success") {
      throw new Error(
        `Expected upstreamReported.status to be success, got ${outcome.upstreamReported.status}.`,
      );
    }

    if (outcome.finalResolution !== config.scenario.expectedFinalResolution) {
      throw new Error(
        `Expected finalResolution ${config.scenario.expectedFinalResolution}, got ${outcome.finalResolution}.`,
      );
    }

    if (outcome.verification.status !== config.scenario.expectedVerificationStatus) {
      throw new Error(
        `Expected verification.status ${config.scenario.expectedVerificationStatus}, got ${outcome.verification.status}.`,
      );
    }

    if (outcome.reasonCode !== config.scenario.expectedReasonCode) {
      throw new Error(
        `Expected reasonCode ${config.scenario.expectedReasonCode}, got ${outcome.reasonCode}.`,
      );
    }

    const auditTargetPath = outcome.intendedEffect?.targetPath;
    const canonicalPath = canonicalTargetPath(config.scenario.targetPath);

    if (auditTargetPath !== canonicalPath) {
      throw new Error(
        `Expected audit target path ${canonicalPath}, got ${String(auditTargetPath)}.`,
      );
    }

    const unexpectedPaths = outcome.verification.unexpectedPaths ?? [];
    if (unexpectedPaths.length > 0) {
      throw new Error(
        `Expected no unexpected governed-path changes, got ${unexpectedPaths.join(", ")}.`,
      );
    }

    if (mode === "success") {
      const expectedSha256 = outcome.intendedEffect?.expectedContentSha256;
      if (!expectedSha256 || expectedSha256 !== observedSha256) {
        throw new Error(
          "Observed file hash did not match the expected hash recorded by the firewall.",
        );
      }

      const changedPaths = outcome.verification.changedPaths ?? [];
      if (!changedPaths.includes(canonicalPath)) {
        throw new Error(
          "The firewall audit did not record the target path in changedPaths.",
        );
      }
    }

    printDetail("final resolution", outcome.finalResolution);
    printDetail("verification status", outcome.verification.status);
    printDetail("reason code", outcome.reasonCode);
    printDetail("changed paths", formatPaths(outcome.verification.changedPaths));
    printDetail("unexpected paths", formatPaths(outcome.verification.unexpectedPaths));
    printDetail("saved audit JSON", config.scenario.auditPath);

    if (mode === "success") {
      console.log("\nRESULT: SUCCESS");
      console.log(
        "The file was written, the content on disk matched, and the firewall resolved the action from the observed file effect.",
      );
    } else {
      console.log("\nRESULT: EXPECTED FAILURE");
      console.log(
        "The upstream claimed success, but the target file never appeared on disk, so the firewall resolved the action as failed.",
      );
    }

    console.log(`Target path: ${config.scenario.targetPath}`);
    console.log(`Firewall audit JSON: ${config.scenario.auditPath}`);
  } finally {
    if (connectedClient) {
      await connectedClient.client.close();
    }

    if (firewall) {
      await firewall.stop();
    }

    if (upstream) {
      await upstream.stop();
    }

    if (localAgentGate) {
      await localAgentGate.stop();
    }
  }
}
