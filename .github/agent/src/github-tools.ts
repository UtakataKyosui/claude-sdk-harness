import { tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { HarnessError } from "./failure.js";
import type { AnyMCPToolName, McpConfig } from "./types.js";

const LABEL = "Agent Generated";
const API_ROOT = "https://api.github.com";
const branchPattern = /^(?!\.)(?!.*(?:^|\/)\.\.?\/)[A-Za-z0-9._/-]{1,250}(?<!\/)$/;
const readableExtensions = new Set([
  ".c", ".cc", ".cpp", ".cs", ".css", ".go", ".h", ".hpp", ".html", ".java", ".js",
  ".jsx", ".md", ".mdx", ".php", ".py", ".rb", ".rs", ".sh", ".sql", ".swift", ".toml",
  ".ts", ".tsx", ".txt", ".vue", ".xml", ".yaml", ".yml"
]);

export type Fetcher = typeof fetch;
/** Every reaction GitHub accepts; there is no check mark among them. */
export type CommentReaction = "+1" | "-1" | "laugh" | "confused" | "heart" | "hooray" | "rocket" | "eyes";

export function restrictMcpTools<T extends { name: AnyMCPToolName }>(
  tools: readonly T[],
  roleTools: readonly AnyMCPToolName[],
  policy: McpConfig
): T[] {
  return tools.filter(({ name }) =>
    roleTools.includes(name) && policy.allowed_tools.includes(name) && !policy.deny_tools?.includes(name));
}

export function createGitHubTools(
  token: string,
  repository: string,
  fetcher: Fetcher = fetch,
  defaultBranch = "main",
  triggeringPullRequest?: number
): SdkMcpToolDefinition<any>[] {
  return [
    tool(
      "read_pull_request_changes",
      "Read one page of changed files and available patches for the triggering pull request. Start with page 1.",
      { page: z.number().int().min(1).max(300).default(1) },
      async ({ page }) => {
        try {
          if (triggeringPullRequest === undefined) throw new HarnessError("The triggering item is not a pull request");
          const files = await githubRequest<Array<{
            filename: string;
            previous_filename?: string;
            status: string;
            patch?: string;
          }>>(token, repository, `/pulls/${triggeringPullRequest}/files?per_page=10&page=${page}`, {
            method: "GET"
          }, fetcher);
          return textResult({
            nextPage: files.length === 10 && page < 300 ? page + 1 : null,
            files: files
              .filter(({ filename, previous_filename }) =>
                ![filename, previous_filename].some((path) => path && /secret|credential|token|password|\.env/i.test(path)))
              .map(({ filename, previous_filename, status, patch }) => ({
                filename,
                previous_filename,
                status,
                patch: patch?.slice(0, 6_000) ?? null,
                truncated: (patch?.length ?? 0) > 6_000
              }))
          });
        } catch (error) {
          return errorResult(error);
        }
      }
    ),
    tool(
      "read_file",
      "Read a text source file from the configured repository's default branch.",
      { path: z.string().min(1).max(500) },
      async ({ path }) => {
        try {
          const contents = await readRepositoryFile(token, repository, path, fetcher);
          return textResult(contents);
        } catch (error) {
          return errorResult(error);
        }
      }
    ),
    tool(
      "search_code",
      "Search code only in the configured repository and return matching file paths.",
      { query: z.string().min(1).max(200) },
      async ({ query }) => {
        try {
          const matches = await searchRepositoryCode(token, repository, query, fetcher);
          return textResult(matches);
        } catch (error) {
          return errorResult(error);
        }
      }
    ),
    tool(
      "create_issue",
      "Create an issue in the configured repository and attach the Agent Generated label.",
      {
        title: z.string().min(1).max(256),
        body: z.string().max(65536)
      },
      async ({ title, body }) => {
        try {
          const issue = await createIssue(token, repository, { title, body }, fetcher);
          return textResult({ number: issue.number, url: issue.html_url, label: LABEL });
        } catch (error) {
          return errorResult(error);
        }
      }
    ),
    tool(
      "create_pull_request",
      "Create a pull request from an existing branch in the configured repository and add the Agent Generated label.",
      {
        title: z.string().min(1).max(256),
        body: z.string().max(65536),
        head: z.string().regex(branchPattern),
        base: z.string().regex(branchPattern).default(defaultBranch)
      },
      async ({ title, body, head, base }) => {
        try {
          const pull = await createPullRequest(token, repository, { title, body, head, base }, fetcher);
          return textResult({ number: pull.number, url: pull.html_url, label: LABEL });
        } catch (error) {
          return errorResult(error);
        }
      }
    )
  ];
}

export async function createIssue(
  token: string,
  repository: string,
  input: { title: string; body: string },
  fetcher: Fetcher = fetch
): Promise<{ number: number; html_url: string }> {
  await ensureAgentGeneratedLabel(token, repository, fetcher);
  const issue = await githubRequest<{
    number: number;
    html_url: string;
    labels?: Array<string | { name?: string }>;
  }>(token, repository, "/issues", {
    method: "POST",
    body: JSON.stringify({ ...input, labels: [LABEL] })
  }, fetcher);
  // GitHub silently drops labels the actor may not set, so confirm the response.
  if (!issue.labels?.some((label) => (typeof label === "string" ? label : label.name) === LABEL)) {
    throw new HarnessError(`Issue #${issue.number} created, but the Agent Generated label was not confirmed`);
  }
  return issue;
}

export async function createPullRequest(
  token: string,
  repository: string,
  input: { title: string; body: string; head: string; base: string },
  fetcher: Fetcher = fetch
): Promise<{ number: number; html_url: string }> {
  await ensureAgentGeneratedLabel(token, repository, fetcher);
  const pull = await githubRequest<{ number: number; html_url: string }>(
    token,
    repository,
    "/pulls",
    { method: "POST", body: JSON.stringify(input) },
    fetcher
  );
  try {
    await githubRequest(token, repository, `/issues/${pull.number}/labels`, {
      method: "POST",
      body: JSON.stringify({ labels: [LABEL] })
    }, fetcher);
    return pull;
  } catch {
    try {
      await githubRequest(token, repository, `/pulls/${pull.number}`, {
        method: "PATCH",
        body: JSON.stringify({ state: "closed" })
      }, fetcher);
    } catch {
      // Closure is best-effort; do not hide the labeling failure.
    }
    throw new HarnessError(`Pull request #${pull.number} created, but label assignment failed; closure was attempted and may also have failed`);
  }
}

export async function postIssueComment(
  token: string,
  repository: string,
  issueNumber: number,
  body: string,
  fetcher: Fetcher = fetch
): Promise<{ html_url: string }> {
  if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0 ||
      typeof body !== "string" || body.length === 0 || body.length > 65_536) {
    throw new HarnessError("Agent result comment is invalid");
  }
  return githubRequest(token, repository, `/issues/${issueNumber}/comments`, {
    method: "POST",
    body: JSON.stringify({ body })
  }, fetcher);
}

