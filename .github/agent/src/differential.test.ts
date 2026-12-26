import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DEFAULT_CONFIG } from "./default-config.ts";
import { dispatch, isAuthorizedIssueComment } from "./dispatch.ts";
import { parseCommand } from "./protocol.ts";
import { supportedRoles, type IssueCommentEvent } from "./types.ts";

// Differential test against the Lean model in proofs/ (issue #7).
// The same table is evaluated by `lake env lean --run Proofs/Differential.lean` against the model.
// This test reads the JSON only; Lean is not required to run it.
const tablePath = fileURLToPath(new URL("../../../proofs/fixtures/protocol-cases.json", import.meta.url));

interface Table {
  supportedRoles: string[];
  defaultConfig: { roles: string[]; skills: string[]; mcps: string[] };
  parse: { name: string; body: string; expected: unknown }[];
  gate: {
    name: string;
    repository: string;
    owner: string;
    triggeringActor: string;
    event: unknown;
    expected: boolean;
  }[];
  dispatch: {
    name: string;
    env: Record<string, string>;
    event?: unknown;
    eventRaw?: string;
    expected: { outcome: "skipped" | "failed" | "emitted"; output: string | null };
  }[];
}

const table = JSON.parse(readFileSync(tablePath, "utf8")) as Table;

test("differential table is non-trivial", () => {
  assert.ok(table.parse.length >= 50);
  assert.ok(table.gate.length >= 30);
  assert.ok(table.dispatch.length >= 30);
  assert.ok(table.parse.some((c) => c.expected === null) && table.parse.some((c) => c.expected !== null));
  assert.ok(table.gate.some((c) => c.expected) && table.gate.some((c) => !c.expected));
});

test("table role and configuration keys match the implementation", () => {
  assert.deepEqual(table.supportedRoles, [...supportedRoles]);
  assert.deepEqual(table.defaultConfig.roles, Object.keys(DEFAULT_CONFIG.roles));
  assert.deepEqual(table.defaultConfig.skills, Object.keys(DEFAULT_CONFIG.skills));
  assert.deepEqual(table.defaultConfig.mcps, Object.keys(DEFAULT_CONFIG.mcps));
});

test("parseCommand agrees with the table", () => {
  for (const { name, body, expected } of table.parse) {
    assert.deepEqual(parseCommand(body), expected, name);
  }
});

test("isAuthorizedIssueComment agrees with the table", () => {
  for (const { name, repository, owner, triggeringActor, event, expected } of table.gate) {
    const actual = isAuthorizedIssueComment(event as IssueCommentEvent, repository, owner, triggeringActor);
    assert.equal(actual, expected, name);
  }
});

test("dispatch agrees with the table", async () => {
  for (const { name, env, event, eventRaw, expected } of table.dispatch) {
    const outputs: string[] = [];
    const run = dispatch({
      GITHUB_EVENT_PATH: "event.json",
      GITHUB_OUTPUT: "output.txt",
      ...env
    }, async () => eventRaw ?? JSON.stringify(event), async (_path, value) => { outputs.push(value); });

    let outcome: "skipped" | "failed" | "emitted";
    try {
      outcome = (await run) === null ? "skipped" : "emitted";
    } catch {
      outcome = "failed";
    }
    assert.equal(outcome, expected.outcome, name);
    assert.equal(outputs.length === 0 ? null : outputs.join(""), expected.output, name);
  }
});
