import { HarnessError } from "./failure.ts";
import { API_ROOT, apiFailure, githubRequest, requestHeaders, type Fetcher } from "./github-api.ts";

/** Uses Node.js alone: the job that writes a proposal installs no package. */
export const LABEL = "Agent Generated";

/** What a run created, without any text of it, so that a failed run can still be traced. */
export type CreatedItem = {
  kind: "issue" | "pull_request";
  number: number;
  label: "unconfirmed" | "confirmed";
  closure: "not_attempted" | "confirmed" | "unconfirmed";
};
export type RecordCreation = (item: CreatedItem) => void;
const ignoreCreation: RecordCreation = () => {};

function hasGeneratedLabel(labels: unknown): boolean {
  return Array.isArray(labels) && labels.some((label: unknown) =>
    label === LABEL || (typeof label === "object" && label !== null &&
      "name" in label && label.name === LABEL));
}

export async function createIssue(
  token: string,
  repository: string,
  input: { title: string; body: string },
  fetcher: Fetcher = fetch,
  recordCreation: RecordCreation = ignoreCreation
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
  if (!Number.isSafeInteger(issue.number) || issue.number <= 0) throw new HarnessError("Issue creation response has no valid number");
  const confirmed = hasGeneratedLabel(issue.labels);
  recordCreation({ kind: "issue", number: issue.number, label: confirmed ? "confirmed" : "unconfirmed", closure: "not_attempted" });
  // GitHub silently drops labels the actor may not set, so confirm the response.
  if (!confirmed) {
    throw new HarnessError(`Issue #${issue.number} created, but the Agent Generated label was not confirmed`);
  }
  return issue;
}

export async function createPullRequest(
  token: string,
  repository: string,
  input: { title: string; body: string; head: string; base: string },
  fetcher: Fetcher = fetch,
  recordCreation: RecordCreation = ignoreCreation
): Promise<{ number: number; html_url: string }> {
  await ensureAgentGeneratedLabel(token, repository, fetcher);
  const pull = await githubRequest<{ number: number; html_url: string }>(
    token,
    repository,
    "/pulls",
    { method: "POST", body: JSON.stringify(input) },
    fetcher
  );
  if (!Number.isSafeInteger(pull.number) || pull.number <= 0) throw new HarnessError("Pull request creation response has no valid number");
  await labelPullRequest(token, repository, pull.number, fetcher, recordCreation);
  return pull;
}

/** Closes the pull request again when the label cannot be added and confirmed. */
export async function labelPullRequest(
  token: string,
  repository: string,
  number: number,
  fetcher: Fetcher = fetch,
  recordCreation: RecordCreation = ignoreCreation
): Promise<void> {
  const item: CreatedItem = { kind: "pull_request", number, label: "unconfirmed", closure: "not_attempted" };
  recordCreation({ ...item });
  try {
    const labels = await githubRequest(token, repository, `/issues/${number}/labels`, {
      method: "POST",
      body: JSON.stringify({ labels: [LABEL] })
    }, fetcher);
    if (!hasGeneratedLabel(labels)) {
      const actual = await githubRequest(token, repository, `/issues/${number}/labels`, { method: "GET" }, fetcher);
      if (!hasGeneratedLabel(actual)) throw new HarnessError("PR label was not confirmed");
    }
  } catch {
    try {
      const closed = await githubRequest<{ state?: string }>(token, repository, `/pulls/${number}`, {
        method: "PATCH",
        body: JSON.stringify({ state: "closed" })
      }, fetcher);
      item.closure = closed.state === "closed" ? "confirmed" : "unconfirmed";
    } catch {
      // Closure is best-effort; do not hide the labeling failure.
      item.closure = "unconfirmed";
    }
    recordCreation({ ...item });
    throw new HarnessError(`Pull request #${number} created, but label assignment failed; closure was attempted and may also have failed`);
  }
  recordCreation({ ...item, label: "confirmed" });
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
