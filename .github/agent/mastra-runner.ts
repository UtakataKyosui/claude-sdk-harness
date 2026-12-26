import { reportFailure } from "./src/failure.js";
import { runHarness } from "./src/mastra-runner.js";

runHarness().then(() => {
  console.log("Agent workflow completed; run metadata is in the step summary.");
}).catch((error: unknown) => {
  reportFailure("Agent run failed", error);
  process.exitCode = 1;
});
