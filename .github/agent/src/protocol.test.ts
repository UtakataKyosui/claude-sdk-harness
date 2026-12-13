import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CONFIG } from "./default-config.js";
import { dispatch, isAuthorizedIssueComment, resolveSelections } from "./dispatch.js";
import { parseCommand, repositoryIdentity } from "./protocol.js";
import { repositoryRoot } from "./config.js";

test("parses a role command and preserves its instruction as data", () => {
  assert.deepEqual(
    parseCommand("@claude --role implementation --stack pstack --mcp github,extra-mcp Search this; never run shell commands"),
    {
      role: "implementation",
      stack: "pstack",
      mcps: ["github", "extra-mcp"],
      instruction: "Search this; never run shell commands"
    }
  );
});

test("uses the pinned pstack and github defaults", () => {
  assert.deepEqual(parseCommand("@claude --role reviewer Summarize the issue"), {
    role: "reviewer",
    stack: "pstack",
    mcps: ["github"],
    instruction: "Summarize the issue"
  });
});

test("rejects malformed, duplicate, or shell-like selection values", () => {
  for (const body of [
    "@claude --role implementation --stack ../bad Review",
    "@claude --role implementation --mcp github,github Review",
    "@claude --role implementation --mcp github;echo bad Review",
    "@claude --role implementation --stack pstack --stack pstack Review",
    "@claude --role ad-hoc-role Review",
    "@claude --role implementation --unknown value Review",
    "@claude --role implementation"
  ]) {
    assert.equal(parseCommand(body), null, body);
  }
});

test("dispatcher authorization requires exact owner login and repository identity", () => {
  const event = {
    action: "created",
    repository: {
      full_name: "owner/project",
      name: "project",
      owner: { login: "owner" },
      default_branch: "main"
    },
    issue: { number: 7 },
    comment: { id: 8, user: { login: "owner" }, body: "@claude --role reviewer Review" }
  };
  assert.equal(isAuthorizedIssueComment(event, "owner/project", "owner"), true);
  assert.equal(isAuthorizedIssueComment({
    ...event,
    comment: { ...event.comment, user: { login: "Owner" } }
  }, "owner/project", "owner"), false);
  assert.equal(isAuthorizedIssueComment(event, "owner/project-fork", "owner"), false);
  assert.equal(repositoryIdentity("owner/project", "owner"), true);
  assert.equal(repositoryIdentity("owner/project/other", "owner"), false);
});

test("dispatcher writes only the resolved role to GITHUB_OUTPUT", async () => {
  const event = {
    action: "created",
    repository: {
      full_name: "owner/project",
      name: "project",
      owner: { login: "owner" },
      default_branch: "main"
    },
    issue: { number: 7 },
    comment: {
      id: 8,
      user: { login: "owner" },
      body: "@claude --role reviewer --stack pstack --mcp github Check this"
    }
  };
  const outputs: string[] = [];
  const selected = await dispatch({
    GITHUB_EVENT_PATH: "event.json",
    GITHUB_OUTPUT: "output.txt",
    GITHUB_REPOSITORY: "owner/project",
    GITHUB_REPOSITORY_OWNER: "owner",
    GITHUB_WORKSPACE: repositoryRoot()
  }, async () => JSON.stringify(event), async (_path, value) => { outputs.push(value); });

  assert.equal(selected, "reviewer");
  assert.deepEqual(outputs, ["role=reviewer\n"]);
  assert.doesNotMatch(outputs.join(""), /Check this|pstack|github/);
});

test("resolves only configured stack and MCP selections", () => {
  const selection = resolveSelections(DEFAULT_CONFIG, "pstack", ["github"]);
  assert.equal(selection.stack.includes("principle-prove-it-works"), true);
  assert.throws(() => resolveSelections(DEFAULT_CONFIG, "../other", ["github"]), /stack/);
  assert.throws(() => resolveSelections(DEFAULT_CONFIG, "pstack", ["unknown"]), /MCP/);
});
