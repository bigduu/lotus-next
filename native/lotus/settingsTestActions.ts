import type { App } from "nsh/test"

export async function pressWhenReady(app: App, selector: string) {
  await app.waitUntil(() => app.shows(selector) && app.enabled(selector))
  await app.press(selector)
}
