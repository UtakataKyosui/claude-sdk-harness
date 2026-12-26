import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const agentDirectory = fileURLToPath(new URL("..", import.meta.url));

/** Runs the real entry point with plain Node.js from a copy that has no node_modules. */
async function runGate(t: TestContext, author: string): Promise<{ stdout: string; output: string }> {
  const workspace = await mkdtemp(join(tmpdir(), "harness-gate-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  for (const path of ["dispatch.ts", "package.json", "src"]) {
    await cp(join(agentDirectory, path), join(workspace, ".github/agent", path), { recursive: true });
  }
  const eventPath = join(workspace, "event.json");
  const outputPath = join(workspace, "output.txt");
  await writeFile(outputPath, "");
  await writeFile(eventPath, JSON.stringify({
    action: "created",
    repository: { full_name: "owner/project", name: "project", owner: { login: "owner" }, default_branch: "main" },
    issue: { number: 7 },
    comment: { id: 8, user: { login: author }, body: "@claude --role reviewer Review" }
  }));
  const { stdout } = await promisify(execFile)(process.execPath, [join(workspace, ".github/agent/dispatch.ts")], {
    env: {
      GITHUB_EVENT_NAME: "issue_comment",
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_OUTPUT: outputPath,
      GITHUB_REPOSITORY: "owner/project",
      GITHUB_REPOSITORY_OWNER: "owner",
      GITHUB_TRIGGERING_ACTOR: "owner",
      GITHUB_WORKSPACE: workspace
    }
  });
  return { stdout, output: await readFile(outputPath, "utf8") };
}

test("the dispatcher runs on Node.js alone, before any package is installed", async (t) => {
  assert.deepEqual(await runGate(t, "owner"), { stdout: "Selected role: reviewer\n", output: "role=reviewer\n" });
  assert.deepEqual(await runGate(t, "someone"), { stdout: "", output: "" });
});
