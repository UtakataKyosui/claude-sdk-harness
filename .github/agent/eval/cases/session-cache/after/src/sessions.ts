import type { Cache } from "./cache.ts";

const SESSION_TTL = 60 * 60 * 1000;

export function saveSession(cache: Cache, id: string, userId: string): void {
  cache.set(`session:${id}`, userId, SESSION_TTL);
}

export function sessionUser(cache: Cache, id: string): string | undefined {
  return cache.get(`session:${id}`);
}
