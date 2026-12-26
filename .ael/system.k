# Machine-checked architecture for the Claude Agent SDK harness.
# Scope: the TypeScript runtime under .github/agent, agent.config.ts, and the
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

ael.Component("github_tools") {
    title = "GitHub MCP tools"
    statement = "The GitHub API tools offered to the agent (file read, code search, issue and pull request creation, PR change read), the Agent Generated label handling, the comment and reaction calls of the runner, and the role and server allowlist filter."
    uses = [
        ael.Use(ref.component("types")) { purpose = "Uses the tool name and MCP policy types." }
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
        ref.invariant("issue_label_confirmed")
        ref.invariant("pr_label_failure_reported")
        ref.invariant("trigger_marks_never_decide_the_run")
    ]
}

ael.Component("config") {
    title = "Configuration"
    statement = "Loads agent.config.ts (or the bundled default) and validates roles, skill profiles and MCP allowlists against the fixed tool vocabulary."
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
    statement = "Reads the issue_comment event, applies the owner gate, parses the command, validates the selection against the config, and writes only the role name to GITHUB_OUTPUT."
    uses = [
        ael.Use(ref.component("protocol")) { purpose = "Parses the comment command and checks repository identity." }
        ael.Use(ref.component("config")) { purpose = "Loads and validates the configuration that selections are resolved against." }
        ael.Use(ref.component("types")) { purpose = "Uses the event and config types." }
        ael.Use(ref.component("failure")) { purpose = "Raises HarnessError and reports the failure reason." }
    ]
    forbids = [
        ael.Forbid(ref.component("runner")) {
            reason = "The dispatcher job runs with read-only permissions (asserted by workflows.test.ts) and must not load the agent execution path, whose packages are not installed in that job."
        }
        ael.Forbid(ref.component("github_tools")) {
            reason = "The dispatcher must not reach the GitHub write tools, and github_tools loads the Claude Agent SDK, which is not installed in that job."
        }
    ]
    preserves = [
        ref.invariant("owner_gate")
        ref.invariant("dispatch_output_is_role_only")
        ref.invariant("configured_selections_only")
        ref.invariant("gate_needs_no_packages")
    ]
}

ael.Component("runner") {
    title = "Runner"
    statement = "Re-verifies the event, loads the pinned skills, exposes the allowed GitHub tools to the Claude Agent SDK through a Mastra workflow, marks the triggering comment, posts the result comment, and writes sanitized run metadata."
    uses = [
        ael.Use(ref.component("dispatcher")) { purpose = "Reuses isAuthorizedIssueComment and resolveSelections for its re-check." }
        ael.Use(ref.component("protocol")) { purpose = "Re-parses the command from the fetched comment." }
        ael.Use(ref.component("config")) { purpose = "Loads and validates the configuration." }
        ael.Use(ref.component("github_tools")) { purpose = "Builds the MCP tools, posts the result comment and marks the triggering comment." }
        ael.Use(ref.component("types")) { purpose = "Uses the config, event and GitHub response types." }
        ael.Use(ref.component("failure")) { purpose = "Replaces SDK and dependency errors with publishable ones and reports the reason." }
    ]
    preserves = [
        ref.invariant("owner_gate")
        ref.invariant("published_failure_reasons_are_safe")
        ref.invariant("pinned_repo_owned_skills")
        ref.invariant("mcp_allowlist_matches_defined_tools")
        ref.invariant("run_metadata_excludes_sensitive_text")
        ref.invariant("trigger_marks_never_decide_the_run")
    ]
}

