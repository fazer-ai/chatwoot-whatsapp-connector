<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { browser } from "wxt/browser";
import {
  type ChatwootInbox,
  type ChatwootSession,
  DetectionError,
  connectViaTab,
  getInbox,
  importSession,
  listImportableInboxes,
} from "../../utils/chatwoot";
import { t } from "../../utils/i18n";
import {
  type WaTabState,
  extractFromTab,
  focusTab,
  getWhatsAppTabState,
} from "../../utils/session";
import {
  type ActiveImport,
  type ManagedConnection,
  clearActiveImport,
  forgetManagedConnection,
  getActiveImport,
  getManagedConnections,
  recordManagedConnection,
  setActiveImport,
} from "../../utils/storage";

type Phase =
  | "loading"
  | "connectChatwoot"
  | "ready"
  | "importing"
  | "success"
  | "error";

const phase = ref<Phase>("loading");
const config = ref<ChatwootSession | null>(null);
const inboxes = ref<ChatwootInbox[]>([]);
const selectedInboxId = ref<number | null>(null);
const inboxSearch = ref("");
const waState = ref<WaTabState>({ status: "absent" });
const errorMsg = ref("");
const statusMsg = ref("");
const busy = ref(false);
// On the connect screen, only offer a retry when the failure was transient on an
// actual Chatwoot tab. If we know the active tab isn't a logged-in Chatwoot, a
// retry can't help (switching tabs closes the popup), so we only instruct.
const canRetry = ref(false);
const confirmedOpen = ref(false);
// When true, the error screen also nudges the user to log back into WhatsApp Web
// (the usual cause of an import that connects then can't be re-established).
const suggestWaRelogin = ref(false);

const managed = ref<ManagedConnection[]>([]);

async function loadManaged() {
  managed.value = await getManagedConnections();
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString();
}

async function forget(m: ManagedConnection) {
  await forgetManagedConnection(m.origin, m.inboxId);
  await loadManaged();
}

const selectedInbox = computed(
  () => inboxes.value.find((i) => i.id === selectedInboxId.value) ?? null,
);

// Number logged in on the WhatsApp Web tab (read from local storage, no session
// decryption). Shown on the picker so the operator can match it to the right
// inbox before importing, heading off a wrong-inbox pick.
const detectedWaPhone = computed(() =>
  waState.value.status === "loggedIn" ? waState.value.phoneNumber : null,
);

// Free-text filter over the importable list, shown only when it's long enough to
// be worth searching (see the template's > 3 guard). Matches name or phone.
const filteredInboxes = computed(() => {
  const q = inboxSearch.value.trim().toLowerCase();
  if (!q) return inboxes.value;
  return inboxes.value.filter(
    (i) =>
      i.name.toLowerCase().includes(q) ||
      (i.phone_number ?? "").toLowerCase().includes(q),
  );
});

// Hide managed entries that are also in the current importable list (same inbox,
// same origin): a disconnected inbox belongs in the picker, not the history —
// showing it in both reads as a duplicate.
const visibleManaged = computed(() => {
  const importableIds = new Set(inboxes.value.map((i) => i.id));
  const origin = config.value?.origin;
  return managed.value.filter(
    (m) => !(m.origin === origin && importableIds.has(m.inboxId)),
  );
});

function fail(e: unknown) {
  errorMsg.value = e instanceof Error ? e.message : String(e);
  phase.value = "error";
}

// Import that reached the server but never came online: surface the real error
// and nudge a WhatsApp Web re-login, the common root cause (expired session).
function failImport(message: string) {
  errorMsg.value = message;
  suggestWaRelogin.value = true;
  phase.value = "error";
}

// Route a detection failure to the connect screen, offering a retry only when the
// error is flagged retriable (a transient failure on a real Chatwoot tab).
function toConnectScreen(e: unknown) {
  canRetry.value = e instanceof DetectionError && e.retriable;
  phase.value = "connectChatwoot";
}

const RESUME_WINDOW_MS = 5 * 60 * 1000;