/** Reactions are only a sign for the reader, so a failure is logged and never thrown. */
export async function reactToComment(
  token: string,
  repository: string,
  commentId: number,
  reaction: CommentReaction,
  fetcher: Fetcher = fetch
): Promise<void> {
  try {
    await githubRequest(token, repository, `/issues/comments/${commentId}/reactions`, {
      method: "POST",
      body: JSON.stringify({ content: reaction }),
      signal: AbortSignal.timeout(10_000)
    }, fetcher);
  } catch (error) {
    const reason = error instanceof HarnessError ? error.message : "no usable response";
    console.error(`The ${reaction} reaction could not be added (${reason}); the run result is unaffected.`);
  }
}

export async function readRepositoryFile(
  token: string,
  repository: string,
  path: string,
  fetcher: Fetcher = fetch
): Promise<{ path: string; content: string }> {
  const segments = path.split("/");
  const filename = segments.at(-1) ?? "";
  const extension = filename.slice(filename.lastIndexOf(".")).toLowerCase();
  if (path.startsWith("/") || path.includes("\\") ||
      segments.some((segment) => !segment || segment === "." || segment === "..") ||
      filename.startsWith(".") || /secret|credential|token|password|\.env/i.test(filename) ||
      !readableExtensions.has(extension)) {
    throw new HarnessError("Requested file path is not allowed");
  }
  const encodedPath = segments.map(encodeURIComponent).join("/");
  const contents = await githubRequest<{
    type: string;
    size: number;
    encoding: string;
    content: string;
  }>(token, repository, `/contents/${encodedPath}`, { method: "GET" }, fetcher);
  if (contents.type !== "file" || contents.size > 50_000 || contents.encoding !== "base64") {
    throw new HarnessError("Requested file is not a supported small text file");
  }
  return { path, content: Buffer.from(contents.content, "base64").toString("utf8") };
}

