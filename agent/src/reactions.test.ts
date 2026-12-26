import assert from "node:assert/strict";
import test from "node:test";
import { dispatch } from "./dispatch.ts";
import { finish } from "./finish.ts";

const ownerEvent = {
  action: "created",
  repository: { full_name: "owner/project", name: "project", owner: { login: "owner" }, default_branch: "main" },
  issue: { number: 7 },
  comment: { id: 8, user: { login: "owner" }, body: "@claude --role reviewer Review" }
};
const environment = {
  GITHUB_EVENT_NAME: "issue_comment",
  GITHUB_EVENT_PATH: "event.json",
  GITHUB_OUTPUT: "output.txt",
  GITHUB_REPOSITORY: "owner/project",
  GITHUB_REPOSITORY_OWNER: "owner",
  GITHUB_TOKEN: "github-test-secret",
  GITHUB_TRIGGERING_ACTOR: "owner"
};

/** Accepts only a reaction on the triggering comment and records it. */
function fakeGitHub(status: number | "unreachable" = 201) {
  const reactions: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), "https://api.github.com/repos/owner/project/issues/comments/8/reactions");
    assert.equal(init?.method, "POST");
    reactions.push(JSON.parse(String(init?.body)).content);
    if (status === "unreachable") throw new TypeError("fetch failed: private-network-detail");
    return new Response(JSON.stringify({ id: 1 }), { status });
  }) as typeof fetch;
  return { fetcher, reactions };
}

async function gate(
  github: ReturnType<typeof fakeGitHub>,
  event: unknown = ownerEvent,
  env: Record<string, string> = {}
): Promise<{ role: string | null; outputs: string[] }> {
  const outputs: string[] = [];
  const role = await dispatch(
    { ...environment, ...env },
    async () => JSON.stringify(event),
    async (_path, value) => { outputs.push(value); },
    github.fetcher
  );
  return { role, outputs };
}

function commentBy(changes: object) {
  return { ...ownerEvent, comment: { ...ownerEvent.comment, ...changes } };
}

test("the gate marks the comment that it lets through as started", async () => {
  const github = fakeGitHub();
  assert.deepEqual(await gate(github), { role: "reviewer", outputs: ["role=reviewer\n"] });
  assert.deepEqual(github.reactions, ["eyes"]);
});

test("a selection or an input that the gate rejects marks the comment as failed", async () => {
  for (const [event, env] of [
    [commentBy({ body: "@claude --role reviewer --stack unknown Review" }), {}],
    [ownerEvent, { HARNESS_ROLES: "unknown" }],
    [ownerEvent, { HARNESS_HAS_OAUTH_TOKEN: "false", HARNESS_HAS_API_KEY: "false" }],
    [ownerEvent, { HARNESS_HAS_OAUTH_TOKEN: "true", HARNESS_HAS_API_KEY: "true" }]
  ] as const) {
    const github = fakeGitHub();
    await assert.rejects(gate(github, event, env));
    assert.deepEqual(github.reactions, ["confused"]);
  }
});

test("a comment that the gate skips gets no reaction", async () => {
  for (const [name, event, env] of [
    ["other author", commentBy({ user: { login: "someone" } }), {}],
    ["GitHub App", commentBy({ performed_via_github_app: { id: 1 } }), {}],
    ["re-run by someone else", ownerEvent, { GITHUB_TRIGGERING_ACTOR: "someone" }],
    ["no command", commentBy({ body: "Thanks!" }), {}],
    ["role of another job", ownerEvent, { HARNESS_ROLES: "architect,designer" }]
  ] as const) {
    const github = fakeGitHub();
    assert.deepEqual(await gate(github, event, env), { role: null, outputs: [] }, name);
    assert.deepEqual(github.reactions, [], name);
  }
});

test("the last step marks success only when the agent step succeeded", async () => {
  const readEvent = async () => JSON.stringify(ownerEvent);
  for (const [outcome, reaction] of [
    ["success", "+1"],
    ["failure", "confused"],
    ["cancelled", "confused"],
    // The agent step never ran, for example because the install failed.
    ["skipped", "confused"],
    ["", "confused"]
  ]) {
    const github = fakeGitHub();
    await finish({ ...environment, HARNESS_RUN_OUTCOME: outcome }, github.fetcher, readEvent);
    assert.deepEqual(github.reactions, [reaction], outcome);
  }

  // The job that writes the proposal marks success, but a failure of the first job is marked at once.
  for (const [outcome, reactions] of [["success", []], ["failure", ["confused"]]] as const) {
    const proposed = fakeGitHub();
    await finish({ ...environment, HARNESS_RUN_OUTCOME: outcome, HARNESS_PROPOSAL: "true" }, proposed.fetcher, readEvent);
    assert.deepEqual(proposed.reactions, reactions);
  }

  const github = fakeGitHub();
  for (const event of [commentBy({ user: { login: "someone" } }), commentBy({ performed_via_github_app: {} })]) {
    await finish({ ...environment, HARNESS_RUN_OUTCOME: "success" }, github.fetcher, async () => JSON.stringify(event));
  }
  assert.deepEqual(github.reactions, []);
});

test("a failing reaction is logged and changes no result", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  for (const status of [403, "unreachable"] as const) {
    assert.equal((await gate(fakeGitHub(status))).role, "reviewer");
    await assert.rejects(
      gate(fakeGitHub(status), commentBy({ body: "@claude --role reviewer --stack unknown Review" })),
      /Requested stack is not configured/
    );
    await finish(
      { ...environment, HARNESS_RUN_OUTCOME: "success" },
      fakeGitHub(status).fetcher,
      async () => JSON.stringify(ownerEvent)
    );
  }
  const messages = logged.mock.calls.map(({ arguments: args }) => String(args[0]));
  assert.ok(messages.includes(
    "The eyes reaction could not be added (GitHub API request failed (403)); the run result is unaffected."
  ));
  assert.ok(messages.includes("The +1 reaction could not be added (no usable response); the run result is unaffected."));
  assert.doesNotMatch(messages.join("\n"), /private-network-detail|test-secret/);
});
