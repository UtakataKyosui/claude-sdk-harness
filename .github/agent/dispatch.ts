import { dispatch } from "./src/dispatch.js";

dispatch().then((role) => {
  if (role) console.log(`Selected role: ${role}`);
}).catch(() => {
  console.error("Dispatcher failed; sensitive event data is omitted.");
  process.exitCode = 1;
});
