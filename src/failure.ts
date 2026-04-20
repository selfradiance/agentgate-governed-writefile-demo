import { runDemo } from "./demo-flow.js";

export async function runFailureDemo(): Promise<void> {
  await runDemo("failure");
}
