import { access } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
    else throw new Error("Unable to read agent configuration");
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
    throw new Error("agent.config.ts must export a default configuration object");
  }
  return configuration as HarnessConfig;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export function validateConfig(config: HarnessConfig): void {
  if (!config || !isRecord(config.roles) || !isRecord(config.stacks) || !isRecord(config.mcps)) {
    throw new Error("Configuration must define roles, stacks, and mcps maps");
  }

  for (const [role, value] of Object.entries(config.roles)) {
    if (!isIdentifier(role) ||
        !supportedRoles.includes(role as (typeof supportedRoles)[number]) ||
        !value || !isWorkflowPath(value.workflow) ||
        typeof value.model !== "string" || !value.model ||
        typeof value.instructions !== "string" || !value.instructions ||
        !Array.isArray(value.tools) || value.tools.some((tool) =>
          !["read_file", "search_code", "create_issue", "create_pull_request"].includes(tool))) {
      throw new Error(`Invalid role configuration: ${role}`);
    }
  }

  if (supportedRoles.some((role) => !config.roles[role])) {
    throw new Error("All fixed agent roles must be configured");
  }

  for (const [stack, value] of Object.entries(config.stacks)) {
    if (!isIdentifier(stack) || !value || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(value.version) ||
        !Array.isArray(value.skills) || value.skills.length === 0 ||
        value.skills.some((skill) => !isIdentifier(skill))) {
      throw new Error(`Invalid stack configuration: ${stack}`);
    }
  }

  if (!config.stacks.pstack || !Array.isArray(config.stacks.pstack.skills) ||
      !config.stacks.pstack.skills.includes("pstack")) {
    throw new Error("The required pinned pstack skill must be configured");
  }

  for (const [mcp, value] of Object.entries(config.mcps)) {
    if (!isIdentifier(mcp) || !value || !Array.isArray(value.tools) || value.tools.length === 0 ||
        value.tools.some((tool) =>
          !["read_file", "search_code", "create_issue", "create_pull_request"].includes(tool))) {
      throw new Error(`Invalid MCP configuration: ${mcp}`);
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
