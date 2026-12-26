import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import test from "node:test";
import { loadConfig, repositoryRoot } from "./config.ts";
import { supportedRoles } from "./types.ts";

const root = repositoryRoot();
const workflowDirectory = resolve(root, ".github/workflows");
const ownerGate = [
  "github.event_name == 'issue_comment'",
  "github.event.action == 'created'",
  "github.event.comment.user.login == github.repository_owner",
  "github.event.comment.performed_via_github_app == null",
  "github.triggering_actor == github.repository_owner"
].join(" && ");
const agentFiles = ["claude-dispatcher.yml", ...supportedRoles.map((role) => `claude-role-${role}.yml`)];
const ciTriggers = ["pull_request", "push"];
const ciActions = ["actions/checkout", "actions/setup-node"];
const ciExpressions = ["github.ref", "github.event_name == 'pull_request'"];
const rank = { none: 0, read: 1, write: 2 } as const;
type Level = keyof typeof rank;
type Permissions = Record<string, Level>;

// Permission each configured tool needs; every role also posts a result comment.
const toolPermissions: Record<string, Permissions> = {
  read_file: { contents: "read" },
  search_code: { contents: "read" },
  read_pull_request_changes: { "pull-requests": "read" },
  create_issue: { issues: "write" },
  create_pull_request: { contents: "read", "pull-requests": "write" }
};
const resultCommentPermissions: Permissions = { issues: "write" };

async function workflow(name: string): Promise<string> {
  return readFile(resolve(workflowDirectory, name), "utf8");
}

async function workflowFiles(): Promise<string[]> {
  return (await readdir(workflowDirectory)).filter((file) => /\.ya?ml$/.test(file)).sort();
}

function permissionsAt(text: string, indent: number): Permissions {
  const pad = " ".repeat(indent);
  const lines = text.split("\n");
  const start = lines.indexOf(`${pad}permissions:`);
  assert.notEqual(start, -1, "permissions block is missing");
  const result: Permissions = {};
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith(`${pad}  `)) break;
    const match = new RegExp(`^${pad}  ([a-z-]+): (none|read|write)$`).exec(line);
    assert.ok(match, `unexpected permission line: ${line}`);
    result[match[1]] = match[2] as Level;
  }
  return result;
}

function jobs(text: string): Map<string, string> {
  const section = text.split(/^jobs:\n/m)[1] ?? "";
  const result = new Map<string, string>();
  for (const block of section.split(/^(?=  [\w-]+:\n)/m)) {
    const name = /^  ([\w-]+):\n/.exec(block)?.[1];
    if (name) result.set(name, block);
  }
  return result;
}

function condition(block: string): string {
  const match = /^    if: >-\n((?:      .*\n)+)/m.exec(block);
  assert.ok(match, "job condition is missing");
  return match[1].trim().replace(/\s+/g, " ");
}

