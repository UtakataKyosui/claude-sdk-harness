import { reportFailure } from "./src/failure.ts";
import { writeProposal } from "./src/write.ts";

writeProposal().then((url) => {
  console.log(`Created ${url}`);
}).catch((error: unknown) => {
  reportFailure("The proposal was not written", error);
  process.exitCode = 1;
});
