import { HarnessError } from "./failure.ts";

/** Known formats of GitHub, Anthropic and Slack tokens. */
export const tokenPattern =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;

type ClaudeCredential = { name: "CLAUDE_CODE_OAUTH_TOKEN" | "ANTHROPIC_API_KEY"; value: string };

/**
 * Claude Code prefers the API key when both are set, which would bill the API without a sign.
 * The gate knows only whether each input is set, so that it can stop before the install.
 */
export function checkCredentialCount(token: boolean, apiKey: boolean): void {
  if (token && apiKey) {
    throw new HarnessError("Both claude_code_oauth_token and anthropic_api_key are set; pass only one of them");
  }
  if (!token && !apiKey) {
    throw new HarnessError(
      "No Claude credential is set; pass claude_code_oauth_token or anthropic_api_key and check that its secret exists"
    );
  }
}

export function claudeCredential(env: NodeJS.ProcessEnv): ClaudeCredential {
  const token = env.CLAUDE_CODE_OAUTH_TOKEN?.trim() ?? "";
  const apiKey = env.ANTHROPIC_API_KEY?.trim() ?? "";
  checkCredentialCount(token !== "", apiKey !== "");
  return token
    ? { name: "CLAUDE_CODE_OAUTH_TOKEN", value: token }
    : { name: "ANTHROPIC_API_KEY", value: apiKey };
}

/**
 * The environment of the Claude process: the chosen credential and no other setting of the calling job
 * that selects a provider, endpoint or account. The GitHub token stays with the tools.
 */
export function claudeEnvironment(env: NodeJS.ProcessEnv, credential: ClaudeCredential): NodeJS.ProcessEnv {
  const inherited = Object.entries(env).filter(([name]) => !/^(?:ANTHROPIC_|CLAUDE_)|^(?:GITHUB_TOKEN|GH_TOKEN)$/.test(name));
  return { ...Object.fromEntries(inherited), [credential.name]: credential.value };
}
