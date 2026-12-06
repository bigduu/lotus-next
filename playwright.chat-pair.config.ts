// Run chat, answer retry, and search assertions against an explicitly supplied development pair.
import { defineConfig } from "@playwright/test"
import published from "./playwright.real-bamboo.config.ts"

export default defineConfig({
  ...published,
  testMatch: "**/real-bamboo.spec.ts",
  grep: /production (UI completes and rehydrates one real Bamboo chat round trip|UI retries a stored answer and keeps both responses on real Bamboo|sidebar opens a real Bamboo content search match)/,
  globalSetup: "./e2e/support/localChatPair.ts",
  outputDir: "test-results-real-bamboo-local-pair",
  reporter: [["line"]],
  projects: [{ name: "local-chat-pair", use: { browserName: "chromium", viewport: { width: 1440, height: 900 } } }],
})
