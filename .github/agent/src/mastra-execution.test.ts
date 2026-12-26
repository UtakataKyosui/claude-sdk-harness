import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format } from "node:util";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { loadConfig, repositoryRoot } from "./config.ts";
import { DEFAULT_CONFIG } from "./default-config.ts";
import { createGitHubTools } from "./github-tools.ts";
import { reportFailure } from "./failure.ts";
import { runHarness } from "./mastra-runner.ts";
import { supportedRoles, type HarnessConfig } from "./types.ts";

const sourceRoot = repositoryRoot();
// A `.github`-only distribution has no root agent.config.ts and uses the bundled default.
const rootConfigPath = resolve(sourceRoot, "agent.config.ts");
const sourceConfig = existsSync(rootConfigPath)
  ? `export { default } from ${JSON.stringify(pathToFileURL(rootConfigPath).href)};`
  : `export { DEFAULT_CONFIG as default } from ${JSON.stringify(new URL("./default-config.ts", import.meta.url).href)};`;
const OWNER_REPOSITORY = "owner/repo";
const ISSUE_NUMBER = 7;
const COMMENT_ID = 11;

type QueryParams = Parameters<typeof query>[0];
type QueryOptions = NonNullable<QueryParams["options"]>;

async function makeWorkspace(
  t: TestContext,
  configSource = sourceConfig
): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "harness-workspace-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, ".github/agent"), { recursive: true });
  await cp(resolve(sourceRoot, ".github/agent/skills"), join(workspace, ".github/agent/skills"), { recursive: true });
  await writeFile(join(workspace, "agent.config.ts"), configSource);
  return workspace;
}

async function writeEvent(workspace: string, commentBody: string): Promise<string> {
  const path = join(workspace, "event.json");
  await writeFile(path, JSON.stringify({
    action: "created",
    repository: {
      full_name: OWNER_REPOSITORY,
      name: "repo",
      default_branch: "main",
      owner: { login: "owner" }
    },
    issue: { number: ISSUE_NUMBER },
    comment: { id: COMMENT_ID, body: commentBody, user: { login: "owner" } }
  }));
  return path;
}

function runnerEnv(workspace: string, eventPath: string, role: string, extra: Record<string, string> = {}) {
  return {
    AGENT_ROLE: role,
    CLAUDE_CODE_OAUTH_TOKEN: "oauth-test-secret",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_REPOSITORY: OWNER_REPOSITORY,
    GITHUB_REPOSITORY_OWNER: "owner",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_RUN_ID: "424242",
    GITHUB_TOKEN: "github-test-secret",
    GITHUB_TRIGGERING_ACTOR: "owner",
    GITHUB_WORKSPACE: workspace,
    ...extra
  };
}

function fakeGitHub(options: {
  commentBody: string;
  pullRequest: boolean;
  postStatus?: number;
  commentAuthor?: string;
  commentApp?: unknown;
  reactionStatus?: number | "unreachable";
}) {
  const posted: string[] = [];
  // Every write in order, so that a test can tell whether a reaction came after the result comment.
  const writes: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const base = `https://api.github.com/repos/${OWNER_REPOSITORY}`;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url === `${base}/issues/comments/${COMMENT_ID}`) {
      return json(200, {
        id: COMMENT_ID,
        body: options.commentBody,
        user: { login: options.commentAuthor ?? "owner" },
        // JSON.stringify drops undefined, which models a response without the field.
        performed_via_github_app: "commentApp" in options ? options.commentApp : null
      });
    }
    if (url === `${base}/issues/${ISSUE_NUMBER}`) {
      return json(200, {
        number: ISSUE_NUMBER,
        title: "Title",
        body: "Body",
        html_url: `https://github.com/${OWNER_REPOSITORY}/issues/${ISSUE_NUMBER}`,
        ...(options.pullRequest ? { pull_request: { url: "https://api.github.com/pr" } } : {})
      });
    }
    if (url === `${base}/issues/${ISSUE_NUMBER}/comments` && init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)).body);
      writes.push("comment");
      return json(options.postStatus ?? 201, { html_url: `https://github.com/${OWNER_REPOSITORY}/issues/${ISSUE_NUMBER}#issuecomment-99` });
    }
    if (url === `${base}/issues/comments/${COMMENT_ID}/reactions` && init?.method === "POST") {
      writes.push(JSON.parse(String(init.body)).content);
      if (options.reactionStatus === "unreachable") throw new TypeError("fetch failed: private-network-detail");
      return json(options.reactionStatus ?? 201, { id: 1 });
    }
    throw new Error(`Unexpected network request: ${url}`);
  }) as typeof fetch;
  return { fetcher, posted, writes };
}

