import { defineConfig } from "blume";

export default defineConfig({
  title: "claude-sdk-harness",
  description: "Claude Agent SDK harness architecture and operations documentation.",
  // The address of the Worker in wrangler.jsonc. Blume cannot detect it on Cloudflare Workers.
  deployment: { site: "https://claude-sdk-harness.utakata.workers.dev" },
  // Sets the page language, and makes the search split Japanese text into words.
  i18n: {
    defaultLocale: "ja",
    locales: [{ code: "ja", label: "日本語" }],
  },
});
