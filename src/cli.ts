import "dotenv/config";
import { runFailureDemo } from "./failure.js";
import { runSuccessDemo } from "./success.js";

async function main(): Promise<void> {
  const mode = process.argv[2];

  if (mode === "success") {
    await runSuccessDemo();
    return;
  }

  if (mode === "failure") {
    await runFailureDemo();
    return;
  }

  throw new Error("Usage: tsx src/cli.ts <success|failure>");
}

main().catch((error) => {
  const detail = error instanceof Error ? error.message : String(error);
  console.error("\nRESULT: FAILURE");
  console.error(detail);
  process.exit(1);
});
