# Agent harness runtime

This is the code behind the repository's `action.yml`. It has its own package
manifest and requires Node.js 22.18 or newer. Install and validate it with:

```sh
pnpm --dir agent install --frozen-lockfile
pnpm --dir agent test
pnpm --dir agent typecheck
```

The issue-comment dispatcher accepts:

```text
@claude --role <implementation|reviewer|designer|architect|maintainer> [--stack <id>] [--mcp <id1,id2,...>] <instruction>
```

The stack and comma-separated MCP list default to `pstack` and `github`; if
supplied, every entry must be configured. The dispatcher reads the
GitHub event payload and writes only the validated role to `GITHUB_OUTPUT`.
Before doing so it requires an `issue_comment` `created` event, checks that
`comment.user.login` exactly equals `GITHUB_REPOSITORY_OWNER`, rejects a comment
that a GitHub App posted on the owner's behalf (`performed_via_github_app`), rejects a
re-run by anyone but the owner (`GITHUB_TRIGGERING_ACTOR`), validates the
repository identity, and rejects malformed, unknown, and duplicate options. The
instruction is never placed in a workflow output, shell command, or workflow
expression; the only output is `role=<one of the five fixed roles>`.

`node agent/dispatch.ts` runs this check with Node.js alone. Keep every module
it imports free of installed packages (type-only imports are erased) and import
local files with their `.ts` extension; `src/gate-entry.test.ts` checks this.

The exact owner match means an organization-owned repository cannot be started
by an ordinary user comment, because the organization login never equals a
user login. Team membership, collaborator permission, and `author_association`
are not consulted. An authentication design proposal for this case, and the
label/artifact failure semantics below, are documented in
[`docs/site/docs/dispatcher.md`](../docs/site/docs/dispatcher.md).

`action.yml` runs three entry points, all with plain Node.js:

1. `dispatch.ts` checks the comment, marks it as started and selects the role.
2. `mastra-runner.ts` runs the agent and posts the result. It is the only one that
   needs the installed packages, and the only one that receives the Claude credential.
3. `finish.ts` marks the comment as completed or failed from the outcome of step 2.

`implement.yml` adds a second job, which runs `write/action.yml`. Its entry point `write.ts`
turns the change that `propose_changes` left into a branch and a draft pull request. It uses
Node.js alone and gets no Claude credential. The rules are in `src/proposal.ts`; both jobs apply them.

`src/default-config.ts` holds the roles, tools, skills and default model. `src/config.ts`
applies the action inputs, which arrive as `HARNESS_ROLES`, `HARNESS_MODEL`,
`HARNESS_EFFORT`, `HARNESS_MAX_TURNS` and `HARNESS_MAX_BUDGET_USD`. Paths are derived from the source module location, never from
`GITHUB_WORKSPACE`: the workspace belongs to the calling repository. Before Claude is called,
`src/permissions.ts` tries the permissions that the role's tools need and drops the
tools that the job does not allow. Run metadata goes
to `HARNESS_ARTIFACT_DIRECTORY`, which the action uploads as an Actions artifact.
`src/workflows.test.ts` checks `action.yml` and the workflows.

