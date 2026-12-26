# Machine-checked architecture for the Claude Agent SDK harness.
# Scope: the TypeScript runtime under agent/, action.yml, and the
# GitHub Actions workflows under .github/workflows. See docs/site/docs/ael.md.

import ael
import ael.impl
import ael.ref

# ---------------------------------------------------------------------------
# Components
# ---------------------------------------------------------------------------

ael.Component("types") {
    title = "Shared types"
    statement = "Role and tool vocabulary, identifier check, and the config and webhook event types shared by every other component."
    forbids = [
        ael.Forbid(ref.component("config")) { reason = "types is a leaf below config; importing upward creates a cycle." }
        ael.Forbid(ref.component("github_tools")) { reason = "types is a leaf below github_tools; importing upward creates a cycle." }
        ael.Forbid(ref.component("protocol")) { reason = "types is a leaf below protocol; importing upward creates a cycle." }
        ael.Forbid(ref.component("dispatcher")) { reason = "types is a leaf below dispatcher; importing upward creates a cycle." }
        ael.Forbid(ref.component("runner")) { reason = "types is a leaf below runner; importing upward creates a cycle." }
    ]
}

ael.Component("failure") {
    title = "Publishable failures"
    statement = "HarnessError, the only error whose message may appear in the public Actions log or step summary, and the mapping from Claude SDK codes to fixed text."
    forbids = [
        ael.Forbid(ref.component("types")) { reason = "failure is a leaf that every other component may import; it must not depend on harness types." }
        ael.Forbid(ref.component("config")) { reason = "config imports failure; the reverse import would be a cycle." }
        ael.Forbid(ref.component("github_tools")) { reason = "github_tools imports failure; the reverse import would be a cycle." }
        ael.Forbid(ref.component("protocol")) { reason = "The failure text must stay independent of the parser, which handles untrusted comment text." }
        ael.Forbid(ref.component("dispatcher")) { reason = "dispatcher imports failure; the reverse import would be a cycle." }
        ael.Forbid(ref.component("runner")) { reason = "runner imports failure; the reverse import would be a cycle." }
    ]
    preserves = [ref.invariant("published_failure_reasons_are_safe")]
}

ael.Component("github_api") {
    title = "GitHub API client"
    statement = "The authenticated GitHub REST request and the reactions that mark the triggering comment. It uses Node.js alone, so the gate and the last step of the action can call it."
    uses = [
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError, whose message is safe to publish." }
    ]
    forbids = [
        ael.Forbid(ref.component("github_tools")) { reason = "github_tools loads the Claude Agent SDK, which is not installed when the gate runs." }
        ael.Forbid(ref.component("config")) { reason = "The client takes the token and repository as arguments." }
        ael.Forbid(ref.component("protocol")) { reason = "The client must not handle the untrusted comment text." }
        ael.Forbid(ref.component("dispatcher")) { reason = "dispatcher imports github_api; the reverse import would be a cycle." }
        ael.Forbid(ref.component("runner")) { reason = "runner imports github_api; the reverse import would be a cycle." }
    ]
    preserves = [ref.invariant("trigger_marks_never_decide_the_run")]
}

