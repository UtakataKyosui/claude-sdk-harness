import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import {
  createGitHubTools,
  newSourceReading,
  pullRequestOrigin,
  readRepositoryFile,
  restrictMcpTools,
  searchRepositoryCode,
  unseenChangesNote
} from "./github-tools.ts";
import { proposalBranch } from "./proposal.ts";
import type { Fetcher } from "./github-api.ts";
import { createIssue, createPullRequest, postIssueComment, type CreatedItem } from "./github-writes.ts";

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

const HEAD = "a".repeat(40);
const MAIN = "b".repeat(40);
const OTHER = "c".repeat(40);
const API = "https://api.github.com/repos/owner/repo";

function changed(filename: string, more: Record<string, unknown> = {}) {
  return { filename, status: "modified", changes: 1, contents_url: `${API}/contents/${encodeURIComponent(filename)}?ref=${HEAD}`, ...more };
}

async function call(name: string, input: unknown, fetcher: Fetcher, reading = newSourceReading(HEAD), pullRequest: number | undefined = 42) {
  const found = createGitHubTools("test-token", "owner/repo", fetcher, "main", pullRequest, reading)
    .find((tool) => tool.name === name);
  assert.ok(found);
  // The MCP server applies the schema, and with it the defaults, before the handler.
  const result = await found.handler(z.object(found.inputSchema).parse(input), {});
  const content = result.content?.[0];
  assert.ok(content?.type === "text");
  return { isError: result.isError === true, text: content.text, value: result.isError ? null : JSON.parse(content.text) };
}

test("reads changed files from the triggering PR, bounds patches and names withheld files", async () => {
  const reading = newSourceReading(HEAD);
  const { value, text } = await call("read_pull_request_changes", {}, async (input) => {
    assert.equal(String(input), `${API}/pulls/42/files?per_page=10&page=1`);
    return response(200, [
      changed("src/new.ts", { status: "added", patch: "+new code" }),
      changed("src/large.ts", { patch: "x".repeat(6_001) }),
      changed("logo.png", { changes: 0 }),
      changed(".env", { patch: "+sensitive" }),
      changed("src/plain.ts", { status: "renamed", previous_filename: "src/token.ts", patch: "+sensitive" }),
      // A removed file links to the base side.
      changed("src/old.ts", { status: "removed", patch: "-old", contents_url: `${API}/contents/src%2Fold.ts?ref=${MAIN}` })
    ]);
  }, reading);
  assert.equal(value.nextPage, null);
  assert.equal(value.headCommit, HEAD);
  assert.deepEqual(value.files.map(({ filename }: { filename: string }) => filename),
    ["src/new.ts", "src/large.ts", "logo.png", "src/old.ts"]);
  assert.equal(value.files[0].patch, "+new code");
  assert.equal(value.files[0].nextOffset, null);
  assert.equal(value.files[1].patch.length, 6_000);
  assert.equal(value.files[1].nextOffset, 6_000);
  assert.equal(value.files[2].patch, null);
  assert.match(value.files[2].note, /binary/);
  assert.equal(value.withheldFiles.count, 2);
  assert.deepEqual(value.withheldFiles.filenames, [".env", "src/plain.ts"]);
  assert.doesNotMatch(text, /\+sensitive/);
  assert.match(unseenChangesNote(reading), /（2 件）: `\.env`、`src\/plain\.ts`$/);
});

test("continues a long patch by file and offset, but not that of a withheld file", async () => {
  const patch = "a".repeat(6_000) + "b".repeat(20_000) + "c";
  const fetcher: Fetcher = async () => response(200, [changed("src/large.ts", { patch }), changed("token.ts", { patch: "+sensitive" })]);
  const read = (input: unknown) => call("read_pull_request_changes", input, fetcher);
  const second = await read({ path: "src/large.ts", offset: 6_000 });
  assert.equal(second.value.file.patch, "b".repeat(20_000));
  assert.equal(second.value.file.nextOffset, 26_000);
  const last = await read({ path: "src/large.ts", offset: 26_000 });
  assert.equal(last.value.file.patch, "c");
  assert.equal(last.value.file.nextOffset, null);
  assert.match((await read({ path: "src/large.ts", offset: 26_001 })).text, /past the end/);
  assert.match((await read({ path: "token.ts" })).text, /withheld/);
  assert.match((await read({ path: "src/other.ts" })).text, /not on this page/);
  assert.match((await read({ offset: 6_000 })).text, /needs the path/);
});

