import { browser } from "wxt/browser";

// Thin wrapper over the native extension i18n. Messages live in
// public/_locales/<locale>/messages.json; default_locale is pt_BR, so PT-BR is
// primary and English browsers fall back to the en catalog.
// WXT's types restrict getMessage's key to the predefined @@ messages; cast to
// the general runtime signature so our own catalog keys type-check.
const getMessage = browser.i18n.getMessage as (
  key: string,
  substitutions?: string | string[],
) => string;

export function t(key: string, substitutions?: string | string[]): string {
  return getMessage(key, substitutions);
}