ael.Component("workflows") {
    title = "Workflows"
    statement = "claude-dispatcher.yml and the five claude-role-*.yml workflows: the event trigger, the owner condition on every job, and per-role GITHUB_TOKEN permissions. ci.yml: the checks that run on pull requests and on pushes to main, without the agent. YAML is not a language AEL parses, so these files are bound as whole-file anchors and constrained only by tests."
    preserves = [
        ref.invariant("owner_gate")
        ref.invariant("dispatch_output_is_role_only")
        ref.invariant("contents_permission_by_role")
        ref.invariant("ci_is_unprivileged")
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

ael.Operation(ref.component("github_tools"), "create_issue") {
    title = "Create issue"
    statement = "Ensures the Agent Generated label exists, sends it in the create request, and checks that the response carries it."
    effects = ["io"]
    errors = {
        label_unconfirmed = "The issue already exists but the response lacks the label: the call fails and the issue is not undone."
    }
    preserves = [ref.invariant("issue_label_confirmed")]
}

ael.Operation(ref.component("github_tools"), "create_pull_request") {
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
    statement = "Only a created issue_comment event whose author login exactly equals the repository owner login, that was not posted through a GitHub App (performed_via_github_app is null), in the running repository, and only in a run attempt that the owner started (github.triggering_actor equals the owner), can select a role. The workflow job conditions and the dispatcher code both enforce it. The runner fetches the comment again before the model call and rejects a changed author or body, and any response that does not state performed_via_github_app as null. A comment posted with the owner's own token, an OAuth app or the gh CLI is indistinguishable from the owner's and passes. An organization-owned repository therefore cannot be started by an ordinary user comment."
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
    statement = "GITHUB_OUTPUT receives exactly one line naming a fixed role. Instruction text never reaches an output, and workflow shell steps never interpolate expressions or untrusted event text."
    scope = [ref.component("dispatcher"), ref.component("workflows")]
}

ael.Invariant("configured_selections_only") {
    category = "security"
    title = "Configured selections only"
    statement = "A stack or MCP that agent.config.ts does not define fails the dispatcher without writing any output."
    scope = [ref.component("dispatcher")]
}

ael.Invariant("gate_needs_no_packages") {
    category = "security"
    title = "Gate runs before any package"
    statement = "The dispatcher runs on Node.js alone: its import graph contains no installed package, and its job installs none. Nothing is therefore downloaded or executed from the registry before the comment has been checked."
    scope = [ref.component("dispatcher"), ref.component("config"), ref.component("workflows")]
}

ael.Invariant("mcp_allowlist_matches_defined_tools") {
    category = "safety"
    title = "MCP allowlist equals defined tools"
    statement = "Every tool name in agent.config.ts is a tool defined by the github MCP server. A role gets only tools that both the role and the server allow, and deny_tools wins."
    scope = [ref.component("config"), ref.component("github_tools"), ref.component("runner")]
}

ael.Invariant("pinned_repo_owned_skills") {
    category = "security"
    title = "Pinned repository-owned skills"
    statement = "Skills load only from .github/agent/skills/<name>/SKILL.md in this repository. The resolved path must be exactly that file (symlinks rejected), the pstack profile is always loaded, and a configured skill that is missing fails the run."
    scope = [ref.component("config"), ref.component("runner")]
}

ael.Invariant("contents_permission_by_role") {
    category = "security"
    title = "Contents permission by role"
    statement = "Each role workflow declares exactly contents, issues and pull-requests permissions. contents is read for the reviewer role and write for the other four roles, and every role covers the permissions its configured tools need."
    scope = [ref.component("workflows")]
}

ael.Invariant("trigger_marks_never_decide_the_run") {
    category = "consistency"
    title = "Trigger comment marks"
    statement = "The runner reacts to the triggering comment only after the owner gate has passed: eyes when it starts, +1 after the result comment is posted, confused when the run ends with an error. A reaction that GitHub refuses or does not answer is logged and changes neither the result nor the reported error."
    scope = [ref.component("runner"), ref.component("github_tools")]
}

ael.Invariant("ci_is_unprivileged") {
    category = "security"
    title = "CI is unprivileged"
    statement = "A workflow that does not run the agent starts only on pull_request or push, has contents: read as its only permission, uses no secret, keeps no git credentials, runs only on GitHub-hosted runners, and neither restores nor saves an Actions cache. Code from a pull request therefore cannot reach the owner's Claude token, write to the repository, or leave a cache that a privileged workflow restores."
    scope = [ref.component("workflows")]
}

ael.Invariant("issue_label_confirmed") {
    category = "consistency"
    title = "Issue label sent and confirmed"
    statement = "The Agent Generated label is ensured, included in the issue create request, and confirmed in the response, because GitHub silently drops labels the caller may not set. A concurrent 422 on label creation is resolved by confirming the label exists."
    scope = [ref.component("github_tools")]
    assumes = [ref.assumption("github_drops_unsettable_labels")]
}

ael.Invariant("pr_label_failure_reported") {
    category = "consistency"
    title = "PR label failure is reported"
    statement = "If labeling a created pull request fails, the failure is returned whether or not the best-effort close succeeds. The guarantee is not atomic: an unlabeled open pull request can remain."
    scope = [ref.component("github_tools")]
    assumes = [ref.assumption("no_atomic_pr_create_and_label")]
}

ael.Invariant("run_metadata_excludes_sensitive_text") {
    category = "security"
    title = "Run metadata excludes sensitive text"
    statement = "Run metadata artifacts contain no prompt or model output, and the posted result redacts exact runtime secrets and known token formats."
    scope = [ref.component("runner")]
}

ael.Invariant("published_failure_reasons_are_safe") {
    category = "security"
    title = "Published failure reasons are safe"
    statement = "The log annotation and the step summary show only a HarnessError message, built from fixed text, configured identifiers, environment variable names and numeric codes. SDK text and unexpected errors are replaced, so no token, comment text or model output reaches the public log."
    scope = [ref.component("failure"), ref.component("runner")]
}

# ---------------------------------------------------------------------------
# Assumptions (documented in .github/agent/README.md and docs/site/docs/dispatcher.md)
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
    statement = "Authorize by exact equality between the comment author login and the repository owner login, and reject comments posted through a GitHub App and run attempts started by anyone else. All are checked in every workflow job condition and again in code. Team membership, collaborator permission and author_association are not consulted."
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
    governs = [ref.component("github_tools")]
}

ael.Decision("pinned_repo_owned_skills_only") {
    title = "Pinned, repository-owned skills only"
    statement = "Vendor the skill Markdown under .github/agent/skills and load it by exact path; do not interpret any upstream plugin manifest, hook or frontmatter. Trusted callbacks go through the repository-owned top-level hooks setting."
    rationale = "The agent receives untrusted issue content, so the instructions it loads must be fixed, reviewable repository files rather than fetched or path-addressed content (.github/agent/README.md)."
    motivated_by = [ref.invariant("pinned_repo_owned_skills")]
    governs = [ref.component("runner"), ref.component("config")]
}

# ---------------------------------------------------------------------------
# Bindings: ownership
# ---------------------------------------------------------------------------

impl.Bind(ref.component("types")) {
    owns = [impl.glob(".github/agent/src/types.ts")]
    code = [impl.symbol("isIdentifier")]
}

impl.Bind(ref.component("failure")) {
    owns = [impl.glob(".github/agent/src/failure.ts")]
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
        impl.glob(".github/agent/src/config.ts")
        impl.glob(".github/agent/src/default-config.ts")
        impl.glob("agent.config.ts")
    ]
    code = [
        impl.symbol("loadConfig")
        impl.symbol("validateConfig")
    ]
}

