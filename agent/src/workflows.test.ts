import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { repositoryRoot } from "./config.ts";

const root = repositoryRoot();
const workflowDirectory = resolve(root, ".github/workflows");
const agentFile = "claude-dispatcher.yml";
const autoMergeFile = "dependabot-auto-merge.yml";
const implementFile = "implement.yml";
const ciTriggers = ["pull_request", "push"];
// `$/` runs the action of the tested commit. Its gate ends it, because no CI event is a comment.
const ciActions = ["actions/checkout", "actions/setup-node", "$/"];
const ciExpressions = ["github.ref", "github.event_name == 'pull_request'"];
type Permissions = Record<string, string>;

async function actionFile(): Promise<string> {
  return readFile(resolve(root, "action.yml"), "utf8");
}

async function writeActionFile(): Promise<string> {
  return readFile(resolve(root, "write/action.yml"), "utf8");
}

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
    result[match[1]] = match[2];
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

interface Step {
  name: string;
  text: string;
  condition: string | undefined;
}

/** The steps of action.yml. */
function actionSteps(text: string): Step[] {
  const section = text.split(/^  steps:\n/m)[1] ?? "";
  return section.split(/^(?=    - )/m).filter((block) => block.startsWith("    - ")).map((block) => ({
    name: /^    - name: (.+)$/m.exec(block)?.[1] ?? "",
    text: block,
    condition: /^      if: (.+)$/m.exec(block)?.[1]
  }));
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

// Any workflow except the agent's and the auto-merge may only be CI. It executes code from pull requests, so it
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

test("the harness's own workflow is the file a caller has, with the least permissions", async () => {
  const text = await workflow(agentFile);
  assert.deepEqual(triggers(text), ["issue_comment"]);
  assert.match(text, /^    types: \[created\]$/m);
  assert.match(text, /^permissions: \{\}$/m);
  assert.deepEqual([...jobs(text).keys()], ["claude"]);
  const job = jobs(text).get("claude") ?? "";
  assert.match(job, /^    if: github\.event\.comment\.user\.login == github\.repository_owner$/m);
  assert.deepEqual(permissionsAt(job, 4), { contents: "read", issues: "write", "pull-requests": "write" });
  assert.match(job, /^    timeout-minutes: 30$/m);
  // The action alone: another step in the job could change the environment it runs in.
  assert.deepEqual(job.split(/^    steps:\n/m)[1], [
    "      - uses: $/",
    "        with:",
    "          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}",
    ""
  ].join("\n"));
});

test("every step of the action after the gate depends on the role that the gate selected", async () => {
  const text = await actionFile();
  assert.match(text, /^  using: composite$/m);
  const steps = actionSteps(text);
  assert.deepEqual(steps.map(({ name, condition }) => [name, condition]), [
    ["Set up Node.js", undefined],
    ["Check the comment", undefined],
    ["Install the agent", "steps.gate.outputs.role != ''"],
    ["Run the agent", "steps.gate.outputs.role != ''"],
    ["Upload the proposal", "steps.run.outputs.proposal == 'true'"],
    ["Mark the comment", "always() && steps.gate.outputs.role != ''"],
    ["Upload run metadata", "always() && steps.gate.outputs.role != ''"]
  ]);
  const [, gate, , agent, , mark] = steps;
  assert.match(gate.text, /^      id: gate$/m);
  assert.deepEqual(runScripts(gate.text), ['node "$GITHUB_ACTION_PATH/agent/dispatch.ts"']);
  assert.match(agent.text, /^      id: run$/m);
  assert.match(agent.text, /^        AGENT_ROLE: \$\{\{ steps\.gate\.outputs\.role \}\}$/m);
  assert.match(mark.text, /^        HARNESS_RUN_OUTCOME: \$\{\{ steps\.proposal\.outcome == 'failure' && 'failure' \|\| steps\.run\.outcome \}\}$/m);
  assert.doesNotMatch(text, /continue-on-error/);
});

test("the gate and the agent step receive the same configuration inputs", async () => {
  const steps = actionSteps(await actionFile());
  for (const name of ["Check the comment", "Run the agent"]) {
    const text = steps.find((step) => step.name === name)?.text ?? "";
    for (const input of ["roles", "model", "effort", "max_turns", "max_budget_usd"]) {
      assert.ok(text.includes(`        HARNESS_${input.toUpperCase()}: \${{ inputs.${input} }}\n`), `${name}: ${input}`);
    }
  }
});

test("only the agent step of the action receives the Claude credential", async () => {
  for (const { name, text } of actionSteps(await actionFile())) {
    // The gate learns only whether each one is set.
    const secrets = text.replace(/\$\{\{ inputs\.(?:claude_code_oauth_token|anthropic_api_key) != '' \}\}/g, "");
    for (const input of ["inputs.claude_code_oauth_token", "inputs.anthropic_api_key"]) {
      assert.equal(secrets.includes(input), name === "Run the agent", `${name}: ${input}`);
    }
    assert.equal(/github_token/i.test(text), ["Check the comment", "Run the agent", "Mark the comment"].includes(name), name);
  }
});

test("the action runs its own files and never the caller's", async () => {
  const text = await actionFile();
  for (const script of runScripts(text)) {
    assert.match(script, /\$GITHUB_ACTION_PATH\/agent/);
    assert.doesNotMatch(script, /GITHUB_WORKSPACE/);
  }
  assert.doesNotMatch(text, /github\.workspace|hashFiles|actions\/cache|actions\/checkout/);
  assert.match(text, /corepack pnpm install --frozen-lockfile --prod --ignore-scripts$/m);
  assert.match(text, /^        package-manager-cache: false$/m);
  const manifest = JSON.parse(await readFile(resolve(root, "agent/package.json"), "utf8"));
  assert.match(manifest.packageManager, /^pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}$/);
});

