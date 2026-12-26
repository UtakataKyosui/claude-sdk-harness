import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Fetcher } from "./github-api.ts";
import { createGitHubTools, newSourceReading, type ProposalDraft } from "./github-tools.ts";
import { checkProposal, parseProtectedPaths, proposalLimits } from "./proposal.ts";
import { writeProposal } from "./write.ts";

const BASE = "a".repeat(40);
const TREE = "b".repeat(40);
const SOURCE_TREE = "c".repeat(40);
const NEW_TREE = "d".repeat(40);
const COMMIT = "e".repeat(40);
const BRANCH = "claude/issue-7-4242-1";
const PULL_BRANCH = "claude/issue-3-99-1";
const COMMAND = "@claude --role implementation Fix it";
const REPOSITORY = "owner/repo";

function proposal(files: unknown = [{ path: "src/a.ts", content: "new\n" }], extra = {}) {
  return { base: BASE, title: "Fix it", body: "Because.", files, ...extra };
}

test("a proposal is refused as a whole when one file breaks a rule", () => {
  const good = { path: "docs/new.md", content: "ok" };
  assert.deepEqual(checkProposal(proposal([good]), []).files, [good]);
  for (const path of [
    ".github/workflows/ci.yml", "src/.hidden.ts", ".ael/a.md", "action.yml", "sub/ACTION.yaml",
    "secrets/a.ts", "src/Token.ts", "a/password/b.md", "x.env.ts",
    "pnpm-lock.yaml", "sub/pnpm-lock.yaml", "CLAUDE.md", "docs/agents.md", "claude.local.md",
    "package.json", "Cargo.lock", "Makefile", "a.exe",
    "/etc/a.ts", "../a.ts", "a/../b.ts", "a//b.ts", "./a.ts", "a\\b.ts", "a\n.ts", "a\u200b.ts", "", "src/",
    `${"a".repeat(500)}.ts`
  ]) {
    assert.throws(() => checkProposal(proposal([good, { path, content: "x" }]), []), /^HarnessError: File 2 of the proposal/, path);
  }
  for (const content of ["a\0b", "\uFFFD", "\uD800", "x".repeat(proposalLimits.bytesPerFile + 1), "あ".repeat(20_000), 5]) {
    assert.throws(() => checkProposal(proposal([good, { path: "src/a.ts", content }]), []), /File 2/);
  }
  assert.throws(() => checkProposal(proposal([good, { ...good, path: "DOCS/new.md" }]), []), /appears twice/);
});

test("the size, the text and the base of a proposal are limited", () => {
  const files = (count: number, size: number) =>
    Array.from({ length: count }, (_, index) => ({ path: `a${index}.md`, content: "x".repeat(size) }));
  assert.equal(checkProposal(proposal(files(10, 20_000)), []).files.length, 10);
  for (const value of [
    null, proposal([]), proposal("x"), proposal(files(11, 1)), proposal(files(10, 20_001)),
    proposal(undefined, { base: "main" }), proposal(undefined, { base: `${BASE}?x` }),
    proposal(undefined, { title: " " }), proposal(undefined, { title: "a\nb" }), proposal(undefined, { title: "x".repeat(201) }),
    proposal(undefined, { body: "x".repeat(20_001) }), proposal(undefined, { body: null })
  ]) {
    assert.throws(() => checkProposal(value, []), { name: "HarnessError" });
  }
});

test("text in the format of a token is refused anywhere in a proposal, every time", () => {
  const secret = `ghp_${"a1".repeat(18)}`;
  for (let round = 0; round < 2; round += 1) {
    for (const value of [
      proposal([{ path: "a.md", content: `x ${secret}` }]), proposal([{ path: `${secret}.md`, content: "x" }]),
      proposal(undefined, { title: secret }), proposal(undefined, { body: secret })
    ]) {
      assert.throws(() => checkProposal(value, []), (error: Error) =>
        /format of a token/.test(error.message) && !error.message.includes(secret));
    }
  }
});