test("refuses patches of another commit than the fixed head and tells the reader", async () => {
  const reading = newSourceReading(HEAD);
  const moved = await call("read_pull_request_changes", {}, async () => response(200, [
    changed("src/a.ts", { patch: "+later push", contents_url: `${API}/contents/src%2Fa.ts?ref=${OTHER}` })
  ]), reading);
  assert.equal(moved.isError, true);
  assert.match(moved.text, /no longer matches commit a{40}/);
  assert.doesNotMatch(moved.text, /later push/);
  assert.match(unseenChangesNote(reading), /最後まで読んでいません/);

  const unknown = await call("read_pull_request_changes", {}, async () => { throw new Error("no request expected"); }, newSourceReading());
  assert.match(unknown.text, /could not be determined/);
});

test("tells the reader when the list of changed files was not read to the end", async () => {
  const reading = newSourceReading(HEAD);
  const fetcher: Fetcher = async (input) => response(200, String(input).endsWith("page=1")
    ? Array.from({ length: 10 }, (_, index) => changed(`src/${index}.ts`, { patch: "+x" }))
    : []);
  assert.equal(unseenChangesNote(reading), "");
  assert.equal((await call("read_pull_request_changes", {}, fetcher, reading)).value.nextPage, 2);
  assert.match(unseenChangesNote(reading), /最後まで読んでいません/);
  await call("read_pull_request_changes", { page: 2 }, fetcher, reading);
  await call("read_pull_request_changes", { page: 1 }, fetcher, reading);
  assert.equal(unseenChangesNote(reading), "");
});

test("reading one file of a page does not count as reading the page", async () => {
  const reading = newSourceReading(HEAD);
  const fetcher: Fetcher = async () => response(200, [changed("src/a.ts", { patch: "+a" }), changed("src/b.ts", { patch: "+b" })]);
  const read = (input: unknown) => call("read_pull_request_changes", input, fetcher, reading);
  assert.equal((await read({ path: "src/a.ts" })).isError, false);
  assert.match(unseenChangesNote(reading), /最後まで読んでいません/);
  assert.equal((await read({ path: "src/other.ts" })).isError, true);
  assert.match(unseenChangesNote(reading), /最後まで読んでいません/);
  await read({});
  assert.equal(unseenChangesNote(reading), "");
  await read({ path: "src/b.ts" });
  assert.equal(unseenChangesNote(reading), "");
});

test("a file name cannot break out of the note, and the note stays short", () => {
  const reading = newSourceReading(HEAD);
  reading.withheldFiles.add("token`\n\n@someone \u202e.ts");
  for (let index = 0; index < 11; index += 1) reading.withheldFiles.add(`token-${index}${"x".repeat(500)}`);
  const note = unseenChangesNote(reading);
  assert.ok(note.includes("`token???@someone ?.ts`"));
  assert.match(note, /（12 件）.* ほか 2 件$/);
  assert.ok(note.length < 3_000);
});

test("reads a file at the fixed head or default branch commit, and names the commit", async () => {
  const urls: string[] = [];
  const fetcher: Fetcher = async (input) => {
    const url = String(input);
    urls.push(url.slice(API.length));
    if (url.endsWith("/commits?per_page=1")) return response(200, [{ sha: MAIN }]);
    return response(200, { type: "file", size: 4, encoding: "base64", content: Buffer.from("text").toString("base64"), url });
  };
  const reading = newSourceReading(HEAD);
  assert.deepEqual((await call("read_file", { path: "src/a.ts", version: "head" }, fetcher, reading)).value,
    { version: "head", commit: HEAD, path: "src/a.ts", content: "text" });
  assert.equal((await call("read_file", { path: "src/a.ts" }, fetcher, reading)).value.commit, MAIN);
  await call("read_file", { path: "src/a.ts" }, fetcher, reading);
  assert.deepEqual(urls, [
    `/contents/src/a.ts?ref=${HEAD}`,
    "/commits?per_page=1",
    `/contents/src/a.ts?ref=${MAIN}`,
    `/contents/src/a.ts?ref=${MAIN}`
  ]);
});

