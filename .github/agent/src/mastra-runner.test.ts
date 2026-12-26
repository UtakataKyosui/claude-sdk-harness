import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, mkdtemp, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { format } from "node:util";
import { collectAgentResult, loadPinnedSkills, redactSensitiveOutput, runMastraWorkflow, writeRunArtifact } from "./mastra-runner.js";
import { loadConfig, repositoryRoot } from "./config.js";
import { describeFailure, HarnessError, reportFailure } from "./failure.js";
import { DEFAULT_CONFIG } from "./default-config.js";
import type { HarnessConfig } from "./types.js";

test("Mastra runs the SDK operation as a workflow step and returns its output", async () => {
  const result = await runMastraWorkflow("task", async (prompt) => `answer:${prompt}`);
  assert.equal(result, "answer:task");
});

test("SDK execution errors and missing results fail instead of being discarded", async () => {
  async function* errorResult() {
    yield { type: "result", subtype: "error_during_execution", result: "" };
  }
  async function* emptyResult() {
    yield { type: "result", subtype: "success", result: "" };
  }
  await assert.rejects(collectAgentResult(errorResult()), /execution error/);
  await assert.rejects(collectAgentResult(emptyResult()), /useful output/);
});

async function failureOf(messages: unknown[], thrown?: Error): Promise<string> {
  const stream = (async function* () {
    yield* messages;
    if (thrown) throw thrown;
  })();
  return collectAgentResult(stream).then(() => "resolved", describeFailure);
}

test("SDK failures name a known code and never repeat SDK text", async () => {
  const prefix = "Claude SDK returned an execution error";
  assert.equal(
    await failureOf([{ type: "result", subtype: "error_max_turns", errors: ["raw detail"] }]),
    `${prefix}: the turn limit was reached before an answer (error_max_turns)`
  );
  assert.equal(
    await failureOf([{ type: "assistant", error: "raw detail" }, { type: "result", subtype: "raw detail", api_error_status: "raw" }]),
    prefix
  );
  assert.match(await failureOf([{ type: "assistant", error: "rate_limit" }], new Error("raw detail")), /\(rate_limit\)$/);
  assert.equal(
    await failureOf([], new Error("Claude Code process exited with code 1: raw detail")),
    "Claude SDK stopped before returning a result (exit code 1)"
  );
  assert.equal(await failureOf([], new Error("raw detail")), "Claude SDK stopped before returning a result");
});

test("an API error that the SDK recovered from does not fail the run", async () => {
  async function* recovered() {
    yield { type: "assistant", error: "overloaded" };
    yield { type: "assistant" };
    yield { type: "result", subtype: "success", is_error: false, result: "answer" };
  }
  assert.equal(await collectAgentResult(recovered()), "answer");
});

test("an unexpected step error is replaced before Mastra logs it", async (t) => {
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { logged.push(format(...args)); });
  }
  await assert.rejects(
    runMastraWorkflow("task", async () => { throw new Error("raw detail"); }),
    /unexpected error; details are omitted/
  );
  assert.doesNotMatch(logged.join("\n"), /raw detail/);
});

test("a published failure reason is one annotation line and hides unknown errors", (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  reportFailure("Run failed", new HarnessError("100%\r\n::warning::x"));
  reportFailure("Run failed", new Error("raw detail"));
  assert.deepEqual(logged.mock.calls.map(({ arguments: args }) => args), [
    ["::error title=Run failed::100%25%0D%0A::warning::x"],
    ["::error title=Run failed::Unexpected error; details are omitted because they may contain sensitive data"]
  ]);
});