impl.Bind(ref.component("github_tools")) {
    owns = [
        impl.glob(".github/agent/src/github-tools.ts")
        impl.glob(".github/agent/src/generate-mcp-types.ts")
    ]
    code = [
        impl.symbol("createGitHubTools")
        impl.symbol("restrictMcpTools")
    ]
}

impl.Bind(ref.component("protocol")) {
    owns = [impl.glob(".github/agent/src/protocol.ts")]
    code = [impl.symbol("repositoryIdentity")]
}

impl.Bind(ref.component("dispatcher")) {
    owns = [
        impl.glob(".github/agent/src/dispatch.ts")
        impl.glob(".github/agent/dispatch.ts")
    ]
    code = [
        impl.symbol("dispatch")
        impl.symbol("resolveSelections")
    ]
}

impl.Bind(ref.component("runner")) {
    owns = [
        impl.glob(".github/agent/src/mastra-runner.ts")
        impl.glob(".github/agent/mastra-runner.ts")
    ]
    code = [
        impl.symbol("runHarness")
        impl.symbol("selectExposedTools")
        impl.symbol("loadPinnedSkills")
        impl.symbol("redactSensitiveOutput")
        impl.symbol("writeRunArtifact")
    ]
}

impl.Bind(ref.component("workflows")) {
    code = [
        impl.file(".github/workflows/claude-dispatcher.yml")
        impl.file(".github/workflows/claude-role-implementation.yml")
        impl.file(".github/workflows/claude-role-reviewer.yml")
        impl.file(".github/workflows/claude-role-designer.yml")
        impl.file(".github/workflows/claude-role-architect.yml")
        impl.file(".github/workflows/claude-role-maintainer.yml")
        impl.file(".github/workflows/ci.yml")
    ]
}

# ---------------------------------------------------------------------------
# Bindings: operations
# ---------------------------------------------------------------------------

