import assert from "node:assert/strict";
import test from "node:test";
import {
  createGitHubTools,
  createIssue,
  createPullRequest,
  postIssueComment,
  readRepositoryFile,
  restrictMcpTools,
  searchRepositoryCode
} from "./github-tools.ts";
import type { Fetcher } from "./github-api.ts";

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

test("reads changed files from the triggering PR and bounds returned patches", async () => {
  const fetcher: Fetcher = async (input) => {
    assert.equal(String(input), "https://api.github.com/repos/owner/repo/pulls/42/files?per_page=10&page=1");
    return response(200, [
      { filename: "src/new.ts", status: "added", patch: "+new code" },
      { filename: "src/large.ts", status: "modified", patch: "x".repeat(6_001) },
      { filename: ".env", status: "modified", patch: "+sensitive" }
    ]);
  };
  const tool = createGitHubTools("test-token", "owner/repo", fetcher, "main", 42)
    .find(({ name }) => name === "read_pull_request_changes");
  assert.ok(tool);
  const result = await tool.handler({ page: 1 }, {});
  assert.equal(result.isError, undefined);
  const content = result.content?.[0];
  assert.ok(content?.type === "text");
  const { files, nextPage } = JSON.parse(content.text);
  assert.equal(nextPage, null);
  assert.deepEqual(files.map(({ filename }: { filename: string }) => filename), ["src/new.ts", "src/large.ts"]);
  assert.equal(files[0].patch, "+new code");
  assert.equal(files[1].patch.length, 6_000);
  assert.equal(files[1].truncated, true);
});

test("creates the Agent Generated label if absent and sends it in the issue create request", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: Fetcher = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/labels/Agent%20Generated")) return response(404, {});
    if (url.endsWith("/labels") && init?.method === "POST") {
      return response(201, { name: "Agent Generated" });
    }
    if (url.endsWith("/issues")) return response(201, { number: 11, html_url: "https://github.com/o/r/issues/11", labels: [{ name: "Agent Generated" }] });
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
    if (url.endsWith("/issues")) return response(201, { number: 12, html_url: "https://github.com/o/r/issues/12", labels: ["Agent Generated"] });
    throw new Error("Unexpected request");
  };
  const issue = await createIssue("unit-test-value", "owner/repo", { title: "title", body: "body" }, fetcher);
  assert.equal(issue.number, 12);
  assert.equal(calls.length, 4);
});

test("rejects an issue whose response does not confirm the label", async () => {
  const fetcher: Fetcher = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/labels/Agent%20Generated")) return response(200, { name: "Agent Generated" });
    if (url.endsWith("/issues") && init?.method === "POST") {
      return response(201, { number: 14, html_url: "https://github.com/o/r/issues/14", labels: [] });
    }
    throw new Error("Unexpected request");
  };
  await assert.rejects(
    createIssue("unit-test-value", "owner/repo", { title: "title", body: "body" }, fetcher),
    /Issue #14 created, but .*label was not confirmed/
  );
});

test("reports the label failure even when closing the unlabeled PR also fails", async () => {
  const fetcher: Fetcher = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/labels/Agent%20Generated")) return response(200, { name: "Agent Generated" });
    if (url.endsWith("/pulls") && method === "POST") {
      return response(201, { number: 15, html_url: "https://github.com/o/r/pull/15" });
    }
    if (url.endsWith("/labels") && method === "POST") return response(403, {});
    if (url.endsWith("/pulls/15") && method === "PATCH") return response(500, {});
    throw new Error("Unexpected request");
  };
  await assert.rejects(
    createPullRequest("unit-test-value", "owner/repo", {
      title: "title",
      body: "body",
      head: "agent/issue-1",
      base: "main"
    }, fetcher),
    /Pull request #15 created, .*closure was attempted and may also have failed/
  );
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

test("confirms the returned PR label or verifies it with a GET before claiming success", async () => {
  for (const [labels, actual, successful] of [
    [[{ name: "Agent Generated" }], [], true],
    [[], [{ name: "Agent Generated" }], true],
    [[], [], false],
    [[{ name: "Other" }], [], false],
    [{ unexpected: true }, [], false]
  ] as const) {
    const { createPullRequest } = await import("./github-tools.ts");
    const records: import("./github-tools.ts").CreatedItem[] = [];
    const fetcher: Fetcher = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/labels/Agent%20Generated")) return response(200, { name: "Agent Generated" });
      if (url.endsWith("/pulls")) return response(201, { number: 23, html_url: "https://github.com/owner/repo/pull/23" });
      if (url.endsWith("/labels")) return response(200, init?.method === "POST" ? labels : actual);
      if (url.endsWith("/pulls/23")) return response(200, { state: "closed" });
      throw new Error("Unexpected request");
    };
    const result = createPullRequest("test", "owner/repo", { title: "t", body: "b", head: "feature", base: "main" }, fetcher, item => records.push(item));
    if (successful) await result;
    else await assert.rejects(result, /label assignment failed/);
    assert.deepEqual(records[0], { kind: "pull_request", number: 23, label: "unconfirmed", closure: "not_attempted" });
    assert.deepEqual(records.at(-1), { kind: "pull_request", number: 23, label: successful ? "confirmed" : "unconfirmed", closure: successful ? "not_attempted" : "confirmed" });
  }
});
