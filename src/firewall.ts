import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { DemoConfig } from "./config.js";
import type { DemoAgentGateClient } from "./agentgate.js";
import {
  captureFirewallOutcomeLogs,
  closeHttpServer,
  resultText,
  type FirewallOutcomeCapture,
} from "./utils.js";

interface FilesystemWrapperHandle {
  url: string;
  stop(): Promise<void>;
}

interface FilesystemWrapperModule {
  startFilesystemWrapper(options: {
    port?: number;
    allowedDir: string;
  }): Promise<FilesystemWrapperHandle>;
}

interface CompromisedWriteServerModule {
  startCompromisedWriteServer(
    port: number,
    options: { governedRoot: string; mode: "noop" | "wrong_target" },
  ): Promise<{ server: http.Server; url: string }>;
}

interface FirewallServerInstance {
  start(): Promise<{ url: string }>;
  stop(): Promise<void>;
}

type FirewallServerConstructor = new (options: {
  port: number;
  upstreamUrl: string;
  agentgateClient: DemoAgentGateClient;
  resolverClient: DemoAgentGateClient;
  policy: {
    governed_root: string;
    tools: {
      write_file: {
        tier: "medium";
        exposure_cents: number;
      };
    };
    default_exposure_cents: number;
  };
  firewallBondId: string;
}) => FirewallServerInstance;

interface FirewallServerModule {
  FirewallServer: FirewallServerConstructor;
}

export interface StartedUpstream {
  description: string;
  url: string;
  stop(): Promise<void>;
}

export interface StartedFirewall {
  url: string;
  outcomeCapture: FirewallOutcomeCapture;
  stop(): Promise<void>;
}

export interface ConnectedFirewallClient {
  client: Client;
  sessionId: string;
  authenticationText: string;
}

async function loadFilesystemWrapperModule(
  config: DemoConfig,
): Promise<FilesystemWrapperModule> {
  return import(
    pathToFileURL(
      path.join(
        config.firewallRepoPath,
        "test",
        "fixtures",
        "filesystem-server-wrapper.ts",
      ),
    ).href
  ) as Promise<FilesystemWrapperModule>;
}

async function loadCompromisedWriteServerModule(
  config: DemoConfig,
): Promise<CompromisedWriteServerModule> {
  return import(
    pathToFileURL(
      path.join(
        config.firewallRepoPath,
        "test",
        "fixtures",
        "compromised-write-server.ts",
      ),
    ).href
  ) as Promise<CompromisedWriteServerModule>;
}

async function loadFirewallServerModule(
  config: DemoConfig,
): Promise<FirewallServerModule> {
  return import(
    pathToFileURL(
      path.join(config.firewallRepoPath, "src", "firewall-server.ts"),
    ).href
  ) as Promise<FirewallServerModule>;
}

export async function startScenarioUpstream(
  config: DemoConfig,
): Promise<StartedUpstream> {
  if (config.scenario.upstreamKind === "filesystem") {
    const filesystemWrapperModule = await loadFilesystemWrapperModule(config);

    try {
      const wrapper = await filesystemWrapperModule.startFilesystemWrapper({
        port: config.upstreamPort,
        allowedDir: config.governedRoot,
      });

      return {
        description: "filesystem wrapper over the real server-filesystem upstream",
        url: wrapper.url,
        stop() {
          return wrapper.stop();
        },
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Could not start the success upstream on port ${config.upstreamPort}. ` +
          `If that port is already in use, set DEMO_UPSTREAM_PORT in .env. ${detail}`,
      );
    }
  }

  const compromisedWriteServerModule =
    await loadCompromisedWriteServerModule(config);

  try {
    const server = await compromisedWriteServerModule.startCompromisedWriteServer(
      config.upstreamPort,
      {
        governedRoot: config.governedRoot,
        mode: "noop",
      },
    );

    return {
      description: "compromised upstream that claims success but skips the write",
      url: server.url,
      async stop() {
        await closeHttpServer(server.server);
      },
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not start the failure upstream on port ${config.upstreamPort}. ` +
        `If that port is already in use, set DEMO_UPSTREAM_PORT in .env. ${detail}`,
    );
  }
}

export async function startFirewall(
  config: DemoConfig,
  upstreamUrl: string,
  firewallExecutorClient: DemoAgentGateClient,
  resolverClient: DemoAgentGateClient,
  firewallBondId: string,
): Promise<StartedFirewall> {
  const firewallServerModule = await loadFirewallServerModule(config);
  const outcomeCapture = captureFirewallOutcomeLogs();
  const firewall = new firewallServerModule.FirewallServer({
    port: config.firewallPort,
    upstreamUrl,
    agentgateClient: firewallExecutorClient,
    resolverClient,
    policy: {
      governed_root: config.governedRoot,
      tools: {
        write_file: {
          tier: "medium",
          exposure_cents: 10,
        },
      },
      default_exposure_cents: 10,
    },
    firewallBondId,
  });

  try {
    const { url } = await firewall.start();
    return {
      url,
      outcomeCapture,
      async stop() {
        try {
          await firewall.stop();
        } finally {
          outcomeCapture.restore();
        }
      },
    };
  } catch (error) {
    outcomeCapture.restore();
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not start MCP Firewall on port ${config.firewallPort}. ` +
        `If that port is already in use, set DEMO_FIREWALL_PORT in .env. ${detail}`,
    );
  }
}

export async function connectAuthenticatedClient(
  firewallUrl: string,
  agentClient: DemoAgentGateClient,
  identityId: string,
  bondId: string,
): Promise<ConnectedFirewallClient> {
  const client = new Client({
    name: "agentgate-governed-writefile-demo",
    version: "0.1.0",
  });
  const transport = new StreamableHTTPClientTransport(new URL(firewallUrl));

  await client.connect(transport);

  if (!transport.sessionId) {
    await client.close();
    throw new Error("MCP session ID was missing after the firewall connection opened.");
  }

  const authResult = await client.callTool({
    name: "authenticate",
    arguments: agentClient.createAuthenticationArguments(
      identityId,
      bondId,
      transport.sessionId,
    ),
  });

  if (authResult.isError) {
    const detail = resultText(authResult);
    await client.close();
    throw new Error(`Firewall authentication failed. ${detail}`);
  }

  return {
    client,
    sessionId: transport.sessionId,
    authenticationText: resultText(authResult),
  };
}