export async function searchRepositoryCode(
  token: string,
  repository: string,
  query: string,
  fetcher: Fetcher = fetch
): Promise<Array<{ path: string; html_url: string }>> {
  if (/\b(?:repo|org|user|path|filename|language|extension|size):/i.test(query)) {
    throw new HarnessError("Search qualifiers are not allowed");
  }
  const params = new URLSearchParams({ q: `repo:${repository} ${query}`, per_page: "10" });
  const response = await fetcher(`${API_ROOT}/search/code?${params}`, {
    headers: requestHeaders(token)
  });
  if (!response.ok) throw apiFailure(response.status);
  const results = await response.json() as { items: Array<{ path: string; html_url: string }> };
  return results.items.slice(0, 10).map(({ path, html_url }) => ({ path, html_url }));
}

export async function ensureAgentGeneratedLabel(
  token: string,
  repository: string,
  fetcher: Fetcher = fetch
): Promise<void> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new HarnessError("Repository identity is invalid");
  }
  const url = `${API_ROOT}/repos/${repository}/labels/${encodeURIComponent(LABEL)}`;
  const existing = await fetcher(url, { headers: requestHeaders(token) });
  if (existing.ok) {
    await validateLabelResponse(existing);
    return;
  }
  if (existing.status !== 404) throw apiFailure(existing.status);

  const created = await fetcher(`${API_ROOT}/repos/${repository}/labels`, {
    method: "POST",
    headers: requestHeaders(token),
    body: JSON.stringify({ name: LABEL, color: "1D76DB", description: "Created by the agent harness" })
  });
  if (created.ok) {
    await validateLabelResponse(created);
    return;
  }
  if (created.status === 422) {
    const raced = await fetcher(url, { headers: requestHeaders(token) });
    if (raced.ok) {
      await validateLabelResponse(raced);
      return;
    }
  }
  throw apiFailure(created.status);
}

async function githubRequest<T = unknown>(
  token: string,
  repository: string,
  path: string,
  init: { method: string; body?: string; signal?: AbortSignal },
  fetcher: Fetcher
): Promise<T> {
  if (!token) throw new HarnessError("GitHub token is unavailable");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new HarnessError("Repository identity is invalid");
  }
  const response = await fetcher(`${API_ROOT}/repos/${repository}${path}`, {
    ...init,
    headers: requestHeaders(token)
  });
  if (!response.ok) throw apiFailure(response.status);
  return await response.json() as T;
}

function requestHeaders(token: string): HeadersInit {
  if (!token) throw new HarnessError("GitHub token is unavailable");
  return {
    accept: "application/vnd.github+json",
    authorization: "Bearer " + token,
    "content-type": "application/json",
    "x-github-api-version": "2022-11-28"
  };
}

async function validateLabelResponse(response: Response): Promise<void> {
  const label = await response.json() as { name?: unknown };
  if (label.name !== LABEL) throw new HarnessError("Agent Generated label could not be verified");
}

function apiFailure(status: number): HarnessError {
  return new HarnessError(`GitHub API request failed (${status})`);
}

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : "GitHub operation failed";
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