function fakeQuery(behavior: "success" | "throw" = "success") {
  const calls: QueryParams[] = [];
  const queryAgent = ((params: QueryParams) => {
    calls.push(params);
    return (async function* () {
      if (behavior === "throw") throw new Error("model backend failure");
      yield { type: "result", subtype: "success", result: "agent answer" };
    })();
  }) as unknown as typeof query;
  return { queryAgent, calls };
}

function registeredToolNames(options: QueryOptions): string[] {
  const server = options.mcpServers?.github as unknown as {
    instance: { _registeredTools: Record<string, unknown> };
  };
  return Object.keys(server.instance._registeredTools).sort();
}

function expectedTools(config: HarnessConfig, role: string, pullRequest: boolean): string[] {
  const policy = config.mcps.github;
  return config.roles[role].tools
    .filter((name) => policy.allowed_tools.includes(name) && !policy.deny_tools?.includes(name))
    .filter((name) => pullRequest || name !== "read_pull_request_changes")
    .sort();
}

test("skill and MCP configuration reach the Claude SDK call through the Mastra workflow", async (t) => {
  const config = {
    ...DEFAULT_CONFIG,
    skills: {
      ...DEFAULT_CONFIG.skills,
      extra: ["local-extra"]
    },
    roles: {
      ...DEFAULT_CONFIG.roles,
      reviewer: {
        ...DEFAULT_CONFIG.roles.reviewer,
        model: "configured-model",
        effort: "high",
        instructions: "Configured reviewer instructions.",
        tools: ["read_file", "create_issue"]
      }
    }
  };
  const workspace = await makeWorkspace(t, `export default ${JSON.stringify(config)};`);
  await mkdir(join(workspace, ".github/agent/skills/local-extra"));
  await writeFile(join(workspace, ".github/agent/skills/local-extra/SKILL.md"), "# Local Extra Skill\n");
  const commentBody = "@claude --role reviewer --stack extra --mcp github check it";
  const eventPath = await writeEvent(workspace, commentBody);
  const github = fakeGitHub({ commentBody, pullRequest: false });
  const model = fakeQuery();

  const result = await runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, model.queryAgent);

  assert.equal(model.calls.length, 1);
  const options = model.calls[0].options as QueryOptions;
  assert.equal(options.model, "configured-model");
  assert.equal(options.effort, "high");
  assert.deepEqual(options.tools, []);
  assert.deepEqual(options.settingSources, []);
  assert.deepEqual(Object.keys(options.mcpServers ?? {}), ["github"]);
  assert.deepEqual(options.allowedTools, ["mcp__github__read_file", "mcp__github__create_issue"]);
  assert.deepEqual(registeredToolNames(options), ["create_issue", "read_file"]);

  const systemPrompt = (options.systemPrompt as string[]).join("\n");
  assert.match(systemPrompt, /Configured reviewer instructions\./);
  assert.match(systemPrompt, /# Minimize Reader Load/);
  assert.match(systemPrompt, /# Prove It Works/);
  assert.match(systemPrompt, /# Local Extra Skill/);

  assert.equal(typeof model.calls[0].prompt, "string");
  assert.match(model.calls[0].prompt as string, /check it/);
  assert.deepEqual(github.posted, ["## Claude reviewer\n\nagent answer"]);
  assert.match(result.commentUrl, /issuecomment-99$/);
  const artifact = JSON.parse(await readFile(join(workspace, result.artifactPath), "utf8"));
  assert.equal(artifact.status, "completed");
  assert.equal(artifact.stack, "extra");
});

test("an unconfigured stack or MCP never reaches the SDK", async (t) => {
  const workspace = await makeWorkspace(t);
  for (const commentBody of [
    "@claude --role reviewer --stack not-configured go",
    "@claude --role reviewer --mcp not-configured go"
  ]) {
    const eventPath = await writeEvent(workspace, commentBody);
    const github = fakeGitHub({ commentBody, pullRequest: false });
    const model = fakeQuery();
    await assert.rejects(runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, model.queryAgent));
    assert.equal(model.calls.length, 0);
  }
});

test("a comment whose author or body differs on GitHub never reaches the SDK", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  for (const actual of [
    { commentBody, commentAuthor: "someone-else" },
    { commentBody: "@claude --role reviewer edited after the event", commentAuthor: "owner" }
  ]) {
    const github = fakeGitHub({ ...actual, pullRequest: false });
    const model = fakeQuery();
    await assert.rejects(
      runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, model.queryAgent),
      /triggering comment could not be verified/
    );
    assert.equal(model.calls.length, 0);
    assert.deepEqual(github.posted, []);
  }
});

