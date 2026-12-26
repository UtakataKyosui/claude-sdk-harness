import assert from "node:assert/strict";
import test from "node:test";
import type { Fetcher } from "./github-api.ts";
import {
  missingPermissionNote,
  probeJobPermissions,
  requireCommentPermission,
  splitByPermission,
  toolPermissions,
  type PermissionCheck,
  type JobPermission
} from "./permissions.ts";
import { githubToolNames } from "./types.ts";

const all = new Set<JobPermission>(["contents: read", "issues: write", "pull-requests: read", "pull-requests: write"]);

function answering(status: (method: string, path: string) => number | "unreachable") {
  const requests: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("https://api.github.com/repos/owner/repo", "");
    const method = init?.method ?? "GET";
    requests.push(`${method} ${path} ${init?.body ?? ""}`.trim());
    const answer = status(method, path);
    if (answer === "unreachable") throw new TypeError("fetch failed");
    return new Response("{}", { status: answer });
  }) as Fetcher;
  return { fetcher, requests };
}

test("every write is tried with an empty body, so that it can create nothing", async () => {
  const github = answering((method) => method === "GET" ? 200 : 422);
  assert.deepEqual(await probeJobPermissions("token", "owner/repo", all, 7, github.fetcher), all);
  await requireCommentPermission("token", "owner/repo", 7, github.fetcher);
  assert.deepEqual(github.requests.sort(), [
    "GET /commits?per_page=1",
    "GET /pulls/7/files?per_page=1",
    "POST /issues {}",
    "POST /issues/7/comments {}",
    "POST /pulls {}"
  ]);
});

test("only the permissions that the tools need are tried", async () => {
  const github = answering(() => 200);
  await probeJobPermissions("token", "owner/repo", new Set(["contents: read"]), undefined, github.fetcher);
  assert.deepEqual(github.requests, ["GET /commits?per_page=1"]);
});

test("any answer other than the expected one counts as not granted", async () => {
  for (const answer of [200, 201, 301, 400, 401, 403, 404, 410, 429, 500, "unreachable"] as const) {
    const github = answering((method) => method === "GET" && answer === 200 ? 403 : answer);
    assert.deepEqual(await probeJobPermissions("token", "owner/repo", all, 7, github.fetcher), new Set(), String(answer));
    await assert.rejects(requireCommentPermission("token", "owner/repo", 7, github.fetcher), String(answer));
  }
  // Without a triggering pull request there is nothing to read.
  const github = answering(() => 200);
  assert.deepEqual(
    await probeJobPermissions("token", "owner/repo", new Set(["pull-requests: read"]), undefined, github.fetcher),
    new Set()
  );
});

test("for every combination of permissions a tool is usable only when all it needs is granted", () => {
  const permissions = [...all];
  for (let bits = 0; bits < 2 ** permissions.length; bits += 1) {
    const granted = new Set(permissions.filter((_, index) => bits & (1 << index)));
    const { usable, missing } = splitByPermission(githubToolNames, granted);
    for (const tool of githubToolNames) {
      const lacking = toolPermissions[tool].filter((permission) => !granted.has(permission));
      assert.equal(usable.includes(tool), lacking.length === 0);
      assert.deepEqual([...missing].filter(([, tools]) => tools.includes(tool)).map(([name]) => name).sort(), lacking.sort());
    }
    // The role's own list stays the upper limit, whatever the job grants.
    assert.deepEqual(splitByPermission(["read_file"], granted).usable, granted.has("contents: read") ? ["read_file"] : []);
  }
  for (const tool of githubToolNames) assert.ok(toolPermissions[tool].length > 0, tool);
});

test("the result comment names a missing permission and its tools, and is unchanged when none is missing", () => {
  assert.equal(missingPermissionNote(new Map()), "");
  assert.match(
    missingPermissionNote(new Map([["contents: read", ["read_file", "search_code"]]])),
    /^\n\n---\n.*\n\n- `contents: read` 確認不能（API の応答や設定を確認）: `read_file`、`search_code`$/
  );
});

test("distinguishes denied and unconfirmed probes while keeping tools disabled", async () => {
  for (const answer of [401, 404, 403, 429, 503, "unreachable"] as const) {
    const github = answering(() => answer);
    const diagnostics = new Map<JobPermission, PermissionCheck>();
    const granted = await probeJobPermissions("token", "owner/repo", new Set(["contents: read"]), undefined, github.fetcher, diagnostics);
    const { usable, missing } = splitByPermission(["read_file"], granted);
    assert.deepEqual(usable, []);
    assert.match(missingPermissionNote(missing, diagnostics), answer === 401 || answer === 403 || answer === 404 ? /拒否または参照不可/ : /確認不能/);
  }
});

test("a 403 for a rate limit is unconfirmed, not a missing permission", async () => {
  for (const [body, headers] of [
    ["{}", { "x-ratelimit-remaining": "0" }],
    ["{}", { "retry-after": "60" }],
    ['{"message":"You have exceeded a secondary rate limit"}', {}]
  ] as const) {
    const fetcher: Fetcher = async () => new Response(body, { status: 403, headers });
    const diagnostics = new Map<JobPermission, PermissionCheck>();
    const granted = await probeJobPermissions("token", "owner/repo", new Set(["contents: read"]), undefined, fetcher, diagnostics);
    assert.deepEqual([...granted], []);
    assert.equal(diagnostics.get("contents: read"), "unconfirmed");
    await assert.rejects(requireCommentPermission("token", "owner/repo", 7, fetcher), /could not be confirmed \(429\)/);
  }
});
