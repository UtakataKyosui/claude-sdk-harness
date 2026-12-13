import assert from "node:assert/strict";
import test from "node:test";
import {
  createGitHubTools,
  createIssue,
  createPullRequest,
  postIssueComment,
  readRepositoryFile,
  restrictMcpTools,
  searchRepositoryCode,
  type Fetcher
} from "./github-tools.js";

test("exposes only registered tools allowed by the role and server with deny taking priority", () => {
  const tools = restrictMcpTools(
    createGitHubTools("unused", "owner/repo"),
    ["read_file", "search_code", "create_issue"],
    {
      allowed_tools: ["read_file", "search_code", "create_pull_request"],
      deny_tools: ["search_code"]
    }
  );
  assert.deepEqual(tools.map(({ name }) => name), ["read_file"]);
});

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

test("creates the Agent Generated label if absent and includes it atomically on an issue", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: Fetcher = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/labels/Agent%20Generated")) return response(404, {});
    if (url.endsWith("/labels") && init?.method === "POST") {
      return response(201, { name: "Agent Generated" });
    }
    if (url.endsWith("/issues")) return response(201, { number: 11, html_url: "https://github.com/o/r/issues/11" });
    throw new Error("Unexpected request");
  };

  const issue = await createIssue("unit-test-value", "owner/repo", { title: "title", body: "body" }, fetcher);
  assert.equal(issue.number, 11);
  assert.deepEqual(JSON.parse(String(calls.at(-1)?.init?.body)).labels, ["Agent Generated"]);
  const authorization = new Headers(calls[0].init?.headers).get("authorization") ?? "";
  assert.equal(authorization.startsWith("Bearer "), true);
  assert.equal(authorization.endsWith("unit-test-value"), true);
});

test("handles a concurrent label creation 422 by confirming the label exists", async () => {
  const calls: string[] = [];
  const fetcher: Fetcher = async (input, init) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (calls.length === 1) return response(404, {});
    if (calls.length === 2) return response(422, {});
    if (calls.length === 3) return response(200, { name: "Agent Generated" });
    if (url.endsWith("/issues")) return response(201, { number: 12, html_url: "https://github.com/o/r/issues/12" });
    throw new Error("Unexpected request");
  };
  const issue = await createIssue("unit-test-value", "owner/repo", { title: "title", body: "body" }, fetcher);
  assert.equal(issue.number, 12);
  assert.equal(calls.length, 4);
});

test("closes a newly created PR if assigning its label fails", async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const fetcher: Fetcher = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.endsWith("/labels/Agent%20Generated")) return response(200, { name: "Agent Generated" });
    if (url.endsWith("/pulls") && method === "POST") {
      return response(201, { number: 13, html_url: "https://github.com/o/r/pull/13" });
    }
    if (url.endsWith("/labels") && method === "POST") return response(403, {});
    if (url.endsWith("/pulls/13") && method === "PATCH") return response(200, {});
    throw new Error("Unexpected request");
  };
  await assert.rejects(
    createPullRequest("unit-test-value", "owner/repo", {
      title: "title",
      body: "body",
      head: "agent/issue-1",
      base: "main"
    }, fetcher),
    /label assignment failed/
  );
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST", "POST", "PATCH"]);
});

test("scopes the result comment to its triggering issue", async () => {
  let capturedUrl = "";
  const fetcher: Fetcher = async (input) => {
    capturedUrl = String(input);
    return response(201, { html_url: "https://github.com/owner/repo/issues/2#issuecomment-14" });
  };
  const result = await postIssueComment("unit-test-value", "owner/repo", 2, "safe result", fetcher);
  assert.equal(capturedUrl, "https://api.github.com/repos/owner/repo/issues/2/comments");
  assert.match(result.html_url, /issuecomment-14/);
});

test("limits file reads and keeps search scoped to the configured repository", async () => {
  let capturedUrl = "";
  const fetcher: Fetcher = async (input) => {
    capturedUrl = String(input);
    return response(200, { items: [{ path: "src/a.ts", html_url: "https://github.com/o/r/blob/main/src/a.ts" }] });
  };
  await assert.rejects(
    readRepositoryFile("unit-test-value", "owner/repo", "../.env", fetcher),
    /not allowed/
  );
  const matches = await searchRepositoryCode("unit-test-value", "owner/repo", "Agent", fetcher);
  assert.equal(matches.length, 1);
  assert.match(capturedUrl, /repo%3Aowner%2Frepo/);
  await assert.rejects(
    searchRepositoryCode("unit-test-value", "owner/repo", "repo:other/private", fetcher),
    /qualifiers/
  );
});