async function init() {
  phase.value = "loading";
  await loadManaged();
  // Detect the Chatwoot from the tab the user invoked us on (activeTab). If that
  // isn't a logged-in Chatwoot, fall back to the connect screen.
  try {
    const session = await detectSession();
    config.value = session;
    // A popup close during the "waiting for online" step left an active import.
    // The POST already reached the server, so we just resume polling.
    const active = await getActiveImport();
    if (
      active &&
      active.origin === session.origin &&
      Date.now() - active.startedAt < RESUME_WINDOW_MS
    ) {
      await resumeImport(active);
      return;
    }
    await clearActiveImport();
    await refreshInboxes();
  } catch (e) {
    toConnectScreen(e);
  }
}

async function resumeImport(active: ActiveImport) {
  selectedInboxId.value = active.inboxId;
  phase.value = "importing";
  statusMsg.value = t("resumingTitle");
  confirmedOpen.value = false;
  suggestWaRelogin.value = false;
  const outcome = await waitForOutcome(active.inboxId);
  await clearActiveImport();
  if (outcome.status === "failed") {
    failImport(outcome.error);
    return;
  }
  confirmedOpen.value = outcome.status === "open";
  if (confirmedOpen.value) {
    await recordManagedConnection({
      origin: active.origin,
      accountId: active.accountId,
      inboxId: active.inboxId,
      inboxName: active.inboxName,
      phone: active.phone,
      importedAt: active.startedAt,
    });
    await loadManaged();
  }
  phase.value = "success";
}

async function refreshInboxes() {
  if (!config.value) return;
  busy.value = true;
  errorMsg.value = "";
  inboxSearch.value = "";
  try {
    inboxes.value = await listImportableInboxes(config.value);
    waState.value = await getWhatsAppTabState();
    if (
      selectedInboxId.value &&
      !inboxes.value.some((i) => i.id === selectedInboxId.value)
    ) {
      selectedInboxId.value = null;
    }
    phase.value = "ready";
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}

// Detect the Chatwoot instance from the active tab and open a live session by
// injecting into it (activeTab). No host permission or cookies API needed.
async function detectSession(): Promise<ChatwootSession> {
  const [tab] = await browser.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (!tab?.id || !tab.url) {
    throw new DetectionError(t("errActiveTab"), false);
  }
  const origin = new URL(tab.url).origin;
  if (!/^https?:/.test(origin)) {
    throw new DetectionError(t("errNotWebsite"), false);
  }
  const conn = await connectViaTab(tab.id);
  return { origin, tabId: tab.id, ...conn };
}

async function detectFromActiveTab() {
  busy.value = true;
  try {
    config.value = await detectSession();
    await refreshInboxes();
  } catch (e) {
    toConnectScreen(e);
  } finally {
    busy.value = false;
  }
}

async function disconnect() {
  config.value = null;
  inboxes.value = [];
  selectedInboxId.value = null;
  phase.value = "connectChatwoot";
}

function openWhatsAppWeb() {
  browser.tabs.create({ url: "https://web.whatsapp.com/" });
}

async function focusWaTab() {
  if (waState.value.status !== "absent") {
    await focusTab(waState.value.tabId);
  }
}

// Loose match on the trailing 8 digits: guards against wiring a session into
// the wrong inbox without tripping on Brazilian 9th-digit normalization.
function phonesLikelyMatch(a: string, b: string): boolean {
  const tail = (s: string) => s.replace(/\D/g, "").slice(-8);
  return tail(a) === tail(b);
}

async function doImport() {
  const cfg = config.value;
  const inbox = selectedInbox.value;
  if (!cfg || !inbox) return;
  phase.value = "importing";
  errorMsg.value = "";
  confirmedOpen.value = false;
  suggestWaRelogin.value = false;
  try {
    statusMsg.value = t("statusLocating");
    const state = await getWhatsAppTabState();
    if (state.status === "absent") {
      failImport(t("errWaTab"));
      return;
    }
    if (state.status === "loggedOut") {
      failImport(t("waLoggedOutHint"));
      return;
    }
    statusMsg.value = t("statusExtracting");
    const result = await extractFromTab(state.tabId);
    if (!result.success) {
      // Unexpected on a logged-in tab, but surface it and nudge a re-login.
      failImport(result.error);
      return;
    }

    const detected = result.meta.phoneNumber;
    if (
      detected &&
      inbox.phone_number &&
      !phonesLikelyMatch(detected, inbox.phone_number)
    ) {
      throw new Error(t("errPhoneMismatch", [detected, inbox.phone_number]));
    }

    statusMsg.value = t("statusImporting");
    await importSession(cfg, inbox.id, result.session);

    // The POST reached the server: persist so a popup close/reopen resumes the
    // wait. It only counts as a managed connection once it actually comes online.
    const startedAt = Date.now();
    await setActiveImport({
      origin: cfg.origin,
      accountId: cfg.accountId,
      inboxId: inbox.id,
      inboxName: inbox.name,
      phone: inbox.phone_number,
      startedAt,
    });

    statusMsg.value = t("statusWaiting");
    const outcome = await waitForOutcome(inbox.id);
    await clearActiveImport();
    if (outcome.status === "failed") {
      failImport(outcome.error);
      return;
    }
    confirmedOpen.value = outcome.status === "open";
    if (confirmedOpen.value) {
      await recordManagedConnection({
        origin: cfg.origin,
        accountId: cfg.accountId,
        inboxId: inbox.id,
        inboxName: inbox.name,
        phone: inbox.phone_number,
        importedAt: startedAt,
      });
      await loadManaged();
    }
    phase.value = "success";
  } catch (e) {
    await clearActiveImport();
    fail(e);
  }
}

type ImportOutcome =
  | { status: "open" }
  | { status: "failed"; error: string }
  | { status: "timeout" };

// Poll the inbox until it comes online (success), reports an error, or falls back
// to a QR (the import didn't take over) — or times out (genuinely unknown). This
// is what makes the popup error-aware instead of always reporting success.
async function waitForOutcome(inboxId: number): Promise<ImportOutcome> {
  const cfg = config.value;
  if (!cfg) return { status: "timeout" };
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const inbox = await getInbox(cfg, inboxId);
      const pc = inbox.provider_connection;
      if (pc?.connection === "open") return { status: "open" };
      // Skip failure signals on the first polls: a stale error/qr from a prior
      // attempt lingers until the fresh import emits its first event and clears
      // it (Chatwoot rebuilds provider_connection per connection.update).
      if (i >= 2) {
        if (pc?.error) return { status: "failed", error: pc.error };
        if (pc?.qr_data_url) {
          return { status: "failed", error: t("errImportNoTakeover") };
        }
      }
    } catch {
      /* transient — keep polling */
    }
  }
  return { status: "timeout" };
}

