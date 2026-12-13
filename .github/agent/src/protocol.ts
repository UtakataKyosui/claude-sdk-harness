import { isIdentifier } from "./config.js";
import { supportedRoles, type IssueCommentCommand } from "./types.js";

export function parseCommand(body: unknown): IssueCommentCommand | null {
  if (typeof body !== "string") return null;
  const input = body.trim();
  if (!input.startsWith("@claude ")) return null;

  const tokens = input.slice("@claude ".length);
  const roleToken = takeToken(tokens);
  if (!roleToken || roleToken.value !== "--role") return null;
  const roleValue = takeToken(roleToken.rest);
  if (!roleValue || !isIdentifier(roleValue.value) ||
      !supportedRoles.includes(roleValue.value as (typeof supportedRoles)[number])) return null;

  let rest = roleValue.rest;
  let stack: string | undefined;
  let mcps: string[] | undefined;
  while (rest.startsWith("--")) {
    const option = takeToken(rest);
    if (!option) return null;
    const value = takeToken(option.rest);
    if (!value) return null;
    if (option.value === "--stack" && stack === undefined) stack = value.value;
    else if (option.value === "--mcp" && mcps === undefined) {
      const selectedMcps = value.value.split(",");
      if (selectedMcps.length === 0 || selectedMcps.some((mcp) => !isIdentifier(mcp)) ||
          new Set(selectedMcps).size !== selectedMcps.length) return null;
      mcps = selectedMcps;
    }
    else return null;
    rest = value.rest;
  }

  const instruction = rest.trim();
  if (!instruction || (stack !== undefined && !isIdentifier(stack))) return null;
  return {
    role: roleValue.value,
    stack: stack ?? "pstack",
    mcps: mcps ?? ["github"],
    instruction
  };
}

export function parsePositiveSafeInteger(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "string" && !/^[1-9]\d*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export function repositoryIdentity(repository: string, owner: string): boolean {
  const parts = repository.split("/");
  return parts.length === 2 && parts[0] === owner &&
    parts.every((part) => /^[A-Za-z0-9_.-]+$/.test(part));
}

function takeToken(input: string): { value: string; rest: string } | null {
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(input.trimStart());
  if (!match) return null;
  return { value: match[1], rest: match[2] ?? "" };
}