test("protected paths only narrow the rules, and an unclear entry is an error", () => {
  const paths = parseProtectedPaths(" Agent/, docs/site/blume.config.ts ");
  assert.deepEqual(paths, ["agent", "docs/site/blume.config.ts"]);
  for (const path of ["agent/src/a.ts", "AGENT/a.ts", "docs/site/blume.config.ts"]) {
    assert.throws(() => checkProposal(proposal([{ path, content: "x" }]), paths), /protected_paths/);
  }
  checkProposal(proposal([{ path: "agents/a.ts", content: "x" }]), paths);
  assert.deepEqual(parseProtectedPaths(undefined), []);
  for (const input of ["a,,b", "src/*", "../a", "/a", "a\\b"]) assert.throws(() => parseProtectedPaths(input), /protected_paths/);
});

interface GitHubOptions {
  /** Status of a request, by "METHOD /path". */
  fail?: Record<string, number>;
  compare?: string;
  newTree?: string;
  entries?: unknown[];
  sourceEntries?: unknown[];
  truncated?: boolean;
  comment?: Record<string, unknown>;
  branchHead?: string;
  /** Makes #7 a pull request. Each read of it returns the next entry, and then the last one again. */
  pulls?: unknown[];
}

function fakeGitHub(options: GitHubOptions = {}) {
  const writes: Array<{ request: string; body: any }> = [];
  let branch = options.branchHead;
  const pulls = [...options.pulls ?? []];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace(`https://api.github.com/repos/${REPOSITORY}`, "");
    const request = `${init?.method ?? "GET"} ${path}`;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (!request.startsWith("GET")) writes.push({ request, body });
    const status = options.fail?.[request];
    if (status) return json({}, status);
    switch (request) {
      case "GET /issues/comments/11":
        return json({ id: 11, body: COMMAND, user: { login: "owner" }, performed_via_github_app: null, ...options.comment });
      case "GET /issues/7": return json({ number: 7, ...(options.pulls ? { pull_request: { url: "x" } } : {}) });
      case "GET /pulls/7": return json(pulls.length > 1 ? pulls.shift() : pulls[0]);
      case `GET /git/ref/heads/${PULL_BRANCH}`: return branch ? json({ object: { sha: branch } }) : json({}, 500);
      case `PATCH /git/refs/heads/${PULL_BRANCH}`: return json({ object: { sha: body.sha } });
      case `GET /compare/${BASE}...main?per_page=1`: return json({ status: options.compare ?? "ahead" });
      case "GET /commits?per_page=1": return json([{ sha: BASE }]);
      case `GET /git/commits/${BASE}`: return json({ sha: BASE, tree: { sha: TREE } });
      case `GET /git/trees/${TREE}`: return json({ truncated: options.truncated ?? false, tree: options.entries ?? [
        { path: "src", type: "tree", mode: "040000", sha: SOURCE_TREE },
        { path: "link.md", type: "blob", mode: "120000", size: 5, sha: "1" },
        { path: "module", type: "commit", mode: "160000", sha: "2" },
        { path: "big.md", type: "blob", mode: "100644", size: 50_001, sha: "3" }
      ] });
      case `GET /git/trees/${SOURCE_TREE}`: return json({ truncated: false, tree: options.sourceEntries ?? [
        { path: "a.ts", type: "blob", mode: "100644", size: 4, sha: "4" },
        { path: "run.sh", type: "blob", mode: "100755", size: 4, sha: "5" }
      ] });
      case `GET /contents/src/a.ts?ref=${BASE}`: return json({
        type: "file", size: 4, encoding: "base64", content: Buffer.from("old\n").toString("base64"),
        url: `https://api.github.com/repos/${REPOSITORY}/contents/src/a.ts?ref=${BASE}`
      });
      case "GET /labels/Agent%20Generated": return json({ name: "Agent Generated" });
      case "POST /git/trees": return json({ sha: options.newTree ?? NEW_TREE }, 201);
      case "POST /git/commits": return json({ sha: COMMIT }, 201);
      case "POST /git/refs": branch = body.sha; return json({}, 201);
      case `GET /git/ref/heads/${BRANCH}`: return branch ? json({ object: { sha: branch } }) : json({}, 404);
      case `DELETE /git/refs/heads/${BRANCH}`: branch = undefined; return new Response(null, { status: 204 });
      case "POST /pulls": return json({ number: 9, html_url: "https://github.com/owner/repo/pull/9" }, 201);
      case "POST /issues/9/labels": return json([{ name: "Agent Generated" }], 200);
      case "PATCH /pulls/9": return json({});
      case "POST /issues/7/comments": return json({ html_url: "x" }, 201);
      default: throw new Error(`Unexpected request: ${request}`);
    }
  }) as Fetcher;
  return { fetcher, writes, requests: () => writes.map(({ request }) => request), comment: () => writes.at(-1)?.body.body as string };
}

