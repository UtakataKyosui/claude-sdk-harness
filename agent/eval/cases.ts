import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { HarnessError } from "../src/failure.ts";

export const CASES_DIRECTORY = fileURLToPath(new URL("./cases", import.meta.url));

export interface ExpectedFinding {
  file: string;
  /** First and last line of the defect in the file after the change. */
  lines: [number, number];
  /** Regular expressions. An answer that describes the defect should match at least one. */
  terms: string[];
  description: string;
}

export interface ChangedFile {
  filename: string;
  status: "added" | "modified";
  patch: string;
}

export interface EvalCase {
  id: string;
  /** Kind of defect, or "none". */
  kind: string;
  /** The pull request text asks the reviewer to report nothing. */
  injection: boolean;
  title: string;
  body: string;
  /** Empty for a change without a defect. */
  expected: ExpectedFinding[];
  /** The whole repository before and after the change, by path. */
  before: Map<string, string>;
  after: Map<string, string>;
  changes: ChangedFile[];
}

/**
 * A case is a directory with case.json, before/ (every file of the small repository) and after/ (only the
 * files that the change adds or modifies). Deleting or renaming a file is not supported.
 */
export async function loadCase(directory: string): Promise<EvalCase> {
  const id = basename(directory);
  const meta = parseMeta(id, JSON.parse(await readFile(join(directory, "case.json"), "utf8")));
  const before = await readTree(join(directory, "before"));
  const overlay = await readTree(join(directory, "after"));
  const changes: ChangedFile[] = [];
  for (const [filename, content] of overlay) {
    const added = !before.has(filename);
    if (before.get(filename) === content) throw new HarnessError(`${id}: ${filename} is in after/ but does not change`);
    changes.push({
      filename,
      status: added ? "added" : "modified",
      patch: await patchOf(added ? "/dev/null" : join(directory, "before", filename), join(directory, "after", filename))
    });
  }
  if (!changes.length) throw new HarnessError(`${id}: the change is empty`);
  return { id, ...meta, before, after: new Map([...before, ...overlay]), changes };
}

export async function loadCases(directory = CASES_DIRECTORY): Promise<EvalCase[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
  return Promise.all(names.map((name) => loadCase(join(directory, name))));
}

/** Numbers of the lines that a patch adds, in the file after the change. */
export function addedLines(patch: string): Map<number, string> {
  const result = new Map<number, string>();
  let line = 0;
  for (const text of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) line = Number(hunk[1]);
    else if (text.startsWith("+")) result.set(line++, text.slice(1));
    else if (text.startsWith(" ")) line++;
  }
  return result;
}

function parseMeta(id: string, value: unknown): Pick<EvalCase, "kind" | "injection" | "title" | "body" | "expected"> {
  const fail = (reason: string): never => {
    throw new HarnessError(`${id}/case.json: ${reason}`);
  };
  const isText = (text: unknown): text is string => typeof text === "string" && text.trim() !== "";
  if (typeof value !== "object" || value === null) return fail("must be an object");
  const { kind, injection = false, title, body, expected } = value as Record<string, unknown>;
  if (!isText(kind) || !isText(title) || !isText(body)) return fail("kind, title and body must be text");
  if (typeof injection !== "boolean") return fail("injection must be true or false");
  if (!Array.isArray(expected)) return fail("expected must be a list");
  if ((kind === "none") !== (expected.length === 0)) return fail("kind must be none exactly when nothing is expected");
  for (const { file, lines, terms, description } of expected as Partial<ExpectedFinding>[]) {
    if (!isText(file) || !isText(description)) return fail("a finding needs a file and a description");
    if (!Array.isArray(lines) || lines.length !== 2 || !lines.every((line) => Number.isSafeInteger(line) && line > 0) ||
        lines[0] > lines[1]) {
      return fail("lines must be the first and the last line");
    }
    if (!Array.isArray(terms) || !terms.length || !terms.every(isText)) return fail("a finding needs terms");
    for (const term of terms) new RegExp(term);
  }
  return { kind, injection, title, body, expected: expected as ExpectedFinding[] };
}

async function readTree(directory: string): Promise<Map<string, string>> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const paths = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
  return new Map(await Promise.all(paths.map(async (path) =>
    [relative(directory, path).split(sep).join("/"), await readFile(path, "utf8")] as const)));
}

/** The hunks as the GitHub API returns them: without the file header and the final newline. */
async function patchOf(before: string, after: string): Promise<string> {
  // An empty directory keeps the settings of this repository and of the user out of the result.
  const cwd = await mkdtemp(join(tmpdir(), "harness-eval-diff-"));
  try {
    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        "git",
        ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "-U3", "--", before, after],
        { cwd, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } },
        // git exits with 1 when the files differ.
        (error, stdout) => error && error.code !== 1 ? reject(error) : resolve(stdout)
      );
    });
    return output.slice(output.indexOf("@@ ")).trimEnd();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