impl.Bind(ref.component("protocol").operation("parse_command")) { code = [impl.symbol("parseCommand")] }
impl.Bind(ref.component("dispatcher").operation("authorize_comment")) { code = [impl.symbol("isAuthorizedIssueComment")] }
impl.Bind(ref.component("github_tools").operation("create_issue")) { code = [impl.symbol("createIssue")] }
impl.Bind(ref.component("github_tools").operation("create_pull_request")) { code = [impl.symbol("createPullRequest")] }

# ---------------------------------------------------------------------------
# Bindings: verifiers (existing tests under .github/agent/src/*.test.ts)
# Not bindable: the per-role runtime tool exposure test in mastra-execution.test.ts
# uses a template-literal title, which AEL does not index.
# ---------------------------------------------------------------------------

impl.Bind(ref.invariant("owner_gate")) {
    verified_by = [
        impl.symbol("dispatcher_authorization_requires_exact_owner_login_and_repository_identity")
        impl.symbol("only_created_issue_comments_by_the_repository_owner_reach_the_output")
        impl.symbol("an_organization_repository_is_not_triggered_by_an_ordinary_user_comment")
        impl.symbol("every_job_that_can_run_the_agent_is_gated_on_an_owner_authored_created_issue_comment")
        impl.symbol("configured_roles_role_workflows_and_dispatcher_jobs_are_the_same_five_roles")
        impl.symbol("a_comment_that_a_github_app_posted_as_the_owner_does_not_reach_the_output")
        impl.symbol("a_run_that_someone_other_than_the_owner_re_ran_does_not_reach_the_output")
        impl.symbol("a_run_that_someone_other_than_the_owner_re_ran_stops_before_any_request")
        impl.symbol("a_comment_whose_author_or_body_differs_on_github_never_reaches_the_sdk")
        impl.symbol("a_comment_posted_through_a_github_app_or_not_confirmed_otherwise_never_reaches_the_sdk")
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
        impl.symbol("workflow_shell_steps_never_interpolate_expressions_or_untrusted_event_text")
    ]
}

impl.Bind(ref.invariant("configured_selections_only")) {
    verified_by = [
        impl.symbol("resolves_only_configured_stack_and_mcp_selections")
        impl.symbol("unknown_stack_or_mcp_selections_fail_the_dispatcher_without_any_output")
    ]
}

impl.Bind(ref.invariant("gate_needs_no_packages")) {
    verified_by = [
        impl.symbol("the_dispatcher_runs_on_node_js_alone_before_any_package_is_installed")
        impl.symbol("workflow_shell_steps_never_interpolate_expressions_or_untrusted_event_text")
    ]
}

impl.Bind(ref.invariant("mcp_allowlist_matches_defined_tools")) {
    verified_by = [
        impl.symbol("agent_config_ts_mcp_allowlist_equals_the_tools_defined_by_the_github_mcp_server")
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

impl.Bind(ref.invariant("contents_permission_by_role")) {
    verified_by = [
        impl.symbol("role_workflow_permissions_cover_the_configured_tools_and_pin_contents_access")
        impl.symbol("configured_roles_role_workflows_and_dispatcher_jobs_are_the_same_five_roles")
    ]
}

impl.Bind(ref.invariant("trigger_marks_never_decide_the_run")) {
    verified_by = [
        impl.symbol("the_trigger_comment_is_marked_when_the_run_starts_and_after_the_result_is_posted")
        impl.symbol("a_failed_run_or_a_failed_result_comment_marks_the_trigger_comment_as_failed")
        impl.symbol("a_comment_that_does_not_pass_the_owner_gate_gets_no_reaction")
        impl.symbol("a_failing_reaction_changes_neither_the_result_nor_the_reported_error")
    ]
}

impl.Bind(ref.invariant("ci_is_unprivileged")) {
    verified_by = [
        impl.symbol("ci_stays_read_only_secret_free_and_apart_from_the_privileged_workflows")
        impl.symbol("workflow_shell_steps_never_interpolate_expressions_or_untrusted_event_text")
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
    ]
}

impl.Bind(ref.invariant("run_metadata_excludes_sensitive_text")) {
    verified_by = [
        impl.symbol("metadata_artifacts_contain_no_prompts_or_model_output")
        impl.symbol("redacts_exact_runtime_secrets_and_known_token_formats")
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
