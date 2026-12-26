import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadConfig, repositoryRoot, validateConfig } from "./config.js";
import { HarnessError, reportFailure } from "./failure.js";
import { parseCommand, repositoryIdentity } from "./protocol.js";
import type { HarnessConfig, IssueCommentEvent } from "./types.js";

export async function dispatch(
  env: NodeJS.ProcessEnv = process.env,
  readEvent: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
  writeOutput: (path: string, value: string) => Promise<void> = (path, value) =>
    appendFile(path, value, { encoding: "utf8", mode: 0o600 })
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

  let event: IssueCommentEvent;
  try {
    event = JSON.parse(await readEvent(eventPath)) as IssueCommentEvent;
  } catch {
    throw new HarnessError("GitHub event payload is invalid");
  }

  if (!isAuthorizedIssueComment(event, repository, owner, triggeringActor)) return null;
  const command = parseCommand(event.comment.body);
  if (!command) return null;

  const configRoot = env.GITHUB_WORKSPACE ? resolve(env.GITHUB_WORKSPACE) : repositoryRoot();
  const config = await loadConfig(configRoot);
  validateConfig(config);
  if (!config.roles[command.role]) return null;
  resolveSelections(config, command.stack, command.mcps);

  await writeOutput(outputPath, `role=${command.role}\n`);
  return command.role;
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

async function main(): Promise<void> {
  const role = await dispatch();
  if (role) console.log(`Dispatched configured role: ${role}`);
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  main().catch((error: unknown) => {
    reportFailure("Dispatcher failed", error);
    process.exitCode = 1;
  });
}
