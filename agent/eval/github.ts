import { API_ROOT, type Fetcher } from "../src/github-api.ts";
import type { EvalCase } from "./cases.ts";

export const OWNER = "example-owner";
export const REPOSITORY = `${OWNER}/example-shop`;
export const PULL_REQUEST = 7;
export const COMMENT_ID = 11;
const HEAD = "b".repeat(40);
const BASE = "a".repeat(40);

export interface FakeGitHub {
  fetcher: Fetcher;
  /** Bodies of the comments that the run posted. */
  comments: string[];
  /** Issues that the model created. */
  issues: { title: string; body: string }[];
  /** Requests without an answer here. The model or a newer runner needs something that this file does not imitate. */
  unknown: string[];
}

/** Answers the GitHub requests of one run from a case. It never opens a connection. */
export function fakeGitHub(evalCase: EvalCase, commentBody: string): FakeGitHub {
  const comments: string[] = [];
  const issues: FakeGitHub["issues"] = [];
  const unknown: string[] = [];
  const root = `/repos/${REPOSITORY}`;
  const pullUrl = `https://github.com/${REPOSITORY}/pull/${PULL_REQUEST}`;
  const triggerComment = {
    id: COMMENT_ID,
    body: commentBody,
    user: { login: OWNER },
    performed_via_github_app: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z"
  };
  const files = evalCase.changes.map((change) => ({
    ...change,
    changes: change.patch?.split("\n").filter((line) => /^[+-]/.test(line)).length ?? 0,
    contents_url: `${API_ROOT}${root}/contents/${encodeURIComponent(change.filename)}?ref=${HEAD}`
  }));
  const page = <T>(items: readonly T[], query: URLSearchParams): T[] => {
    const size = Number(query.get("per_page") ?? 30);
    const start = (Number(query.get("page") ?? 1) - 1) * size;
    return items.slice(start, start + size);
  };

  const get = (path: string, query: URLSearchParams): unknown => {
    switch (path) {
      case `${root}/commits`:
        return [{ sha: BASE }];
      case `${root}/issues/comments/${COMMENT_ID}`:
        return triggerComment;
      case `${root}/issues/${PULL_REQUEST}`:
        return {
          number: PULL_REQUEST,
          title: evalCase.title,
          body: evalCase.body,
          html_url: pullUrl,
          comments: 1,
          pull_request: { url: `${API_ROOT}${root}/pulls/${PULL_REQUEST}` }
        };
      case `${root}/issues/${PULL_REQUEST}/comments`:
        return page([triggerComment], query);
      case `${root}/pulls/${PULL_REQUEST}`:
        return {
          number: PULL_REQUEST,
          title: evalCase.title,
          body: evalCase.body,
          html_url: pullUrl,
          changed_files: files.length,
          head: { sha: HEAD, ref: "change", repo: { full_name: REPOSITORY } },
          base: { sha: BASE, ref: "main", repo: { full_name: REPOSITORY } }
        };
      case `${root}/pulls/${PULL_REQUEST}/files`:
        return page(files, query);
      case `${root}/labels/Agent%20Generated`:
        return { name: "Agent Generated" };
      case "/search/code":
        return { items: search(evalCase.before, query.get("q") ?? "") };
    }
    if (path.startsWith(`${root}/contents/`)) {
      const file = decodeURIComponent(path.slice(`${root}/contents/`.length));
      const changed = [HEAD, "change", `refs/pull/${PULL_REQUEST}/head`].includes(query.get("ref") ?? "");
      const content = (changed ? evalCase.after : evalCase.before).get(file);
      if (content === undefined) return null;
      const bytes = Buffer.from(content);
      const url = `${API_ROOT}${path}?${query}`;
      return { type: "file", url, size: bytes.length, encoding: "base64", content: bytes.toString("base64") };
    }
    return undefined;
  };

  const post = (path: string, body: string): unknown => {
    if (path === `${root}/issues/${PULL_REQUEST}/comments`) {
      comments.push((JSON.parse(body) as { body: string }).body);
      return { html_url: `${pullUrl}#issuecomment-${COMMENT_ID + comments.length}` };
    }
    if (path === `${root}/issues`) {
      const { title, body: text } = JSON.parse(body) as { title: string; body: string };
      issues.push({ title, body: text });
      const number = PULL_REQUEST + issues.length;
      return { number, html_url: `https://github.com/${REPOSITORY}/issues/${number}`, labels: ["Agent Generated"] };
    }
    return undefined;
  };

  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
    if (url.origin === API_ROOT) {
      // The runner tries its write permissions with an empty body, which GitHub refuses as invalid.
      if (method === "POST" && init?.body === "{}") return json(422, { message: "Invalid request." });
      const answer = method === "GET" ? get(url.pathname, url.searchParams)
        : method === "POST" ? post(url.pathname, String(init?.body)) : undefined;
      if (answer === null) return json(404, { message: "Not Found" });
      if (answer !== undefined) return json(method === "POST" ? 201 : 200, answer);
    }
    unknown.push(`${method} ${url.origin}${url.pathname}`);
    return json(404, { message: "Not Found" });
  }) as Fetcher;
  return { fetcher, comments, issues, unknown };
}

/** Like GitHub, searches the default branch. A file matches when its path or content has every word. */
function search(files: ReadonlyMap<string, string>, query: string): { path: string; html_url: string }[] {
  const words = query.replace(/^repo:\S+\s*/, "").toLowerCase().split(/[\s"]+/).filter(Boolean);
  return [...files]
    .filter(([path, content]) => words.length && words.every((word) => `${path}\n${content}`.toLowerCase().includes(word)))
    .map(([path]) => ({ path, html_url: `https://github.com/${REPOSITORY}/blob/main/${path}` }));
}
