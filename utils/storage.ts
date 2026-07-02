// Persisted Chatwoot connection (the user's instance + a personal access token).
// The access token is stored in browser.storage.local (extension-private). The
// extracted WhatsApp session is NEVER stored — it is used once and dropped.

import { browser } from "wxt/browser";

export interface ChatwootConfig {
  origin: string;
  accessToken: string;
  accountId: number;
  userName?: string;
}

const KEY = "chatwoot_config";
const ACTIVE_IMPORT_KEY = "active_import";
const MANAGED_KEY = "managed_connections";

export async function getConfig(): Promise<ChatwootConfig | null> {
  const stored = await browser.storage.local.get(KEY);
  return (stored[KEY] as ChatwootConfig | undefined) ?? null;
}

export async function setConfig(config: ChatwootConfig): Promise<void> {
  await browser.storage.local.set({ [KEY]: config });
}

export async function clearConfig(): Promise<void> {
  await browser.storage.local.remove(KEY);
}

// A single in-flight import, persisted so closing/reopening the popup resumes
// the "waiting for online" state instead of losing it. The import POST already
// reached the server, so resuming just re-polls the inbox. No session data here.
export interface ActiveImport {
  origin: string;
  accountId: number;
  inboxId: number;
  inboxName: string;
  phone?: string;
  startedAt: number;
}

export async function getActiveImport(): Promise<ActiveImport | null> {
  const stored = await browser.storage.local.get(ACTIVE_IMPORT_KEY);
  return (stored[ACTIVE_IMPORT_KEY] as ActiveImport | undefined) ?? null;
}

export async function setActiveImport(value: ActiveImport): Promise<void> {
  await browser.storage.local.set({ [ACTIVE_IMPORT_KEY]: value });
}

export async function clearActiveImport(): Promise<void> {
  await browser.storage.local.remove(ACTIVE_IMPORT_KEY);
}

// Local record of connections this extension imported a session into — for the
// user's own reference. Keyed by origin + inboxId. No session data, ever.
export interface ManagedConnection {
  origin: string;
  accountId: number;
  inboxId: number;
  inboxName: string;
  phone?: string;
  importedAt: number;
}

export async function getManagedConnections(): Promise<ManagedConnection[]> {
  const stored = await browser.storage.local.get(MANAGED_KEY);
  return (stored[MANAGED_KEY] as ManagedConnection[] | undefined) ?? [];
}

export async function recordManagedConnection(
  entry: ManagedConnection,
): Promise<void> {
  const list = await getManagedConnections();
  const rest = list.filter(
    (c) => !(c.origin === entry.origin && c.inboxId === entry.inboxId),
  );
  rest.unshift(entry);
  await browser.storage.local.set({ [MANAGED_KEY]: rest.slice(0, 20) });
}

export async function forgetManagedConnection(
  origin: string,
  inboxId: number,
): Promise<void> {
  const list = await getManagedConnections();
  await browser.storage.local.set({
    [MANAGED_KEY]: list.filter(
      (c) => !(c.origin === origin && c.inboxId === inboxId),
    ),
  });
}
