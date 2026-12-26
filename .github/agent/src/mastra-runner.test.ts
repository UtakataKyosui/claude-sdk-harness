import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { format } from "node:util";
import { collectAgentResult, loadPinnedSkills, redactSensitiveOutput, runMastraWorkflow, writeRunArtifact, type AgentRunRecord } from "./mastra-runner.ts";
import { loadConfig, repositoryRoot } from "./config.ts";
import { describeFailure, HarnessError, reportFailure } from "./failure.ts";
import { DEFAULT_CONFIG } from "./default-config.ts";
import type { HarnessConfig } from "./types.ts";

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

const said = (text: string, extra: object = {}) =>
  ({ type: "assistant", message: { content: [{ type: "thinking", thinking: "hidden" }, { type: "text", text }] }, ...extra });

async function recordOf(messages: unknown[]): Promise<AgentRunRecord> {
  const record: AgentRunRecord = { costUsd: null, numTurns: null, durationMs: null };
  await collectAgentResult((async function* () { yield* messages; })(), record).catch(() => undefined);
  return record;
}

test("only a turn or cost limit keeps the text written so far", async () => {
  for (const limit of ["error_max_turns", "error_max_budget_usd"]) {
    const record = await recordOf([
      said("first"),
      said("raw API error", { error: "overloaded" }),
      said("refused", { uuid: "a" }),
      said("second", { supersedes: ["a"] }),
      { type: "assistant", message: { content: [{ type: "tool_use", name: "read_file", input: {} }] } },
      { type: "result", subtype: limit }
    ]);
    assert.deepEqual(record.unfinished, { limit, text: "first\n\nsecond" });
  }
  for (const messages of [
    [said("text"), { type: "result", subtype: "error_during_execution" }],
    [said("text"), { type: "result", subtype: "success", is_error: true, result: "raw" }],
    [said("text"), { type: "result", subtype: "success", result: "answer" }],
    [said("text"), said("raw", { error: "rate_limit" }), { type: "result", subtype: "error_max_turns" }],
    [said("  "), { type: "result", subtype: "error_max_turns" }],
    [said("text")]
  ]) {
    assert.equal((await recordOf(messages)).unfinished, undefined);
  }
});

test("usage comes from the result message and is null when it is missing or not a number", async () => {
  const usage = async (result?: object) => {
    const { costUsd, numTurns, durationMs } = await recordOf(result ? [{ type: "result", ...result }] : []);
    return [costUsd, numTurns, durationMs];
  };
  assert.deepEqual(await usage({ subtype: "success", result: "a", total_cost_usd: 0.25, num_turns: 3, duration_ms: 1500 }), [0.25, 3, 1500]);
  assert.deepEqual(await usage({ subtype: "error_during_execution", total_cost_usd: 0, num_turns: 1, duration_ms: 5 }), [0, 1, 5]);
  assert.deepEqual(await usage({ subtype: "success", result: "a", total_cost_usd: NaN, num_turns: "3", duration_ms: -1 }), [null, null, null]);
  assert.deepEqual(await usage(), [null, null, null]);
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
  const config = loadConfig({});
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

test("metadata artifacts contain no prompts or model output", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "harness-artifacts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const artifact = await writeRunArtifact(repositoryRoot(), {
    GITHUB_RUN_ID: "999999999999999",
    GITHUB_RUN_ATTEMPT: "9",
    HARNESS_ARTIFACT_DIRECTORY: directory
  }, {
    role: "reviewer",
    repository: "owner/repo",
    issueNumber: 8,
    commentId: 9,
    stack: "pstack",
    mcps: ["github"],
    model: "claude-sonnet-4-5",
    status: "completed",
    outputLength: 25,
    commentUrl: "https://github.com/owner/repo/issues/8#issuecomment-1",
    costUsd: 0.25,
    numTurns: 3,
    durationMs: null
  });
  assert.equal(artifact, join(directory, "run-999999999999999-9.json"));
  const contents = await readFile(artifact, "utf8");
  assert.match(contents, /"status": "completed"/);
  const { schema_version, costUsd, numTurns, durationMs } = JSON.parse(contents);
  assert.deepEqual({ schema_version, costUsd, numTurns, durationMs }, { schema_version: 2, costUsd: 0.25, numTurns: 3, durationMs: null });
  assert.doesNotMatch(contents, /GITHUB_TOKEN|instruction|model_output/);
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
  const config = loadConfig({});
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
