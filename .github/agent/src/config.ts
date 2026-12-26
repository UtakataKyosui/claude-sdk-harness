import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "./default-config.ts";
import { HarnessError } from "./failure.ts";
import { githubToolNames, isIdentifier, supportedRoles, type AgentRoleConfig, type HarnessConfig } from "./types.ts";

const effortLevels = ["low", "medium", "high", "xhigh", "max"];
const maxTurnsLimit = 100;
const maxBudgetUsdLimit = 1000;

/** Root of the harness itself. GITHUB_WORKSPACE belongs to the calling repository and is never read. */
export function repositoryRoot(moduleUrl = import.meta.url): string {
  return resolve(dirname(fileURLToPath(moduleUrl)), "../../..");
}

/** The bundled configuration, narrowed and overridden by the inputs of the action. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): HarnessConfig {
  const model = env.HARNESS_MODEL?.trim();
  const effort = env.HARNESS_EFFORT?.trim();
  if (model && /\s/.test(model)) throw new HarnessError("The model input must be one model name");
  if (effort && !effortLevels.includes(effort)) {
    throw new HarnessError(`The effort input must be one of: ${effortLevels.join(", ")}`);
  }
  const maxTurns = numberInput(env.HARNESS_MAX_TURNS, /^\d+$/, isMaxTurns,
    `The max_turns input must be a whole number from 1 to ${maxTurnsLimit}`);
  const maxBudgetUsd = numberInput(env.HARNESS_MAX_BUDGET_USD, /^\d+(?:\.\d+)?$/, isMaxBudgetUsd,
    `The max_budget_usd input must be a number above 0 and up to ${maxBudgetUsdLimit}`);

  const roles: Record<string, AgentRoleConfig> = {};
  for (const role of selectedRoles(env.HARNESS_ROLES)) {
    roles[role] = {
      ...DEFAULT_CONFIG.roles[role],
      ...(model ? { model } : {}),
      ...(effort ? { effort: effort as AgentRoleConfig["effort"] } : {}),
      ...(maxTurns !== undefined ? { max_turns: maxTurns } : {}),
      ...(maxBudgetUsd !== undefined ? { max_budget_usd: maxBudgetUsd } : {})
    };
  }
  const config: HarnessConfig = { ...DEFAULT_CONFIG, roles };
  validateConfig(config);
  return config;
}

function numberInput(
  input: string | undefined,
  format: RegExp,
  isValid: (value: number) => boolean,
  message: string
): number | undefined {
  const text = input?.trim();
  if (!text) return undefined;
  if (!format.test(text) || !isValid(Number(text))) throw new HarnessError(message);
  return Number(text);
}

function isMaxTurns(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= maxTurnsLimit;
}

function isMaxBudgetUsd(value: number): boolean {
  return Number.isFinite(value) && value > 0 && value <= maxBudgetUsdLimit;
}

function selectedRoles(input: string | undefined): (typeof supportedRoles)[number][] {
  if (!input?.trim()) return [...supportedRoles];
  const names = input.split(",").map((name) => name.trim());
  const roles = supportedRoles.filter((role) => names.includes(role));
  if (roles.length !== names.length) {
    throw new HarnessError(`The roles input must list different roles out of: ${supportedRoles.join(", ")}`);
  }
  return roles;
}

export function validateConfig(config: HarnessConfig): void {
  if (!config || !isRecord(config.roles) || !isRecord(config.skills) || !isRecord(config.mcps)) {
    throw new HarnessError("Configuration must define roles, skills, and mcps maps");
  }

  const githubTools = new Set<unknown>(githubToolNames);
  const isToolList = (tools: unknown): boolean =>
    Array.isArray(tools) && tools.every((name) => githubTools.has(name));

  for (const [role, value] of Object.entries(config.roles)) {
    if (!isIdentifier(role) ||
        !supportedRoles.includes(role as (typeof supportedRoles)[number]) ||
        !value ||
        typeof value.model !== "string" || !value.model ||
        typeof value.instructions !== "string" || !value.instructions ||
        (value.effort !== undefined && !effortLevels.includes(value.effort)) ||
        !isMaxTurns(value.max_turns) ||
        (value.max_budget_usd !== undefined && !isMaxBudgetUsd(value.max_budget_usd)) ||
        !isToolList(value.tools)) {
      throw new HarnessError(`Invalid role configuration: ${role}`);
    }
  }

  if (!Object.keys(config.roles).length) {
    throw new HarnessError("At least one agent role must be configured");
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
