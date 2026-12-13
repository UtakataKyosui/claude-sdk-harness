import { runHarness } from "./src/mastra-runner.js";

runHarness().then(() => {
  console.log("Agent workflow completed; run metadata is in the step summary.");
}).catch(() => {
  console.error("Agent workflow failed; sensitive event data is omitted.");
  process.exitCode = 1;
});
