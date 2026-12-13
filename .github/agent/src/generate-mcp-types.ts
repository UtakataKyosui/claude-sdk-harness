import { createGitHubTools } from "./github-tools.js";

const toolNames = createGitHubTools("", "").map(({ name }) => JSON.stringify(name)).sort();
process.stdout.write([
  "// Generated from the bundled GitHub MCP tool definitions.",
  "export type GitHubMCPToolName =",
  `${toolNames.map((name) => `  | ${name}`).join("\n")};`,
  ""
].join("\n"));
