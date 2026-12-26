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
const HEAD = "a".repeat(40);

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
  /** Paths, relative to the repository, that the job token may not use. */
  denied?: readonly string[];
  /** Comments on the issue, oldest first. */
  comments?: readonly unknown[];
  listStatus?: number;
  changedFiles?: readonly unknown[];
  /** Fields of the pull request besides its head commit. */
  pull?: { user: unknown; head: Record<string, unknown> };
}) {
  const posted: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const base = `https://api.github.com/repos/${OWNER_REPOSITORY}`;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const path = url.slice(base.length);
    if (options.denied?.includes(path)) return json(403, { message: "Resource not accessible by integration" });
    // The runner tries writes with an empty body, which GitHub refuses as invalid.
    if (init?.method === "POST" && init.body === "{}") return json(422, { message: "Invalid request." });
    if (path === "/commits?per_page=1" || path === `/pulls/${ISSUE_NUMBER}/files?per_page=1`) return json(200, []);
    if (path === `/pulls/${ISSUE_NUMBER}`) {
      return json(200, { ...options.pull, head: { ...options.pull?.head, sha: HEAD } });
    }
    if (path === "/issues/3") return json(200, { number: 3, title: "Source", body: "decided there", comments: 0 });
    if (path === "/issues/3/comments?per_page=100&page=1") return json(200, []);
    if (path === `/pulls/${ISSUE_NUMBER}/files?per_page=10&page=1`) return json(200, options.changedFiles ?? []);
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
        comments: options.comments?.length ?? 0,
        html_url: `https://github.com/${OWNER_REPOSITORY}/issues/${ISSUE_NUMBER}`,
        ...(options.pullRequest ? { pull_request: { url: "https://api.github.com/pr" } } : {})
      });
    }
    if (path === `/issues/${ISSUE_NUMBER}/comments?per_page=100&page=1`) {
      return json(options.listStatus ?? 200, options.comments ?? []);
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
    .filter((name) => name !== "propose_changes")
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
        max_turns: 5,
        max_budget_usd: 0.5,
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
  assert.equal(options.maxTurns, 5);
  assert.equal(options.maxBudgetUsd, 0.5);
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
  assert.deepEqual(github.posted, ["<!-- claude-sdk-harness:result -->\n## Claude reviewer\n\nagent answer"]);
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

test("earlier comments reach the prompt as untrusted data, and a posted result is recognized in the next run", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer go on";
  const eventPath = await writeEvent(workspace, commentBody);
  const first = fakeGitHub({ commentBody, pullRequest: false });
  await runHarness(runnerEnv(workspace, eventPath, "reviewer"), first.fetcher, fakeQuery().queryAgent);

  const at = "2026-01-01T00:00:00Z";
  const listed = (id: number, login: string, body: string) =>
    ({ id, body, user: { login }, performed_via_github_app: null, created_at: at, updated_at: at });
  const github = fakeGitHub({
    commentBody,
    pullRequest: false,
    comments: [
      listed(1, "someone-else", "third-party-text"),
      listed(2, "github-actions[bot]", first.posted[0]),
      listed(COMMENT_ID, "owner", commentBody)
    ]
  });
  const model = fakeQuery();
  await runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, model.queryAgent);

  const prompt = model.calls[0].prompt as string;
  assert.doesNotMatch(prompt, /third-party-text/);
  assert.match(prompt, /`conversation`[^\n]*untrusted/);
  assert.match(prompt, /`instruction` is the latest request and wins/);
  const input = JSON.parse(prompt.slice(prompt.indexOf("\n{") + 1));
  assert.equal(input.instruction, "go on");
  assert.deepEqual(input.conversation, {
    comments: [{ from: "claude", createdAt: at, body: "## Claude reviewer\n\nagent answer" }],
    notes: []
  });
});

test("a pull request that the writing job made brings its source issue into the prompt", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer go on";
  const eventPath = await writeEvent(workspace, commentBody);
  const sourceIn = async (login: string) => {
    const github = fakeGitHub({
      commentBody,
      pullRequest: true,
      pull: { user: { login }, head: { ref: "claude/issue-3-4242-1", repo: { full_name: OWNER_REPOSITORY } } }
    });
    const model = fakeQuery();
    await runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, model.queryAgent);
    const prompt = model.calls[0].prompt as string;
    assert.match(prompt, /`conversation\.source`[^\n]*untrusted/);
    return JSON.parse(prompt.slice(prompt.indexOf("\n{") + 1)).conversation.source;
  };
  assert.deepEqual((await sourceIn("github-actions[bot]")).issue, { number: 3, title: "Source", body: "decided there" });
  assert.equal(await sourceIn("someone-else"), undefined);
});