async function writerEnv(t: TestContext, value: unknown = proposal(), change: Record<string, string> = {}, event = {}) {
  const directory = await mkdtemp(join(tmpdir(), "harness-write-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "proposal.json"), typeof value === "string" ? value : JSON.stringify(value));
  await writeFile(join(directory, "event.json"), JSON.stringify({
    action: "created",
    repository: { full_name: REPOSITORY, name: "repo", default_branch: "main", owner: { login: "owner" } },
    issue: { number: 7 },
    comment: { id: 11, body: COMMAND, user: { login: "owner" } },
    ...event
  }));
  return {
    GITHUB_EVENT_NAME: "issue_comment", GITHUB_EVENT_PATH: join(directory, "event.json"), GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_REPOSITORY_OWNER: "owner", GITHUB_TRIGGERING_ACTOR: "owner", GITHUB_TOKEN: "test-token",
    GITHUB_RUN_ID: "4242", GITHUB_RUN_ATTEMPT: "1", HARNESS_PROPOSAL_DIRECTORY: directory, ...change
  };
}

test("a proposal becomes one commit on a new branch and a labeled draft pull request", async (t) => {
  const github = fakeGitHub();
  const files = [{ path: "src/a.ts", content: "new\n" }, { path: "src/run.sh", content: "b" }, { path: "docs/x/new.md", content: "c" }];
  assert.equal(await writeProposal(await writerEnv(t, proposal(files)), github.fetcher), "https://github.com/owner/repo/pull/9");
  assert.deepEqual(github.requests(), [
    "POST /git/trees", "POST /git/commits", "POST /git/refs", "POST /pulls", "POST /issues/9/labels", "POST /issues/7/comments"
  ]);
  const [tree, commit, ref, pull] = github.writes.map(({ body }) => body);
  assert.deepEqual(tree, { base_tree: TREE, tree: [
    { path: "src/a.ts", mode: "100644", type: "blob", content: "new\n" },
    { path: "src/run.sh", mode: "100755", type: "blob", content: "b" },
    { path: "docs/x/new.md", mode: "100644", type: "blob", content: "c" }
  ] });
  assert.deepEqual(commit, { message: "Apply the change that Claude proposed for #7", tree: NEW_TREE, parents: [BASE] });
  assert.deepEqual(ref, { ref: `refs/heads/${BRANCH}`, sha: COMMIT });
  assert.deepEqual([pull.title, pull.head, pull.base, pull.draft], ["Fix it", BRANCH, "main", true]);
  assert.match(pull.body, /^Because\.\n/);
  assert.match(github.comment(), /pull\/9/);
});

test("the writing job checks the owner, the attempt, the role and the comment again before any write", async (t) => {
  const comment = (change: object) => ({ comment: { id: 11, body: COMMAND, user: { login: "owner" }, ...change } });
  for (const [env, github] of [
    [await writerEnv(t, proposal(), { GITHUB_TRIGGERING_ACTOR: "someone" }), fakeGitHub()],
    [await writerEnv(t, proposal(), { GITHUB_EVENT_NAME: "workflow_dispatch" }), fakeGitHub()],
    [await writerEnv(t, proposal(), {}, comment({ user: { login: "someone" } })), fakeGitHub()],
    [await writerEnv(t, proposal(), {}, comment({ body: "@claude --role reviewer x" })), fakeGitHub()],
    [await writerEnv(t), fakeGitHub({ comment: { body: "edited" } })],
    [await writerEnv(t), fakeGitHub({ comment: { performed_via_github_app: { id: 1 } } })]
  ] as const) {
    await assert.rejects(writeProposal(env, github.fetcher), { name: "HarnessError" });
    assert.deepEqual(github.requests(), []);
  }
});

test("a proposal that breaks any rule writes nothing but the comment that says so", async (t) => {
  const at = (path: string) => proposal([{ path: "ok.md", content: "x" }, { path, content: "x" }]);
  const cases: Array<[unknown, GitHubOptions, RegExp, Record<string, string>?]> = [
    ["not json", {}, /could not be read/],
    [at(".github/workflows/x.yml"), {}, /File 2/],
    [at("agent/a.ts"), {}, /protected_paths/, { HARNESS_PROTECTED_PATHS: "agent" }],
    [at("link.md"), {}, /small regular file/],
    [at("big.md"), {}, /small regular file/],
    [at("module/a.md"), {}, /not a directory/],
    [at("link.md/a.md"), {}, /not a directory/],
    [proposal(), { truncated: true }, /too large to check/],
    [proposal(), { compare: "diverged" }, /not part of the default branch/],
    [proposal(), { compare: "behind" }, /not part of the default branch/],
    [proposal(), { fail: { [`GET /compare/${BASE}...main?per_page=1`]: 404 } }, /404/]
  ];
  for (const [value, options, reason, env] of cases) {
    const github = fakeGitHub(options);
    await assert.rejects(writeProposal(await writerEnv(t, value, env), github.fetcher), reason);
    assert.deepEqual(github.requests(), ["POST /issues/7/comments"], String(reason));
    assert.match(github.comment(), reason);
    assert.match(github.comment(), /ブランチは残っていません/);
  }
});

test("a proposal file that is a symlink is not read", async (t) => {
  const env = await writerEnv(t);
  const path = join(env.HARNESS_PROPOSAL_DIRECTORY, "proposal.json");
  await rm(path);
  await writeFile(`${path}.real`, JSON.stringify(proposal()));
  await symlink(`${path}.real`, path);
  await assert.rejects(writeProposal(env, fakeGitHub().fetcher), /could not be read/);
});

test("a proposal that changes nothing creates no branch", async (t) => {
  const github = fakeGitHub({ newTree: TREE });
  await assert.rejects(writeProposal(await writerEnv(t), github.fetcher), /changes nothing/);
  assert.deepEqual(github.requests(), ["POST /git/trees", "POST /issues/7/comments"]);
});

test("when the pull request fails, only the branch of this run is deleted", async (t) => {
  const failed = fakeGitHub({ fail: { "POST /pulls": 403 } });
  await assert.rejects(writeProposal(await writerEnv(t), failed.fetcher), /403/);
  assert.ok(failed.requests().includes(`DELETE /git/refs/heads/${BRANCH}`));
  assert.match(failed.comment(), /ブランチは残っていません/);

  const taken = fakeGitHub({ branchHead: "f".repeat(40), fail: { "POST /git/refs": 422 } });
  await assert.rejects(writeProposal(await writerEnv(t), taken.fetcher), /422/);
  assert.ok(!taken.requests().some((request) => request.startsWith("DELETE")));
  assert.ok(!taken.requests().includes("POST /pulls"));

  const stuck = fakeGitHub({ fail: { "POST /pulls": 403, [`DELETE /git/refs/heads/${BRANCH}`]: 500 } });
  await assert.rejects(writeProposal(await writerEnv(t), stuck.fetcher), /403/);
  assert.match(stuck.comment(), new RegExp(`${BRANCH}.*残っている可能性`));
});

test("ambiguous ref or pull request creation never deletes a branch", async (t) => {
  // Ref creation was rejected: even a pre-existing ref at the same commit is not ours to delete.
  const sameCommit = fakeGitHub({ branchHead: COMMIT, fail: { "POST /git/refs": 422 } });
  await assert.rejects(writeProposal(await writerEnv(t), sameCommit.fetcher), /422/);
  assert.ok(!sameCommit.requests().some((request) => request.startsWith("DELETE")));
  assert.ok(!sameCommit.requests().includes("POST /pulls"));

  // A failed response may have arrived after GitHub created the PR.
  for (const status of [422, 429, 500, 503]) {
    const uncertain = fakeGitHub({ fail: { "POST /pulls": status } });
    await assert.rejects(writeProposal(await writerEnv(t), uncertain.fetcher), new RegExp(String(status)));
    assert.ok(!uncertain.requests().some((request) => request.startsWith("DELETE")));
    assert.match(uncertain.comment(), new RegExp(BRANCH));
  }

  const missingResponse = fakeGitHub();
  const dropped: Fetcher = async (input, init) => {
    if (String(input).endsWith("/pulls") && init?.method === "POST") {
      await missingResponse.fetcher(input, init);
      throw new TypeError("connection lost");
    }
    return missingResponse.fetcher(input, init);
  };
  await assert.rejects(writeProposal(await writerEnv(t), dropped), /connection lost/);
  assert.ok(!missingResponse.requests().some((request) => request.startsWith("DELETE")));
  assert.match(missingResponse.comment(), new RegExp(BRANCH));
});

test("when the label fails, the pull request is closed and its branch is named", async (t) => {
  const github = fakeGitHub({ fail: { "POST /issues/9/labels": 500 } });
  await assert.rejects(writeProposal(await writerEnv(t), github.fetcher), /#9 created, but label assignment failed/);
  assert.ok(github.requests().includes("PATCH /pulls/9"));
  assert.match(github.comment(), new RegExp(BRANCH));
});

function ownPull({ head, ...change }: Record<string, unknown> & { head?: object } = {}) {
  return {
    state: "open", draft: true, user: { login: "github-actions[bot]" }, base: { ref: "main" },
    head: { ref: PULL_BRANCH, sha: BASE, repo: { full_name: REPOSITORY }, ...head }, ...change
  };
}
/** Each breaks one condition for updating a pull request. */
const FOREIGN_PULLS: Array<[unknown, RegExp]> = [
  [ownPull({ user: { login: "owner" } }), /implement\.yml opened/],
  [ownPull({ user: null }), /implement\.yml opened/],
  [ownPull({ head: { repo: { full_name: "fork/repo" } } }), /implement\.yml opened/],
  [ownPull({ head: { repo: null } }), /implement\.yml opened/],
  [ownPull({ head: { ref: "main" } }), /implement\.yml opened/],
  [ownPull({ head: { ref: "claude/other" } }), /implement\.yml opened/],
  [ownPull({ base: { ref: "release" } }), /does not target the default branch/],
  [ownPull({ state: "closed" }), /not open/],
  [ownPull({ draft: false }), /not a draft/],
  [ownPull({ draft: undefined }), /not a draft/],
  [ownPull({ head: { sha: "main" } }), /could not be determined/]
];
const MOVE = `PATCH /git/refs/heads/${PULL_BRANCH}`;

test("a proposal on a pull request of this job adds one commit to its branch without force", async (t) => {
  const github = fakeGitHub({ pulls: [ownPull()] });
  assert.equal(await writeProposal(await writerEnv(t), github.fetcher), `https://github.com/owner/repo/pull/7/commits/${COMMIT}`);
  assert.deepEqual(github.requests(), ["POST /git/trees", "POST /git/commits", MOVE, "POST /issues/7/comments"]);
  assert.deepEqual(github.writes[1].body.parents, [BASE]);
  assert.deepEqual(github.writes[2].body, { sha: COMMIT, force: false });
  assert.match(github.comment(), /commits\/e+[^]*Fix it[^]*Because\./);
});

test("a pull request that breaks any condition is not updated", async (t) => {
  const moved = ownPull({ head: { sha: "f".repeat(40) } });
  for (const [pull, reason] of [...FOREIGN_PULLS, [moved, /changed after the proposal/] as const]) {
    const before = fakeGitHub({ pulls: [pull] });
    await assert.rejects(writeProposal(await writerEnv(t), before.fetcher), reason);
    assert.deepEqual(before.requests(), ["POST /issues/7/comments"], String(reason));
    assert.match(before.comment(), /PR は変えていません/);

    // The same change after the first check, while the commit was made.
    const during = fakeGitHub({ pulls: [ownPull(), pull] });
    await assert.rejects(writeProposal(await writerEnv(t), during.fetcher), reason);
    assert.ok(!during.requests().includes(MOVE), String(reason));
  }
});

test("when moving the branch fails, the owner learns whether the pull request changed", async (t) => {
  for (const [branchHead, left] of [
    [BASE, /PR は変えていません/], ["f".repeat(40), /可能性があります/], [undefined, /可能性があります/]
  ] as const) {
    const github = fakeGitHub({ pulls: [ownPull()], branchHead, fail: { [MOVE]: 422 } });
    await assert.rejects(writeProposal(await writerEnv(t), github.fetcher), /422/);
    assert.match(github.comment(), left);
    assert.equal(github.requests().filter((request) => request === MOVE).length, 1);
  }
  const lostAnswer = fakeGitHub({ pulls: [ownPull()], branchHead: COMMIT, fail: { [MOVE]: 502 } });
  assert.match(await writeProposal(await writerEnv(t), lostAnswer.fetcher), /pull\/7\/commits/);
});

test("on a pull request, propose_changes rests on the head and refuses one that cannot be updated", async () => {
  const input = { title: "Fix it", body: "", files: [{ path: "src/a.ts", content: "new\n" }] };
  const setUp = (pull: unknown, head: string | undefined = BASE) => {
    const github = fakeGitHub({ pulls: [pull] });
    const draft: ProposalDraft = { protectedPaths: [] };
    const tools = createGitHubTools("token", REPOSITORY, github.fetcher, "main", 7, newSourceReading(head), draft);
    const call = async (name: string, value: Record<string, unknown>) =>
      JSON.stringify(await tools.find((tool) => tool.name === name)!.handler(value, {}));
    return { github, draft, call };
  };
  const { github, draft, call } = setUp(ownPull());
  assert.match(await call("propose_changes", input), /read_file version head/);
  await call("read_file", { path: "src/a.ts", version: "head" });
  assert.doesNotMatch(await call("propose_changes", input), /isError/);
  assert.equal(draft.proposal?.base, BASE);
  assert.deepEqual(github.writes, []);

  for (const [pull, reason] of FOREIGN_PULLS) {
    const foreign = setUp(pull);
    assert.match(await foreign.call("propose_changes", input), reason);
    assert.equal(foreign.draft.proposal, undefined);
  }
  assert.match(await setUp(ownPull(), "f".repeat(40)).call("propose_changes", input), /changed during the run/);
});

test("propose_changes writes nothing, wants existing files read first, and forgets a refused proposal", async () => {
  const github = fakeGitHub();
  const draft: ProposalDraft = { protectedPaths: ["docs"] };
  const tools = createGitHubTools("token", REPOSITORY, github.fetcher, "main", undefined, newSourceReading(), draft);
  const call = async (name: string, input: Record<string, unknown>) => {
    const result = await tools.find((tool) => tool.name === name)!.handler(input, {});
    return { failed: result.isError === true, text: JSON.stringify(result.content) };
  };
  const input = { title: "Fix it", body: "", files: [{ path: "src/a.ts", content: "new\n" }] };

  const unread = await call("propose_changes", input);
  assert.ok(unread.failed);
  assert.match(unread.text, /File 1 already exists; read it/);
  await call("read_file", { path: "src/a.ts", version: "default_branch" });
  assert.ok(!(await call("propose_changes", input)).failed);
  assert.deepEqual(draft.proposal, { base: BASE, ...input });

  assert.match((await call("propose_changes", { ...input, files: [{ path: "docs/a.md", content: "x" }] })).text, /protected_paths/);
  assert.equal(draft.proposal, undefined);
  assert.deepEqual(github.writes, []);
});
