import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { DemoConfig } from "./config.js";

export interface DemoAgentGateClient {
  identityId?: string;
  registerIdentity(): Promise<{ identityId: string }>;
  checkIdentity(identityId: string): Promise<unknown>;
  lockBond(
    identityId: string,
    amountCents: number,
    currency: string,
    ttlSeconds: number,
    reason: string,
  ): Promise<{ bondId: string; status: string }>;
  createAuthenticationArguments(
    identityId: string,
    bondId: string,
    sessionId: string,
  ): {
    identityId: string;
    bondId: string;
    nonce: string;
    timestamp: string;
    signature: string;
  };
  executeBondedAction?(
    bondId: string,
    actionType: string,
    payload: unknown,
    exposureCents: number,
  ): Promise<{ actionId: string; status: string }>;
  resolveAction?(
    actionId: string,
    outcome: "success" | "failed" | "malicious",
  ): Promise<unknown>;
  reserveAuthenticationBond?(
    args: unknown,
    sessionId: string,
  ): Promise<{ actionId: string; status: string }>;
}

export type DemoAgentGateClientConstructor = new (options: {
  agentgateUrl?: string;
  identityPath?: string;
  apiKey?: string;
}) => DemoAgentGateClient;

interface AgentGateApp {
  listen(options: { host: string; port: number }): Promise<void>;
  close(): Promise<void>;
}

interface AgentGateAppModule {
  createApp(options?: { dbPath?: string }): AgentGateApp;
}

interface FirewallClientModule {
  AgentGateClient: DemoAgentGateClientConstructor;
}

export interface StartedLocalAgentGate {
  clientConstructor: DemoAgentGateClientConstructor;
  stop(): Promise<void>;
}

export async function startLocalAgentGate(
  config: DemoConfig,
): Promise<StartedLocalAgentGate> {
  const appModule = (await import(
    pathToFileURL(path.join(config.agentgateRepoPath, "src", "app.ts")).href
  )) as AgentGateAppModule;
  const clientModule = (await import(
    pathToFileURL(
      path.join(config.firewallRepoPath, "src", "agentgate-client.ts"),
    ).href
  )) as FirewallClientModule;

  const previousDevMode = process.env.AGENTGATE_DEV_MODE;
  process.env.AGENTGATE_DEV_MODE = "true";

  const app = appModule.createApp({ dbPath: config.agentgateDbPath });

  try {
    await app.listen({
      host: config.agentgateHost,
      port: config.agentgatePort,
    });
  } catch (error) {
    process.env.AGENTGATE_DEV_MODE = previousDevMode;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not start local AgentGate at ${config.agentgateUrl}. ` +
        `If that port is already in use, set DEMO_AGENTGATE_PORT in .env. ${detail}`,
    );
  }

  return {
    clientConstructor: clientModule.AgentGateClient,
    async stop() {
      try {
        await app.close();
      } finally {
        if (previousDevMode === undefined) {
          delete process.env.AGENTGATE_DEV_MODE;
        } else {
          process.env.AGENTGATE_DEV_MODE = previousDevMode;
        }
      }
    },
  };
}

export async function registerOrLoadIdentity(
  label: string,
  identityPath: string,
  client: DemoAgentGateClient,
): Promise<{ identityId: string; source: "created" | "loaded" }> {
  const source = fs.existsSync(identityPath) ? "loaded" : "created";
  const registration = await client.registerIdentity();

  try {
    await client.checkIdentity(registration.identityId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    if (source === "loaded") {
      throw new Error(
        `Loaded ${label} identity from ${identityPath}, but the local AgentGate database does not recognize ${registration.identityId}. ` +
          `Delete ${identityPath} and rerun. ${detail}`,
      );
    }

    throw new Error(`Failed to verify ${label} identity after registration. ${detail}`);
  }

  return {
    identityId: registration.identityId,
    source,
  };
}
