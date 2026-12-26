import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format } from "node:util";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { loadConfig } from "./config.ts";
import { DEFAULT_CONFIG } from "./default-config.ts";
import { createGitHubTools } from "./github-tools.ts";
import { reportFailure } from "./failure.ts";
import { runHarness } from "./mastra-runner.ts";
import { githubToolNames, supportedRoles, type HarnessConfig } from "./types.ts";

const OWNER_REPOSITORY = "owner/repo";
const ISSUE_NUMBER = 7;
const COMMENT_ID = 11;

type QueryParams = Parameters<typeof query>[0];
type QueryOptions = NonNullable<QueryParams["options"]>;

/** A directory for the event and the output of one test. The harness itself runs from this repository. */
async function makeWorkspace(t: TestContext): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), "harness-workspace-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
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
    HARNESS_ARTIFACT_DIRECTORY: join(workspace, "artifacts"),
    ...extra
  };
}

function fakeGitHub(options: {
  commentBody: string;
  pullRequest: boolean;
  postStatus?: number;
  commentAuthor?: string;
  commentApp?: unknown;
}) {
  const posted: string[] = [];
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
      return json(options.postStatus ?? 201, { html_url: `https://github.com/${OWNER_REPOSITORY}/issues/${ISSUE_NUMBER}#issuecomment-99` });
    }
    throw new Error(`Unexpected network request: ${url}`);
  }) as typeof fetch;
  return { fetcher, posted };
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
      pstack: ["principle-prove-it-works"],
      extra: ["principle-minimize-reader-load"]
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
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer --stack extra --mcp github check it";
  const eventPath = await writeEvent(workspace, commentBody);
  const github = fakeGitHub({ commentBody, pullRequest: false });
  const model = fakeQuery();

  const result = await runHarness(
    runnerEnv(workspace, eventPath, "reviewer"),
    github.fetcher,
    model.queryAgent,
    { config: config as HarnessConfig }
  );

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
  // The required profile comes first, then the skills selected with --stack.
  assert.match(systemPrompt, /# Prove It Works[\s\S]*# Minimize Reader Load/);

  assert.equal(typeof model.calls[0].prompt, "string");
  assert.match(model.calls[0].prompt as string, /check it/);
  assert.deepEqual(github.posted, ["## Claude reviewer\n\nagent answer"]);
  assert.match(result.commentUrl, /issuecomment-99$/);
  const artifact = JSON.parse(await readFile(result.artifactPath, "utf8"));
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

test("a missing credential is reported by name and before any request", async (t) => {
  const workspace = await makeWorkspace(t);
  const eventPath = await writeEvent(workspace, "@claude --role reviewer review");
  const model = fakeQuery();
  await assert.rejects(
    runHarness(
      runnerEnv(workspace, eventPath, "reviewer", { CLAUDE_CODE_OAUTH_TOKEN: "" }),
      (async () => { throw new Error("no request expected"); }) as typeof fetch,
      model.queryAgent
    ),
    { message: "Required runner environment is missing: CLAUDE_CODE_OAUTH_TOKEN" }
  );
  assert.equal(model.calls.length, 0);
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
    assert.deepEqual(github.posted, []);
  }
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

test("the MCP allowlist and the tool vocabulary equal the tools defined by the github MCP server", () => {
  const config = loadConfig({});
  const defined = createGitHubTools("", "").map(({ name }) => name).sort();
  assert.deepEqual([...config.mcps.github.allowed_tools].sort(), defined);
  assert.deepEqual([...githubToolNames].sort(), defined);
  assert.equal(config.mcps.github.deny_tools, undefined);
  for (const role of supportedRoles) {
    for (const name of config.roles[role].tools) {
      assert.ok(config.mcps.github.allowed_tools.includes(name), `${role} lists ${name} outside the MCP allowlist`);
    }
  }
});

for (const role of supportedRoles) {
  for (const pullRequest of [false, true]) {
    test(`tools exposed at runtime match the configuration for ${role} on ${pullRequest ? "a pull request" : "an issue"}`, async (t) => {
      const workspace = await makeWorkspace(t);
      const config = loadConfig({});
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
  await writeFile(join(workspace, "artifacts"), "blocked");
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
  await writeFile(join(workspace, "artifacts"), "blocked");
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
  await writeFile(join(workspace, "artifacts"), "blocked");
  t.mock.method(console, "error", () => undefined);
  const github = fakeGitHub({ commentBody, pullRequest: false });

  const result = await runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, fakeQuery().queryAgent);

  assert.match(result.commentUrl, /issuecomment-99$/);
  assert.equal(result.artifactPath, "");
});
