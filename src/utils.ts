import { createHash } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

export interface FirewallOutcomeEntry {
  requestedToolCall: {
    name: string;
    arguments: unknown;
  };
  intendedEffect:
    | {
        type?: string;
        targetPath?: string;
        expectedContentBytes?: number;
        expectedContentSha256?: string;
      }
    | null;
  upstreamReported: {
    status: string;
    summary: string;
  };
  verification: {
    status: string;
    reasonCode: string;
    message: string;
    changedPaths?: string[];
    unexpectedPaths?: string[];
  };
  finalResolution: string;
  reasonCode: string;
  reason: string;
}

export interface FirewallOutcomeCapture {
  entries: FirewallOutcomeEntry[];
  restore(): void;
}

export function printStep(step: number, message: string): void {
  console.log(`\n${step}. ${message}`);
}

export function printDetail(label: string, value: string): void {
  console.log(`   ${label}: ${value}`);
}

export function ensureDirectory(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function removeIfExists(targetPath: string): void {
  if (fs.existsSync(targetPath)) {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

export function sha256Utf8(value: string): string {
  return createHash("sha256").update(value, "utf-8").digest("hex");
}

export function formatPaths(paths: string[] | undefined): string {
  if (!paths || paths.length === 0) {
    return "(none)";
  }

  return paths.join(", ");
}

export function resultText(result: unknown): string {
  if (
    typeof result !== "object" ||
    result === null ||
    !("content" in result) ||
    !Array.isArray(result.content) ||
    result.content.length === 0
  ) {
    return "(no text content)";
  }

  const first = result.content[0];
  if (
    typeof first === "object" &&
    first !== null &&
    "text" in first &&
    typeof first.text === "string"
  ) {
    return first.text;
  }

  return "(no text content)";
}

export function captureFirewallOutcomeLogs(): FirewallOutcomeCapture {
  const entries: FirewallOutcomeEntry[] = [];
  const originalConsoleLog = console.log.bind(console);

  console.log = (...args: unknown[]) => {
    const first = args[0];

    if (typeof first === "string" && first.startsWith("FIREWALL_OUTCOME ")) {
      const raw = first.slice("FIREWALL_OUTCOME ".length);

      try {
        entries.push(JSON.parse(raw) as FirewallOutcomeEntry);
      } catch {
        // Keep the raw line in stdout; validation will fail later if needed.
      }
    }

    originalConsoleLog(...args);
  };

  return {
    entries,
    restore() {
      console.log = originalConsoleLog;
    },
  };
}

export async function closeHttpServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

export function canonicalTargetPath(filePath: string): string {
  return path.join(
    fs.realpathSync(path.dirname(filePath)),
    path.basename(filePath),
  );
}
