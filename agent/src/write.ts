import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { markResult } from "./conversation.ts";
import { isAuthorizedIssueComment, readIssueCommentEvent, verifyTriggerComment } from "./dispatch.ts";
import { describeFailure, HarnessError } from "./failure.ts";
import { githubRequest, githubStatus, type Fetcher } from "./github-api.ts";
import { ensureAgentGeneratedLabel, labelPullRequest, postIssueComment } from "./github-writes.ts";
import { checkProposal, commitPattern, parseProtectedPaths, PROPOSAL_FILE, resolveTargets, type Proposal } from "./proposal.ts";
import { parseCommand } from "./protocol.ts";

/** Above the largest valid proposal, even when JSON escapes every character. */
const maxFileBytes = 2_000_000;

/**
 * Turns the proposal of the first job into a new branch and a draft pull request. Runs without Claude, its
 * credential and any installed package. Everything is checked before the first write.
 */
export async function writeProposal(env: NodeJS.ProcessEnv = process.env, fetcher: Fetcher = fetch): Promise<string> {
  const repository = env.GITHUB_REPOSITORY ?? "";
  const owner = env.GITHUB_REPOSITORY_OWNER ?? "";
  const token = env.GITHUB_TOKEN ?? "";
  const event = await readIssueCommentEvent(env.GITHUB_EVENT_PATH ?? "", (path) => readFile(path, "utf8"));
  if (env.GITHUB_EVENT_NAME !== "issue_comment" ||
      !isAuthorizedIssueComment(event, repository, owner, env.GITHUB_TRIGGERING_ACTOR ?? "") ||
      parseCommand(event.comment.body)?.role !== "implementation") {
    throw new HarnessError("Only an owner-authored comment for the implementation role, run by the owner, can write");
  }
  await verifyTriggerComment(token, repository, owner, event, fetcher);

  const issueNumber = event.issue.number;
  const comment = (text: string) =>
    postIssueComment(token, repository, issueNumber, markResult(`## Claude implementation\n\n${text}`), fetcher);
  const run = { id: runNumber(env.GITHUB_RUN_ID), attempt: runNumber(env.GITHUB_RUN_ATTEMPT) };
  const branch = `claude/issue-${issueNumber}-${run.id}-${run.attempt}`;
  const progress = { branchMayRemain: false };
  let url: string;
  try {
    const proposal = checkProposal(
      await readProposalFile(env.HARNESS_PROPOSAL_DIRECTORY ?? ""),
      parseProtectedPaths(env.HARNESS_PROTECTED_PATHS)
    );
    url = await openPullRequest(
      { token, repository, fetcher }, proposal, event.repository.default_branch, branch, issueNumber, run.id, progress
    );
  } catch (error) {
    const rest = progress.branchMayRemain
      ? `ブランチ \`${branch}\` が残っている可能性があります。不要なら削除してください。`
      : "ブランチは残っていません。";
    try {
      await comment(`変更案を PR にできませんでした。${rest}\n\n理由: ${describeFailure(error)}`);
    } catch (failure) {
      console.error(`The failure could not be posted: ${describeFailure(failure)}`);
    }
    throw error;
  }
  await comment([
    `変更案から draft PR を作りました: ${url}`,
    "",
    "テストは実行していません。差分を読んで問題がなければ、PR の「Approve workflows to run」で CI を動かしてください。"
  ].join("\n"));
  return url;
}

async function openPullRequest(
  { token, repository, fetcher }: { token: string; repository: string; fetcher: Fetcher },
  proposal: Proposal,
  defaultBranch: string,
  branch: string,
  issueNumber: number,
  runId: string,
  progress: { branchMayRemain: boolean }
): Promise<string> {
  const get = <T>(path: string) => githubRequest<T>(token, repository, path, { method: "GET" }, fetcher);
  const post = <T>(path: string, body: unknown) =>
    githubRequest<T>(token, repository, path, { method: "POST", body: JSON.stringify(body) }, fetcher);

  // Any commit of a fork can be read here by its SHA, so the base must be part of the default branch.
  const { status } = await get<{ status: string }>(
    `/compare/${proposal.base}...${encodeURIComponent(defaultBranch)}?per_page=1`
  );
  if (status !== "ahead" && status !== "identical") {
    throw new HarnessError("The base commit of the proposal is not part of the default branch");
  }
  const { baseTree, targets } = await resolveTargets(token, repository, proposal, fetcher);

  // Until the branch exists, everything created here is unreachable and changes nothing.
  await ensureAgentGeneratedLabel(token, repository, fetcher);
  const tree = await post<{ sha: string }>("/git/trees", {
    base_tree: baseTree,
    tree: targets.map(({ path, mode }, index) => ({ path, mode, type: "blob", content: proposal.files[index].content }))
  });
  if (tree.sha === baseTree) throw new HarnessError("The proposal changes nothing");
  const commit = await post<{ sha: string }>("/git/commits", {
    // Fixed text: a title of the model could contain an instruction for CI, such as one that skips it.
    message: `Apply the change that Claude proposed for #${issueNumber}`,
    tree: tree.sha,
    parents: [proposal.base]
  });
  if (!commitPattern.test(commit.sha)) throw new HarnessError("GitHub returned no valid commit");

  let pull: { number: number; html_url: string };
  try {
    progress.branchMayRemain = true;
    // Only creates: GitHub refuses a name that exists.
    await post("/git/refs", { ref: `refs/heads/${branch}`, sha: commit.sha });
    pull = await post("/pulls", {
      title: proposal.title,
      body: [
        proposal.body,
        "",
        "---",
        `#${issueNumber} への comment を受けて、Claude（\`implementation\`）が提案した変更です（[実行の記録](https://github.com/${repository}/actions/runs/${runId})）。`,
        "テストは実行していません。CI を承認する前に差分を確かめてください。"
      ].join("\n"),
      head: branch,
      base: defaultBranch,
      draft: true
    });
  } catch (error) {
    progress.branchMayRemain = !await removeOwnBranch(token, repository, branch, commit.sha, fetcher);
    throw error;
  }
  await labelPullRequest(token, repository, pull.number, fetcher);
  return pull.html_url;
}

/** Deletes the branch only while it points to the commit of this run. Returns whether nothing of this run remains. */
async function removeOwnBranch(
  token: string,
  repository: string,
  branch: string,
  commit: string,
  fetcher: Fetcher
): Promise<boolean> {
  try {
    if (await githubStatus(token, repository, `/git/ref/heads/${branch}`, "GET", fetcher) === 404) return true;
    const ref = await githubRequest<{ object: { sha: string } }>(
      token, repository, `/git/ref/heads/${branch}`, { method: "GET" }, fetcher
    );
    if (ref.object.sha !== commit) return true;
    await githubRequest(token, repository, `/git/refs/heads/${branch}`, { method: "DELETE" }, fetcher);
    return true;
  } catch {
    return false;
  }
}

async function readProposalFile(directory: string): Promise<unknown> {
  try {
    const path = join(directory, PROPOSAL_FILE);
    const file = await lstat(path);
    if (!file.isFile() || file.size > maxFileBytes) throw new Error("not a small regular file");
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new HarnessError("The proposal of the first job could not be read");
  }
}

function runNumber(value: string | undefined): string {
  if (!value || !/^[1-9]\d{0,19}$/.test(value)) throw new HarnessError("The run could not be identified");
  return value;
}