test("a run whose earlier comments cannot be read stops before the SDK and says why", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer go on";
  const eventPath = await writeEvent(workspace, commentBody);
  const github = fakeGitHub({ commentBody, pullRequest: false, listStatus: 502 });
  const model = fakeQuery();
  await assert.rejects(
    runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, model.queryAgent),
    { name: "HarnessError", message: "The earlier comments could not be read: GitHub API request failed (502)" }
  );
  assert.equal(model.calls.length, 0);
  assert.deepEqual(github.posted, []);
});

test("a missing credential is reported before any request", async (t) => {
  const workspace = await makeWorkspace(t);
  const eventPath = await writeEvent(workspace, "@claude --role reviewer review");
  const model = fakeQuery();
  await assert.rejects(
    runHarness(
      runnerEnv(workspace, eventPath, "reviewer", { CLAUDE_CODE_OAUTH_TOKEN: "" }),
      (async () => { throw new Error("no request expected"); }) as typeof fetch,
      model.queryAgent
    ),
    /^HarnessError: No Claude credential is set; pass claude_code_oauth_token or anthropic_api_key/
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
    "check the secret passed to the action (authentication_failed), HTTP 401";
  assert.equal(logged.at(-1), `::error title=Agent run failed::${reason}`);
  const summaryText = await readFile(summary, "utf8");
  assert.ok(summaryText.includes(`- Status: failed\n- Failure reason: ${reason}\n`));
  assert.deepEqual(github.posted, []);
  assert.doesNotMatch(logged.join("\n") + summaryText, /raw-api-detail|private-instruction|test-secret/);
});

test("a run stopped by a limit posts its redacted text as unfinished and still fails", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { logged.push(format(...args)); });
  }
  const text = `partial finding github-test-secret oauth-test-secret ghp_${"1".repeat(30)} ${"x".repeat(70_000)}`;
  for (const { limit, notice, reason, written = text, postStatus = 201 } of [
    { limit: "error_max_turns", notice: "やり取りの上限（16回）", reason: /turn limit was reached/ },
    { limit: "error_max_budget_usd", notice: "費用の上限（見積もりで 0.5 USD）", reason: /cost limit was reached/ },
    { limit: "error_max_turns", notice: "やり取りの上限（16回）", reason: /turn limit was reached/, postStatus: 500 },
    { limit: "error_max_turns", notice: null, reason: /turn limit was reached/, written: "" }
  ]) {
    const summary = join(workspace, "summary.md");
    await writeFile(summary, "");
    logged.length = 0;
    const github = fakeGitHub({ commentBody, pullRequest: false, postStatus });
    const queryAgent = (() => (async function* () {
      yield { type: "assistant", message: { content: [{ type: "text", text: written }] } };
      yield { type: "result", subtype: limit, is_error: true, total_cost_usd: 0.51, num_turns: 17, duration_ms: 1234 };
    })()) as unknown as typeof query;

    await assert.rejects(
      runHarness(
        runnerEnv(workspace, eventPath, "reviewer", { GITHUB_STEP_SUMMARY: summary, HARNESS_MAX_BUDGET_USD: "0.5" }),
        github.fetcher,
        queryAgent
      ),
      reason
    );

    assert.equal(github.posted.length, notice ? 1 : 0);
    if (notice) {
      const [body] = github.posted;
      assert.ok(body.startsWith(`<!-- claude-sdk-harness:result -->\n## Claude reviewer\n\n> **未完了:** ${notice}に達したため`), body.slice(0, 200));
      assert.ok(body.includes(`\`${limit}\``));
      assert.match(body, /partial finding \[REDACTED\] \[REDACTED\] \[REDACTED\] x+\n\n\[Response truncated by harness\.\]$/);
      assert.ok(body.length < 61_000);
    }
    const artifact = JSON.parse(await readFile(join(workspace, "artifacts/run-424242-1.json"), "utf8"));
    assert.equal(artifact.status, "failed");
    assert.equal(artifact.commentUrl !== "", notice !== null && postStatus === 201);
    assert.deepEqual([artifact.costUsd, artifact.numTurns, artifact.durationMs], [0.51, 17, 1234]);
    const summaryText = await readFile(summary, "utf8");
    assert.match(summaryText, /- Status: failed\n- Failure reason: .*\n- Cost \(estimate\): 0\.5100 USD\n- Turns: 17\n- Duration: 1\.2 s\n/);
    assert.equal(logged.some((line) => line === "The unfinished output could not be posted: GitHub API request failed (500)"), postStatus === 500);
    assert.doesNotMatch(logged.join("\n") + summaryText + JSON.stringify(artifact), /partial finding|test-secret/);
  }
});

