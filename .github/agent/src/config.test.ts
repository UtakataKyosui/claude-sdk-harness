import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, repositoryRoot, validateConfig } from "./config.ts";
import { DEFAULT_CONFIG } from "./default-config.ts";
import { supportedRoles } from "./types.ts";

test("the harness root comes from the module location, never from the caller's workspace", () => {
  assert.equal(repositoryRoot("file:///action/.github/agent/src/config.ts"), "/action");
});

test("empty action inputs leave the bundled configuration unchanged", () => {
  assert.deepEqual(loadConfig({}), DEFAULT_CONFIG);
  assert.deepEqual(loadConfig({ HARNESS_ROLES: "", HARNESS_MODEL: " ", HARNESS_EFFORT: "", HARNESS_MAX_TURNS: "", HARNESS_MAX_BUDGET_USD: "" }), DEFAULT_CONFIG);
  assert.deepEqual(Object.keys(DEFAULT_CONFIG.roles), [...supportedRoles]);
});

test("the roles, model and effort inputs narrow and override the bundled roles only", () => {
  const config = loadConfig({ HARNESS_ROLES: "reviewer, architect", HARNESS_MODEL: "some-model", HARNESS_EFFORT: "high" });
  assert.deepEqual(Object.keys(config.roles).sort(), ["architect", "reviewer"]);
  for (const role of ["architect", "reviewer"] as const) {
    assert.deepEqual(config.roles[role], { ...DEFAULT_CONFIG.roles[role], model: "some-model", effort: "high" });
  }
  assert.deepEqual(config.skills, DEFAULT_CONFIG.skills);
  assert.deepEqual(config.mcps, DEFAULT_CONFIG.mcps);
  assert.equal(DEFAULT_CONFIG.roles.reviewer.effort, "medium", "the bundled configuration is not modified");
});

test("the limit inputs override every role, and the cost has no limit by default", () => {
  const config = loadConfig({ HARNESS_MAX_TURNS: " 100 ", HARNESS_MAX_BUDGET_USD: "0.5" });
  for (const role of supportedRoles) {
    assert.deepEqual(config.roles[role], { ...DEFAULT_CONFIG.roles[role], max_turns: 100, max_budget_usd: 0.5 });
    assert.equal(loadConfig({}).roles[role].max_budget_usd, undefined);
  }
  for (const limits of [{ max_turns: 0 }, { max_turns: 101 }, { max_turns: 1.5 }, { max_turns: undefined }, { max_budget_usd: 0 }, { max_budget_usd: NaN }]) {
    const roles = { reviewer: { ...DEFAULT_CONFIG.roles.reviewer, ...limits } };
    assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, roles } as never), /Invalid role configuration: reviewer/);
  }
});

test("invalid action inputs fail without repeating their value", () => {
  for (const [env, reason] of [
    [{ HARNESS_ROLES: "reviewer,private-value" }, /^The roles input must list different roles/],
    [{ HARNESS_ROLES: "reviewer,reviewer" }, /^The roles input must list different roles/],
    [{ HARNESS_ROLES: "reviewer," }, /^The roles input must list different roles/],
    [{ HARNESS_ROLES: "constructor" }, /^The roles input must list different roles/],
    [{ HARNESS_EFFORT: "private-value" }, /^The effort input must be one of/],
    [{ HARNESS_MODEL: "two private-value" }, /^The model input must be one model name/]
  ] as const) {
    assert.throws(() => loadConfig(env), (error: Error) => {
      assert.match(error.message, reason);
      assert.doesNotMatch(error.message, /private-value/);
      return true;
    });
  }
});

test("invalid limit inputs fail without repeating their value", () => {
  for (const [name, reason, values] of [
    ["HARNESS_MAX_TURNS", "The max_turns input must be a whole number from 1 to 100",
      ["private-value", "0", "-1", "1.5", "1e1", "0x10", "101", "8 9"]],
    ["HARNESS_MAX_BUDGET_USD", "The max_budget_usd input must be a number above 0 and up to 1000",
      ["private-value", "0", "0.0", "-1", "1e1", ".5", "$5", "1000.01", "Infinity"]]
  ] as const) {
    for (const value of values) assert.throws(() => loadConfig({ [name]: value }), { name: "HarnessError", message: reason });
  }
});

test("a configuration without any role is rejected", () => {
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, roles: {} }), /At least one/);
});

test("requires the pinned local pstack skill", () => {
  const config = {
    roles: DEFAULT_CONFIG.roles,
    skills: { something: ["other"] },
    mcps: {}
  };
  assert.throws(() => validateConfig(config as never), /pstack/);
});

test("rejects names missing from the actual MCP tool definitions", () => {
  const github = { allowed_tools: ["read_file"], deny_tools: ["unknown_tool"] };
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, mcps: { github } }), /Invalid MCP/);
});
