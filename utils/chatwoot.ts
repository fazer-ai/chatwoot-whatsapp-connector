// Chatwoot API client. Domain-agnostic: every call is scoped to a `origin` the
// user grants an optional host permission for. Auth uses the user's personal
// access token (api_access_token), obtained once from the browser session
// cookie and cached in storage.

import { browser } from "wxt/browser";
import type { ExtractedSession } from "./extractor";
import { t } from "./i18n";
import type { ChatwootConfig } from "./storage";

export interface ChatwootInbox {
  id: number;
  name: string;
  channel_type: string;
  provider?: string;
  phone_number?: string;
  provider_connection?: {
    connection?: string;
    qr_data_url?: string | null;
    error?: string | null;
  };
}

export interface Connection {
  accessToken: string;
  accountId: number;
  userName?: string;
}

const hostPattern = (origin: string) => `${origin}/*`;

export async function hasHostPermission(origin: string): Promise<boolean> {
  return browser.permissions.contains({ origins: [hostPattern(origin)] });
}

export async function requestHostPermission(origin: string): Promise<boolean> {
  return browser.permissions.request({ origins: [hostPattern(origin)] });
}

// devise-token-auth headers cached (as JSON) in the non-HttpOnly cookie the
// Chatwoot SPA writes. Only access-token / client / uid are validated server-side.
async function readSessionCookie(
  origin: string,
): Promise<Record<string, string> | null> {
  const cookie = await browser.cookies.get({
    url: origin,
    name: "cw_d_session_info",
  });
  if (!cookie?.value) return null;
  for (const raw of [decodeURIComponent(cookie.value), cookie.value]) {
    try {
      return JSON.parse(raw);
    } catch {
      /* try the next form */
    }
  }
  return null;
}

const cookieAuthHeaders = (cookie: Record<string, string>) => ({
  "access-token": cookie["access-token"] ?? "",
  client: cookie.client ?? "",
  uid: cookie.uid ?? "",
  "token-type": cookie["token-type"] ?? "Bearer",
  expiry: cookie.expiry ?? "",
});

const tokenHeaders = (accessToken: string) => ({
  api_access_token: accessToken,
});

interface ProfileResponse {
  access_token?: string;
  account_id?: number;
  name?: string;
  accounts?: { id: number; name?: string; role?: string }[];
}

async function fetchProfile(
  origin: string,
  headers: Record<string, string>,
): Promise<ProfileResponse> {
  const res = await fetch(`${origin}/api/v1/profile`, {
    headers,
    credentials: "omit",
  });
  if (!res.ok) {
    throw new Error(`${t("errProfileFailed")} (${res.status})`);
  }
  return res.json();
}

// Connect using the browser's Chatwoot session cookie (auto-detect). Trades the
// session headers for the more stable api_access_token, which we then cache.
export async function connectFromCookie(origin: string): Promise<Connection> {
  const cookie = await readSessionCookie(origin);
  if (!cookie?.["access-token"]) {
    throw new Error(t("errNoSession"));
  }
  const profile = await fetchProfile(origin, cookieAuthHeaders(cookie));
  if (!profile.access_token) {
    throw new Error(t("errNoAccessToken"));
  }
  return {
    accessToken: profile.access_token,
    accountId: profile.account_id ?? profile.accounts?.[0]?.id ?? 0,
    userName: profile.name,
  };
}

async function listInboxes(config: ChatwootConfig): Promise<ChatwootInbox[]> {
  const res = await fetch(
    `${config.origin}/api/v1/accounts/${config.accountId}/inboxes`,
    { headers: tokenHeaders(config.accessToken), credentials: "omit" },
  );
  if (!res.ok) throw new Error(`${t("errListInboxes")} (${res.status})`);
  const data = await res.json();
  return (data.payload ?? data) as ChatwootInbox[];
}

const isImportable = (inbox: ChatwootInbox) =>
  inbox.channel_type === "Channel::Whatsapp" &&
  inbox.provider === "baileys" &&
  inbox.provider_connection?.connection !== "open";

export async function listImportableInboxes(
  config: ChatwootConfig,
): Promise<ChatwootInbox[]> {
  return (await listInboxes(config)).filter(isImportable);
}

export async function getInbox(
  config: ChatwootConfig,
  inboxId: number,
): Promise<ChatwootInbox> {
  const res = await fetch(
    `${config.origin}/api/v1/accounts/${config.accountId}/inboxes/${inboxId}`,
    { headers: tokenHeaders(config.accessToken), credentials: "omit" },
  );
  if (!res.ok) throw new Error(`${t("errFetchInbox")} (${res.status})`);
  return res.json();
}

export async function importSession(
  config: ChatwootConfig,
  inboxId: number,
  session: ExtractedSession,
): Promise<void> {
  const res = await fetch(
    `${config.origin}/api/v1/accounts/${config.accountId}/inboxes/${inboxId}/import_whatsapp_session`,
    {
      method: "POST",
      headers: {
        ...tokenHeaders(config.accessToken),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ session }),
      credentials: "omit",
    },
  );
  if (!res.ok) {
    let message = `${t("errImportFailed")} (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* keep the status-based message */
    }
    throw new Error(message);
  }
}
