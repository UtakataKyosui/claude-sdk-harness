import { HarnessError } from "./failure.ts";
import { githubStatus, type Fetcher } from "./github-api.ts";
import type { GitHubToolName } from "./types.ts";

/** What a tool needs from the `permissions:` of the calling job. */
export type JobPermission = "contents: read" | "issues: write" | "pull-requests: read" | "pull-requests: write";

export const toolPermissions: Record<GitHubToolName, readonly JobPermission[]> = {
  read_file: ["contents: read"],
  search_code: ["contents: read"],
  read_pull_request_changes: ["pull-requests: read"],
  create_issue: ["issues: write"],
  create_pull_request: ["contents: read", "pull-requests: write"],
  propose_changes: ["contents: read"]
};

/**
 * GitHub offers no way to list the permissions of a job token, so each needed one is tried. A write is
 * tried with an empty body: GitHub refuses it as invalid (422) when the token may write, and as forbidden
 * when it may not. Nothing is created either way. Any other answer counts as not granted.
 */
export async function probeJobPermissions(
  token: string,
  repository: string,
  needed: ReadonlySet<JobPermission>,
  triggeringPullRequest: number | undefined,
  fetcher: Fetcher
): Promise<Set<JobPermission>> {
  const probes: Record<JobPermission, () => Promise<boolean>> = {
    "contents: read": () => canRead("/commits?per_page=1"),
    "issues: write": () => canWrite("/issues"),
    "pull-requests: read": async () =>
      triggeringPullRequest !== undefined && await canRead(`/pulls/${triggeringPullRequest}/files?per_page=1`),
    "pull-requests: write": () => canWrite("/pulls")
  };
  const canRead = async (path: string) => await githubStatus(token, repository, path, "GET", fetcher) === 200;
  const canWrite = async (path: string) => await githubStatus(token, repository, path, "POST", fetcher) === 422;

  const granted = await Promise.all([...needed].map(async (permission) =>
    await probes[permission]() ? permission : undefined));
  return new Set(granted.filter((permission) => permission !== undefined));
}

/** The result comment is the only output of a run, so a run that could not post one must not start. */
export async function requireCommentPermission(
  token: string,
  repository: string,
  issueNumber: number,
  fetcher: Fetcher
): Promise<void> {
  const status = await githubStatus(token, repository, `/issues/${issueNumber}/comments`, "POST", fetcher);
  if (status === 422) return;
  throw new HarnessError(status === 403 || status === 404
    ? "The job may not post the result comment; add `issues: write` to the permissions of the calling job"
    : `The permission to post the result comment could not be confirmed (${status ?? "no answer"})`);
}

/** Splits the tools of a role by whether the job grants what they need. */
export function splitByPermission(
  tools: readonly GitHubToolName[],
  granted: ReadonlySet<JobPermission>
): { usable: GitHubToolName[]; missing: Map<JobPermission, GitHubToolName[]> } {
  const usable: GitHubToolName[] = [];
  const missing = new Map<JobPermission, GitHubToolName[]>();
  for (const tool of tools) {
    const lacking = toolPermissions[tool].filter((permission) => !granted.has(permission));
    if (!lacking.length) usable.push(tool);
    for (const permission of lacking) missing.set(permission, [...missing.get(permission) ?? [], tool]);
  }
  return { usable, missing };
}

/** A note for the result comment about tools that the job does not allow, or an empty string. */
export function missingPermissionNote(missing: ReadonlyMap<JobPermission, readonly GitHubToolName[]>): string {
  if (!missing.size) return "";
  return [
    "",
    "",
    "---",
    "このジョブに許可されていない権限があるため、次の道具は使っていません。",
    "",
    ...[...missing].map(([permission, tools]) =>
      `- \`${permission}\` がない: ${tools.map((tool) => `\`${tool}\``).join("、")}`)
  ].join("\n");
}
