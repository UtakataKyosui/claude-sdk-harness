# Agent harness runtime

This directory is distributed with the repository and has its own package
manifest and requires Node.js 22.13 or newer. Install and validate it with:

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
`comment.user.login` exactly equals `GITHUB_REPOSITORY_OWNER`, validates the
repository identity, and rejects malformed/unknown options. The instruction is
never placed in a workflow output, shell command, or workflow expression.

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
the current working directory. Workflows should grant only the permissions
needed for their operations (`contents: read`, `issues: write`, and
`pull-requests: write` for configured operations) and upload
`.github/agent/artifacts/run-*.json` if
they need downloadable Actions artifacts.

The required `pstack` stack loads the repository-owned and version-pinned local
skill `.github/agent/skills/pstack/SKILL.md` (`pstack-harness@1.0.0`) on every
run. “pstack” has multiple possible external upstreams; this implementation
does not claim compatibility with or load an unspecified external pstack. MCP
selection is also an explicit allowlist in `agent.config.ts`; only the bundled
GitHub MCP server is currently supported.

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
creation applies the label in the same API request. GitHub does not provide an
atomic create-and-label operation for pull requests: the runtime labels a new
PR immediately and attempts to close it if labeling fails. An API failure,
process crash, permission change, or concurrent action can still leave an
unlabeled PR, so this runtime cannot guarantee every created PR is labeled.
Use trusted repository automation or rules if that guarantee is required.

Issue/comment text is untrusted prompt data even when authored by the owner.
The runner rechecks the owner, event action, repository, role, stack, and MCP;
it fetches issue context from the GitHub API and does not check out or execute
content from a pull-request branch. Logs, step summary, and JSON metadata file
contain only non-sensitive run metadata, never tokens, instructions, or comment
text. The posted response redacts known credential formats and exact runtime
credentials before sending.
