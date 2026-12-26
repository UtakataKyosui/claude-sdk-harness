import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { markResult } from "./conversation.ts";
import { isAuthorizedIssueComment, readIssueCommentEvent, verifyTriggerComment } from "./dispatch.ts";
import { describeFailure, HarnessError } from "./failure.ts";
import { githubRequest, githubStatus, type Fetcher } from "./github-api.ts";
import { ensureAgentGeneratedLabel, labelPullRequest, postIssueComment } from "./github-writes.ts";
import { checkProposal, commitPattern, parseProtectedPaths, PROPOSAL_FILE, proposalBranch, resolveTargets, updatableBranch, type Proposal } from "./proposal.ts";
import { parseCommand } from "./protocol.ts";
import type { GitHubIssue } from "./types.ts";

/** Above the largest valid proposal, even when JSON escapes every character. */
const maxFileBytes = 2_000_000;

/**
 * Turns the proposal of the first job into a new branch and a draft pull request, or into one more commit on the
 * pull request that triggered the run, if this job opened it. Runs without Claude, its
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
  const branch = proposalBranch(issueNumber, run);
  const progress: Progress = { left: NO_BRANCH };
  let result: string;
  let url: string;
  try {
    const proposal = checkProposal(
      await readProposalFile(env.HARNESS_PROPOSAL_DIRECTORY ?? ""),
      parseProtectedPaths(env.HARNESS_PROTECTED_PATHS)
    );
    const target = { token, repository, fetcher, defaultBranch: event.repository.default_branch };
    const issue = await githubRequest<GitHubIssue>(token, repository, `/issues/${issueNumber}`, { method: "GET" }, fetcher);
    if (issue.pull_request) {
      progress.left = "PR は変えていません。";
      url = await updatePullRequest(target, proposal, issueNumber, progress);
      result = [
        `この PR に commit を足しました: ${url}`, "", `**${proposal.title}**`, "", proposal.body, "", "---",
        "テストは実行していません。足した差分を読んで問題がなければ、「Approve workflows to run」で CI を動かしてください。"
      ].join("\n");
    } else {
      url = await openPullRequest(target, proposal, branch, issueNumber, run.id, progress);
      result = [
        `変更案から draft PR を作りました: ${url}`,
        "",
        "テストは実行していません。差分を読んで問題がなければ、PR の「Approve workflows to run」で CI を動かしてください。"
      ].join("\n");
    }
  } catch (error) {
    try {
      await comment(`変更案を書き込めませんでした。${progress.left}\n\n理由: ${describeFailure(error)}`);
    } catch (failure) {
      console.error(`The failure could not be posted: ${describeFailure(failure)}`);
    }
    throw error;
  }
  await comment(result);
  return url;
}

interface Target {
  token: string;
  repository: string;
  fetcher: Fetcher;
  defaultBranch: string;
}

/** What a failure leaves behind, in words for the owner. */
interface Progress {
  left: string;
}
const NO_BRANCH = "ブランチは残っていません。";

async function openPullRequest(
  { token, repository, fetcher, defaultBranch }: Target,
  proposal: Proposal,
  branch: string,
  issueNumber: number,
  runId: string,
  progress: Progress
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
  const commit = await createCommit({ token, repository, fetcher }, proposal, issueNumber);
  await ensureAgentGeneratedLabel(token, repository, fetcher);

  let pull: { number: number; html_url: string };
  let refCreated = false;
  try {
    progress.left = `ブランチ \`${branch}\` が残っている可能性があります。不要なら削除してください。`;
    // Only creates: GitHub refuses a name that exists.
    await post("/git/refs", { ref: `refs/heads/${branch}`, sha: commit });
    refCreated = true;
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
    // A failed ref creation can mean a branch already exists, even at the same SHA.
    // An ambiguous PR response can mean the PR already exists. Keep the branch in either case.
    const rejected = error instanceof HarnessError && /^GitHub API request failed \((400|401|403|404)\)$/.test(error.message);
    if (refCreated && rejected && await removeOwnBranch(token, repository, branch, commit, fetcher)) progress.left = NO_BRANCH;
    throw error;
  }
  await labelPullRequest(token, repository, pull.number, fetcher);
  return pull.html_url;
}

/** Adds one commit to the branch of the pull request. Moving the branch is the last write, and never forced. */
async function updatePullRequest(target: Target, proposal: Proposal, pullRequest: number, progress: Progress): Promise<string> {
  const { token, repository, fetcher, defaultBranch } = target;
  const findBranch = async () => {
    const found = await updatableBranch(token, repository, pullRequest, defaultBranch, fetcher);
    if (found.head !== proposal.base) throw new HarnessError("The pull request changed after the proposal was made");
    return found.branch;
  };
  await findBranch();
  const commit = await createCommit(target, proposal, pullRequest);
  // Again, because the owner may have marked the pull request as ready in the meantime.
  const ref = `heads/${await findBranch()}`;
  try {
    await githubRequest(
      token, repository, `/git/refs/${ref}`, { method: "PATCH", body: JSON.stringify({ sha: commit, force: false }) }, fetcher
    );
  } catch (error) {
    // The answer can be lost after GitHub moved the branch.
    progress.left = "PR に commit が足されている可能性があります。PR の commit を確かめてください。";
    const now = await githubRequest<{ object: { sha: string } }>(token, repository, `/git/ref/${ref}`, { method: "GET" }, fetcher)
      .catch(() => null);
    if (now?.object.sha !== commit) {
      if (now?.object.sha === proposal.base) progress.left = "PR は変えていません。";
      throw error;
    }
  }
  return `https://github.com/${repository}/pull/${pullRequest}/commits/${commit}`;
}

/** Until a branch points to the commit, everything created here is unreachable and changes nothing. */
async function createCommit(
  { token, repository, fetcher }: Pick<Target, "token" | "repository" | "fetcher">,
  proposal: Proposal,
  issueNumber: number
): Promise<string> {
  const post = <T>(path: string, body: unknown) =>
    githubRequest<T>(token, repository, path, { method: "POST", body: JSON.stringify(body) }, fetcher);
  const { baseTree, targets } = await resolveTargets(token, repository, proposal, fetcher);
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
  return commit.sha;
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
