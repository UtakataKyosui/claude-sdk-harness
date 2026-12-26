import { describeFailure, HarnessError } from "./failure.ts";
import { githubRequest, type Fetcher } from "./github-api.ts";
import type { GitHubIssue, ListedComment } from "./types.ts";

/**
 * First line of every result comment. It is public, so it proves nothing by itself: it only separates the
 * harness from other workflows that post as the same author, and counts only together with the author check.
 */
const RESULT_MARKER = "<!-- claude-sdk-harness:result -->\n";
/** The author of everything that is posted with GITHUB_TOKEN. No user can register a login with brackets. */
const GITHUB_TOKEN_AUTHOR = "github-actions[bot]";

const PAGE_SIZE = 100;
export const HISTORY_LIMITS = {
  pages: 3,
  comments: 20,
  charactersPerComment: 8_000,
  characters: 30_000
} as const;

export interface EarlierComment {
  from: "owner" | "claude";
  createdAt: string;
  body: string;
  truncated?: true;
}

export interface Conversation {
  /** Oldest first. */
  comments: EarlierComment[];
  /** What the model must know about comments that are not listed. */
  notes: string[];
  /** The issue that the pull request was made for, and what was said there. */
  source?: {
    issue?: { number: number; title: string; body: string; truncated?: true };
    comments: EarlierComment[];
    notes: string[];
  };
}

/** What may still be passed on. One budget covers the pull request and its source issue. */
interface Budget {
  comments: number;
  characters: number;
}

export function markResult(body: string): string {
  return RESULT_MARKER + body;
}

/** Reads what the owner and this harness said on the issue or pull request before the triggering comment. */
export async function loadConversation(
  token: string,
  repository: string,
  owner: string,
  issue: { number: number; comments: number },
  triggerId: number,
  fetcher: Fetcher,
  sourceIssue?: number
): Promise<Conversation> {
  const budget: Budget = { comments: HISTORY_LIMITS.comments, characters: HISTORY_LIMITS.characters };
  let conversation: Conversation;
  try {
    const { reachedTrigger, ...read } = await readConversation(token, repository, owner, issue, triggerId, fetcher, budget);
    if (!reachedTrigger) read.notes.push("The newest comments may be missing: the list did not reach the current comment.");
    conversation = read;
  } catch (error) {
    throw new HarnessError(`The earlier comments could not be read: ${describeFailure(error)}`);
  }
  if (sourceIssue === undefined) return conversation;
  return {
    ...conversation,
    source: await readSource(token, repository, owner, sourceIssue, triggerId, fetcher, budget)
  };
}

/** Never throws: a source issue that was deleted must not block the pull request for good. */
async function readSource(
  token: string,
  repository: string,
  owner: string,
  number: number,
  triggerId: number,
  fetcher: Fetcher,
  budget: Budget
): Promise<NonNullable<Conversation["source"]>> {
  try {
    const issue = await githubRequest<GitHubIssue>(token, repository, `/issues/${number}`, { method: "GET" }, fetcher);
    if (issue.number !== number) throw new HarnessError("GitHub returned another issue");
    const full = issue.body ?? "";
    const body = full.slice(0, Math.min(HISTORY_LIMITS.charactersPerComment, budget.characters));
    budget.characters -= body.length;
    const { comments, notes } = await readConversation(token, repository, owner, issue, triggerId, fetcher, budget);
    return {
      issue: { number, title: issue.title, body, ...(body.length < full.length ? { truncated: true as const } : {}) },
      comments,
      notes
    };
  } catch {
    return {
      comments: [],
      notes: [`Issue #${number}, which this pull request was made for, could not be read. Say so in your answer.`]
    };
  }
}

async function readConversation(
  token: string,
  repository: string,
  owner: string,
  issue: { number: number; comments: number },
  triggerId: number,
  fetcher: Fetcher,
  budget: Budget
): Promise<Pick<Conversation, "comments" | "notes"> & { reachedTrigger: boolean }> {
  if (!Number.isSafeInteger(issue.comments) || issue.comments < 0) {
    throw new HarnessError("GitHub returned no valid comment count");
  }
  // GitHub lists comments by ascending ID and offers no other order here, so reading starts at the last page.
  let page = Math.floor(issue.comments / PAGE_SIZE) + 1;
  let requests = 0;
  let reachedTrigger = false;
  let edited = false;
  const newestFirst: EarlierComment[] = [];
  while (page >= 1 && requests < HISTORY_LIMITS.pages && newestFirst.length < budget.comments) {
    const listed = await githubRequest<ListedComment[]>(
      token,
      repository,
      `/issues/${issue.number}/comments?per_page=${PAGE_SIZE}&page=${page}`,
      { method: "GET" },
      fetcher
    );
    page -= 1;
    requests += 1;
    for (const comment of listed.reverse()) {
      if (comment.id >= triggerId) {
        reachedTrigger = true;
        continue;
      }
      const from = knownAuthor(comment, owner);
      if (!from) continue;
      // Anyone with write access can edit another person's comment, and this API does not say who did.
      if (!comment.created_at || comment.created_at !== comment.updated_at) {
        edited = true;
        continue;
      }
      newestFirst.push(toEarlierComment(comment, from));
    }
  }

  const selected: EarlierComment[] = [];
  for (const comment of newestFirst.slice(0, budget.comments)) {
    // Stop here instead of trying older, shorter comments: a gap in the middle would mislead.
    if (comment.body.length > budget.characters) break;
    budget.characters -= comment.body.length;
    selected.push(comment);
  }
  budget.comments -= selected.length;

  const notes: string[] = [];
  if (selected.length < newestFirst.length || page >= 1) {
    notes.push("Older comments may be missing: only the newest ones within the size limits are listed.");
  }
  if (edited) notes.push("At least one comment of the owner or Claude is left out because it was edited after posting.");
  return { comments: selected.reverse(), notes, reachedTrigger };
}

function knownAuthor(comment: ListedComment, owner: string): EarlierComment["from"] | null {
  const marked = comment.body?.startsWith(RESULT_MARKER) ?? false;
  const login = comment.user?.login;
  if (login === GITHUB_TOKEN_AUTHOR) return marked ? "claude" : null;
  // Fail closed, as for the triggering comment: only null confirms that no GitHub App posted it.
  if (login !== owner || comment.performed_via_github_app !== null || !comment.body) return null;
  // With the owner's own token as github_token, results carry the owner's name. They are not the owner's words.
  return marked ? "claude" : "owner";
}

function toEarlierComment(comment: ListedComment, from: EarlierComment["from"]): EarlierComment {
  const full = comment.body ?? "";
  const body = from === "claude" ? full.slice(RESULT_MARKER.length) : full;
  const limit = HISTORY_LIMITS.charactersPerComment;
  return {
    from,
    createdAt: comment.created_at,
    body: body.slice(0, limit),
    ...(body.length > limit ? { truncated: true as const } : {})
  };
}
