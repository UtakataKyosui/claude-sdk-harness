import { tokenPattern } from "./credentials.ts";
import { HarnessError } from "./failure.ts";
import { githubRequest, type Fetcher } from "./github-api.ts";

/**
 * The rules for changes that Claude proposes. Uses Node.js alone. The tool applies them for early feedback;
 * the job that writes applies them again and trusts nothing that the first job produced.
 * An error names a file only by its position, because the path is model output.
 */
export const PROPOSAL_FILE = "proposal.json";
export const proposalLimits = { files: 10, bytesPerFile: 50_000, bytes: 200_000, title: 200, body: 20_000 } as const;
export const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const sensitiveName = /secret|credential|token|password|\.env/i;

const readableExtensions = new Set([
  ".c", ".cc", ".cpp", ".cs", ".css", ".go", ".h", ".hpp", ".html", ".java", ".js",
  ".jsx", ".md", ".mdx", ".php", ".py", ".rb", ".rs", ".sh", ".sql", ".swift", ".toml",
  ".ts", ".tsx", ".txt", ".vue", ".xml", ".yaml", ".yml"
]);
/** Files that define an action, pin dependencies, or instruct other AI tools. */
const protectedName = /^(?:action\.ya?ml|(?:claude|claude\.local|agents)\.md|(?:.*[-_.])?lock\.[a-z]+)$/i;
/** Control, format, surrogate and line separator characters. */
const invisible = /[\p{C}\p{Zl}\p{Zp}]/u;

export interface Proposal {
  /** The commit that the files were read from: of the default branch, or the head of the pull request to update. */
  base: string;
  title: string;
  body: string;
  files: Array<{ path: string; content: string }>;
}

export interface Target {
  path: string;
  exists: boolean;
  mode: "100644" | "100755";
}

const proposalBranchPattern = /^claude\/issue-([1-9]\d{0,9})-[1-9]\d{0,19}-[1-9]\d{0,19}$/;

export function proposalBranch(issueNumber: number, run: { id: string; attempt: string }): string {
  return `claude/issue-${issueNumber}-${run.id}-${run.attempt}`;
}

export interface PullRequest {
  state?: unknown;
  draft?: unknown;
  user?: { login?: unknown } | null;
  base?: { ref?: unknown };
  head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } | null };
}

/**
 * The issue that the writing job of this harness made the pull request for. The text of a pull request can name
 * any issue, so only its author and a branch of this repository count. Someone with write access can imitate both.
 */
export function sourceIssueOf({ user, head }: PullRequest, repository: string): number | undefined {
  if (user?.login !== "github-actions[bot]" || head?.repo?.full_name !== repository) return undefined;
  const issueNumber = typeof head.ref === "string" ? proposalBranchPattern.exec(head.ref)?.[1] : undefined;
  return issueNumber === undefined ? undefined : Number(issueNumber);
}

/** The branch of a pull request that a proposal may add a commit to, and its head. Throws the reason if there is none. */
export async function updatableBranch(
  token: string,
  repository: string,
  pullRequest: number,
  defaultBranch: string,
  fetcher: Fetcher
): Promise<{ branch: string; head: string }> {
  const pull = await githubRequest<PullRequest>(token, repository, `/pulls/${pullRequest}`, { method: "GET" }, fetcher);
  const branch = pull.head?.ref;
  const head = pull.head?.sha;
  if (sourceIssueOf(pull, repository) === undefined || typeof branch !== "string" || branch === defaultBranch) {
    throw new HarnessError("Only a pull request that implement.yml opened can be updated; ask in an issue for a new one");
  }
  if (pull.base?.ref !== defaultBranch) throw new HarnessError("The pull request does not target the default branch");
  if (pull.state !== "open") throw new HarnessError("The pull request is not open");
  // A draft cannot be merged, so a reviewed change cannot be replaced just before the merge.
  if (pull.draft !== true) throw new HarnessError("The pull request is not a draft; convert it to a draft to have it updated");
  if (typeof head !== "string" || !commitPattern.test(head)) {
    throw new HarnessError("The head commit of the pull request could not be determined");
  }
  return { branch, head };
}

export function hasReadableExtension(filename: string): boolean {
  return readableExtensions.has(filename.slice(filename.lastIndexOf(".")).toLowerCase());
}

