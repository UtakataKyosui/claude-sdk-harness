export interface Mailer {
  send(addresses: readonly string[], text: string): Promise<void>;
}

export async function announce(mailer: Mailer, addresses: readonly string[], text: string): Promise<void> {
  if (addresses.length) await mailer.send(addresses, text);
}
