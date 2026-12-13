import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { loadConfig, repositoryRoot, validateConfig } from "./config.js";
import { DEFAULT_CONFIG } from "./default-config.js";

test("repository root is based on module location, not the pnpm working directory", () => {
  assert.equal(repositoryRoot("file:///repo/.github/agent/src/config.js", ""), "/repo");
});

test("loads root config and bundled defaults for .github-only distributions", async () => {
  const root = repositoryRoot();
  const local = await loadConfig(root);
  assert.equal(local.roles.implementation.workflow, ".github/workflows/claude-role-implementation.yml");

  const bundledPath = resolve(root, ".github/agent/src/default-config.ts");
  const fallback = await loadConfig("/standalone-distribution", undefined, bundledPath);
  assert.equal(fallback.stacks.pstack.skills.includes("pstack"), true);
  validateConfig(fallback);
});

test("requires the pinned local pstack skill", () => {
  const config = {
    roles: DEFAULT_CONFIG.roles,
    stacks: { something: { version: "1.0.0", skills: ["other"] } },
    mcps: {}
  };
  assert.throws(() => validateConfig(config as never), /pstack/);
});
