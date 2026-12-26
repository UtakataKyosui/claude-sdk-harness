import { access } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HarnessError } from "./failure.js";
import { createGitHubTools } from "./github-tools.js";
import { supportedRoles, type HarnessConfig } from "./types.js";

export function repositoryRoot(
  moduleUrl = import.meta.url,
  workspace = process.env.GITHUB_WORKSPACE
): string {
  return workspace
    ? resolve(workspace)
    : resolve(dirname(fileURLToPath(moduleUrl)), "../../..");
}

export async function loadConfig(
  root = repositoryRoot(),
  configPath = resolve(root, "agent.config.ts"),
  bundledConfigPath = resolve(root, ".github/agent/src/default-config.ts")
): Promise<HarnessConfig> {
  let useBundledDefault = false;
  try {
    await access(configPath);
  } catch (error) {
    if (isMissingFile(error)) useBundledDefault = true;
    else throw new HarnessError("Unable to read agent configuration");
  }
  const modulePath = useBundledDefault
    ? bundledConfigPath
    : configPath;
  const loaded = await import(pathToFileURL(modulePath).href) as {
    default?: unknown;
    DEFAULT_CONFIG?: unknown;
  };
  const configuration = useBundledDefault ? loaded.DEFAULT_CONFIG : loaded.default;
  if (!configuration || typeof configuration !== "object") {
    throw new HarnessError("agent.config.ts must export a default configuration object");
  }
  return configuration as HarnessConfig;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export function validateConfig(config: HarnessConfig): void {
  if (!config || !isRecord(config.roles) || !isRecord(config.skills) || !isRecord(config.mcps)) {
    throw new HarnessError("Configuration must define roles, skills, and mcps maps");
  }

  const githubTools = new Set(createGitHubTools("", "").map(({ name }) => name));
  const isToolList = (tools: unknown): boolean =>
    Array.isArray(tools) && tools.every((name) => githubTools.has(name));

  for (const [role, value] of Object.entries(config.roles)) {
    if (!isIdentifier(role) ||
        !supportedRoles.includes(role as (typeof supportedRoles)[number]) ||
        !value || !isWorkflowPath(value.workflow) ||
        typeof value.model !== "string" || !value.model ||
        typeof value.instructions !== "string" || !value.instructions ||
        (value.effort !== undefined && !["low", "medium", "high", "xhigh", "max"].includes(value.effort)) ||
        !isToolList(value.tools)) {
      throw new HarnessError(`Invalid role configuration: ${role}`);
    }
  }

  if (supportedRoles.some((role) => !config.roles[role])) {
    throw new HarnessError("All fixed agent roles must be configured");
  }

  for (const [profile, skills] of Object.entries(config.skills)) {
    if (!isIdentifier(profile) || !Array.isArray(skills) || skills.some((skill) => !isIdentifier(skill))) {
      throw new HarnessError(`Invalid skill profile: ${profile}`);
    }
  }

  if (!Object.hasOwn(config.skills, "pstack") || !config.skills.pstack.length) {
    throw new HarnessError("The required pstack skill profile must be configured");
  }

  for (const [mcp, value] of Object.entries(config.mcps)) {
    if (mcp !== "github" || !value || !isToolList(value.allowed_tools) ||
        (value.deny_tools !== undefined && !isToolList(value.deny_tools))) {
      throw new HarnessError(`Invalid MCP configuration: ${mcp}`);
    }
  }
}

export function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(value);
}

function isWorkflowPath(value: unknown): value is string {
  return typeof value === "string" && /^\.github\/workflows\/[a-zA-Z0-9._-]+\.ya?ml$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