test("with a job that writes, implementation leaves a proposal, unless a limit stops the run", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role implementation add a page";
  const eventPath = await writeEvent(workspace, commentBody);
  const BASE = "b".repeat(40);
  for (const { subtype, call, proposed } of [
    { subtype: "success", call: true, proposed: true },
    { subtype: "success", call: false, proposed: false },
    { subtype: "error_max_turns", call: true, proposed: false }
  ]) {
    const directory = join(workspace, `proposal-${subtype}-${call}`);
    const output = join(workspace, "output.txt");
    await writeFile(output, "");
    const github = fakeGitHub({ commentBody, pullRequest: false });
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = String(input).split(OWNER_REPOSITORY)[1];
      const json = (body: unknown) => new Response(JSON.stringify(body));
      if (path === "/commits?per_page=1") return json([{ sha: BASE }]);
      if (path === `/git/commits/${BASE}`) return json({ sha: BASE, tree: { sha: HEAD } });
      if (path === `/git/trees/${HEAD}`) return json({ truncated: false, tree: [] });
      return github.fetcher(input, init);
    }) as typeof fetch;
    const files = [{ path: "docs/new.md", content: "secret-free text" }];
    let options!: QueryOptions;
    const queryAgent = ((params: QueryParams) => (async function* () {
      options = params.options!;
      const server = options.mcpServers?.github as any;
      if (call) {
        const result = await server.instance._registeredTools.propose_changes.handler({ title: "Add a page", body: "", files }, {});
        assert.ok(!result.isError, JSON.stringify(result));
      }
      yield { type: "assistant", message: { content: [{ type: "text", text: "partial" }] } };
      yield { type: "result", subtype, is_error: subtype !== "success", result: "Proposed." };
    })()) as unknown as typeof query;
    const run = runHarness(
      runnerEnv(workspace, eventPath, "implementation", { HARNESS_PROPOSAL_DIRECTORY: directory, GITHUB_OUTPUT: output }),
      fetcher,
      queryAgent
    );
    if (subtype === "success") await run;
    else await assert.rejects(run, /turn limit/);

    assert.deepEqual(registeredToolNames(options), ["create_issue", "propose_changes", "read_file", "search_code"]);
    assert.match((options.systemPrompt as string[]).join("\n"), /never say that it is applied, merged or tested/);
    assert.equal(await readFile(output, "utf8"), proposed ? "proposal=true\n" : "");
    assert.equal(/変更案（ファイルの変更）があります/.test(github.posted[0]), proposed);
    assert.equal(/変更案は使いません/.test(github.posted[0]), !proposed && call);
    const saved = await readFile(join(directory, "proposal.json"), "utf8").catch(() => null);
    assert.deepEqual(saved && JSON.parse(saved), proposed ? { base: BASE, title: "Add a page", body: "", files } : null);
  }
});

test("permissions that the job does not grant remove tools and are named in the result comment", async (t) => {
  const workspace = await makeWorkspace(t);
  for (const { role, pullRequest = false, denied, tools, note } of [
    { role: "implementation", denied: ["/pulls"], tools: ["create_issue", "read_file", "search_code"],
      note: ["- `pull-requests: write` 拒否または参照不可: `create_pull_request`"] },
    { role: "implementation", denied: ["/commits?per_page=1"], tools: ["create_issue"],
      note: ["- `contents: read` 拒否または参照不可: `read_file`、`search_code`、`create_pull_request`"] },
    { role: "reviewer", pullRequest: true, denied: [`/pulls/${ISSUE_NUMBER}/files?per_page=1`, "/issues"],
      tools: ["read_file", "search_code"],
      note: ["- `pull-requests: read` 拒否または参照不可: `read_pull_request_changes`", "- `issues: write` 拒否または参照不可: `create_issue`"] },
    // The reviewer has no tool that creates a pull request, whatever the job grants.
    { role: "reviewer", denied: ["/pulls"], tools: ["create_issue", "read_file", "search_code"], note: [] }
  ]) {
    const commentBody = `@claude --role ${role} do the work`;
    const eventPath = await writeEvent(workspace, commentBody);
    const github = fakeGitHub({ commentBody, pullRequest, denied });
    const model = fakeQuery();
    await runHarness(runnerEnv(workspace, eventPath, role), github.fetcher, model.queryAgent);
    const options = model.calls[0].options as QueryOptions;
    assert.deepEqual(registeredToolNames(options), tools);
    assert.deepEqual([...(options.allowedTools ?? [])].sort(), tools.map((name) => `mcp__github__${name}`));
    assert.deepEqual(github.posted[0].split("\n").filter((line) => line.startsWith("- ")), note);
  }
});