function reset() {
  errorMsg.value = "";
  suggestWaRelogin.value = false;
  init();
}

onMounted(init);
</script>

<template>
  <div class="app">
    <div class="header">
      <img src="/icon/128.png" alt="fazer.ai" />
      <div>
        <h1>WhatsApp Connector</h1>
        <div class="subtitle">{{ t("appSubtitle") }}</div>
      </div>
    </div>

    <!-- Loading -->
    <div v-if="phase === 'loading'" class="center">
      <div class="spinner" />
    </div>

    <!-- Connect to Chatwoot. The extension reads the active tab, so when we know
         the active tab isn't a logged-in Chatwoot we only instruct (no button —
         switching tabs closes the popup, so a re-check of the same tab is
         pointless). The retry link shows only for a transient failure on a real
         Chatwoot tab (canRetry). -->
    <div v-else-if="phase === 'connectChatwoot'" class="stack">
      <div class="notice">
        <p>
          <strong>{{ canRetry ? t("connectRetryTitle") : t("connectTitle") }}</strong>
        </p>
        <p class="muted">{{ canRetry ? t("connectRetryHint") : t("connectHint") }}</p>
      </div>
      <button
        v-if="canRetry"
        class="btn-link"
        :disabled="busy"
        @click="detectFromActiveTab"
      >
        {{ busy ? t("connectingButton") : t("retryButton") }}
      </button>
    </div>

    <!-- Ready: pick inbox -->
    <div v-else-if="phase === 'ready'" class="stack">
      <div class="row">
        <span class="muted">
          {{ config?.userName || t("connectedBadge") }} · {{ config?.origin }}
        </span>
        <button class="btn-link" @click="disconnect">{{ t("changeButton") }}</button>
      </div>

      <div v-if="detectedWaPhone" class="wa-detected">
        <span class="muted">{{ t("waDetected") }}</span>
        <strong>{{ detectedWaPhone }}</strong>
      </div>

      <div v-if="waState.status === 'absent'" class="card">
        <p>{{ t("waNotOpenTitle") }}</p>
        <p class="muted">{{ t("waNotOpenHint") }}</p>
        <button class="btn-secondary" @click="openWhatsAppWeb">
          {{ t("openWaButton") }}
        </button>
      </div>

      <div v-else-if="waState.status === 'loggedOut'" class="card">
        <p>{{ t("waLoggedOutTitle") }}</p>
        <p class="muted">{{ t("waLoggedOutHint") }}</p>
        <button class="btn-secondary" @click="focusWaTab">
          {{ t("focusWaButton") }}
        </button>
      </div>

      <template v-if="inboxes.length">
        <label>{{ t("pickInboxLabel") }}</label>
        <input
          v-if="inboxes.length > 3"
          v-model="inboxSearch"
          type="text"
          :placeholder="t('searchInboxes')"
        />
        <div class="inbox-list">
          <div
            v-for="inbox in filteredInboxes"
            :key="inbox.id"
            class="inbox-item"
            :class="{ selected: inbox.id === selectedInboxId }"
            @click="selectedInboxId = inbox.id"
          >
            <input
              type="radio"
              :checked="inbox.id === selectedInboxId"
              @change="selectedInboxId = inbox.id"
            />
            <div>
              <div class="name">{{ inbox.name }}</div>
              <div class="phone">{{ inbox.phone_number }}</div>
            </div>
          </div>
          <div v-if="!filteredInboxes.length" class="inbox-item">
            <span class="muted">{{ t("noSearchMatch") }}</span>
          </div>
        </div>
        <button
          class="btn-primary"
          :disabled="busy || !selectedInboxId || waState.status !== 'loggedIn'"
          @click="doImport"
        >
          {{ t("connectToChatwootButton") }}
        </button>
      </template>

      <div v-else-if="!busy" class="card">
        <p>{{ t("noInboxesTitle") }}</p>
        <p class="muted">{{ t("noInboxesHint") }}</p>
        <button class="btn-secondary" @click="refreshInboxes">
          {{ t("refreshButton") }}
        </button>
      </div>

      <div v-if="errorMsg" class="error">{{ errorMsg }}</div>
    </div>

    <!-- Importing -->
    <div v-else-if="phase === 'importing'" class="center stack">
      <div class="spinner" />
      <p class="muted">{{ statusMsg }}</p>
    </div>

    <!-- Success -->
    <div v-else-if="phase === 'success'" class="stack">
      <div class="success-check">
        <svg viewBox="0 0 52 52" aria-hidden="true">
          <circle class="success-check-circle" cx="26" cy="26" r="24" fill="none" />
          <path class="success-check-mark" fill="none" d="M14 27 l8 8 l16 -16" />
        </svg>
      </div>
      <p v-if="confirmedOpen" class="center">
        <span class="badge">{{ t("connectedBadge") }}</span>
      </p>
      <p class="center">
        {{ confirmedOpen ? t("successOnline") : t("successSent") }}
      </p>
      <div class="card">
        <p>
          <strong>{{ t("closeWaTitle") }}</strong>
        </p>
        <p class="muted">{{ t("closeWaHint") }}</p>
      </div>
      <button class="btn-secondary" @click="reset">{{ t("doneButton") }}</button>
    </div>

    <!-- Error -->
    <div v-else-if="phase === 'error'" class="stack">
      <div class="error">{{ errorMsg }}</div>
      <div v-if="suggestWaRelogin" class="card">
        <p class="muted">{{ t("waReloginHint") }}</p>
        <button class="btn-secondary" @click="openWhatsAppWeb">
          {{ t("openWaButton") }}
        </button>
      </div>
      <button class="btn-secondary" @click="reset">{{ t("backButton") }}</button>
    </div>

    <!-- Managed connections: local record of what this extension imported -->
    <div
      v-if="
        visibleManaged.length &&
        (phase === 'ready' || phase === 'connectChatwoot')
      "
      class="managed"
    >
      <div class="managed-title">{{ t("managedTitle") }}</div>
      <p class="muted">{{ t("managedHint") }}</p>
      <div
        v-for="m in visibleManaged"
        :key="`${m.origin}:${m.inboxId}`"
        class="managed-item"
      >
        <div class="meta">
          <div class="name">{{ m.inboxName }}</div>
          <div class="sub">
            <span v-if="m.phone">{{ m.phone }} · </span>{{ formatDate(m.importedAt) }}
          </div>
        </div>
        <button class="btn-link" @click="forget(m)">{{ t("managedForget") }}</button>
      </div>
    </div>
  </div>
</template>
