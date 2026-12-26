import { HarnessError } from "./failure.ts";

/** Uses Node.js alone: the gate and the closing step also call GitHub, without installed packages. */
export const API_ROOT = "https://api.github.com";

export type Fetcher = typeof fetch;

export async function githubRequest<T = unknown>(
  token: string,
  repository: string,
  path: string,
  init: { method: string; body?: string; signal?: AbortSignal },
  fetcher: Fetcher
): Promise<T> {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new HarnessError("Repository identity is invalid");
  }
  const response = await fetcher(`${API_ROOT}/repos/${repository}${path}`, {
    ...init,
    headers: requestHeaders(token)
  });
  if (!response.ok) throw apiFailure(response.status);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/** The status of a request whose content does not matter. A write is sent with an empty JSON object. */
export async function githubStatus(
  token: string,
  repository: string,
  path: string,
  method: "GET" | "POST",
  fetcher: Fetcher
): Promise<number | null> {
  try {
    const response = await fetcher(`${API_ROOT}/repos/${repository}${path}`, {
      method,
      ...(method === "POST" ? { body: "{}" } : {}),
      headers: requestHeaders(token),
      signal: AbortSignal.timeout(10_000)
    });
    return response.status;
  } catch {
    return null;
  }
}

export function requestHeaders(token: string): HeadersInit {
  if (!token) throw new HarnessError("GitHub token is unavailable");
  return {
    accept: "application/vnd.github+json",
    authorization: "Bearer " + token,
    "content-type": "application/json",
    "x-github-api-version": "2022-11-28"
  };
}

export function apiFailure(status: number): HarnessError {
  return new HarnessError(`GitHub API request failed (${status})`);
}
