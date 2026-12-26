import type { SDKAssistantMessageError, SDKResultError } from "@anthropic-ai/claude-agent-sdk";

/**
 * An error whose message may be shown in the public Actions log. Build the
 * message only from fixed text, configured identifiers, environment variable
 * names, and numeric codes. Never include a token, comment or issue text, model
 * output, or the message of an error thrown by a dependency.
 */
export class HarnessError extends Error {
  override name = "HarnessError";
}

// The Record types make the type check fail when an SDK update adds a code.
const resultReasons: Record<SDKResultError["subtype"], string> = {
  error_during_execution: "the run stopped with an error",
  error_max_turns: "the turn limit was reached before an answer",
  error_max_budget_usd: "the cost limit was reached",
  error_max_structured_output_retries: "the structured output retries were used up"
};
const apiReasons: Record<SDKAssistantMessageError, string> = {
  authentication_failed: "Claude rejected the credential; check the CLAUDE_CODE_OAUTH_TOKEN secret",
  oauth_org_not_allowed: "the credential's organization is not allowed",
  account_on_hold: "the Claude account is on hold",
  verification_required: "the Claude account needs verification",
  billing_error: "the Claude account has a billing problem",
  rate_limit: "a Claude usage or rate limit was reached",
  overloaded: "Claude is overloaded; try again later",
  invalid_request: "Claude rejected the request as invalid",
  model_not_found: "the configured model is not available",
  server_error: "Claude returned a server error",
  unknown: "Claude returned an unclassified error",
  max_output_tokens: "the answer reached the output limit",
  cloud_credential_error: "the cloud provider credential failed"
};
const claudeReasons = new Map<unknown, string>(Object.entries({ ...resultReasons, ...apiReasons }));

/** Builds a safe error from SDK codes, ignoring any value that is not a known code or an HTTP status. */
export function claudeFailure(codes: readonly unknown[], httpStatus?: unknown): HarnessError {
  const known = codes.find((code) => claudeReasons.has(code));
  const reason = known === undefined ? "" : `: ${claudeReasons.get(known)} (${String(known)})`;
  const status = Number.isInteger(httpStatus) ? `, HTTP ${String(httpStatus)}` : "";
  return new HarnessError(`Claude SDK returned an execution error${reason}${status}`);
}

/** Replaces an error that is not a HarnessError, whose message may contain sensitive data. */
export function safeError(error: unknown, fallback: string): HarnessError {
  return error instanceof HarnessError ? error : new HarnessError(fallback);
}

/** Text that is safe to publish: only a HarnessError contributes its message. */
export function describeFailure(error: unknown): string {
  return safeError(error, "Unexpected error; details are omitted because they may contain sensitive data").message;
}

/** Shows the reason in the log and as an annotation on the run page. */
export function reportFailure(title: string, error: unknown): void {
  const reason = describeFailure(error)
    .replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  console.error(`::error title=${title}::${reason}`);
}
