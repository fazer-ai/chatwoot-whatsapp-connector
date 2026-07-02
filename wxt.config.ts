import { defineConfig } from "wxt";

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ["@wxt-dev/module-vue"],
  manifest: {
    name: "__MSG_extName__",
    // name/description are localized via _locales (default_locale pt_BR, en fallback).
    description: "__MSG_extDescription__",
    // PT-BR is primary; English browsers fall back to the en catalog.
    default_locale: "pt_BR",
    // cookies: read the Chatwoot session cookie on the granted domain.
    // scripting: extract the session from the WhatsApp Web tab.
    // storage: cache the Chatwoot connection (never the WhatsApp session).
    // activeTab: read the active tab's origin to auto-detect the Chatwoot instance.
    permissions: ["cookies", "scripting", "storage", "activeTab"],
    host_permissions: ["*://web.whatsapp.com/*"],
    // The Chatwoot instance is domain-agnostic: the user grants access to their
    // own origin at runtime (one host at a time), never all sites up front.
    optional_host_permissions: ["*://*/*"],
    icons: {
      16: "icon/16.png",
      32: "icon/32.png",
      48: "icon/48.png",
      128: "icon/128.png",
    },
    action: {
      default_title: "__MSG_extName__",
    },
  },
});