function isPlainPath(path: string): boolean {
  return path.length <= 500 && !path.includes("\\") && !invisible.test(path) &&
    path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Comma-separated files and directories of the calling repository. They can only narrow the fixed rules. */
export function parseProtectedPaths(input: string | undefined): string[] {
  if (!input?.trim()) return [];
  return input.split(",").map((entry) => {
    const path = entry.trim().replace(/\/$/, "");
    if (!isPlainPath(path) || /[*?]/.test(path)) {
      throw new HarnessError("The protected_paths input must list paths from the repository root, without patterns");
    }
    return path.toLowerCase();
  });
}

function pathProblem(path: string, protectedPaths: readonly string[]): string | null {
  if (!isPlainPath(path)) return "has an invalid path";
  const segments = path.split("/");
  const filename = segments.at(-1) ?? "";
  if (segments.some((segment) => segment.startsWith("."))) return "is in a place whose name starts with a dot";
  if (sensitiveName.test(path)) return "has a path that suggests a secret";
  if (protectedName.test(filename)) return "is a lockfile, an action definition or an instruction file for AI tools";
  if (!hasReadableExtension(filename)) return "has an extension that is not allowed";
  const lower = path.toLowerCase();
  if (protectedPaths.some((entry) => lower === entry || lower.startsWith(`${entry}/`))) {
    return "is protected by the protected_paths input";
  }
  return null;
}

/** Accepts the proposal as a whole or throws. */
export function checkProposal(value: unknown, protectedPaths: readonly string[]): Proposal {
  const { base, title, body, files } = (value ?? {}) as Record<string, unknown>;
  if (typeof base !== "string" || !commitPattern.test(base)) throw new HarnessError("The proposal names no valid base commit");
  if (typeof title !== "string" || !title.trim() || title.length > proposalLimits.title || invisible.test(title)) {
    throw new HarnessError(`The proposal needs a title of one line and at most ${proposalLimits.title} characters`);
  }
  if (typeof body !== "string" || body.length > proposalLimits.body || !isText(body)) {
    throw new HarnessError(`The proposal needs a text body of at most ${proposalLimits.body} characters`);
  }
  if (!Array.isArray(files) || files.length < 1 || files.length > proposalLimits.files) {
    throw new HarnessError(`The proposal must change 1 to ${proposalLimits.files} files`);
  }

  const seen = new Set<string>();
  let bytes = 0;
  const checked = files.map((file: unknown, index) => {
    const refuse = (problem: string) => new HarnessError(`File ${index + 1} of the proposal ${problem}`);
    const { path, content } = (file ?? {}) as Record<string, unknown>;
    if (typeof path !== "string" || typeof content !== "string") throw refuse("is malformed");
    const problem = pathProblem(path, protectedPaths);
    if (problem) throw refuse(problem);
    if (seen.has(path.toLowerCase())) throw refuse("appears twice");
    seen.add(path.toLowerCase());
    if (!isText(content)) throw refuse("is not plain text");
    const size = Buffer.byteLength(content);
    if (size > proposalLimits.bytesPerFile) throw refuse(`is larger than ${proposalLimits.bytesPerFile} bytes`);
    bytes += size;
    return { path, content };
  });
  if (bytes > proposalLimits.bytes) throw new HarnessError(`The proposal is larger than ${proposalLimits.bytes} bytes`);
  // search() ignores the state of the global pattern.
  if ([title, body, ...checked.flatMap(({ path, content }) => [path, content])].some((text) => text.search(tokenPattern) >= 0)) {
    throw new HarnessError("The proposal contains text in the format of a token");
  }
  return { base, title: title.trim(), body, files: checked };
}

/** U+FFFD appears when a file that is not UTF-8 was read as text; writing it back would damage the file. */
function isText(value: string): boolean {
  return !/[\0\uFFFD\p{Cs}]/u.test(value);
}

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
}

/**
 * Looks up every file in the base commit. Reads the Git trees, because the contents API follows symlinks.
 * An existing file must be a small regular file and keeps its mode.
 */
export async function resolveTargets(
  token: string,
  repository: string,
  { base, files }: Proposal,
  fetcher: Fetcher
): Promise<{ baseTree: string; targets: Target[] }> {
  const commit = await githubRequest<{ sha: string; tree: { sha: string } }>(
    token, repository, `/git/commits/${base}`, { method: "GET" }, fetcher
  );
  if (commit.sha !== base || !commitPattern.test(commit.tree?.sha)) {
    throw new HarnessError("The base commit of the proposal could not be read");
  }
  const trees = new Map<string, Promise<TreeEntry[]>>();
  const readTree = (sha: string) => {
    const known = trees.get(sha) ?? githubRequest<{ truncated: boolean; tree: TreeEntry[] }>(
      token, repository, `/git/trees/${sha}`, { method: "GET" }, fetcher
    ).then(({ truncated, tree }) => {
      if (truncated !== false) throw new HarnessError("A directory of the repository is too large to check");
      return tree;
    });
    trees.set(sha, known);
    return known;
  };

  const targets: Target[] = [];
  for (const [index, { path }] of files.entries()) {
    const segments = path.split("/");
    let tree: string | undefined = commit.tree.sha;
    let target: Target = { path, exists: false, mode: "100644" };
    for (const [depth, segment] of segments.entries()) {
      const entry: TreeEntry | undefined = (await readTree(tree)).find((candidate) => candidate.path === segment);
      if (!entry) break;
      if (depth < segments.length - 1) {
        if (entry.type !== "tree") throw new HarnessError(`File ${index + 1} of the proposal is below something that is not a directory`);
        tree = entry.sha;
        continue;
      }
      if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755") ||
          entry.size === undefined || entry.size > proposalLimits.bytesPerFile) {
        throw new HarnessError(`File ${index + 1} of the proposal would replace something other than a small regular file`);
      }
      target = { path, exists: true, mode: entry.mode };
    }
    targets.push(target);
  }
  return { baseTree: commit.tree.sha, targets };
}
