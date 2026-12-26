import { reportFailure } from "./src/failure.ts";
import { finish } from "./src/finish.ts";

finish().catch((error: unknown) => {
  reportFailure("The trigger comment could not be marked", error);
  process.exitCode = 1;
});
