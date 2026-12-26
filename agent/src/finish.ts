import { readFile } from "node:fs/promises";
import { isAuthorizedIssueComment, readIssueCommentEvent } from "./dispatch.ts";
import type { Fetcher } from "./github-api.ts";
import { markTriggerComment } from "./reactions.ts";

/** Marks how the run ended. A separate last step, so that a failed install or a cancelled run is marked too. */
export async function finish(
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
  readEvent: (path: string) => Promise<string> = (path) => readFile(path, "utf8")
): Promise<void> {
  const repository = env.GITHUB_REPOSITORY ?? "";
  const event = await readIssueCommentEvent(env.GITHUB_EVENT_PATH ?? "", readEvent);
  if (!isAuthorizedIssueComment(event, repository, env.GITHUB_REPOSITORY_OWNER ?? "", env.GITHUB_TRIGGERING_ACTOR ?? "")) {
    return;
  }
  // The job that writes the proposal marks the comment once the pull request exists.
  if (env.HARNESS_RUN_OUTCOME === "success" && env.HARNESS_PROPOSAL === "true") return;
  const state = env.HARNESS_RUN_OUTCOME === "success" ? "completed" : "failed";
  await markTriggerComment(env.GITHUB_TOKEN ?? "", repository, event.comment.id, state, fetcher);
}
