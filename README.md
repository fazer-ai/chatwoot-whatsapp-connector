# Chatwoot WhatsApp Connector (fazer.ai)

Browser extension (MV3) that **imports an already-linked WhatsApp Web session
into a Chatwoot inbox**, so a Baileys-backed WhatsApp channel can connect
**without scanning a QR code**.

## Why

Since mid-2026 WhatsApp enforces an extra device-linking verification on some
devices, which blocks the QR-code login used by unofficial libraries (Baileys
and friends): the QR is accepted but the connection never reaches `open`. The
work-around is a **browser bridge**: the verification is completed once, in a
real browser + phone, during a normal WhatsApp Web login; the already-linked
session is then transplanted into the backend. This extension is the bridge for
[fazer-ai/chatwoot](https://github.com/fazer-ai/chatwoot) + its Baileys API.

## How it works

```
web.whatsapp.com (logged in)  ──extract──▶  extension  ──POST──▶  Chatwoot API
                                                                     │ relay
                                                                     ▼
                                                            Baileys API (seed + connect, no QR)
```

1. Open **web.whatsapp.com** and log in (complete the verification on your phone once).
2. Open the extension **on your Chatwoot tab** and connect it (it detects your
   Chatwoot from that active tab). Domain-agnostic: it works with your Chatwoot on
   any domain, using only the temporary `activeTab` access to that one tab, never
   a broad host permission.
3. Pick a **disconnected Baileys WhatsApp inbox** you have access to.
4. Click **Connect to Chatwoot** — the extension extracts the session and hands
   it to Chatwoot, which relays it to the Baileys API. The inbox comes online.
5. **Close the WhatsApp Web tab** (don't log out).

The extension never talks to the Baileys API directly and never needs its key:
it authenticates as the Chatwoot user (personal access token) and lets Chatwoot
do the routing.

## Security

The extracted session is **full impersonation credentials** for the WhatsApp
account. The extension:

- transports it only over HTTPS to your Chatwoot;
- **never logs it** and **never stores it** (it is used once and dropped);
- keeps only a local record of the connections you imported (origin + inbox) in
  `browser.storage.local`, never the WhatsApp session or your Chatwoot token.

Treat it like a password. This is an unofficial method and carries the usual
WhatsApp ToS / ban risk.

## Development

Requires [Bun](https://bun.sh) (or npm/pnpm).

```sh
bun install
bun run dev          # launches Chrome with the extension loaded (HMR)
bun run build        # production build → .output/chrome-mv3
bun run zip          # packaged zip for the store
bun run compile      # type-check
```

Load unpacked: `chrome://extensions` → Developer mode → *Load unpacked* →
`.output/chrome-mv3`.

## Localization

Primary language is **Portuguese (pt-BR)**; English browsers fall back to the
`en` catalog. Strings live in `public/_locales/<locale>/messages.json`.

## Credits

Session extraction is derived from
[whatsapp-session-extractor](https://github.com/marcoscarraro/whatsapp-session-extractor)
by Marcos Carraro (MIT). See [LICENSE](./LICENSE).
