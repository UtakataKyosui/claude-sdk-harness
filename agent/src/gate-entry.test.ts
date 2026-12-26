import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const agentDirectory = fileURLToPath(new URL("..", import.meta.url));
const run = promisify(execFile);

/** A copy of the harness without node_modules, as GitHub places it before the install step. */
async function copyWithoutPackages(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "harness-gate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const path of ["dispatch.ts", "finish.ts", "write.ts", "package.json", "src"]) {
    await cp(join(agentDirectory, path), join(directory, "agent", path), { recursive: true });
  }
  return directory;
}

test("the gate and the last step run on Node.js alone, before any package is installed", async (t) => {
  const directory = await copyWithoutPackages(t);
  const eventPath = join(directory, "event.json");
  const outputPath = join(directory, "output.txt");
  for (const [author, output] of [["owner", "role=reviewer\n"], ["someone", ""]]) {
    await writeFile(outputPath, "");
    await writeFile(eventPath, JSON.stringify({
      action: "created",
      repository: { full_name: "owner/project", name: "project", owner: { login: "owner" }, default_branch: "main" },
      issue: { number: 7 },
      comment: { id: 8, user: { login: author }, body: "@claude --role reviewer Review" }
    }));
    // No GITHUB_TOKEN: the gate then skips the reaction, and the last step fails to add one without a request.
    const env = {
      GITHUB_EVENT_NAME: "issue_comment",
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_OUTPUT: outputPath,
      GITHUB_REPOSITORY: "owner/project",
      GITHUB_REPOSITORY_OWNER: "owner",
      GITHUB_TRIGGERING_ACTOR: "owner"
    };
    const gate = await run(process.execPath, [join(directory, "agent/dispatch.ts")], { env });
    assert.equal(gate.stdout, output ? "Selected role: reviewer\n" : "");
    assert.equal(await readFile(outputPath, "utf8"), output);

    const finish = await run(process.execPath, [join(directory, "agent/finish.ts")], { env });
    assert.equal(/confused reaction could not be added/.test(finish.stderr), author === "owner");
  }
});

test("the job that writes runs on Node.js alone and refuses a comment of anyone else", async (t) => {
  const directory = await copyWithoutPackages(t);
  const eventPath = join(directory, "event.json");
  await writeFile(eventPath, JSON.stringify({ comment: { user: { login: "someone" } } }));
  await assert.rejects(
    run(process.execPath, [join(directory, "agent/write.ts")], { env: { GITHUB_EVENT_PATH: eventPath, GITHUB_TOKEN: "unused" } }),
    ({ stderr }: { stderr: string }) => stderr.includes("Only an owner-authored comment for the implementation role")
  );
});

test("the agent step loads with plain Node.js and the installed packages", async () => {
  await assert.rejects(
    run(process.execPath, [join(agentDirectory, "mastra-runner.ts")], { env: {} }),
    ({ stderr }: { stderr: string }) =>
      stderr.includes("::error title=Agent run failed::Required runner environment is missing: GITHUB_EVENT_PATH")
  );
});
