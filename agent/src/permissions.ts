import { HarnessError } from "./failure.ts";
import { githubStatus, type Fetcher } from "./github-api.ts";
import type { GitHubToolName } from "./types.ts";

/** What a tool needs from the `permissions:` of the calling job. */
export type JobPermission = "contents: read" | "issues: write" | "pull-requests: read" | "pull-requests: write";

export type PermissionCheck = "denied" | "unconfirmed";

function isDenied(status: number | null): boolean {
  return status === 401 || status === 403 || status === 404;
}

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
  fetcher: Fetcher,
  diagnostics = new Map<JobPermission, PermissionCheck>()
): Promise<Set<JobPermission>> {
  const probes: Record<JobPermission, { path: string | undefined; method: "GET" | "POST" }> = {
    "contents: read": { path: "/commits?per_page=1", method: "GET" },
    "issues: write": { path: "/issues", method: "POST" },
    "pull-requests: read": { path: triggeringPullRequest === undefined ? undefined : `/pulls/${triggeringPullRequest}/files?per_page=1`, method: "GET" },
    "pull-requests: write": { path: "/pulls", method: "POST" }
  };
  const granted = await Promise.all([...needed].map(async (permission) => {
    const { path, method } = probes[permission];
    const status = path === undefined ? null : await githubStatus(token, repository, path, method, fetcher);
    if (status === (method === "GET" ? 200 : 422)) return permission;
    diagnostics.set(permission, isDenied(status) ? "denied" : "unconfirmed");
    return undefined;
  }));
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
  throw new HarnessError(isDenied(status)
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
export function missingPermissionNote(missing: ReadonlyMap<JobPermission, readonly GitHubToolName[]>,
  diagnostics: ReadonlyMap<JobPermission, PermissionCheck> = new Map()): string {
  if (!missing.size) return "";
  return [
    "",
    "",
    "---",
    "権限を確認できなかったため、次の道具は使っていません。",
    "",
    ...[...missing].map(([permission, tools]) =>
      `- \`${permission}\` ${diagnostics.get(permission) === "denied" ? "拒否または参照不可" : "確認不能（API の応答や設定を確認）"}: ${tools.map((tool) => `\`${tool}\``).join("、")}`)
  ].join("\n");
}
