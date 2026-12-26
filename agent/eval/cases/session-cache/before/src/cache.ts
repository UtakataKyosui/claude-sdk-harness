interface Entry {
  value: string;
  expiresAt: number;
}

export class Cache {
  readonly #entries = new Map<string, Entry>();

  /** `ttl` is in seconds. */
  set(key: string, value: string, ttl: number): void {
    this.#entries.set(key, { value, expiresAt: Date.now() + ttl * 1000 });
  }

  get(key: string): string | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt > Date.now()) return entry.value;
    this.#entries.delete(key);
    return undefined;
  }
}
