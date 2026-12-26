import { dispatch } from "./src/dispatch.ts";
import { reportFailure } from "./src/failure.ts";

dispatch().then((role) => {
  if (role) console.log(`Selected role: ${role}`);
}).catch((error: unknown) => {
  reportFailure("Dispatcher failed", error);
  process.exitCode = 1;
});