The `skills` map defines named skill profiles. The runner always loads the
`pstack` profile and adds any skills selected with `--stack`. The default
profile contains two Markdown skills from the
[pstack Claude Code port](https://github.com/michael-denyer/pstack-claude/tree/6ebb13ae532cc41940b4b03a1034cb2bcf981fbb/plugins/pstack/skills).
Their [MIT license](skills/LICENSE-pstack) accompanies the vendored files.
Skills are read only from `agent/skills/<name>/SKILL.md` in the
harness itself. The resolved path must be exactly that file (symlinks are
rejected), and a configured skill that is missing from the directory fails the
run. The loader passes the Markdown text through and does not interpret any
upstream plugin manifest, hook, or frontmatter. A caller cannot pass skills or code.

`src/mastra-execution.test.ts` mocks the model and network and checks the path
from the skill and MCP configuration to the arguments of the Claude SDK call,
including that the tools exposed at runtime equal the configured
allowlists for every role. Mods are not implemented; their contract is
unagreed (see [`docs/site/docs/runtime.md`](../docs/site/docs/runtime.md)).

No test calls Claude, so none of them measures the quality of an answer. `eval/` does
that for `reviewer`, with fixed cases and a fake GitHub API. It costs money, runs only by
hand, and needs a Claude credential and `--yes`:

```sh
pnpm --dir agent run eval --yes
```

The cases, the scoring and its limits are described in
[`docs/site/docs/evaluation.md`](../docs/site/docs/evaluation.md).

Each role sets `effort`, `max_turns` and its own tool allowlist. The bundled roles use
Claude Sonnet 5.6 with `medium` effort. A selected MCP server
exposes only registered tools allowed both by the role and by that server's
`allowed_tools`. The server's `deny_tools` takes precedence. `github` is the
default MCP selection and the currently supported server. To generate
TypeScript tool names from the current server definitions, run
`pnpm --dir agent --silent mcp:types` from the repository root.

The [workflow dependency lockfile](../.github/workflows/actions.lock) records the
resolved Action commits, including the ones that `action.yml` pins by commit.
Run `gh actions-lock` after changing them and use `gh actions-lock --verify-local`
to check coverage. Callers do not have this lockfile, so keep the commit pins in
`action.yml`.

The Claude Agent SDK is orchestrated through a Mastra workflow. SDK built-in
tools, including Bash and local file access, are disabled; the model receives
only configured GitHub API tools. Every role can read eligible text files and
search code in this repository. `implementation` and `maintainer` can create
labeled issues and PRs from an already-existing branch. The model's final
response is posted as a regular issue/PR conversation comment on the triggering
item; this is also how `reviewer` reports its findings.

This is an intentionally limited initial skeleton: it cannot create branches,
write/commit files, generate a code-change branch, or submit inline PR review
comments. Consequently `implementation` cannot autonomously implement and
submit a code change, and `reviewer` cannot attach findings to diff lines. PR
creation only works when a suitable branch already exists. Those capabilities
require additional carefully scoped GitHub tools and job permissions; this
runtime does not grant arbitrary Bash or general repository write access.

The harness creates the `Agent Generated` label if it is missing, and tolerates
the expected 422 response if another run creates it concurrently. Issue
creation applies the label in the same API request and then checks the response,
because GitHub silently drops labels the caller may not set; an unconfirmed
label is reported as a failure of an issue that already exists. GitHub does not provide an
atomic create-and-label operation for pull requests: the runtime labels a new
PR immediately and attempts to close it if labeling fails. An API failure,
process crash, permission change, or concurrent action can still leave an
unlabeled PR, so this runtime cannot guarantee every created PR is labeled.
Use trusted repository automation or rules if that guarantee is required.

The triggering comment is marked with reactions: `eyes` once the gate has selected
a role, `+1` after the agent step succeeded, and `confused` when the gate rejects the
selection or a later step fails. The choice lives in `TRIGGER_REACTIONS` in
`src/reactions.ts`. A reaction that fails is logged and changes nothing else.

If writing the metadata artifact or step summary fails, the failure is logged
without sensitive data and does not replace the run's own error or result.

A failed run prints its reason as one error annotation, and in the step summary
once the agent has started. Only `HarnessError` messages from `src/failure.ts` are
published; an error from a dependency is replaced because its text may contain
sensitive data.

When the turn or cost limit stops a run, the text that the model wrote so far is
posted as unfinished, with the same redaction and length limit as an answer, and the
run still fails. The text reaches the runner through `AgentRunRecord`, never through an
error, because Mastra logs the errors of a step. The same record holds the estimated
cost, the turns and the duration, which are `null` when the SDK returned no result.

Issue/comment text is untrusted prompt data even when authored by the owner.
Earlier comments of the owner and earlier results of this harness on the same item, and on
the issue that `implement.yml` made a pull request for, are passed as well, within the limits in `src/conversation.ts`. A result is recognized by its
author and a hidden first line. Edited comments and comments of anyone else are left out.
The runner rechecks the owner, event action, repository, role, stack, and MCP;
it fetches issue context from the GitHub API and does not check out or execute
content from a pull-request branch. On a pull request, `read_file` can read text
files of its head commit, fixed at the start of the run, as untrusted data. Logs, step summary, and JSON metadata file
contain only non-sensitive run metadata, never tokens, instructions, or comment
text. The posted response redacts known credential formats and exact runtime
credentials before sending.
