import { reportFailure } from "./src/failure.ts";
import { runHarness } from "./src/mastra-runner.ts";

runHarness().then(() => {
  console.log("Agent workflow completed; run metadata is in the step summary.");
}).catch((error: unknown) => {
  reportFailure("Agent run failed", error);
  process.exitCode = 1;
});
