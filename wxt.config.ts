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
    // activeTab + scripting: run the Chatwoot API calls inside the user's own
    // Chatwoot tab (same-origin, so no host permission for it is needed) and
    // extract the session from the WhatsApp Web tab. storage: keep only a local
    // record of imported connections, never the WhatsApp session.
    // The Chatwoot instance is domain-agnostic and needs no broad host
    // permission: it is reached through the tab the user invokes the extension on.
    permissions: ["activeTab", "scripting", "storage"],
    host_permissions: ["*://web.whatsapp.com/*"],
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
