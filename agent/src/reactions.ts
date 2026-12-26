import { HarnessError } from "./failure.ts";
import { githubRequest, type Fetcher } from "./github-api.ts";

/** Every reaction GitHub accepts; there is no check mark among them. */
type CommentReaction = "+1" | "-1" | "laugh" | "confused" | "heart" | "hooray" | "rocket" | "eyes";

/** Reactions on the comment that triggered the run. */
export const TRIGGER_REACTIONS = {
  started: "eyes",
  completed: "+1",
  failed: "confused"
} as const satisfies Record<string, CommentReaction>;

/** Reactions are only a sign for the reader, so a failure is logged and never thrown. */
export async function markTriggerComment(
  token: string,
  repository: string,
  commentId: number,
  state: keyof typeof TRIGGER_REACTIONS,
  fetcher: Fetcher = fetch
): Promise<void> {
  const reaction = TRIGGER_REACTIONS[state];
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
