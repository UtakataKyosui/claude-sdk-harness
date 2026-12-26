# Agent harness runtime

This directory is distributed with the repository and has its own package
manifest and requires Node.js 22.18 or newer. Install and validate it with:

```sh
pnpm --dir .github/agent install --frozen-lockfile
pnpm --dir .github/agent test
pnpm --dir .github/agent typecheck
```

The issue-comment dispatcher accepts:

```text
@claude --role <implementation|reviewer|designer|architect|maintainer> [--stack <id>] [--mcp <id1,id2,...>] <instruction>
```

The stack and comma-separated MCP list default to `pstack` and `github`; if
supplied, every entry must resolve to `agent.config.ts`. The dispatcher reads the
GitHub event payload and writes only the validated role to `GITHUB_OUTPUT`.
Before doing so it requires an `issue_comment` `created` event, checks that
`comment.user.login` exactly equals `GITHUB_REPOSITORY_OWNER`, rejects a comment
that a GitHub App posted on the owner's behalf (`performed_via_github_app`), rejects a
re-run by anyone but the owner (`GITHUB_TRIGGERING_ACTOR`), validates the
repository identity, and rejects malformed, unknown, and duplicate options. The
instruction is never placed in a workflow output, shell command, or workflow
expression; the only output is `role=<one of the five fixed roles>`.

`node .github/agent/dispatch.ts` runs this check with Node.js alone. Keep every module
it imports free of installed packages (type-only imports are erased) and import
local files with their `.ts` extension; `src/gate-entry.test.ts` checks this.

The exact owner match means an organization-owned repository cannot be started
by an ordinary user comment, because the organization login never equals a
user login. Team membership, collaborator permission, and `author_association`
are not consulted. An authentication design proposal for this case, and the
label/artifact failure semantics below, are documented in
[`docs/site/docs/dispatcher.md`](../../docs/site/docs/dispatcher.md).

The dispatcher workflow is expected to call the selected role workflow with
`workflow_call` and pass through the same issue-comment event. Each role
workflow runs:

```sh
pnpm --dir .github/agent exec tsx mastra-runner.ts
```

with its fixed `AGENT_ROLE`, `GITHUB_EVENT_PATH`, `GITHUB_REPOSITORY`,
`GITHUB_REPOSITORY_OWNER`, `GITHUB_TOKEN`, and `CLAUDE_CODE_OAUTH_TOKEN`.
Because `pnpm --dir` sets the working directory to `.github/agent`, runtime
paths are derived from `GITHUB_WORKSPACE` or the source module location, never
the current working directory. Workflows grant the permissions
declared per role (`issues: write` and `pull-requests: write` for all roles;
`contents: read` for `reviewer` and `contents: write` for the other four, although
no configured tool writes repository contents yet) and upload
`.github/agent/artifacts/` as an Actions artifact. `src/workflows.test.ts`
checks that configured roles, role workflows, dispatcher jobs, and their
permissions stay consistent.

The `skills` map defines named skill profiles. The runner always loads the
`pstack` profile and adds any skills selected with `--stack`. The default
profile contains two Markdown skills from the
[pstack Claude Code port](https://github.com/michael-denyer/pstack-claude/tree/6ebb13ae532cc41940b4b03a1034cb2bcf981fbb/plugins/pstack/skills).
Their [MIT license](skills/LICENSE-pstack) accompanies the vendored files.
Skills are read only from `.github/agent/skills/<name>/SKILL.md` in this
repository. The resolved path must be exactly that file (symlinks are
rejected), and a configured skill that is missing from the directory fails the
run. The loader passes the Markdown text through and does not interpret any
upstream plugin manifest, hook, or frontmatter. Use the top-level `hooks`
setting for trusted repository-owned SDK callbacks.

`src/mastra-execution.test.ts` mocks the model and network and checks the path
from the skill and MCP configuration to the arguments of the Claude SDK call,
including that the tools exposed at runtime equal the `agent.config.ts`
allowlists for every role. Mods are not implemented; their contract is
unagreed (see [`docs/site/docs/runtime.md`](../../docs/site/docs/runtime.md)).

Each role can set `effort` and its own tool allowlist. The bundled roles use
Claude Sonnet 5.6 with `medium` effort. A selected MCP server
exposes only registered tools allowed both by the role and by that server's
`allowed_tools`. The server's `deny_tools` takes precedence. `github` is the
default MCP selection and the currently supported server. To generate
TypeScript tool names from the current server definitions, run
`pnpm --dir .github/agent --silent mcp:types` from the repository root.

The [workflow dependency lockfile](../workflows/actions.lock) records the
resolved Action commits. Run `gh actions-lock` after changing workflow
dependencies and use `gh actions-lock --verify-local` to check coverage.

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
require additional carefully scoped GitHub tools/workflow permissions; this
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

The runner marks the triggering comment with reactions: `eyes` once the owner
check has passed, `+1` after the result comment is posted, and `confused` when
the run ends with an error. The choice lives in `TRIGGER_REACTIONS` in
`src/mastra-runner.ts`. A reaction that fails is logged and changes nothing else.

If writing the metadata artifact or step summary fails, the failure is logged
without sensitive data and does not replace the run's own error or result.

A failed run prints its reason as one error annotation, and in the step summary
once the agent has started. Only `HarnessError` messages from `src/failure.ts` are
published; an error from a dependency is replaced because its text may contain
sensitive data.

Issue/comment text is untrusted prompt data even when authored by the owner.
The runner rechecks the owner, event action, repository, role, stack, and MCP;
it fetches issue context from the GitHub API and does not check out or execute
content from a pull-request branch. Logs, step summary, and JSON metadata file
contain only non-sensitive run metadata, never tokens, instructions, or comment
text. The posted response redacts known credential formats and exact runtime
credentials before sending.
