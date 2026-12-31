import type { App } from "nsh/test"

// AppKit can mount the popover after the trigger press returns.
export async function chooseSplit(app: App) {
  const item = "id:chat-menu-split"
  await app.press("id:more-chat")
  await app.waitUntil(() => app.shows(item) && app.enabled(item))
  await app.press(item)
}