test("a head version that cannot be read is an error, never another version", async () => {
  const read = (body: unknown, status = 200, reading = newSourceReading(HEAD)) =>
    call("read_file", { path: "src/a.ts", version: "head" }, async (input) => {
      // The only request is for the head commit, also when it fails, as it could for a fork.
      assert.equal(String(input), `${API}/contents/src/a.ts?ref=${HEAD}`);
      return response(status, body);
    }, reading);
  const file = { type: "file", size: 4, encoding: "base64", content: "dGV4dA==", url: `${API}/contents/src/a.ts?ref=${HEAD}` };
  assert.equal((await read(file)).isError, false);
  assert.match((await read({}, 404)).text, /failed \(404\)/);
  assert.match((await read({ ...file, url: `${API}/contents/src/a.ts?ref=main` })).text, /did not confirm the commit/);
  assert.match((await read({ ...file, size: 50_001 })).text, /not a supported small text file/);

  const noRequest: Fetcher = async () => { throw new Error("no request expected"); };
  const head = (path: string, reading?: ReturnType<typeof newSourceReading>) =>
    call("read_file", { path, version: "head" }, noRequest, reading);
  assert.match((await head("src/a.ts", newSourceReading())).text, /could not be determined/);
  for (const path of [".env", "token.ts", "package.json", "../a.ts"]) assert.match((await head(path)).text, /not allowed/);
  const [onIssue] = createGitHubTools("test-token", "owner/repo", noRequest).filter(({ name }) => name === "read_file");
  assert.match(JSON.stringify(await onIssue.handler({ path: "src/a.ts", version: "head" }, {})), /not a pull request/);
  // The model can only choose between the two versions.
  assert.throws(() => z.object(onIssue.inputSchema).parse({ path: "src/a.ts", version: OTHER }));
});

test("takes the head commit from the pull request and accepts only a commit SHA", async () => {
  const head = (status: number, body: unknown) => pullRequestOrigin("test-token", "owner/repo", 42, async (input) => {
    assert.equal(String(input), `${API}/pulls/42`);
    return response(status, body);
  });
  assert.deepEqual(await head(200, { head: { sha: HEAD } }), { head: HEAD });
  assert.deepEqual(await head(200, { head: { sha: "main" } }), {});
  assert.deepEqual(await head(403, {}), {});
});

test("names a source issue only for a pull request that the writing job of this repository made", async () => {
  const source = async (change: { login?: string | null; ref?: unknown; repo?: string | null } = {}) => {
    const { login = "github-actions[bot]", ref = proposalBranch(7, { id: "4242", attempt: "1" }), repo = "owner/repo" } = change;
    const origin = await pullRequestOrigin("test-token", "owner/repo", 42, async () => response(200, {
      body: "For #9",
      user: login === null ? null : { login },
      head: { sha: HEAD, ref, repo: repo === null ? null : { full_name: repo } }
    }));
    assert.equal(origin.head, HEAD);
    return origin.sourceIssue;
  };
  assert.equal(await source(), 7);
  for (const login of ["owner", "other-app[bot]", null]) assert.equal(await source({ login }), undefined);
  for (const repo of ["fork/repo", null]) assert.equal(await source({ repo }), undefined);
  for (const ref of [
    "main", "claude/issue-7", "claude/issue-0-1-1", "claude/issue-7-1-1-x", "x/claude/issue-7-1-1",
    "claude/issue-7/../9-1-1", "claude/issue-42-1-1", 7
  ]) {
    assert.equal(await source({ ref }), undefined, String(ref));
  }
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
    readRepositoryFile("unit-test-value", "owner/repo", "../.env", MAIN, fetcher),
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
    const records: CreatedItem[] = [];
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
