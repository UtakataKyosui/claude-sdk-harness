import { dispatch } from "./src/dispatch.js";
import { reportFailure } from "./src/failure.js";

dispatch().then((role) => {
  if (role) console.log(`Selected role: ${role}`);
}).catch((error: unknown) => {
  reportFailure("Dispatcher failed", error);
  process.exitCode = 1;
});
