import { expect, test, type App } from "nsh/test"
import { composerApp, knownImageRoute } from "./composerHarness"

const png = new URL("./fixtures/icon.png", import.meta.url).href
const missing = new URL("./fixtures/never-created.png", import.meta.url).href
const note = "file:///tmp/README.md"
const input = "id:message-input"
const insert = "id:insert-paths"

function visible(app: App, id: string, width: number, height: number) {
  const box = app.layout(id)
  if (!box || box.hidden || box.clipped || box.width <= 0 || box.height <= 0 ||
      box.x < -1 || box.y < -1 || box.x + box.width > width + 1 || box.y + box.height > height + 1)
    throw Error("Outside viewport " + id + " " + JSON.stringify(box))
  return box
}

function controls(app: App, width: number, height: number, scope = "") {
  for (const id of ["id:cancel-paths", insert, input, "id:permission", "id:attach-photo", "id:model-effort-picker", "id:send"])
    visible(app, scope + id, width, height)
  const button = app.layout(scope + insert)!, editor = app.layout(scope + input)!
  expect(button.y + button.height <= editor.y + 1).toBe(true)
}

async function openChat(locale = "en-US", session = "one") {
  const app = await composerApp(session, knownImageRoute, {
    "lotus.preferences.v1": JSON.stringify({ locale }),
  }, "./ConnectedAppFixture.tsx")
  await app.waitUntil(() => app.enabled(input))
  await app.type(input, "My caption")
  await app.waitUntil(() => app.enabled("id:send"))
  return app
}

for (const [width, height, partial] of [[320, 568, false], [372, 568, true], [1120, 812, false]] as const)
  test("a mixed drop keeps the path decision and draft controls reachable · " + width, async () => {
    const app = await openChat()
    await app.setViewport(width, height)
    await app.dropFiles(input, partial ? [missing, png, note] : [png, note])
    await app.waitFor("id:photo-0")
    await app.waitFor(insert)
    expect(app.texts()).toContain("@/tmp/README.md")
    controls(app, width, height)
    visible(app, "id:path-review", width, height)
    if (app.layout("id:save-draft")?.clipped) await app.scroll("id:composer-details", 680)
    await app.waitUntil(() => app.layout("id:save-draft")?.clipped === false)
    visible(app, "id:save-draft", width, height)
    const warning = visible(app, "id:draft-status", width, height)
    expect(warning.width >= 180).toBe(true)
    controls(app, width, height)
    await app.press("id:cancel-paths")
    await app.waitUntil(() => !app.shows(insert))
    expect(app.value(input)).toBe("My caption")
    expect(app.shows("id:photo-0")).toBe(true)
    expect(app.requests().filter(r => r.method === "POST").length).toBe(0)
  })

test("a narrow split can review the last path before inserting into the second draft", async () => {
  const app = await openChat("fr-FR")
  await app.press("id:more-chat")
  await app.waitFor("id:chat-menu-split")
  await app.press("id:chat-menu-split")
  await app.waitUntil(() => app.enabled("id:second-inspector"))
  const side = "id:second-pane >> "
  const paths = side + "id:path-review"
  const files = Array.from({ length: 8 }, (_, i) => "file:///tmp/item-" + i + ".md")
  await app.type(side + input, "Other caption")
  await app.setViewport(900, 568)
  await app.dropFiles(side + input, [missing, png, ...files])
  await app.waitFor(side + "id:photo-0")
  await app.waitFor(side + insert)
  controls(app, 900, 568, side)
  await app.scroll(paths, 680)
  await app.waitUntil(() => {
    const names = app.layout(paths), button = app.layout(side + insert)
    return !!names && !!button && names.y + names.height <= button.y
  })
  await app.press(side + insert)
  await app.waitUntil(() => !app.shows(side + insert))
  expect(app.value(side + input)).toContain("@/tmp/item-7.md")
  expect(app.value("id:main >> " + input)).toBe("My caption")
  expect(app.requests().filter(r => r.method === "POST").length).toBe(0)
})

test("keyboard confirmation stays on screen after shrinking the window", async () => {
  const app = await openChat()
  await app.dropFiles(input, [missing, png, note])
  await app.waitFor(insert)
  await app.setViewport(320, 568)
  await app.keyboard.press("shift+tab")
  controls(app, 320, 568)
  await app.keyboard.press("enter")
  await app.waitUntil(() => !app.shows(insert))
  expect(app.value(input)).toBe("My caption @/tmp/README.md ")
  expect(app.requests().filter(r => r.method === "POST").length).toBe(0)
})

test("a new chat makes room for keyboard focus on a photo while reviewing paths", async () => {
  const app = await openChat("fr-FR", "")
  await app.waitFor("id:new-chat-prompt")
  await app.setViewport(320, 580)
  const damaged = new URL("./fixtures/damaged.png", import.meta.url).href
  const paths = Array.from({ length: 8 }, (_, i) => "file:///tmp/item-" + i + ".md")
  await app.dropFiles(input, [missing, damaged, png, ...paths])
  await app.waitFor(insert)
  await app.waitFor("id:photo-0")
  await app.waitUntil(() => !app.shows("id:new-chat-prompt"))
  for (const height of [580, 568, 580]) {
    await app.setViewport(320, height)
    controls(app, 320, height)
    visible(app, "id:photo-0", 320, height)
    const title = visible(app, "id:chat-title", 320, height)
    const notice = visible(app, "id:chat-notice", 320, height)
    expect(title.y + title.height <= notice.y + 1).toBe(true)
    expect(app.shows("id:new-chat-prompt")).toBe(false)
  }
  const order = [insert, "id:cancel-paths", "id:image-privacy-check", "id:remove-photo-0"]
  // Wait for the full keyboard order after the image check and the last resize.
  await app.waitUntil(() => order.every(id => !!app.layout(id)) && !app.enabled("id:send"))
  for (const id of order) {
    await app.keyboard.press("shift+tab")
    await app.waitUntil(() => app.layout(id)?.clipped === false)
    const target = visible(app, id, 320, 580)
    if (id === "id:remove-photo-0") {
      const details = visible(app, "id:composer-details", 320, 580)
      expect(target.y >= details.y && target.y + target.height <= details.y + details.height).toBe(true)
    }
  }
  await app.keyboard.press("enter")
  await app.waitUntil(() => !app.shows("id:photo-0"))
  expect(app.shows(insert)).toBe(true)
  await app.press("id:cancel-paths")
  await app.setViewport(1120, 812)
  await app.waitFor("id:new-chat-prompt")
  expect(app.value(input)).toBe("My caption")
  expect(app.requests().filter(r => r.method === "POST").length).toBe(0)
})