function triggers(text: string): string[] {
  const section = /^on:\n((?:  .*\n)+)/m.exec(text)?.[1] ?? "";
  // A key in another notation, such as a quoted one, is returned as is and matches no expected trigger.
  return [...section.matchAll(/^  (?![ #])(.+)$/gm)].map(([, line]) => /^(\w+):/.exec(line)?.[1] ?? line);
}

function runScripts(text: string): string[] {
  const lines = text.split("\n");
  const scripts: string[] = [];
  lines.forEach((line, index) => {
    const match = /^(\s*)(?:- )?run:\s*(.*)$/.exec(line);
    if (!match) return;
    if (!/^[|>]/.test(match[2])) {
      scripts.push(match[2]);
      return;
    }
    const body: string[] = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() && next.search(/\S/) <= match[1].length) break;
      body.push(next);
    }
    scripts.push(body.join("\n"));
  });
  return scripts;
}

// Any workflow that does not run the agent may only be CI. It executes code from pull requests, so it
// gets no secret, no write permission, no privileged trigger and no cache that a privileged run restores.
function assertReadOnlyCi(text: string, file: string): void {
  assert.ok(triggers(text).length > 0, `${file} must list its triggers as a block`);
  for (const trigger of triggers(text)) assert.ok(ciTriggers.includes(trigger), `${file}: ${trigger}`);
  assert.deepEqual(permissionsAt(text, 0), { contents: "read" }, file);
  assert.equal(text.match(/permissions\b/g)?.length, 1, `${file}: only the top level sets permissions`);
  assert.doesNotMatch(text, /\bsecrets\b|\bgithub\.token\b|\bGITHUB_TOKEN\b|\bwrite(?:-all|-only)?\b/i, file);

  assert.match(text, /^cache-mode: none$/m, file);
  assert.equal(text.match(/cache-mode/g)?.length, 1, `${file}: only the top level sets cache-mode`);
  for (const [, expression] of text.matchAll(/\$\{\{\s*(.*?)\s*\}\}/gs)) {
    assert.ok(ciExpressions.includes(expression), `${file}: ${expression}`);
  }
  assert.doesNotMatch(text, /continue-on-error/, file);

  const used = [...text.matchAll(/\buses\b["']?\s*:\s*(\S+)/g)].map((match) => match[1].split("@")[0]);
  for (const action of used) assert.ok(ciActions.includes(action), `${file}: ${action}`);
  assert.deepEqual(
    [...text.matchAll(/persist-credentials: (\S+)/g)].map((match) => match[1]),
    used.filter((action) => action === "actions/checkout").map(() => "false"),
    `${file}: every checkout drops its credentials`
  );
  const ciJobs = jobs(text);
  assert.ok(ciJobs.size > 0, file);
  for (const [name, job] of ciJobs) {
    assert.match(job, /^    runs-on: ubuntu-latest$/m, `${file}: ${name}`);
    assert.match(job, /^    timeout-minutes: [1-9]\d?$/m, `${file}: ${name}`);
  }
}

test("configured roles, role workflows and dispatcher jobs are the same five roles", async () => {
  const config = await loadConfig(root);
  const roles = Object.keys(config.roles).sort();
  assert.deepEqual(roles, [...supportedRoles].sort());
  assert.equal(roles.length, 5);

  const files = (await readdir(workflowDirectory)).filter((file) => /^claude-role-.*\.yml$/.test(file));
  assert.deepEqual(files.sort(), roles.map((role) => `claude-role-${role}.yml`));

  const dispatcherJobs = jobs(await workflow("claude-dispatcher.yml"));
  for (const role of roles) {
    assert.equal(config.roles[role].workflow, `.github/workflows/claude-role-${role}.yml`);
    const text = await workflow(basename(config.roles[role].workflow));
    assert.match(text, /^on:\n  workflow_call:\n/m, role);
    assert.match(text, new RegExp(`^          AGENT_ROLE: ${role}$`, "m"), role);

    const job = dispatcherJobs.get(role);
    assert.ok(job, `dispatcher job for ${role}`);
    assert.match(job, new RegExp(`^    uses: \\./\\.github/workflows/claude-role-${role}\\.yml$`, "m"));
    assert.equal(condition(job), `${ownerGate} && needs.dispatch.outputs.role == '${role}'`, role);
    assert.deepEqual(permissionsAt(job, 4), permissionsAt(text, 0), `${role} caller and callee permissions`);
  }
  assert.deepEqual([...dispatcherJobs.keys()].sort(), ["dispatch", ...roles].sort());
});

test("role workflow permissions cover the configured tools and pin contents access", async () => {
  const config = await loadConfig(root);
  for (const [role, value] of Object.entries(config.roles)) {
    const declared = permissionsAt(await workflow(basename(value.workflow)), 0);
    const required: Permissions = { ...resultCommentPermissions };
    for (const tool of value.tools) {
      for (const [scope, level] of Object.entries(toolPermissions[tool])) {
        if (rank[level] > rank[required[scope] ?? "none"]) required[scope] = level;
      }
    }
    for (const [scope, level] of Object.entries(required)) {
      assert.ok(rank[declared[scope] ?? "none"] >= rank[level], `${role} needs ${scope}: ${level}`);
    }
    assert.deepEqual(Object.keys(declared).sort(), ["contents", "issues", "pull-requests"], role);
    assert.equal(declared.contents, role === "reviewer" ? "read" : "write", `${role} contents permission`);
  }
});

test("every job that can run the agent is gated on an owner-authored created issue comment", async () => {
  const dispatcherJobs = jobs(await workflow("claude-dispatcher.yml"));
  // Compare whole expressions: an added `|| ...` would otherwise open the gate unnoticed.
  // The role jobs in the dispatcher are compared in the role consistency test above.
  assert.equal(condition(dispatcherJobs.get("dispatch") ?? ""), ownerGate);
  for (const role of supportedRoles) {
    const roleJobs = jobs(await workflow(`claude-role-${role}.yml`));
    assert.deepEqual([...roleJobs.keys()], ["run"], role);
    assert.equal(condition(roleJobs.get("run") ?? ""), ownerGate, role);
  }
  assert.deepEqual(permissionsAt(dispatcherJobs.get("dispatch") ?? "", 4), {
    contents: "read",
    issues: "none",
    "pull-requests": "none"
  });
});

test("workflow shell steps never interpolate expressions or untrusted event text", async () => {
  const files = await workflowFiles();
  for (const file of agentFiles) assert.ok(files.includes(file), file);
  for (const file of files) {
    const text = await workflow(file);
    for (const script of runScripts(text)) assert.doesNotMatch(script, /\$\{\{/, file);
    assert.doesNotMatch(text, /github\.event\.(?:comment\.body|issue\.(?:title|body)|pull_request\.(?:title|body))/, file);
    if (agentFiles.includes(file)) {
      assert.deepEqual(triggers(text), [file === "claude-dispatcher.yml" ? "issue_comment" : "workflow_call"], file);
      continue;
    }
    assertReadOnlyCi(text, file);
  }
  const dispatcher = await workflow("claude-dispatcher.yml");
  assert.match(dispatcher, /^    outputs:\n      role: \$\{\{ steps\.dispatch\.outputs\.role \}\}\n/m);
  assert.deepEqual(runScripts(dispatcher), ["node .github/agent/dispatch.ts"], "the gate installs nothing");
  assert.deepEqual([...dispatcher.matchAll(/steps\.dispatch\.outputs\.(\w+)/g)].map((match) => match[1]), ["role"]);
});

test("CI stays read-only, secret-free and apart from the privileged workflows", async () => {
  const ci = await workflow("ci.yml");
  assertReadOnlyCi(ci, "ci.yml");
  assert.deepEqual(triggers(ci), ["pull_request", "push"]);
  assert.match(ci, /^  push:\n    branches: \[main\]\n/m);
  assert.match(ci, /^  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);

  // Each edit loosens one rule and must be rejected.
  const loosened: [string, string, string][] = [
    ["privileged trigger", "  pull_request:\n", "  pull_request_target:\n"],
    ["quoted extra trigger", "  pull_request:\n", '  pull_request:\n  "workflow_run":\n'],
    ["write permission", "  contents: read\n", "  contents: write\n"],
    ["extra permission", "  contents: read\n", "  contents: read\n  id-token: write\n"],
    ["quoted permission", "  contents: read\n", '  contents: read\n  "issues": "write"\n'],
    ["job permission", "    timeout-minutes: 10\n", "    timeout-minutes: 10\n    permissions: read-all\n"],
    ["secret", "        run: pnpm --dir .github/agent test\n", "        env:\n          TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}\n        run: pnpm --dir .github/agent test\n"],
    ["job token", "        run: pnpm --dir .github/agent test\n", "        env:\n          TOKEN: ${{ github.token }}\n        run: pnpm --dir .github/agent test\n"],
    ["event text", "group: ci-${{ github.ref }}", "group: ci-${{ github.head_ref }}"],
    ["kept credentials", "persist-credentials: false", "persist-credentials: true"],
    ["default credentials", "          persist-credentials: false\n", ""],
    ["cache access", "cache-mode: none", "cache-mode: read"],
    ["job cache access", "    timeout-minutes: 10\n", "    timeout-minutes: 10\n    cache-mode: read\n"],
    ["cache action", "uses: actions/setup-node@v7.2.0", "uses: actions/cache@v6.1.0"],
    ["third-party action", "uses: actions/setup-node@v7.2.0", "uses: someone/setup-node@v1"],
    ["role workflow", "uses: actions/setup-node@v7.2.0", "uses: ./.github/workflows/claude-role-reviewer.yml"],
    ["self-hosted runner", "runs-on: ubuntu-latest", "runs-on: self-hosted"],
    ["no timeout", "    timeout-minutes: 10\n", ""],
    ["ignored failure", "    timeout-minutes: 10\n", "    timeout-minutes: 10\n    continue-on-error: true\n"]
  ];
  for (const [name, from, to] of loosened) {
    assert.ok(ci.includes(from), name);
    // A function keeps `$` in the replacement literal.
    assert.throws(() => assertReadOnlyCi(ci.replace(from, () => to), name), assert.AssertionError, name);
  }
});

test("role workflows upload run metadata from the directory the runner writes to", async () => {
  for (const role of supportedRoles) {
    const text = await workflow(`claude-role-${role}.yml`);
    assert.match(text, /run: mkdir -p \.github\/agent\/artifacts\n/);
    const upload = /- name: Upload agent artifacts\n((?:        .*\n)+)/.exec(text)?.[1] ?? "";
    assert.match(upload, /^        if: always\(\)$/m);
    assert.match(upload, /^        uses: actions\/upload-artifact@v7\.0\.2$/m);
    assert.match(upload, new RegExp(`^          name: claude-role-${role}-artifacts$`, "m"));
    assert.match(upload, /^          path: \.github\/agent\/artifacts\/$/m);
    assert.match(upload, /^          if-no-files-found: warn$/m);
  }
});

test("every action a workflow uses has the same version in actions.lock", async () => {
  const lock = await workflow("actions.lock");
  const [workflows, dependencies] = lock.split(/^dependencies:\n/m);
  const used = new Set<string>();
  const files = await workflowFiles();
  assert.deepEqual([...workflows.matchAll(/^ {4}'\.github\/workflows\/(\S+)':$/gm)].map((match) => match[1]).sort(), files);
  for (const file of files) {
    const uses = [...(await workflow(file)).matchAll(/^\s+(?:- )?uses: (?!\.\/)(\S+)$/gm)].map((match) => match[1]);
    const actions = [...new Set(uses)].sort();
    const locked = new RegExp(`'\\.github/workflows/${file.replace(".", "\\.")}':\\n((?: {8}- .*\\n)+)`).exec(workflows)?.[1] ?? "";
    assert.deepEqual([...locked.matchAll(/- '(\S+)'/g)].map((match) => match[1]).sort(), actions, file);
    actions.forEach((action) => used.add(action));
  }
  const entries = [...dependencies.matchAll(/^ {4}'(\S+)@(\S+)':\n {8}ref: '(\S+)'\n {8}commit: 'sha1-[0-9a-f]{40}'$/gm)];
  assert.deepEqual(entries.map((match) => `${match[1]}@${match[2]}`).sort(), [...used].sort());
  for (const [, name, version, ref] of entries) assert.equal(ref, version, name);
});
