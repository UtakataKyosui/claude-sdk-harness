import { appendFile, readFile } from "node:fs/promises";
import { loadConfig, validateConfig } from "./config.ts";
import { checkCredentialCount } from "./credentials.ts";
import { HarnessError } from "./failure.ts";
import { githubRequest, type Fetcher } from "./github-api.ts";
import { parseCommand, repositoryIdentity } from "./protocol.ts";
import { markTriggerComment } from "./reactions.ts";
import type { GitHubComment, HarnessConfig, IssueCommentEvent } from "./types.ts";

export async function dispatch(
  env: NodeJS.ProcessEnv = process.env,
  readEvent: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
  writeOutput: (path: string, value: string) => Promise<void> = (path, value) =>
    appendFile(path, value, { encoding: "utf8", mode: 0o600 }),
  fetcher: Fetcher = fetch
): Promise<string | null> {
  const eventPath = env.GITHUB_EVENT_PATH;
  const outputPath = env.GITHUB_OUTPUT;
  const repository = env.GITHUB_REPOSITORY;
  const owner = env.GITHUB_REPOSITORY_OWNER;
  const triggeringActor = env.GITHUB_TRIGGERING_ACTOR;
  if (!eventPath || !outputPath || !repository || !owner || !triggeringActor) {
    throw new HarnessError("Required GitHub Actions environment is missing");
  }

  if (env.GITHUB_EVENT_NAME !== "issue_comment") return null;

  const event = await readIssueCommentEvent(eventPath, readEvent);
  if (!isAuthorizedIssueComment(event, repository, owner, triggeringActor)) return null;
  const command = parseCommand(event.comment.body);
  if (!command) return null;

  // The owner check has passed, so a mark can only land on the owner's own comment.
  const mark = async (state: "started" | "failed") => {
    if (env.GITHUB_TOKEN) await markTriggerComment(env.GITHUB_TOKEN, repository, event.comment.id, state, fetcher);
  };
  try {
    const config = loadConfig(env);
    // Another job of the calling workflow may handle this role.
    if (!config.roles[command.role]) return null;
    resolveSelections(config, command.stack, command.mcps);
    if (env.HARNESS_HAS_OAUTH_TOKEN !== undefined || env.HARNESS_HAS_API_KEY !== undefined) {
      checkCredentialCount(env.HARNESS_HAS_OAUTH_TOKEN === "true", env.HARNESS_HAS_API_KEY === "true");
    }
  } catch (error) {
    await mark("failed");
    throw error;
  }
  await mark("started");

  await writeOutput(outputPath, `role=${command.role}\n`);
  return command.role;
}

export async function readIssueCommentEvent(
  path: string,
  readEvent: (path: string) => Promise<string>
): Promise<IssueCommentEvent> {
  try {
    return JSON.parse(await readEvent(path)) as IssueCommentEvent;
  } catch {
    throw new HarnessError("GitHub event payload is invalid");
  }
}

export function isAuthorizedIssueComment(
  event: IssueCommentEvent,
  repository: string,
  owner: string,
  // The user who started this attempt. A re-run keeps the original event, so only this names who re-ran it.
  triggeringActor: string
): boolean {
  return triggeringActor === owner &&
    event.action === "created" &&
    event.comment?.user?.login === owner &&
    // Set when a GitHub App (for example an AI assistant) posted on the owner's behalf.
    event.comment.performed_via_github_app == null &&
    Number.isSafeInteger(event.comment?.id) && event.comment.id > 0 &&
    Number.isSafeInteger(event.issue?.number) && event.issue.number > 0 &&
    event.repository?.owner?.login === owner &&
    event.repository?.full_name === repository &&
    repositoryIdentity(repository, owner);
}

/** Fetches the comment again: the event could be old, and only the API states that no GitHub App posted it. */
export async function verifyTriggerComment(
  token: string,
  repository: string,
  owner: string,
  event: IssueCommentEvent,
  fetcher: Fetcher
): Promise<GitHubComment> {
  const comment = await githubRequest<GitHubComment>(
    token, repository, `/issues/comments/${event.comment.id}`, { method: "GET" }, fetcher
  );
  if (comment.id !== event.comment.id || comment.user?.login !== owner ||
      comment.body !== event.comment.body) {
    throw new HarnessError("The triggering comment could not be verified");
  }
  // Fail closed: the API returns null for a comment that no GitHub App posted.
  if (comment.performed_via_github_app !== null) {
    throw new HarnessError("The triggering comment was not confirmed as posted without a GitHub App");
  }
  return comment;
}

export function resolveSelections(
  config: HarnessConfig,
  stack: string,
  mcps: readonly string[]
): { stack: HarnessConfig["skills"][string]; mcps: HarnessConfig["mcps"][string][] } {
  validateConfig(config);
  const selectedStack = Object.hasOwn(config.skills, stack) ? config.skills[stack] : undefined;
  if (!selectedStack) throw new HarnessError("Requested stack is not configured");
  if (!mcps.length || new Set(mcps).size !== mcps.length) {
    throw new HarnessError("At least one unique MCP must be selected");
  }
  const selectedMcps = mcps.map((mcp) => {
    const selected = config.mcps[mcp];
    if (!selected || mcp !== "github") throw new HarnessError("Requested MCP is not configured");
    return selected;
  });
  return { stack: selectedStack, mcps: selectedMcps };
}