test("always loads the pinned local pstack skill", async () => {
  const root = repositoryRoot();
  const config = await loadConfig(root);
  const skill = await loadPinnedSkills(root, config, "pstack");
  assert.match(skill, /# Minimize Reader Load/);
  assert.match(skill, /# Prove It Works/);
});

test("redacts exact runtime secrets and known token formats", () => {
  const safe = redactSensitiveOutput(
    "GITHUB_TOKEN ghp_12345678901234567890123456789012",
    ["GITHUB_TOKEN"]
  );
  assert.equal(safe, "[REDACTED] [REDACTED]");
});

test("metadata artifacts contain no prompts or model output", async () => {
  const root = repositoryRoot();
  const env = {
    GITHUB_RUN_ID: "999999999999999",
    GITHUB_RUN_ATTEMPT: "9"
  };
  const artifact = await writeRunArtifact(root, env, {
    role: "reviewer",
    repository: "owner/repo",
    issueNumber: 8,
    commentId: 9,
    stack: "pstack",
    mcps: ["github"],
    model: "claude-sonnet-4-5",
    status: "completed",
    outputLength: 25,
    commentUrl: "https://github.com/owner/repo/issues/8#issuecomment-1"
  });
  assert.equal(artifact, ".github/agent/artifacts/run-999999999999999-9.json");
  const path = resolve(root, artifact);
  try {
    const contents = await (await import("node:fs/promises")).readFile(path, "utf8");
    assert.match(contents, /"status": "completed"/);
    assert.doesNotMatch(contents, /GITHUB_TOKEN|instruction|model_output/);
  } finally {
    await unlink(path);
  }
});

async function skillWorkspace(t: import("node:test").TestContext): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "harness-skills-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, ".github/agent"), { recursive: true });
  await cp(resolve(repositoryRoot(), ".github/agent/skills"), join(workspace, ".github/agent/skills"), { recursive: true });
  return workspace;
}

function configWithSkills(skills: HarnessConfig["skills"]): HarnessConfig {
  return { ...DEFAULT_CONFIG, skills };
}

test("the skills directory contains exactly the configured skills and their license", async () => {
  const root = repositoryRoot();
  const config = await loadConfig(root);
  const configured = [...new Set(Object.values(config.skills).flat())];
  const entries = await readdir(resolve(root, ".github/agent/skills"));
  assert.deepEqual(entries.sort(), [...configured, "LICENSE-pstack"].sort());
});

test("loads skills only from the repository skills directory, in configured order", async (t) => {
  const workspace = await skillWorkspace(t);
  const skill = await loadPinnedSkills(workspace, configWithSkills({ ...DEFAULT_CONFIG.skills }), "pstack");
  assert.ok(skill.indexOf("# Minimize Reader Load") < skill.indexOf("# Prove It Works"));
});

test("rejects skills that are not present in the repository skills directory", async (t) => {
  const workspace = await skillWorkspace(t);
  const config = configWithSkills({ pstack: ["principle-minimize-reader-load", "does-not-exist"] });
  await assert.rejects(loadPinnedSkills(workspace, config, "pstack"), /not available/);

  const empty = await mkdtemp(join(tmpdir(), "harness-no-skills-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  await assert.rejects(loadPinnedSkills(empty, configWithSkills({ ...DEFAULT_CONFIG.skills }), "pstack"), /not available/);
});

test("rejects an unknown stack, including inherited object keys", async (t) => {
  const workspace = await skillWorkspace(t);
  const config = configWithSkills({ ...DEFAULT_CONFIG.skills });
  for (const stack of ["unknown-stack", "constructor", "__proto__"]) {
    await assert.rejects(loadPinnedSkills(workspace, config, stack), /not configured/);
  }
});

test("rejects skill identifiers that could address paths outside the skills directory", async (t) => {
  const workspace = await skillWorkspace(t);
  for (const skill of ["../outside", "..", "nested/skill", "/etc/passwd", "UPPER", ""]) {
    await assert.rejects(
      loadPinnedSkills(workspace, configWithSkills({ pstack: [skill] }), "pstack"),
      /Invalid skill profile/
    );
  }
});

test("rejects a skill that resolves outside the skills directory through a symlink", async (t) => {
  const workspace = await skillWorkspace(t);
  const outside = await mkdtemp(join(tmpdir(), "harness-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "SKILL.md"), "# Outside\n");
  await symlink(outside, join(workspace, ".github/agent/skills/linked-skill"));
  await assert.rejects(
    loadPinnedSkills(workspace, configWithSkills({ pstack: ["linked-skill"] }), "pstack"),
    /escapes/
  );

  const sibling = join(workspace, ".github/agent/skills/principle-prove-it-works/SKILL.md");
  await mkdir(join(workspace, ".github/agent/skills/aliased"));
  await symlink(sibling, join(workspace, ".github/agent/skills/aliased/SKILL.md"));
  await assert.rejects(
    loadPinnedSkills(workspace, configWithSkills({ pstack: ["aliased"] }), "pstack"),
    /escapes/
  );
});
