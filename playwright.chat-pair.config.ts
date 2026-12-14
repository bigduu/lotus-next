// Run chat, answer retry, and search assertions against an explicitly supplied development pair.
import { defineConfig } from "@playwright/test"
import published from "./playwright.real-bamboo.config.ts"

const browserExecutable = process.env.LOTUS_REAL_CHAT_BROWSER_EXECUTABLE?.trim()

export default defineConfig({
  ...published,
  use: {
    ...published.use,
    launchOptions: browserExecutable
      ? { ...published.use?.launchOptions, executablePath: browserExecutable }
      : published.use?.launchOptions,
  },
  testMatch: ["**/real-bamboo.spec.ts", "**/local-stream-reading.e2e.ts", "**/local-turn-recovery.e2e.ts"],
  grep: /local JSONL (stream|recovery)|production (UI completes and rehydrates one real Bamboo chat round trip|UI retries a stored answer and keeps both responses on real Bamboo|sidebar opens a real Bamboo content search match)/,
  globalSetup: "./e2e/support/localChatPair.ts",
  outputDir: "test-results-real-bamboo-local-pair",
  reporter: [["line"]],
  projects: [{ name: "local-chat-pair", use: { browserName: "chromium", viewport: { width: 1440, height: 900 } } }],
})
