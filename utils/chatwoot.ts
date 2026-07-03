// Chatwoot API client. Domain-agnostic and permission-light: instead of a broad
// host permission plus the cookies API, every request runs *inside* the user's
// own Chatwoot tab via activeTab + scripting. A tiny injected function performs
// the same-origin call there, so the only access needed is the temporary,
// user-initiated activeTab grant on the tab the user already has open. The
// extracted WhatsApp session still never touches storage or logs.

import { browser } from "wxt/browser";
import type { ExtractedSession } from "./extractor";
import { t } from "./i18n";

// Raised when detecting the Chatwoot session on the active tab fails. `retriable`
// distinguishes "this isn't a logged-in Chatwoot tab" (false — re-checking the
// same tab can't help; the user must switch tabs and reopen) from "this looks
// like Chatwoot but the API hiccuped" (true — a plain retry may recover). Only
// the retriable case warrants a retry affordance.
export class DetectionError extends Error {
  retriable: boolean;
  constructor(message: string, retriable: boolean) {
    super(message);
    this.name = "DetectionError";
    this.retriable = retriable;
  }
}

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

// A live handle to the Chatwoot tab the user is on. Never persisted: the tabId is
// only valid while that tab is open, so the flow re-detects it each popup open.
export interface ChatwootSession extends Connection {
  origin: string;
  tabId: number;
}

interface ApiResult {
  ok: boolean;
  status: number;
  data: unknown;
}

// Runs an authenticated API request from within the Chatwoot page (same-origin),
// using the user's api_access_token. Same-origin means no host permission is
// needed; activeTab already grants injection into the tab the user invoked us on.
async function apiViaTab(
  tabId: number,
  path: string,
  accessToken: string,
  method = "GET",
  body: string | null = null,
): Promise<ApiResult> {
  let injected;
  try {
    injected = await browser.scripting.executeScript({
      target: { tabId },
      func: async (
        p: string,
        token: string,
        m: string,
        b: string | null,
      ): Promise<ApiResult> => {
        try {
          const headers: Record<string, string> = { api_access_token: token };
          if (b) headers["Content-Type"] = "application/json";
          const r = await fetch(p, {
            method: m,
            headers,
            body: b ?? undefined,
            credentials: "omit",
          });
          let data: unknown = null;
          try {
            data = await r.json();
          } catch {
            /* non-JSON body */
          }
          return { ok: r.ok, status: r.status, data };
        } catch {
          return { ok: false, status: 0, data: null };
        }
      },
      args: [path, accessToken, method, body],
    });
  } catch {
    // The Chatwoot tab was closed or navigated mid-flow, so the activeTab grant
    // is gone and injection rejects. Return the sentinel so callers surface a
    // localized failure instead of a raw "No tab with id" exception.
    return { ok: false, status: 0, data: null };
  }
  const res = injected[0];
  return (
    (res?.result as ApiResult | undefined) ?? {
      ok: false,
      status: 0,
      data: null,
    }
  );
}

interface ProfileResponse {
  access_token?: string;
  account_id?: number;
  name?: string;
  accounts?: { id: number; name?: string; role?: string }[];
}

interface ConnectResult {
  ok: boolean;
  status: number;
  profile: ProfileResponse | null;
  noSession?: boolean;
}

// Connect by injecting into the user's Chatwoot tab: read the devise-token-auth
// headers from the non-HttpOnly session cookie (in the page, so no cookies
// permission), call /api/v1/profile, and trade them for the stable
// api_access_token that later calls use.
export async function connectViaTab(tabId: number): Promise<Connection> {
  const [res] = await browser.scripting.executeScript({
    target: { tabId },
    func: async (): Promise<ConnectResult> => {
      const raw = document.cookie
        .split("; ")
        .find((c) => c.startsWith("cw_d_session_info="))
        ?.slice("cw_d_session_info=".length);
      if (!raw) return { ok: false, status: 0, profile: null, noSession: true };
      let cookie: Record<string, string> | null = null;
      for (const form of [decodeURIComponent(raw), raw]) {
        try {
          cookie = JSON.parse(form);
          break;
        } catch {
          /* try the next form */
        }
      }
      if (!cookie?.["access-token"]) {
        return { ok: false, status: 0, profile: null, noSession: true };
      }
      try {
        const r = await fetch("/api/v1/profile", {
          headers: {
            "access-token": cookie["access-token"] ?? "",
            client: cookie.client ?? "",
            uid: cookie.uid ?? "",
            "token-type": cookie["token-type"] ?? "Bearer",
            expiry: cookie.expiry ?? "",
          },
          credentials: "omit",
        });
        let profile: ProfileResponse | null = null;
        try {
          profile = await r.json();
        } catch {
          /* non-JSON body */
        }
        return { ok: r.ok, status: r.status, profile };
      } catch {
        return { ok: false, status: 0, profile: null };
      }
    },
  });
  const r = res?.result as ConnectResult | undefined;
  // No session cookie on this tab: it isn't a logged-in Chatwoot — not retriable.
  if (!r || r.noSession) throw new DetectionError(t("errNoSession"), false);
  // Cookie was present (so this IS a Chatwoot tab) but the profile call failed —
  // transient, worth a retry.
  if (!r.ok) throw new DetectionError(`${t("errProfileFailed")} (${r.status})`, true);
  const profile = r.profile;
  if (!profile?.access_token) throw new DetectionError(t("errNoAccessToken"), true);
  return {
    accessToken: profile.access_token,
    accountId: profile.account_id ?? profile.accounts?.[0]?.id ?? 0,
    userName: profile.name,
  };
}

const isImportable = (inbox: ChatwootInbox) =>
  inbox.channel_type === "Channel::Whatsapp" &&
  inbox.provider === "baileys" &&
  inbox.provider_connection?.connection !== "open";

export async function listImportableInboxes(
  session: ChatwootSession,
): Promise<ChatwootInbox[]> {
  const res = await apiViaTab(
    session.tabId,
    `/api/v1/accounts/${session.accountId}/inboxes`,
    session.accessToken,
  );
  if (!res.ok) throw new Error(`${t("errListInboxes")} (${res.status})`);
  const data = res.data as { payload?: ChatwootInbox[] } | ChatwootInbox[];
  const list = Array.isArray(data) ? data : (data.payload ?? []);
  return list.filter(isImportable);
}

export async function getInbox(
  session: ChatwootSession,
  inboxId: number,
): Promise<ChatwootInbox> {
  const res = await apiViaTab(
    session.tabId,
    `/api/v1/accounts/${session.accountId}/inboxes/${inboxId}`,
    session.accessToken,
  );
  if (!res.ok) throw new Error(`${t("errFetchInbox")} (${res.status})`);
  return res.data as ChatwootInbox;
}

export async function importSession(
  session: ChatwootSession,
  inboxId: number,
  waSession: ExtractedSession,
): Promise<void> {
  const res = await apiViaTab(
    session.tabId,
    `/api/v1/accounts/${session.accountId}/inboxes/${inboxId}/import_whatsapp_session`,
    session.accessToken,
    "POST",
    JSON.stringify({ session: waSession }),
  );
  if (!res.ok) {
    const body = res.data as { error?: string } | null;
    throw new Error(body?.error ?? `${t("errImportFailed")} (${res.status})`);
  }
}
