// After npm run build and npx playwright install chromium webkit:
// npx playwright test --config=playwright.chat-layout.config.ts
import { defineConfig } from "@playwright/test"
import built from "./playwright.feature.config.ts"

export default defineConfig({
  ...built,
  testMatch: "**/chat-layout.spec.ts",
  grep: /chat shell tracks the window/,
  projects: [
    { name: "desktop-chromium", use: { browserName: "chromium" } },
    { name: "desktop-webkit", use: { browserName: "webkit" } },
  ],
})