test("a comment posted through a GitHub App, or not confirmed otherwise, never reaches the SDK", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  for (const commentApp of [{ id: 1, slug: "some-assistant" }, undefined]) {
    const github = fakeGitHub({ commentBody, pullRequest: false, commentApp });
    const model = fakeQuery();
    await assert.rejects(
      runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, model.queryAgent),
      /not confirmed as posted without a GitHub App/
    );
    assert.equal(model.calls.length, 0);
    assert.deepEqual(github.posted, []);
  }
});

test("a missing credential is reported by name and only marked on the trigger comment", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  const github = fakeGitHub({ commentBody, pullRequest: false });
  const model = fakeQuery();
  await assert.rejects(
    runHarness(
      runnerEnv(workspace, eventPath, "reviewer", { CLAUDE_CODE_OAUTH_TOKEN: "" }),
      github.fetcher,
      model.queryAgent
    ),
    { message: "Required runner environment is missing: CLAUDE_CODE_OAUTH_TOKEN" }
  );
  assert.equal(model.calls.length, 0);
  assert.deepEqual(github.writes, ["eyes", "confused"]);
});

test("the trigger comment is marked when the run starts and after the result is posted", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  for (const pullRequest of [false, true]) {
    const github = fakeGitHub({ commentBody, pullRequest });
    let writesBeforeModel: string[] = [];
    const queryAgent = ((params: QueryParams) => {
      writesBeforeModel = [...github.writes];
      return fakeQuery().queryAgent(params);
    }) as unknown as typeof query;
    await runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, queryAgent);
    assert.deepEqual(writesBeforeModel, ["eyes"]);
    assert.deepEqual(github.writes, ["eyes", "comment", "+1"]);
  }
});

test("a failed run or a failed result comment marks the trigger comment as failed", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);

  const failedModel = fakeGitHub({ commentBody, pullRequest: false });
  await assert.rejects(
    runHarness(runnerEnv(workspace, eventPath, "reviewer"), failedModel.fetcher, fakeQuery("throw").queryAgent)
  );
  assert.deepEqual(failedModel.writes, ["eyes", "confused"]);

  const failedPost = fakeGitHub({ commentBody, pullRequest: false, postStatus: 500 });
  await assert.rejects(
    runHarness(runnerEnv(workspace, eventPath, "reviewer"), failedPost.fetcher, fakeQuery().queryAgent)
  );
  assert.deepEqual(failedPost.writes, ["eyes", "comment", "confused"]);
});

