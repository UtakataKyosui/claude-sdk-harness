import { chunks } from "./chunks.ts";

/** The most addresses that the mail service accepts in one request. */
const MAX_ADDRESSES = 50;

export interface Mailer {
  send(addresses: readonly string[], text: string): Promise<void>;
}

export async function announce(mailer: Mailer, addresses: readonly string[], text: string): Promise<void> {
  for (const group of chunks(addresses, MAX_ADDRESSES)) await mailer.send(group, text);
}
