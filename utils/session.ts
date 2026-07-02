import { browser } from "wxt/browser";
import { extractWhatsAppSession, type ExtractionResult } from "./extractor";
import { t } from "./i18n";

const WA_TAB_MATCH = "*://web.whatsapp.com/*";

interface WaTab {
  id?: number;
  url?: string;
}

export async function findWhatsAppTab(): Promise<WaTab | null> {
  const tabs = await browser.tabs.query({ url: WA_TAB_MATCH });
  return tabs[0] ?? null;
}

export type WaTabState =
  | { status: "absent" }
  | { status: "loggedOut"; tabId: number }
  | { status: "loggedIn"; tabId: number };

// Detects not just whether a WhatsApp Web tab is open, but whether it's logged
// in — WANoiseInfo/last-wid-md exist in localStorage only while a session is
// linked. Lets the popup nudge a re-login instead of offering import on a
// logged-out tab (which would hang/fail).
export async function getWhatsAppTabState(): Promise<WaTabState> {
  const tab = await findWhatsAppTab();
  if (!tab?.id) return { status: "absent" };
  try {
    const [r] = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: () => {
        try {
          return !!(
            localStorage.getItem("WANoiseInfo") &&
            localStorage.getItem("last-wid-md")
          );
        } catch {
          return false;
        }
      },
    });
    return { status: r?.result ? "loggedIn" : "loggedOut", tabId: tab.id };
  } catch {
    // Can't inspect the tab (permission/CSP) — assume logged out so the UI
    // prompts a login rather than a failing import.
    return { status: "loggedOut", tabId: tab.id };
  }
}

// Focuses an existing tab (and its window) instead of opening a new one.
export async function focusTab(tabId: number): Promise<void> {
  const tab = await browser.tabs.update(tabId, { active: true });
  if (tab?.windowId != null) {
    await browser.windows.update(tab.windowId, { focused: true });
  }
}

// Injects the extractor into the WhatsApp Web tab (MAIN world) and returns the
// session. The result never touches storage or logs — it is handed straight to
// the import call and then dropped.
export async function extractFromTab(tabId: number): Promise<ExtractionResult> {
  const injection = browser.scripting
    .executeScript({ target: { tabId }, world: "MAIN", func: extractWhatsAppSession })
    .then(([r]) => r?.result as ExtractionResult | undefined);
  // Belt-and-suspenders: never let a wedged page keep the popup stuck on
  // "Extracting the session…". The extractor itself no longer hangs, but an
  // unresponsive tab could still stall executeScript.
  const timeout = new Promise<ExtractionResult>((resolve) =>
    setTimeout(
      () => resolve({ success: false, error: t("errExtractionTimeout") }),
      15000,
    ),
  );
  const result = await Promise.race([injection, timeout]);
  if (!result) {
    return { success: false, error: t("errExtractionEmpty") };
  }
  return result;
}