test("shell steps never interpolate expressions or untrusted event text", async () => {
  const files = await workflowFiles();
  assert.ok(files.includes(agentFile));
  for (const text of [await actionFile(), await writeActionFile(), ...await Promise.all(files.map(workflow))]) {
    for (const script of runScripts(text)) assert.doesNotMatch(script, /\$\{\{/);
    assert.doesNotMatch(text, /github\.event\.(?:comment\.body|issue\.(?:title|body)|pull_request\.(?:title|body))/);
  }
  for (const file of files) {
    if (![agentFile, autoMergeFile, implementFile].includes(file)) assertReadOnlyCi(await workflow(file), file);
  }
});

test("CI stays read-only, secret-free and apart from the privileged workflows", async () => {
  const ci = await workflow("ci.yml");
  assertReadOnlyCi(ci, "ci.yml");
  assert.deepEqual(triggers(ci), ["pull_request", "push"]);
  assert.match(ci, /^  push:\n    branches: \[main\]\n/m);
  assert.match(ci, /^  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m);

  // Read from the file, so that a version update does not break this test.
  const setupNode = /uses: actions\/setup-node@\S+/.exec(ci)?.[0] ?? "";
  assert.notEqual(setupNode, "");
  // Each edit loosens one rule and must be rejected.
  const loosened: [string, string, string][] = [
    ["privileged trigger", "  pull_request:\n", "  pull_request_target:\n"],
    ["quoted extra trigger", "  pull_request:\n", '  pull_request:\n  "workflow_run":\n'],
    ["write permission", "  contents: read\n", "  contents: write\n"],
    ["extra permission", "  contents: read\n", "  contents: read\n  id-token: write\n"],
    ["quoted permission", "  contents: read\n", '  contents: read\n  "issues": "write"\n'],
    ["job permission", "    timeout-minutes: 10\n", "    timeout-minutes: 10\n    permissions: read-all\n"],
    ["secret", "        run: pnpm --dir agent test\n", "        env:\n          TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}\n        run: pnpm --dir agent test\n"],
    ["job token", "        run: pnpm --dir agent test\n", "        env:\n          TOKEN: ${{ github.token }}\n        run: pnpm --dir agent test\n"],
    ["event text", "group: ci-${{ github.ref }}", "group: ci-${{ github.head_ref }}"],
    ["kept credentials", "persist-credentials: false", "persist-credentials: true"],
    ["default credentials", "          persist-credentials: false\n", ""],
    ["cache access", "cache-mode: none", "cache-mode: read"],
    ["job cache access", "    timeout-minutes: 10\n", "    timeout-minutes: 10\n    cache-mode: read\n"],
    ["cache action", setupNode, "uses: actions/cache@v6.1.0"],
    ["third-party action", setupNode, "uses: someone/setup-node@v1"],
    ["role workflow", setupNode, "uses: ./.github/workflows/claude-dispatcher.yml"],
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

test("implement.yml keeps the model apart from the permission to write", async () => {
  const text = await workflow(implementFile);
  assert.deepEqual(triggers(text), ["workflow_call"]);
  assert.match(text, /^permissions: \{\}$/m);
  assert.equal(text.match(/permissions\b/g)?.length, 3);
  assert.deepEqual([...jobs(text).keys()], ["propose", "write"]);
  const propose = jobs(text).get("propose") ?? "";
  const write = jobs(text).get("write") ?? "";
  assert.deepEqual(permissionsAt(propose, 4), { contents: "read", issues: "write", "pull-requests": "read" });
  assert.deepEqual(permissionsAt(write, 4), { contents: "write", issues: "write", "pull-requests": "write" });
  assert.match(propose, /^    if: github\.event_name == 'issue_comment' && github\.event\.comment\.user\.login == github\.repository_owner$/m);
  assert.match(propose, /^          roles: implementation$/m);
  assert.deepEqual([...propose.matchAll(/uses: (.+)$/gm)].map((match) => match[1]), ["$/"]);
  assert.match(write, /^    needs: propose\n    if: needs\.propose\.outputs\.proposal == 'true'$/m);
  assert.equal(write.split(/^    steps:\n/m)[1], [
    "      - uses: $/write",
    "        with:",
    "          protected_paths: ${{ inputs.protected_paths }}",
    ""
  ].join("\n"));
});

test("the job that writes gets no Claude credential and runs Node.js alone", async () => {
  const text = await writeActionFile();
  assert.deepEqual(actionSteps(text).map(({ name, condition }) => [name, condition]), [
    ["Set up Node.js", undefined],
    ["Download the proposal", undefined],
    ["Check the proposal and open the pull request", undefined],
    ["Mark the comment", "always()"]
  ]);
  assert.deepEqual(runScripts(text), [
    'node "$GITHUB_ACTION_PATH/../agent/write.ts"',
    'node "$GITHUB_ACTION_PATH/../agent/finish.ts"'
  ]);
  assert.doesNotMatch(text, /oauth|anthropic|secrets|pnpm|npm |actions\/(?:cache|checkout)|continue-on-error|github\.workspace/i);
  assert.match(text, /^        package-manager-cache: false$/m);
});

test("both jobs use the same protected paths and proposal", async () => {
  const upload = actionSteps(await actionFile()).find(({ name }) => name === "Upload the proposal")?.text ?? "";
  assert.match(upload, /^        name: claude-proposal$/m);
  assert.match(upload, /^        path: \$\{\{ runner\.temp \}\}\/claude-proposal\/proposal\.json$/m);
  assert.match(upload, /^        retention-days: 1$/m);
  const text = await writeActionFile();
  assert.match(text, /^        name: claude-proposal$/m);
  for (const action of [await actionFile(), text]) {
    assert.match(action, /^        HARNESS_PROTECTED_PATHS: \$\{\{ inputs\.protected_paths \}\}$/m);
  }
  assert.equal((await workflow(implementFile)).match(/protected_paths: \$\{\{ inputs\.protected_paths \}\}$/gm)?.length, 2);
});

test("auto-merge takes only npm security fixes and listed minor and patch updates, and runs no pull request code", async () => {
  const text = await workflow(autoMergeFile);
  assert.deepEqual(triggers(text), ["pull_request"]);
  assert.match(text, /^permissions: \{\}$/m);
  assert.match(text, /^cache-mode: none$/m);
  assert.deepEqual([...jobs(text).keys()], ["enable"]);
  const job = jobs(text).get("enable") ?? "";
  assert.deepEqual(permissionsAt(job, 4), { contents: "write", "pull-requests": "write" });
  assert.equal(/^    if: >-\n((?: {6}.*\n)+)/m.exec(job)?.[1].replace(/\s+/g, " ").trim(), [
    "github.event.pull_request.user.login == 'dependabot[bot]'",
    "startsWith(github.head_ref, 'dependabot/npm_and_yarn/')",
    "(contains(github.head_ref, '/auto-merge-') || contains(github.head_ref, '/group-security-'))"
  ].join(" && "));
  assert.doesNotMatch(text, /\buses\b|\bsecrets\b|continue-on-error/);
  const scripts = runScripts(text);
  assert.equal(scripts.length, 1);
  assert.match(scripts[0], /^\s*gh api graphql .*enablePullRequestAutoMerge\(input: \{pullRequestId: \$id, expectedHeadOid: \$sha, /s);
  // These merge at once when no check is required.
  assert.doesNotMatch(scripts[0], /gh pr merge|mergePullRequest/);

  const config = await readFile(resolve(root, ".github/dependabot.yml"), "utf8");
  const updates = config.split(/^(?=  - package-ecosystem: )/m).slice(1);
  // The security group has no update-types, so it also takes major versions. Dependabot applies no cooldown to it.
  const security = "      auto-merge-security:\n        applies-to: security-updates\n        patterns: [\"*\"]\n";
  const listed = (patterns: string) =>
    `      auto-merge:\n        applies-to: version-updates\n        patterns: [${patterns}]\n        update-types: [minor, patch]\n`;
  assert.deepEqual(updates.map((update) => [
    /ecosystem: (\S+)/.exec(update)?.[1],
    /directory: (\S+)/.exec(update)?.[1],
    /^    groups:\n((?: {6}.*\n)+)/m.exec(update)?.[1]
  ]), [
    ["github-actions", "/", undefined],
    ["npm", "/agent", security + listed(
      '"@octokit/openapi-types", "@octokit/openapi-webhooks-types", "@types/node", tsx, typescript'
    )],
    ["npm", "/docs/site", security + listed("blume")]
  ]);
  for (const update of updates) {
    assert.match(update, /^    cooldown:\n      default-days: 14$/m);
    const directory = /directory: \/(\S*)/.exec(update)?.[1] ?? "";
    const packages = /version-updates\n        patterns: \[(.+)\]$/m.exec(update)?.[1].replaceAll('"', "").split(", ") ?? [];
    if (packages.length === 0) continue;
    assert.match(update, /^      semver-major-days: 30\n      semver-minor-days: 14\n      semver-patch-days: 7$/m);
    const manifest = JSON.parse(await readFile(resolve(root, directory, "package.json"), "utf8"));
    for (const name of packages) {
      // Below 1.0.0 a minor or patch version may break its users.
      assert.match({ ...manifest.dependencies, ...manifest.devDependencies }[name] ?? "", /^[1-9]\d*\./, name);
      // The packages that the action runs with the Claude token get only security fixes without a review.
      if (directory === "agent") assert.equal(manifest.dependencies[name], undefined, name);
    }
  }
});

test("the action uploads run metadata from the directory the runner writes to", async () => {
  const steps = actionSteps(await actionFile());
  const upload = steps.find(({ name }) => name === "Upload run metadata")?.text ?? "";
  const agent = steps.find(({ name }) => name === "Run the agent")?.text ?? "";
  assert.match(agent, /^        HARNESS_ARTIFACT_DIRECTORY: \$\{\{ runner\.temp \}\}\/claude-sdk-harness$/m);
  assert.match(upload, /^        path: \$\{\{ runner\.temp \}\}\/claude-sdk-harness\/$/m);
  assert.match(upload, /^        if-no-files-found: warn$/m);
});

test("actions.lock covers every action, including the ones inside the action itself", async () => {
  // Callers do not have this lockfile, so action.yml pins by commit and names the version in a comment.
  const pins = (text: string) => [...text.matchAll(/^\s+(?:- )?uses: (\S+)@(\S+)(.*)$/gm)].map(([, name, ref, comment]) => {
    assert.match(ref, /^[0-9a-f]{40}$/, name);
    assert.match(comment, /^ # v\d+\.\d+\.\d+$/, name);
    return { key: `${name}@${ref}`, commit: ref, version: comment.slice(3) };
  });
  const own: Record<string, ReturnType<typeof pins>> = { "$/": pins(await actionFile()), "$/write": pins(await writeActionFile()) };
  const nested = Object.values(own).flat();
  assert.equal(nested.length, 5);

  const [workflows, dependencies] = (await workflow("actions.lock")).split(/^dependencies:\n/m);
  const files = await workflowFiles();
  assert.deepEqual([...workflows.matchAll(/^ {4}'\.github\/workflows\/(\S+)':(?: \[\])?$/gm)].map((match) => match[1]).sort(), files);
  const used = new Set<string>();
  for (const file of files) {
    const uses = [...(await workflow(file)).matchAll(/^\s+(?:- )?uses: (\S+)$/gm)].map((match) => match[1]);
    const actions = [...new Set(uses.flatMap((use) => own[use]?.map(({ key }) => key) ?? [use]))].sort();
    const locked = new RegExp(`'\\.github/workflows/${file.replace(".", "\\.")}':\\n((?: {8}- .*\\n)+)`).exec(workflows)?.[1] ?? "";
    assert.deepEqual([...locked.matchAll(/- '(\S+)'/g)].map((match) => match[1]).sort(), actions, file);
    actions.forEach((action) => used.add(action));
  }

  const entries = [...dependencies.matchAll(/^ {4}'(\S+)':\n {8}ref: '(\S+)'\n {8}commit: 'sha1-([0-9a-f]{40})'$/gm)];
  assert.deepEqual(entries.map((match) => match[1]).sort(), [...used].sort());
  for (const [, key, ref, commit] of entries) {
    const pinned = nested.find((action) => action.key === key);
    assert.equal(ref, pinned?.version ?? key.split("@")[1], key);
    if (pinned) assert.equal(commit, pinned.commit, key);
  }
});