test("a comment that does not pass the owner gate gets no reaction", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  const event = JSON.parse(await readFile(eventPath, "utf8"));
  for (const comment of [
    { ...event.comment, user: { login: "someone-else" } },
    { ...event.comment, performed_via_github_app: { id: 1 } }
  ]) {
    await writeFile(eventPath, JSON.stringify({ ...event, comment }));
    const github = fakeGitHub({ commentBody, pullRequest: false });
    await assert.rejects(
      runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, fakeQuery().queryAgent),
      /Only an owner-authored issue comment/
    );
    assert.deepEqual(github.writes, []);
  }
});

test("a run that someone other than the owner re-ran stops before any request", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  for (const [actor, reason] of [
    ["collaborator", /run by the owner/],
    ["Owner", /run by the owner/],
    ["", /environment is missing: GITHUB_TRIGGERING_ACTOR$/]
  ] as const) {
    const github = fakeGitHub({ commentBody, pullRequest: false });
    const model = fakeQuery();
    await assert.rejects(
      runHarness(
        runnerEnv(workspace, eventPath, "reviewer", { GITHUB_TRIGGERING_ACTOR: actor, GITHUB_RUN_ATTEMPT: "2" }),
        github.fetcher,
        model.queryAgent
      ),
      reason
    );
    assert.equal(model.calls.length, 0);
    assert.deepEqual(github.writes, []);
  }
});

test("a failing reaction changes neither the result nor the reported error", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  const logged = t.mock.method(console, "error", () => undefined);
  for (const reactionStatus of [403, "unreachable"] as const) {
    const github = fakeGitHub({ commentBody, pullRequest: false, reactionStatus });
    const result = await runHarness(
      runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, fakeQuery().queryAgent
    );
    assert.match(result.commentUrl, /issuecomment-99$/);

    await assert.rejects(
      runHarness(
        runnerEnv(workspace, eventPath, "reviewer"),
        fakeGitHub({ commentBody, pullRequest: false, reactionStatus, postStatus: 500 }).fetcher,
        fakeQuery().queryAgent
      ),
      { message: "GitHub API request failed (500)" }
    );
  }
  const messages = logged.mock.calls.map(({ arguments: args }) => String(args[0]));
  assert.ok(messages.includes(
    "The eyes reaction could not be added (GitHub API request failed (403)); the run result is unaffected."
  ));
  assert.ok(messages.includes("The eyes reaction could not be added (no usable response); the run result is unaffected."));
  assert.doesNotMatch(messages.join("\n"), /private-network-detail/);
});

test("a rejected credential fails the run, posts nothing, and leaks nothing to the log or summary", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer private-instruction";
  const eventPath = await writeEvent(workspace, commentBody);
  const summary = join(workspace, "summary.md");
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { logged.push(format(...args)); });
  }
  const github = fakeGitHub({ commentBody, pullRequest: false });
  // The SDK reports an API failure as a "success" result whose text is the raw error.
  const queryAgent = (() => (async function* () {
    yield { type: "assistant", error: "authentication_failed" };
    yield { type: "result", subtype: "success", is_error: true, api_error_status: 401, result: "raw-api-detail" };
  })()) as unknown as typeof query;

  const failure = await runHarness(
    runnerEnv(workspace, eventPath, "reviewer", { GITHUB_STEP_SUMMARY: summary }),
    github.fetcher,
    queryAgent
  ).then(() => null, (error: unknown) => error);
  reportFailure("Agent run failed", failure);

  const reason = "Claude SDK returned an execution error: Claude rejected the credential; " +
    "check the CLAUDE_CODE_OAUTH_TOKEN secret (authentication_failed), HTTP 401";
  assert.equal(logged.at(-1), `::error title=Agent run failed::${reason}`);
  const summaryText = await readFile(summary, "utf8");
  assert.ok(summaryText.includes(`- Status: failed\n- Failure reason: ${reason}\n`));
  assert.deepEqual(github.posted, []);
  assert.doesNotMatch(logged.join("\n") + summaryText, /raw-api-detail|private-instruction|test-secret/);
});

