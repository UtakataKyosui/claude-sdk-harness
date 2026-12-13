export const identifierPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const supportedRoles = [
  "implementation",
  "reviewer",
  "designer",
  "architect",
  "maintainer"
] as const;

export type GitHubToolName =
  | "read_file"
  | "search_code"
  | "create_issue"
  | "create_pull_request";

export interface AgentRoleConfig {
  workflow: string;
  model: string;
  instructions: string;
  tools: readonly GitHubToolName[];
}

export interface AgentStackConfig {
  version: string;
  skills: readonly string[];
}

export interface McpConfig {
  tools: readonly GitHubToolName[];
}

export interface HarnessConfig {
  roles: Record<string, AgentRoleConfig>;
  stacks: Record<string, AgentStackConfig>;
  mcps: Record<string, McpConfig>;
}

export interface IssueCommentCommand {
  role: string;
  stack: string;
  mcps: string[];
  instruction: string;
}

export interface GitHubRepository {
  full_name: string;
  name: string;
  owner: { login: string };
  default_branch: string;
}

export interface IssueCommentEvent {
  action: string;
  repository: GitHubRepository;
  issue: { number: number };
  comment: { id: number; user: { login: string }; body: string };
}

export interface WorkflowDispatchEvent {
  repository: GitHubRepository;
  inputs?: Record<string, string>;
}

export interface GitHubIssue {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
}

export interface GitHubComment {
  id: number;
  body: string;
  user: { login: string };
}
