import type { Options, SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import type { components as Api } from "@octokit/openapi-types";
import type { operations as Webhooks } from "@octokit/openapi-webhooks-types";

const identifierPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const supportedRoles = [
  "implementation",
  "reviewer",
  "designer",
  "architect",
  "maintainer"
] as const;

/** Tools of the github MCP server. A constant, so that a configuration can be checked without loading the SDK. */
export const githubToolNames = [
  "read_pull_request_changes",
  "read_file",
  "search_code",
  "create_issue",
  "create_pull_request",
  "propose_changes"
] as const;
export type GitHubToolName = (typeof githubToolNames)[number];

export function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && identifierPattern.test(value);
}

export type AnyMCPToolName = SdkMcpToolDefinition["name"];

export interface AgentRoleConfig {
  model: string;
  effort?: Options["effort"];
  /** Round trips with the model before the run stops. */
  max_turns: number;
  /** Estimated cost in USD at which the run stops. No limit when it is not set. */
  max_budget_usd?: number;
  instructions: string;
  tools: readonly AnyMCPToolName[];
}

export interface McpConfig {
  allowed_tools: readonly AnyMCPToolName[];
  deny_tools?: readonly AnyMCPToolName[];
}

export interface HarnessConfig {
  roles: Record<string, AgentRoleConfig>;
  skills: Record<string, readonly string[]>;
  mcps: Record<string, McpConfig>;
}

export interface IssueCommentCommand {
  role: string;
  stack: string;
  mcps: string[];
  instruction: string;
}

type IssueCommentPayload = Webhooks["issue-comment/created"]["requestBody"]["content"]["application/json"];
type WebhookRepository = IssueCommentPayload["repository"];
type WebhookComment = IssueCommentPayload["comment"];

export interface IssueCommentEvent {
  action: string;
  repository: Pick<WebhookRepository, "full_name" | "name" | "default_branch"> & {
    owner: Pick<WebhookRepository["owner"], "login">;
  };
  issue: Pick<IssueCommentPayload["issue"], "number">;
  comment: Pick<WebhookComment, "id" | "body"> & {
    performed_via_github_app?: unknown;
    user: Pick<NonNullable<WebhookComment["user"]>, "login">;
  };
}

export type GitHubIssue = Pick<Api["schemas"]["issue"], "number" | "title" | "html_url" | "pull_request" | "comments"> & {
  body: NonNullable<Api["schemas"]["issue"]["body"]> | null;
};

type ApiComment = Api["schemas"]["issue-comment"];
export type ListedComment = Pick<
  ApiComment, "id" | "body" | "user" | "performed_via_github_app" | "created_at" | "updated_at"
>;
export type GitHubComment = Pick<ApiComment, "id" | "performed_via_github_app"> & {
  body: NonNullable<ApiComment["body"]>;
  user: Pick<NonNullable<ApiComment["user"]>, "login"> | null;
};