ael.Component("job_permissions") {
    title = "Job permissions"
    statement = "Finds out which permissions the calling job grants, by trying each needed one without creating anything, and which tools those permissions allow."
    uses = [
        ael.Use(ref.component("types")) { purpose = "Uses the tool vocabulary." }
        ael.Use(ref.component("github_api")) { purpose = "Reads the status of each trial request." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError, whose message is safe to publish." }
    ]
    forbids = [
        ael.Forbid(ref.component("github_tools")) { reason = "Whether a tool may be used must not depend on the tool's own code." }
        ael.Forbid(ref.component("runner")) { reason = "runner imports job_permissions; the reverse import would be a cycle." }
    ]
    preserves = [ref.invariant("tools_fit_role_and_job_permissions")]
}

ael.Component("conversation") {
    title = "Earlier comments"
    statement = "Selects the earlier comments of the owner and the earlier results of the harness that go into the prompt, also from the issue that a pull request was made for, and marks a result so that a later run recognizes it."
    uses = [
        ael.Use(ref.component("types")) { purpose = "Uses the types of an issue and a listed comment." }
        ael.Use(ref.component("github_api")) { purpose = "Lists the comments." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError, whose message is safe to publish." }
    ]
    forbids = [
        ael.Forbid(ref.component("github_tools")) { reason = "The selection handles untrusted comment text and must not reach the GitHub write tools." }
        ael.Forbid(ref.component("runner")) { reason = "runner imports conversation; the reverse import would be a cycle." }
    ]
    preserves = [ref.invariant("earlier_comments_are_selected")]
}

ael.Component("credentials") {
    title = "Claude credential"
    statement = "Accepts exactly one Claude credential and builds the environment of the Claude process."
    uses = [
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError, whose message is safe to publish." }
    ]
    forbids = [
        ael.Forbid(ref.component("runner")) { reason = "runner imports credentials; the reverse import would be a cycle." }
        ael.Forbid(ref.component("github_api")) { reason = "Nothing that handles the Claude credential may send a request to GitHub." }
    ]
    preserves = [ref.invariant("one_claude_credential")]
}

ael.Component("github_tools") {
    title = "GitHub MCP tools"
    statement = "The GitHub API tools offered to the agent (file read, code search, issue and pull request creation, PR change read), the tool that proposes file changes without writing them, and the role and server allowlist filter."
    uses = [
        ael.Use(ref.component("types")) { purpose = "Uses the tool name and MCP policy types." }
        ael.Use(ref.component("github_api")) { purpose = "Sends the authenticated requests." }
        ael.Use(ref.component("github_writes")) { purpose = "Creates issues and pull requests." }
        ael.Use(ref.component("proposal")) { purpose = "Checks a proposed change, shares the rules for file names, and recognizes the branch of a proposal." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError, whose message is safe to publish." }
    ]
    forbids = [
        ael.Forbid(ref.component("config")) { reason = "The tools take the token, repository and event values as arguments and do not depend on the configuration." }
        ael.Forbid(ref.component("protocol")) { reason = "github-tools is below the command parser; importing upward creates a cycle." }
        ael.Forbid(ref.component("dispatcher")) { reason = "github-tools is below the dispatcher; importing upward creates a cycle." }
        ael.Forbid(ref.component("runner")) { reason = "github-tools is below the runner; importing upward creates a cycle." }
    ]
    preserves = [
        ref.invariant("mcp_allowlist_matches_defined_tools")
        ref.invariant("proposal_is_checked_as_a_whole")
    ]
}

ael.Component("github_writes") {
    title = "GitHub writes"
    statement = "Creates issues, pull requests, the Agent Generated label and comments. It uses Node.js alone, so the job that writes a proposal can call it."
    uses = [
        ael.Use(ref.component("github_api")) { purpose = "Sends the authenticated requests." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError, whose message is safe to publish." }
    ]
    forbids = [
        ael.Forbid(ref.component("github_tools")) { reason = "github_tools loads the Claude Agent SDK, which the job that writes does not have." }
        ael.Forbid(ref.component("runner")) { reason = "runner imports github_writes; the reverse import would be a cycle." }
    ]
    preserves = [
        ref.invariant("issue_label_confirmed")
        ref.invariant("pr_label_failure_reported")
    ]
}

ael.Component("proposal") {
    title = "Proposal rules"
    statement = "The format of a proposed change, the files it may touch, its size limits, and the look-up of its files in the base commit. Both jobs apply the same rules."
    uses = [
        ael.Use(ref.component("credentials")) { purpose = "Uses the known token formats." }
        ael.Use(ref.component("github_api")) { purpose = "Reads the base commit and its trees." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError, whose message is safe to publish." }
    ]
    forbids = [
        ael.Forbid(ref.component("github_tools")) { reason = "github_tools loads the Claude Agent SDK, which the job that writes does not have." }
        ael.Forbid(ref.component("github_writes")) { reason = "Checking a proposal must not be able to write." }
        ael.Forbid(ref.component("runner")) { reason = "runner imports proposal; the reverse import would be a cycle." }
    ]
    preserves = [ref.invariant("proposal_is_checked_as_a_whole")]
}

ael.Component("writer") {
    title = "Writing job"
    statement = "The second job of implement.yml. Checks the comment and the proposal again and turns the proposal into a commit on a new branch and a draft pull request, or on the branch of the triggering pull request that it opened."
    uses = [
        ael.Use(ref.component("dispatcher")) { purpose = "Checks the event and fetches the comment again." }
        ael.Use(ref.component("protocol")) { purpose = "Requires the implementation role in the comment." }
        ael.Use(ref.component("proposal")) { purpose = "Applies the rules again." }
        ael.Use(ref.component("conversation")) { purpose = "Marks its comment as a result of the harness." }
        ael.Use(ref.component("github_writes")) { purpose = "Labels the pull request and posts the result." }
        ael.Use(ref.component("github_api")) { purpose = "Creates the tree, commit, branch and pull request, and moves the branch." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError and reports the failure reason." }
        ael.Use(ref.component("types")) { purpose = "Uses the type of an issue." }
    ]
    forbids = [
        ael.Forbid(ref.component("runner")) { reason = "The job that may write must not load the agent execution path." }
        ael.Forbid(ref.component("github_tools")) { reason = "github_tools loads the Claude Agent SDK, which must not run where the token may write to the repository." }
    ]
    preserves = [
        ref.invariant("owner_gate")
        ref.invariant("writing_job_is_separate")
        ref.invariant("only_own_claude_branches")
        ref.invariant("proposal_is_checked_as_a_whole")
        ref.invariant("pr_label_failure_reported")
    ]
}

ael.Component("config") {
    title = "Configuration"
    statement = "Builds the configuration from the bundled default and the action inputs (roles, model, effort, turn and cost limits) and validates roles, skill profiles and MCP allowlists against the fixed tool vocabulary."
    uses = [
        ael.Use(ref.component("types")) { purpose = "Uses the role and tool vocabulary, isIdentifier and the HarnessConfig type." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError, whose message is safe to publish." }
    ]
    forbids = [
        ael.Forbid(ref.component("github_tools")) { reason = "github_tools loads the Claude Agent SDK. The dispatcher loads config before any package is installed." }
        ael.Forbid(ref.component("protocol")) { reason = "The configuration does not depend on the comment grammar." }
        ael.Forbid(ref.component("dispatcher")) { reason = "dispatcher imports config; the reverse import would be a cycle." }
        ael.Forbid(ref.component("runner")) { reason = "runner imports config; the reverse import would be a cycle." }
    ]
    preserves = [
        ref.invariant("mcp_allowlist_matches_defined_tools")
        ref.invariant("pinned_repo_owned_skills")
    ]
}

ael.Component("protocol") {
    title = "Command protocol"
    statement = "Pure parser for the comment command and the repository identity check; it touches no I/O."
    uses = [
        ael.Use(ref.component("types")) { purpose = "Uses the fixed role vocabulary, isIdentifier and the command type." }
    ]
    forbids = [
        ael.Forbid(ref.component("config")) { reason = "The grammar does not depend on the configuration; dispatcher resolves selections against it." }
        ael.Forbid(ref.component("github_tools")) { reason = "The parser handles untrusted comment text and must not reach the GitHub API tools." }
        ael.Forbid(ref.component("runner")) { reason = "The parser handles untrusted comment text and must not reach the agent execution path." }
        ael.Forbid(ref.component("dispatcher")) { reason = "dispatcher imports protocol; the reverse import would be a cycle." }
    ]
    preserves = [ref.invariant("strict_command_grammar")]
}

ael.Component("dispatcher") {
    title = "Dispatcher"
    statement = "The gate and the last step of the action. The gate reads the issue_comment event, applies the owner check, parses the command, validates the selection against the config, marks the comment and writes only the role name to GITHUB_OUTPUT. The last step marks how the run ended."
    uses = [
        ael.Use(ref.component("protocol")) { purpose = "Parses the comment command and checks repository identity." }
        ael.Use(ref.component("config")) { purpose = "Loads and validates the configuration that selections are resolved against." }
        ael.Use(ref.component("github_api")) { purpose = "Marks the triggering comment." }
        ael.Use(ref.component("credentials")) { purpose = "Stops before the install unless exactly one credential input is set." }
        ael.Use(ref.component("types")) { purpose = "Uses the event and config types." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError and reports the failure reason." }
    ]
    forbids = [
        ael.Forbid(ref.component("runner")) {
            reason = "The gate must not load the agent execution path, whose packages are installed only after it."
        }
        ael.Forbid(ref.component("github_tools")) {
            reason = "The dispatcher must not reach the GitHub write tools, and github_tools loads the Claude Agent SDK, which is installed only after the gate."
        }
    ]
    preserves = [
        ref.invariant("owner_gate")
        ref.invariant("dispatch_output_is_role_only")
        ref.invariant("configured_selections_only")
        ref.invariant("gate_needs_no_packages")
        ref.invariant("trigger_marks_never_decide_the_run")
    ]
}

ael.Component("runner") {
    title = "Runner"
    statement = "Re-verifies the event, loads the pinned skills, exposes the GitHub tools that the role and the job allow to the Claude Agent SDK through a Mastra workflow, posts the result comment, leaves a proposed change for the writing job, and writes sanitized run metadata. A run stopped by the turn or cost limit posts its text so far as unfinished and still fails."
    uses = [
        ael.Use(ref.component("dispatcher")) { purpose = "Reuses isAuthorizedIssueComment and resolveSelections for its re-check." }
        ael.Use(ref.component("protocol")) { purpose = "Re-parses the command from the fetched comment." }
        ael.Use(ref.component("config")) { purpose = "Loads and validates the configuration." }
        ael.Use(ref.component("github_tools")) { purpose = "Builds the MCP tools." }
        ael.Use(ref.component("github_writes")) { purpose = "Posts the result comment." }
        ael.Use(ref.component("proposal")) { purpose = "Reads the protected paths and names the proposal file." }
        ael.Use(ref.component("github_api")) { purpose = "Fetches the comment and the issue again." }
        ael.Use(ref.component("job_permissions")) { purpose = "Narrows the tools to what the job grants and requires the permission to post the result." }
        ael.Use(ref.component("conversation")) { purpose = "Loads the earlier comments and marks the result comment." }
        ael.Use(ref.component("credentials")) { purpose = "Selects the Claude credential and the environment of the Claude process." }
        ael.Use(ref.component("types")) { purpose = "Uses the config, event and GitHub response types." }
        ael.Use(ref.component("failure")) { purpose = "Replaces SDK and dependency errors with publishable ones and reports the reason." }
    ]
    forbids = [
        ael.Forbid(ref.component("reviewer_eval")) { reason = "The evaluation is a development tool and must not become part of the action." }
    ]
    preserves = [
        ref.invariant("owner_gate")
        ref.invariant("published_failure_reasons_are_safe")
        ref.invariant("pinned_repo_owned_skills")
        ref.invariant("mcp_allowlist_matches_defined_tools")
        ref.invariant("run_metadata_excludes_sensitive_text")
        ref.invariant("tools_fit_role_and_job_permissions")
        ref.invariant("earlier_comments_are_selected")
        ref.invariant("one_claude_credential")
    ]
}

ael.Component("reviewer_eval") {
    title = "Reviewer evaluation"
    statement = "Runs fixed review cases through the real runner with a fake GitHub API and scores the answers. Started by hand only, because it calls Claude. Neither the action nor CI starts it."
    uses = [
        ael.Use(ref.component("runner")) { purpose = "Runs the reviewer with the same prompt and tools as the action." }
        ael.Use(ref.component("config")) { purpose = "Reports the model and effort of the run." }
        ael.Use(ref.component("credentials")) { purpose = "Stops before the first run unless one credential is set." }
        ael.Use(ref.component("github_api")) { purpose = "Uses the API address and the type of the replaced fetch function." }
        ael.Use(ref.component("failure")) { purpose = "Reports failures without dependency text." }
    ]
}

ael.Component("workflows") {
    title = "Action and workflows"
    statement = "action.yml: the steps every caller runs. write/action.yml and implement.yml: the reusable workflow whose first job runs the implementation role and whose second job writes its proposal. claude-dispatcher.yml: this repository's own call of the action, with the trigger and the permissions a caller sets. ci.yml: the checks that run on pull requests and on pushes to main, without the agent. dependabot-auto-merge.yml: enables auto-merge for the npm updates and security fixes that dependabot.yml groups for it. YAML is not a language AEL parses, so these files are bound as whole-file anchors and constrained only by tests."
    preserves = [
        ref.invariant("owner_gate")
        ref.invariant("dispatch_output_is_role_only")
        ref.invariant("gate_needs_no_packages")
        ref.invariant("action_uses_only_its_own_files")
        ref.invariant("own_workflow_permissions")
        ref.invariant("writing_job_is_separate")
        ref.invariant("ci_is_unprivileged")
        ref.invariant("auto_merge_is_limited")
    ]
}

# ---------------------------------------------------------------------------
# Operations (entry points whose contract a diff could silently change)
# ---------------------------------------------------------------------------

ael.Operation(ref.component("protocol"), "parse_command") {
    title = "Parse command"
    statement = "Turns a comment body into a role, stack, MCP list and instruction, or rejects it."
    pre = ["The body is untrusted text; non-string input is rejected."]
    post = [
        "Returns null unless the body starts with the fixed prefix, then --role with one of the five fixed roles."
        "Accepts at most one --stack and one --mcp, each with a value matching the identifier pattern; unknown, duplicate and valueless options return null."
        "The instruction is returned as plain data and is never interpreted."
    ]
    errors = {
        rejected = "Returns null rather than throwing; the dispatcher then writes no output and exits normally."
    }
    preserves = [ref.invariant("strict_command_grammar")]
}

ael.Operation(ref.component("dispatcher"), "authorize_comment") {
    title = "Authorize comment"
    statement = "Accepts only a created issue comment whose author login equals the repository owner login, that no GitHub App posted, in a run attempt that the owner started, and whose repository identity matches the running repository."
    pre = ["The event payload comes from GITHUB_EVENT_PATH and is treated as untrusted."]
    post = ["Returns true only when the triggering actor, action, comment id, issue number, owner login, full name and owner identity all match exactly and performed_via_github_app is null or absent."]
    errors = {
        not_authorized = "Returns false; the dispatcher then writes no output."
    }
    preserves = [ref.invariant("owner_gate")]
}

ael.Operation(ref.component("github_writes"), "create_issue") {
    title = "Create issue"
    statement = "Ensures the Agent Generated label exists, sends it in the create request, and checks that the response carries it."
    effects = ["io"]
    errors = {
        label_unconfirmed = "The issue already exists but the response lacks the label: the call fails and the issue is not undone."
    }
    preserves = [ref.invariant("issue_label_confirmed")]
}

ael.Operation(ref.component("github_writes"), "create_pull_request") {
    title = "Create pull request"
    statement = "Creates a pull request, then labels it; if labeling fails it tries to close the pull request and still reports the labeling failure."
    effects = ["io"]
    errors = {
        label_failed = "The call fails whether or not the close attempt succeeds. An open pull request without the label can remain."
    }
    preserves = [ref.invariant("pr_label_failure_reported")]
}

# ---------------------------------------------------------------------------
# Invariants (each bound to existing tests below)
# ---------------------------------------------------------------------------

ael.Invariant("owner_gate") {
    category = "security"
    title = "Owner gate"
    statement = "Only a created issue_comment event whose author login exactly equals the repository owner login, that was not posted through a GitHub App (performed_via_github_app is null), in the running repository, and only in a run attempt that the owner started (github.triggering_actor equals the owner), can select a role. The first step of the action enforces it, and every later step runs only for a role that this step selected. The condition in the calling workflow only avoids starting a job. The runner fetches the comment again before the model call and rejects a changed author or body, and any response that does not state performed_via_github_app as null. A comment posted with the owner's own token, an OAuth app or the gh CLI is indistinguishable from the owner's and passes. An organization-owned repository therefore cannot be started by an ordinary user comment."
    scope = [ref.component("dispatcher"), ref.component("workflows"), ref.component("runner")]
    assumes = [ref.assumption("github_marks_app_comments")]
}

ael.Invariant("strict_command_grammar") {
    category = "security"
    title = "Strict command grammar"
    statement = "The parser rejects unknown options, duplicate options, valueless options, empty or duplicate MCP entries, and any value that is not a lowercase identifier."
    scope = [ref.component("protocol")]
}

ael.Invariant("dispatch_output_is_role_only") {
    category = "security"
    title = "Role-only dispatcher output"
    statement = "GITHUB_OUTPUT receives exactly one line naming a fixed role. Instruction text never reaches an output, and shell steps never interpolate expressions or untrusted event text."
    scope = [ref.component("dispatcher"), ref.component("workflows")]
}

ael.Invariant("configured_selections_only") {
    category = "security"
    title = "Configured selections only"
    statement = "A stack or MCP that the configuration does not define, or an invalid action input, fails the gate without writing any output."
    scope = [ref.component("dispatcher")]
}

ael.Invariant("gate_needs_no_packages") {
    category = "security"
    title = "Gate runs before any package"
    statement = "The dispatcher runs on Node.js alone: its import graph contains no installed package, and the action installs packages only after the gate has selected a role. Nothing is therefore downloaded or executed from the registry before the comment has been checked."
    scope = [ref.component("dispatcher"), ref.component("config"), ref.component("workflows")]
}

ael.Invariant("mcp_allowlist_matches_defined_tools") {
    category = "safety"
    title = "MCP allowlist equals defined tools"
    statement = "Every tool name in the configuration is a tool defined by the github MCP server. A role gets only tools that both the role and the server allow, and deny_tools wins."
    scope = [ref.component("config"), ref.component("github_tools"), ref.component("runner")]
}

ael.Invariant("pinned_repo_owned_skills") {
    category = "security"
    title = "Pinned repository-owned skills"
    statement = "Skills load only from agent/skills/<name>/SKILL.md in the harness itself, never from the calling repository. The resolved path must be exactly that file (symlinks rejected), the pstack profile is always loaded, and a configured skill that is missing fails the run."
    scope = [ref.component("config"), ref.component("runner")]
}

ael.Invariant("action_uses_only_its_own_files") {
    category = "security"
    title = "Action uses only its own files"
    statement = "Every shell step of the action works in github.action_path. The action neither checks out nor reads the caller's workspace, restores no cache, installs from its own lockfile without package scripts, pins the actions it uses by commit, and hands the Claude credential only to the agent step."
    scope = [ref.component("workflows"), ref.component("config")]
}

ael.Invariant("tools_fit_role_and_job_permissions") {
    category = "security"
    title = "Tools fit the role and the job permissions"
    statement = "Claude gets only tools that lie within both the role's list and the permissions the calling job grants. A permission counts as granted only on the exact expected answer (200 for a read, 422 for a write with an empty body); every other answer removes the tools that need it. A run that may not post its result comment stops before Claude is called."
    scope = [ref.component("job_permissions"), ref.component("runner")]
    assumes = [ref.assumption("github_checks_permission_before_content")]
}

ael.Invariant("earlier_comments_are_selected") {
    category = "security"
    title = "Earlier comments are selected"
    statement = "Only comments from before the triggering one, unedited since posting, on the triggering issue or pull request and on its source issue reach the prompt: those of the owner that no GitHub App posted, and those that start with the result marker and whose author is github-actions[bot] or the owner. A source issue counts only for a pull request by github-actions[bot] whose head is a branch of this repository with the name that the writing job gives; whoever can write to the repository can imitate that. All of it together is bounded in number and length and passed as untrusted data. The marker is public, so another workflow of the repository can forge it. A failed read of the triggering item stops the run before Claude is called; a source issue that cannot be read is only noted in the prompt."
    scope = [ref.component("conversation"), ref.component("github_tools"), ref.component("runner")]
    assumes = [ref.assumption("github_marks_app_comments")]
}

ael.Invariant("one_claude_credential") {
    category = "security"
    title = "Exactly one Claude credential"
    statement = "A run needs either a subscription token or an API key and stops when both or neither is given. The Claude process receives that credential alone: no other ANTHROPIC_ or CLAUDE_ variable of the calling job, and not the GitHub token."
    scope = [ref.component("credentials"), ref.component("dispatcher"), ref.component("runner")]
}

ael.Invariant("own_workflow_permissions") {
    category = "security"
    title = "Permissions of the harness's own workflow"
    statement = "claude-dispatcher.yml grants its single job contents: read, issues: write and pull-requests: write, and the job runs the action alone."
    scope = [ref.component("workflows")]
}

ael.Invariant("writing_job_is_separate") {
    category = "security"
    title = "The writing job is separate"
    statement = "In implement.yml, the job that runs Claude and the npm packages has contents: read, issues: write and pull-requests: read. Only the second job has contents: write. It runs on Node.js alone, installs no package, receives no Claude credential, starts only when the first job left a proposal, and checks the event and the comment again before it writes."
    scope = [ref.component("workflows"), ref.component("writer")]
}

ael.Invariant("only_own_claude_branches") {
    category = "security"
    title = "Only its own claude/ branches"
    statement = "For an issue, the writing job creates one branch, named by code from the issue, run and attempt, and a draft pull request to the default branch; the base commit must be part of the default branch. For a pull request, it adds one commit to the branch of that pull request, without force, only if the pull request is an open draft to the default branch, was opened by github-actions[bot] from a branch of this repository with such a name, and still has the head that the proposal rests on; it checks this before it creates the commit and again before it moves the branch. Neither the model nor the proposal names a branch. It never merges and creates no tag or release. It deletes a branch only while that branch points to the commit of the same run."
    scope = [ref.component("writer")]
}

ael.Invariant("proposal_is_checked_as_a_whole") {
    category = "security"
    title = "A proposal is checked as a whole"
    statement = "Both jobs apply the same rules to paths, file types, sizes and token formats, and the writing job does not rely on the first. One violation refuses the whole proposal before a tree, commit, branch or pull request is created. The protected_paths input can only narrow the rules. Refusals name a file by position, not by its path, which is model output."
    scope = [ref.component("proposal"), ref.component("github_tools"), ref.component("writer")]
}

ael.Invariant("trigger_marks_never_decide_the_run") {
    category = "consistency"
    title = "Trigger comment marks"
    statement = "The action reacts to the triggering comment only after the owner check has passed: eyes when the gate selects a role, +1 when the agent step has posted its result or, if it left a proposal, when the writing job has opened or updated the pull request, confused when the gate rejects the selection or one of these steps did not succeed. A reaction that GitHub refuses or does not answer is logged and changes neither the result nor the reported error."
    scope = [ref.component("dispatcher"), ref.component("github_api"), ref.component("workflows")]
}

ael.Invariant("ci_is_unprivileged") {
    category = "security"
    title = "CI is unprivileged"
    statement = "A workflow other than claude-dispatcher.yml, implement.yml and dependabot-auto-merge.yml starts only on pull_request or push, has contents: read as its only permission, uses no secret, keeps no git credentials, runs only on GitHub-hosted runners, and neither restores nor saves an Actions cache. Code from a pull request therefore cannot reach the owner's Claude token, write to the repository, or leave a cache that a privileged workflow restores."
    scope = [ref.component("workflows")]
}

ael.Invariant("auto_merge_is_limited") {
    category = "security"
    title = "Auto-merge is limited"
    statement = "dependabot-auto-merge.yml acts only on pull requests that Dependabot opened for its npm groups: every security fix, without a cooldown, and the minor and patch version updates of packages listed by name, after a cooldown. The listed packages are all at 1.0.0 or later and none is a runtime dependency of the action. It has contents: write and pull-requests: write, runs no action and no code from the pull request, and only asks GitHub to merge once the required checks pass; it never merges directly. All other updates are left to the owner."
    scope = [ref.component("workflows")]
}

ael.Invariant("issue_label_confirmed") {
    category = "consistency"
    title = "Issue label sent and confirmed"
    statement = "The Agent Generated label is ensured, included in the issue create request, and confirmed in the response, because GitHub silently drops labels the caller may not set. A concurrent 422 on label creation is resolved by confirming the label exists."
    scope = [ref.component("github_writes")]
    assumes = [ref.assumption("github_drops_unsettable_labels")]
}

ael.Invariant("pr_label_failure_reported") {
    category = "consistency"
    title = "PR label failure is reported"
    statement = "If labeling a created pull request fails, the failure is returned whether or not the best-effort close succeeds. The guarantee is not atomic: an unlabeled open pull request can remain."
    scope = [ref.component("github_writes")]
    assumes = [ref.assumption("no_atomic_pr_create_and_label")]
}

ael.Invariant("run_metadata_excludes_sensitive_text") {
    category = "security"
    title = "Run metadata excludes sensitive text"
    statement = "Run metadata artifacts contain no prompt or model output (a proposed change is a separate artifact, kept for one day), and the posted result redacts exact runtime secrets and known token formats."
    scope = [ref.component("runner")]
}

ael.Invariant("published_failure_reasons_are_safe") {
    category = "security"
    title = "Published failure reasons are safe"
    statement = "The log annotation and the step summary show only a HarnessError message, built from fixed text, configured identifiers, environment variable names and numeric codes. SDK text and unexpected errors are replaced, so no token, comment text or model output reaches the public log."
    scope = [ref.component("failure"), ref.component("runner")]
}

# ---------------------------------------------------------------------------
# Assumptions (documented in agent/README.md and docs/site/docs/dispatcher.md)
# ---------------------------------------------------------------------------

ael.Assumption("github_drops_unsettable_labels") {
    title = "GitHub drops labels the caller may not set"
    statement = "A create-issue request that names a label the actor cannot set succeeds without that label."
    if_broken = "If GitHub applied labels the actor may not set, or failed loudly instead of dropping them, the post-creation confirmation would no longer be what detects a missing label."
}

ael.Assumption("github_marks_app_comments") {
    title = "GitHub marks comments posted through a GitHub App"
    statement = "The issue_comment payload and the issue comment API set performed_via_github_app to a non-null value when a GitHub App posted the comment on a user's behalf."
    if_broken = "A comment that an app posted under the owner's name would pass the owner gate, because its author login equals the owner login."
}

ael.Assumption("github_checks_permission_before_content") {
    title = "GitHub checks the permission before the content"
    statement = "GitHub answers a write that the token may not make with 403 or 404 even when the body is invalid, and a write that it may make with 422 when the body is empty. Both were observed on 2026-12-26 in GitHub Actions, the 422 for issues: write only; for pull-requests: write it is still to be confirmed with a job token."
    if_broken = "If an invalid body were answered with 422 regardless of the permission, tools would be offered that then fail. If a permitted write were answered differently, tools would be missing or the run would stop."
}

ael.Assumption("no_atomic_pr_create_and_label") {
    title = "No atomic create-and-label for pull requests"
    statement = "GitHub's pull request creation API accepts no label, so labeling is a second request."
    if_broken = "If an atomic operation existed, the label-then-close compensation could be replaced and the unlabeled-PR window removed."
}

# ---------------------------------------------------------------------------
# Decisions
# ---------------------------------------------------------------------------

ael.Decision("owner_exact_match_gate") {
    title = "Owner exact-match gate"
    statement = "Authorize by exact equality between the comment author login and the repository owner login, and reject comments posted through a GitHub App and run attempts started by anyone else. All are checked in the first step of the action, and the comment again in the runner; a condition in the calling workflow is not relied on. Team membership, collaborator permission and author_association are not consulted."
    rationale = "A single exact comparison is the safe-side default recorded in docs/site/docs/dispatcher.md. It deliberately excludes organization-owned repositories for ordinary users. A login match alone also accepts comments that an AI assistant or another GitHub App posts as the owner, so performed_via_github_app must be null. Anyone with write access can re-run an old run, which keeps the original event, so the triggering actor is compared as well."
    rejected_alternatives = {
        author_association_alone = "MEMBER covers any organization member and COLLABORATOR includes read-only collaborators, so it is not a sufficient authorization signal on its own (docs/site/docs/dispatcher.md)."
        team_membership = "Needs an organization members permission that GITHUB_TOKEN is expected to lack, so it would require a dedicated GitHub App token; recorded as an unimplemented design proposal in docs/site/docs/dispatcher.md, not verified."
    }
    motivated_by = [ref.invariant("owner_gate")]
    governs = [ref.component("dispatcher"), ref.component("workflows")]
}

ael.Decision("label_in_issue_request_pr_best_effort_close") {
    title = "Issue label in the create request; PR label best-effort close"
    statement = "Send the Agent Generated label in the issue create request and confirm it in the response. For pull requests, label after creation and try to close the pull request if labeling fails, reporting the failure either way."
    rationale = "docs/site/docs/dispatcher.md records that GitHub's pull request creation API cannot carry a label, so a pull request label needs a second request and cannot be atomic; closing is the best-effort compensation."
    rejected_alternatives = {
        single_request_pull_request_label = "Not available: the pull request creation API does not accept labels (docs/site/docs/dispatcher.md)."
    }
    motivated_by = [ref.invariant("issue_label_confirmed"), ref.invariant("pr_label_failure_reported")]
    governs = [ref.component("github_writes")]
}

ael.Decision("pinned_repo_owned_skills_only") {
    title = "Pinned, repository-owned skills only"
    statement = "Vendor the skill Markdown under agent/skills and load it by exact path; do not interpret any upstream plugin manifest, hook or frontmatter. A caller cannot pass code or skills."
    rationale = "The agent receives untrusted issue content, so the instructions it loads must be fixed, reviewable repository files rather than fetched or path-addressed content (agent/README.md)."
    motivated_by = [ref.invariant("pinned_repo_owned_skills")]
    governs = [ref.component("runner"), ref.component("config")]
}

# ---------------------------------------------------------------------------
# Bindings: ownership
# ---------------------------------------------------------------------------

impl.Bind(ref.component("types")) {
    owns = [impl.glob("agent/src/types.ts")]
    code = [impl.symbol("isIdentifier")]
}

impl.Bind(ref.component("failure")) {
    owns = [impl.glob("agent/src/failure.ts")]
    code = [
        impl.symbol("HarnessError")
        impl.symbol("claudeFailure")
        impl.symbol("describeFailure")
        impl.symbol("reportFailure")
        impl.symbol("safeError")
    ]
}

impl.Bind(ref.component("config")) {
    owns = [
        impl.glob("agent/src/config.ts")
        impl.glob("agent/src/default-config.ts")
    ]
    code = [
        impl.symbol("loadConfig")
        impl.symbol("validateConfig")
    ]
}

impl.Bind(ref.component("github_api")) {
    owns = [
        impl.glob("agent/src/github-api.ts")
        impl.glob("agent/src/reactions.ts")
    ]
    code = [
        impl.symbol("githubRequest")
        impl.symbol("markTriggerComment")
    ]
}

impl.Bind(ref.component("job_permissions")) {
    owns = [impl.glob("agent/src/permissions.ts")]
    code = [
        impl.symbol("probeJobPermissions")
        impl.symbol("requireCommentPermission")
        impl.symbol("splitByPermission")
    ]
}

impl.Bind(ref.component("conversation")) {
    owns = [impl.glob("agent/src/conversation.ts")]
    code = [
        impl.symbol("loadConversation")
        impl.symbol("markResult")
    ]
}

impl.Bind(ref.component("credentials")) {
    owns = [impl.glob("agent/src/credentials.ts")]
    code = [
        impl.symbol("claudeCredential")
        impl.symbol("claudeEnvironment")
        impl.symbol("tokenPattern")
    ]
}

impl.Bind(ref.component("github_tools")) {
    owns = [
        impl.glob("agent/src/github-tools.ts")
        impl.glob("agent/src/generate-mcp-types.ts")
    ]
    code = [
        impl.symbol("createGitHubTools")
        impl.symbol("restrictMcpTools")
    ]
}

impl.Bind(ref.component("github_writes")) {
    owns = [impl.glob("agent/src/github-writes.ts")]
    code = [
        impl.symbol("postIssueComment")
        impl.symbol("labelPullRequest")
    ]
}

impl.Bind(ref.component("proposal")) {
    owns = [impl.glob("agent/src/proposal.ts")]
    code = [
        impl.symbol("checkProposal")
        impl.symbol("resolveTargets")
        impl.symbol("parseProtectedPaths")
    ]
}

impl.Bind(ref.component("writer")) {
    owns = [
        impl.glob("agent/src/write.ts")
        impl.glob("agent/write.ts")
    ]
    code = [impl.symbol("writeProposal")]
}

impl.Bind(ref.component("protocol")) {
    owns = [impl.glob("agent/src/protocol.ts")]
    code = [impl.symbol("repositoryIdentity")]
}

impl.Bind(ref.component("dispatcher")) {
    owns = [
        impl.glob("agent/src/dispatch.ts")
        impl.glob("agent/dispatch.ts")
        impl.glob("agent/src/finish.ts")
        impl.glob("agent/finish.ts")
    ]
    code = [
        impl.symbol("finish")
        impl.symbol("dispatch")
        impl.symbol("resolveSelections")
    ]
}

impl.Bind(ref.component("runner")) {
    owns = [
        impl.glob("agent/src/mastra-runner.ts")
        impl.glob("agent/mastra-runner.ts")
    ]
    code = [
        impl.symbol("runHarness")
        impl.symbol("selectExposedTools")
        impl.symbol("loadPinnedSkills")
        impl.symbol("redactSensitiveOutput")
        impl.symbol("writeRunArtifact")
    ]
}

impl.Bind(ref.component("reviewer_eval")) {
    owns = [impl.glob("agent/eval/*.ts")]
    code = [
        impl.symbol("runCase")
        impl.symbol("scoreAnswer")
    ]
}

impl.Bind(ref.component("workflows")) {
    code = [
        impl.file("action.yml")
        impl.file("write/action.yml")
        impl.file(".github/workflows/implement.yml")
        impl.file(".github/workflows/claude-dispatcher.yml")
        impl.file(".github/workflows/ci.yml")
        impl.file(".github/workflows/dependabot-auto-merge.yml")
        impl.file(".github/dependabot.yml")
    ]
}

# ---------------------------------------------------------------------------
# Bindings: operations
# ---------------------------------------------------------------------------

impl.Bind(ref.component("protocol").operation("parse_command")) { code = [impl.symbol("parseCommand")] }
impl.Bind(ref.component("dispatcher").operation("authorize_comment")) { code = [impl.symbol("isAuthorizedIssueComment")] }
impl.Bind(ref.component("github_writes").operation("create_issue")) { code = [impl.symbol("createIssue")] }
impl.Bind(ref.component("github_writes").operation("create_pull_request")) { code = [impl.symbol("createPullRequest")] }

# ---------------------------------------------------------------------------
# Bindings: verifiers (existing tests under agent/src/*.test.ts)
# Not bindable: the per-role runtime tool exposure test in mastra-execution.test.ts
# uses a template-literal title, which AEL does not index.
# ---------------------------------------------------------------------------

impl.Bind(ref.invariant("owner_gate")) {
    verified_by = [
        impl.symbol("dispatcher_authorization_requires_exact_owner_login_and_repository_identity")
        impl.symbol("only_created_issue_comments_by_the_repository_owner_reach_the_output")
        impl.symbol("an_organization_repository_is_not_triggered_by_an_ordinary_user_comment")
        impl.symbol("every_step_of_the_action_after_the_gate_depends_on_the_role_that_the_gate_selected")
        impl.symbol("a_comment_that_a_github_app_posted_as_the_owner_does_not_reach_the_output")
        impl.symbol("a_run_that_someone_other_than_the_owner_re_ran_does_not_reach_the_output")
        impl.symbol("a_run_that_someone_other_than_the_owner_re_ran_stops_before_any_request")
        impl.symbol("a_comment_whose_author_or_body_differs_on_github_never_reaches_the_sdk")
        impl.symbol("a_comment_posted_through_a_github_app_or_not_confirmed_otherwise_never_reaches_the_sdk")
    ]
}

impl.Bind(ref.invariant("writing_job_is_separate")) {
    verified_by = [
        impl.symbol("implement_yml_keeps_the_model_apart_from_the_permission_to_write")
        impl.symbol("the_job_that_writes_gets_no_claude_credential_and_runs_node_js_alone")
        impl.symbol("the_job_that_writes_runs_on_node_js_alone_and_refuses_a_comment_of_anyone_else")
        impl.symbol("the_writing_job_checks_the_owner_the_attempt_the_role_and_the_comment_again_before_any_write")
        impl.symbol("with_a_job_that_writes_implementation_leaves_a_proposal_unless_a_limit_stops_the_run")
    ]
}

impl.Bind(ref.invariant("only_own_claude_branches")) {
    verified_by = [
        impl.symbol("a_proposal_becomes_one_commit_on_a_new_branch_and_a_labeled_draft_pull_request")
        impl.symbol("a_proposal_that_changes_nothing_creates_no_branch")
        impl.symbol("when_the_pull_request_fails_only_the_branch_of_this_run_is_deleted")
        impl.symbol("a_proposal_on_a_pull_request_of_this_job_adds_one_commit_to_its_branch_without_force")
        impl.symbol("a_pull_request_that_breaks_any_condition_is_not_updated")
        impl.symbol("when_moving_the_branch_fails_the_owner_learns_whether_the_pull_request_changed")
        impl.symbol("on_a_pull_request_propose_changes_rests_on_the_head_and_refuses_one_that_cannot_be_updated")
    ]
}

impl.Bind(ref.invariant("proposal_is_checked_as_a_whole")) {
    verified_by = [
        impl.symbol("a_proposal_is_refused_as_a_whole_when_one_file_breaks_a_rule")
        impl.symbol("the_size_the_text_and_the_base_of_a_proposal_are_limited")
        impl.symbol("text_in_the_format_of_a_token_is_refused_anywhere_in_a_proposal_every_time")
        impl.symbol("protected_paths_only_narrow_the_rules_and_an_unclear_entry_is_an_error")
        impl.symbol("a_proposal_that_breaks_any_rule_writes_nothing_but_the_comment_that_says_so")
        impl.symbol("a_proposal_file_that_is_a_symlink_is_not_read")
        impl.symbol("both_jobs_use_the_same_protected_paths_and_proposal")
        impl.symbol("propose_changes_writes_nothing_wants_existing_files_read_first_and_forgets_a_refused_proposal")
    ]
}

impl.Bind(ref.invariant("strict_command_grammar")) {
    verified_by = [
        impl.symbol("rejects_malformed_duplicate_or_shell_like_selection_values")
        impl.symbol("parses_a_role_command_and_preserves_its_instruction_as_data")
    ]
}

impl.Bind(ref.invariant("dispatch_output_is_role_only")) {
    verified_by = [
        impl.symbol("dispatcher_writes_only_the_resolved_role_to_github_output")
        impl.symbol("instruction_text_never_reaches_the_output_regardless_of_its_content")
        impl.symbol("every_supported_role_is_written_as_a_single_fixed_output_line")
        impl.symbol("shell_steps_never_interpolate_expressions_or_untrusted_event_text")
    ]
}

impl.Bind(ref.invariant("configured_selections_only")) {
    verified_by = [
        impl.symbol("resolves_only_configured_stack_and_mcp_selections")
        impl.symbol("unknown_stack_or_mcp_selections_fail_the_dispatcher_without_any_output")
        impl.symbol("invalid_action_inputs_fail_without_repeating_their_value")
    ]
}

impl.Bind(ref.invariant("gate_needs_no_packages")) {
    verified_by = [
        impl.symbol("the_gate_and_the_last_step_run_on_node_js_alone_before_any_package_is_installed")
        impl.symbol("shell_steps_never_interpolate_expressions_or_untrusted_event_text")
    ]
}

impl.Bind(ref.invariant("mcp_allowlist_matches_defined_tools")) {
    verified_by = [
        impl.symbol("the_mcp_allowlist_and_the_tool_vocabulary_equal_the_tools_defined_by_the_github_mcp_server")
        impl.symbol("rejects_names_missing_from_the_actual_mcp_tool_definitions")
        impl.symbol("exposes_only_registered_tools_allowed_by_the_role_and_server_with_deny_taking_priority")
    ]
}

impl.Bind(ref.invariant("pinned_repo_owned_skills")) {
    verified_by = [
        impl.symbol("always_loads_the_pinned_local_pstack_skill")
        impl.symbol("requires_the_pinned_local_pstack_skill")
        impl.symbol("loads_skills_only_from_the_repository_skills_directory_in_configured_order")
        impl.symbol("rejects_skills_that_are_not_present_in_the_repository_skills_directory")
        impl.symbol("rejects_skill_identifiers_that_could_address_paths_outside_the_skills_directory")
        impl.symbol("rejects_a_skill_that_resolves_outside_the_skills_directory_through_a_symlink")
        impl.symbol("the_skills_directory_contains_exactly_the_configured_skills_and_their_license")
    ]
}

impl.Bind(ref.invariant("action_uses_only_its_own_files")) {
    verified_by = [
        impl.symbol("the_action_runs_its_own_files_and_never_the_caller_s")
        impl.symbol("only_the_agent_step_of_the_action_receives_the_claude_credential")
        impl.symbol("actions_lock_covers_every_action_including_the_ones_inside_the_action_itself")
        impl.symbol("the_harness_root_comes_from_the_module_location_never_from_the_caller_s_workspace")
    ]
}

impl.Bind(ref.invariant("tools_fit_role_and_job_permissions")) {
    verified_by = [
        impl.symbol("every_write_is_tried_with_an_empty_body_so_that_it_can_create_nothing")
        impl.symbol("any_answer_other_than_the_expected_one_counts_as_not_granted")
        impl.symbol("for_every_combination_of_permissions_a_tool_is_usable_only_when_all_it_needs_is_granted")
        impl.symbol("permissions_that_the_job_does_not_grant_remove_tools_and_are_named_in_the_result_comment")
        impl.symbol("a_job_that_may_not_post_the_result_stops_before_the_sdk_and_says_why")
    ]
}

impl.Bind(ref.invariant("earlier_comments_are_selected")) {
    verified_by = [
        impl.symbol("only_comments_of_the_owner_and_marked_results_of_the_harness_are_passed_on")
        impl.symbol("the_triggering_comment_and_later_comments_are_not_passed_on")
        impl.symbol("an_edited_comment_is_left_out_and_the_model_is_told")
        impl.symbol("the_limits_keep_the_newest_comments_in_order_and_the_model_is_told")
        impl.symbol("a_long_issue_is_read_from_its_last_page_within_the_page_limit")
        impl.symbol("earlier_comments_reach_the_prompt_as_untrusted_data_and_a_posted_result_is_recognized_in_the_next_run")
        impl.symbol("a_run_whose_earlier_comments_cannot_be_read_stops_before_the_sdk_and_says_why")
        impl.symbol("names_a_source_issue_only_for_a_pull_request_that_the_writing_job_of_this_repository_made")
        impl.symbol("the_source_issue_is_passed_on_under_the_same_rules_without_comments_after_the_trigger")
        impl.symbol("the_pull_request_and_its_source_issue_share_the_limits_and_the_pull_request_comes_first")
        impl.symbol("a_source_issue_that_cannot_be_read_does_not_stop_the_run_and_the_model_is_told")
        impl.symbol("a_pull_request_that_the_writing_job_made_brings_its_source_issue_into_the_prompt")
    ]
}

impl.Bind(ref.invariant("one_claude_credential")) {
    verified_by = [
        impl.symbol("the_claude_process_gets_exactly_one_credential_and_no_other_setting_of_the_calling_job")
        impl.symbol("a_missing_credential_is_reported_before_any_request")
        impl.symbol("a_selection_or_an_input_that_the_gate_rejects_marks_the_comment_as_failed")
    ]
}

impl.Bind(ref.invariant("own_workflow_permissions")) {
    verified_by = [impl.symbol("the_harness_s_own_workflow_is_the_file_a_caller_has_with_the_least_permissions")]
}

impl.Bind(ref.invariant("trigger_marks_never_decide_the_run")) {
    verified_by = [
        impl.symbol("the_gate_marks_the_comment_that_it_lets_through_as_started")
        impl.symbol("a_selection_or_an_input_that_the_gate_rejects_marks_the_comment_as_failed")
        impl.symbol("a_comment_that_the_gate_skips_gets_no_reaction")
        impl.symbol("the_last_step_marks_success_only_when_the_agent_step_succeeded")
        impl.symbol("a_failing_reaction_is_logged_and_changes_no_result")
    ]
}

impl.Bind(ref.invariant("ci_is_unprivileged")) {
    verified_by = [
        impl.symbol("ci_stays_read_only_secret_free_and_apart_from_the_privileged_workflows")
        impl.symbol("shell_steps_never_interpolate_expressions_or_untrusted_event_text")
    ]
}

impl.Bind(ref.invariant("auto_merge_is_limited")) {
    verified_by = [
        impl.symbol("auto_merge_takes_only_npm_security_fixes_and_listed_minor_and_patch_updates_and_runs_no_pull_request_code")
    ]
}

impl.Bind(ref.invariant("issue_label_confirmed")) {
    verified_by = [
        impl.symbol("creates_the_agent_generated_label_if_absent_and_sends_it_in_the_issue_create_request")
        impl.symbol("handles_a_concurrent_label_creation_422_by_confirming_the_label_exists")
        impl.symbol("rejects_an_issue_whose_response_does_not_confirm_the_label")
    ]
}

impl.Bind(ref.invariant("pr_label_failure_reported")) {
    verified_by = [
        impl.symbol("closes_a_newly_created_pr_if_assigning_its_label_fails")
        impl.symbol("reports_the_label_failure_even_when_closing_the_unlabeled_pr_also_fails")
        impl.symbol("when_the_label_fails_the_pull_request_is_closed_and_its_branch_is_named")
    ]
}

impl.Bind(ref.invariant("run_metadata_excludes_sensitive_text")) {
    verified_by = [
        impl.symbol("metadata_artifacts_contain_no_prompts_or_model_output")
        impl.symbol("redacts_exact_runtime_secrets_and_known_token_formats")
        impl.symbol("a_run_stopped_by_a_limit_posts_its_redacted_text_as_unfinished_and_still_fails")
    ]
}

impl.Bind(ref.invariant("published_failure_reasons_are_safe")) {
    verified_by = [
        impl.symbol("sdk_failures_name_a_known_code_and_never_repeat_sdk_text")
        impl.symbol("an_unexpected_step_error_is_replaced_before_mastra_logs_it")
        impl.symbol("a_published_failure_reason_is_one_annotation_line_and_hides_unknown_errors")
        impl.symbol("a_rejected_credential_fails_the_run_posts_nothing_and_leaks_nothing_to_the_log_or_summary")
    ]
}
