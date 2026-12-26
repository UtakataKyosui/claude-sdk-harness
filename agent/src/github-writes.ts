import { HarnessError } from "./failure.ts";
import { API_ROOT, apiFailure, githubRequest, requestHeaders, type Fetcher } from "./github-api.ts";

/** Uses Node.js alone: the job that writes a proposal installs no package. */
export const LABEL = "Agent Generated";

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
  await labelPullRequest(token, repository, pull.number, fetcher);
  return pull;
}

/** Closes the pull request again when the label cannot be added. */
export async function labelPullRequest(
  token: string,
  repository: string,
  number: number,
  fetcher: Fetcher = fetch
): Promise<void> {
  try {
    await githubRequest(token, repository, `/issues/${number}/labels`, {
      method: "POST",
      body: JSON.stringify({ labels: [LABEL] })
    }, fetcher);
  } catch {
    try {
      await githubRequest(token, repository, `/pulls/${number}`, {
        method: "PATCH",
        body: JSON.stringify({ state: "closed" })
      }, fetcher);
    } catch {
      // Closure is best-effort; do not hide the labeling failure.
    }
    throw new HarnessError(`Pull request #${number} created, but label assignment failed; closure was attempted and may also have failed`);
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

async function validateLabelResponse(response: Response): Promise<void> {
  const label = await response.json() as { name?: unknown };
  if (label.name !== LABEL) throw new HarnessError("Agent Generated label could not be verified");
}