test("agent.config.ts MCP allowlist equals the tools defined by the github MCP server", async () => {
  const config = await loadConfig(sourceRoot);
  const defined = createGitHubTools("", "").map(({ name }) => name).sort();
  assert.deepEqual([...config.mcps.github.allowed_tools].sort(), defined);
  assert.equal(config.mcps.github.deny_tools, undefined);
  for (const role of supportedRoles) {
    for (const name of config.roles[role].tools) {
      assert.ok(config.mcps.github.allowed_tools.includes(name), `${role} lists ${name} outside the MCP allowlist`);
    }
  }
});

for (const role of supportedRoles) {
  for (const pullRequest of [false, true]) {
    test(`tools exposed at runtime match agent.config.ts for ${role} on ${pullRequest ? "a pull request" : "an issue"}`, async (t) => {
      const workspace = await makeWorkspace(t);
      const config = await loadConfig(workspace);
      const commentBody = `@claude --role ${role} do the work`;
      const eventPath = await writeEvent(workspace, commentBody);
      const github = fakeGitHub({ commentBody, pullRequest });
      const model = fakeQuery();

      await runHarness(runnerEnv(workspace, eventPath, role), github.fetcher, model.queryAgent);

      const options = model.calls[0].options as QueryOptions;
      const expected = expectedTools(config, role, pullRequest);
      assert.ok(expected.length > 0);
      assert.deepEqual([...(options.allowedTools ?? [])].sort(), expected.map((name) => `mcp__github__${name}`));
      assert.deepEqual(registeredToolNames(options), expected);
    });
  }
}

test("a failing artifact or summary write does not replace the primary error", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  // A regular file where the artifact directory belongs, and a directory as the summary file.
  await writeFile(join(workspace, ".github/agent/artifacts"), "blocked");
  const logged = t.mock.method(console, "error", () => undefined);

  const github = fakeGitHub({ commentBody, pullRequest: false, postStatus: 500 });
  await assert.rejects(
    runHarness(
      runnerEnv(workspace, eventPath, "reviewer", { GITHUB_STEP_SUMMARY: workspace }),
      github.fetcher,
      fakeQuery().queryAgent
    ),
    { message: "GitHub API request failed (500)" }
  );
  const messages = logged.mock.calls.map(({ arguments: args }) => String(args[0]));
  assert.ok(messages.some((message) => /artifact could not be written/.test(message)));
  assert.ok(messages.some((message) => /step summary could not be written/.test(message)));
  assert.ok(messages.every((message) => !/secret|blocked/.test(message)));
});

test("a failing model run keeps its own error when metadata cannot be written", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  await writeFile(join(workspace, ".github/agent/artifacts"), "blocked");
  t.mock.method(console, "error", () => undefined);
  const github = fakeGitHub({ commentBody, pullRequest: false });

  const failure = await runHarness(
    runnerEnv(workspace, eventPath, "reviewer"),
    github.fetcher,
    fakeQuery("throw").queryAgent
  ).then(() => null, (error: Error) => error);

  assert.ok(failure);
  assert.doesNotMatch(failure.message, /ENOTDIR|EEXIST|EISDIR/);
  assert.deepEqual(github.posted, []);
});

test("a successful run still returns when the metadata artifact cannot be written", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  await writeFile(join(workspace, ".github/agent/artifacts"), "blocked");
  t.mock.method(console, "error", () => undefined);
  const github = fakeGitHub({ commentBody, pullRequest: false });

  const result = await runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, fakeQuery().queryAgent);

  assert.match(result.commentUrl, /issuecomment-99$/);
  assert.equal(result.artifactPath, "");
});
