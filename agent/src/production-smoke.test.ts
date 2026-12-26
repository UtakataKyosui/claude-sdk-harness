import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSdkMcpServer, type query, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { dispatch } from "./dispatch.ts";
import { runHarness } from "./mastra-runner.ts";
import type { Fetcher } from "./github-api.ts";

for (const scenario of ["success", "comment-failed", "label-unconfirmed"] as const) {
  test(`production runner: ${scenario}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "harness-smoke-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const comment = { id: 9, body: "@claude --role reviewer Create an issue", user: { login: "owner" }, performed_via_github_app: null };
    const event = { action: "created", comment, issue: { number: 8 }, repository: { full_name: "owner/repo", name: "repo", default_branch: "main", owner: { login: "owner" } } };
    const env = {
      GITHUB_EVENT_NAME: "issue_comment",
      GITHUB_EVENT_PATH: join(dir, "event.json"),
      GITHUB_OUTPUT: join(dir, "output"),
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_REPOSITORY_OWNER: "owner",
      GITHUB_TRIGGERING_ACTOR: "owner",
      GITHUB_TOKEN: "mock-github-token",
      ANTHROPIC_API_KEY: "mock-claude-key",
      HARNESS_HAS_API_KEY: "true",
      HARNESS_ARTIFACT_DIRECTORY: dir,
      GITHUB_RUN_ID: "1",
      GITHUB_RUN_ATTEMPT: "1",
      AGENT_ROLE: "reviewer"
    };
    await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify(event));
    let posted = false;
    const fetcher: Fetcher = async (input, init) => {
      const path = String(input).replace("https://api.github.com/repos/owner/repo", "");
      const method = init?.method ?? "GET";
      if (path.endsWith("/reactions")) return Response.json({}, { status: 201 });
      if (method === "POST" && init?.body === "{}") return Response.json({}, { status: 422 });
      if (path === "/issues/comments/9") return Response.json(comment);
      if (path === "/issues/8") return Response.json({ number: 8, title: "task", body: "private context", html_url: "https://github.com/owner/repo/issues/8", comments: 1 });
      if (path.startsWith("/issues/8/comments?")) return Response.json([comment]);
      if (path.startsWith("/commits?")) return Response.json([]);
      if (path === "/labels/Agent%20Generated") return Response.json({ name: "Agent Generated" });
      if (path === "/issues" && method === "POST") return Response.json({ number: 23, html_url: "https://github.com/owner/repo/issues/23", labels: scenario === "label-unconfirmed" ? [] : [{ name: "Agent Generated" }] }, { status: 201 });
      if (path === "/issues/8/comments" && method === "POST") {
        posted = true;
        return Response.json({ html_url: "https://github.com/owner/repo/issues/8#issuecomment-10" }, { status: scenario === "comment-failed" ? 503 : 201 });
      }
      throw new Error("Unexpected mock request");
    };
    assert.equal(await dispatch(env, undefined, undefined, fetcher), "reviewer");
    assert.equal(await readFile(env.GITHUB_OUTPUT, "utf8"), "role=reviewer\n");
    let tools: SdkMcpToolDefinition<any>[] = [];
    const fakeQuery = (async function* () {
      if (scenario !== "success") {
        const create = tools.find(tool => tool.name === "create_issue");
        assert.ok(create);
        const result = await create.handler({ title: "private title", body: "private body" }, {});
        assert.equal(Boolean(result.isError), scenario === "label-unconfirmed");
      }
      yield { type: "result", subtype: "success", result: "mock answer" };
    }) as unknown as typeof query;
    const run = runHarness(env, fetcher, fakeQuery, {
      createServer: options => {
        tools = [...(options.tools ?? [])];
        return createSdkMcpServer(options);
      }
    });
    if (scenario === "comment-failed") await assert.rejects(run, /503/);
    else await run;
    assert.equal(posted, true);
    const contents = await readFile(join(dir, "run-1-1.json"), "utf8");
    const metadata = JSON.parse(contents);
    assert.equal(metadata.status, scenario === "comment-failed" ? "failed" : "completed");
    assert.deepEqual(metadata.createdItems, scenario === "success" ? [] : [{
      kind: "issue", number: 23, label: scenario === "label-unconfirmed" ? "unconfirmed" : "confirmed", closure: "not_attempted"
    }]);
    const summary = await readFile(env.GITHUB_STEP_SUMMARY, "utf8");
    if (scenario !== "success") assert.match(summary, /Created issue #23/);
    assert.doesNotMatch(contents + summary, /private context|private title|private body|mock-github-token|mock-claude-key|mock answer/);
  });
}
