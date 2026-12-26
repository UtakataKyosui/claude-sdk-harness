import assert from "node:assert/strict";
import test from "node:test";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { collectAgentResult, loadPinnedSkills, redactSensitiveOutput, runMastraWorkflow, writeRunArtifact } from "./mastra-runner.js";
import { loadConfig, repositoryRoot } from "./config.js";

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