test("the result comment names withheld files even when the answer does not", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  const github = fakeGitHub({
    commentBody,
    pullRequest: true,
    denied: ["/issues"],
    changedFiles: [{
      filename: "src/token.ts",
      status: "added",
      changes: 1,
      patch: "+hidden",
      contents_url: `https://api.github.com/repos/owner/repo/contents/src%2Ftoken.ts?ref=${HEAD}`
    }]
  });
  const queryAgent = ((params: QueryParams) => (async function* () {
    const server = params.options?.mcpServers?.github as unknown as {
      instance: { _registeredTools: Record<string, { handler: (input: unknown, extra: unknown) => Promise<unknown> }> };
    };
    await server.instance._registeredTools.read_pull_request_changes.handler({ page: 1, offset: 0 }, {});
    yield { type: "result", subtype: "success", result: "looks good" };
  })()) as unknown as typeof query;

  await runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, queryAgent);

  assert.match(github.posted[0], /^<!-- claude-sdk-harness:result -->\n## Claude reviewer\n\nlooks good\n\n---\n.*一部を見ずに[\s\S]*（1 件）: `src\/token\.ts`\n\n---\n[\s\S]*`issues: write` 拒否または参照不可/);
  assert.doesNotMatch(github.posted[0], /hidden/);
});

test("a job that may not post the result stops before the SDK and says why", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  const github = fakeGitHub({ commentBody, pullRequest: false, denied: [`/issues/${ISSUE_NUMBER}/comments`] });
  const model = fakeQuery();
  await assert.rejects(
    runHarness(runnerEnv(workspace, eventPath, "reviewer"), github.fetcher, model.queryAgent),
    /add `issues: write` to the permissions of the calling job/
  );
  assert.equal(model.calls.length, 0);
});

test("the Claude process gets exactly one credential and no other setting of the calling job", async (t) => {
  const workspace = await makeWorkspace(t);
  const commentBody = "@claude --role reviewer review";
  const eventPath = await writeEvent(workspace, commentBody);
  const inherited = {
    PATH: "/usr/bin",
    ANTHROPIC_BASE_URL: "https://proxy.example",
    ANTHROPIC_AUTH_TOKEN: "other-test-secret",
    CLAUDE_CODE_USE_BEDROCK: "1",
    CLAUDE_CONFIG_DIR: "/somewhere"
  };
  const credentialsOf = async (credentials: Record<string, string>) => {
    const model = fakeQuery();
    await runHarness(
      runnerEnv(workspace, eventPath, "reviewer", { ...inherited, ...credentials }),
      fakeGitHub({ commentBody, pullRequest: false }).fetcher,
      model.queryAgent
    );
    const env = (model.calls[0].options as QueryOptions).env ?? {};
    assert.equal(env.PATH, "/usr/bin");
    assert.equal(env.GITHUB_TOKEN, undefined);
    return Object.fromEntries(Object.entries(env).filter(([name]) => /^(?:ANTHROPIC|CLAUDE)_/.test(name)));
  };
  // An input that is not set reaches the step as an empty string.
  assert.deepEqual(await credentialsOf({ ANTHROPIC_API_KEY: "" }), { CLAUDE_CODE_OAUTH_TOKEN: "oauth-test-secret" });
  assert.deepEqual(
    await credentialsOf({ CLAUDE_CODE_OAUTH_TOKEN: "", ANTHROPIC_API_KEY: "key-test-secret" }),
    { ANTHROPIC_API_KEY: "key-test-secret" }
  );
  await assert.rejects(credentialsOf({ ANTHROPIC_API_KEY: "key-test-secret" }), /Both claude_code_oauth_token and anthropic_api_key/);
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
