import { expect, open, test, type App } from "nsh/test"

async function dialog(width: number, sample = "direct") {
  const app = await open("./LinkDialogFixture.tsx", { platform: "macos", width, height: 650, storage: { sample } })
  await app.waitFor(sample === "menu" ? "id:link-open" : "id:link-external")
  return app
}

function fits(app: App, width: number, action: string) {
  const id = "id:link-" + action
  const label = app.accessibility(id)!.label!
  const button = app.layout(id)!, text = app.layout("text:" + label)!
  expect(app.texts(id)).toEqual([label])
  expect(button.clipped || text.clipped).toBe(false)
  expect(button.x >= 0 && button.x + button.width <= width).toBe(true)
  expect(text.x >= button.x + 6 && text.x + text.width <= button.x + button.width - 6).toBe(true)
  expect(text.y >= button.y + 4 && text.y + text.height <= button.y + button.height - 4).toBe(true)
  return button
}

test("link confirmation fits the 420 point delivery dialog and stays inline on a wide window", async () => {
  const app = await dialog(420)
  for (const width of [420, 980]) {
    if (width !== 420) await app.setViewport(width, 650)
    const copy = fits(app, width, "copy"), external = fits(app, width, "external")
    expect(external.height).toBe(36)
    expect(copy.y).toBe(external.y)
    expect(copy.x + copy.width < external.x).toBe(true)
  }
})

test("link confirmation keeps keyboard activation, busy state and dismissal", async () => {
  const app = await dialog(420)
  await app.keyboard.press("tab")
  await app.keyboard.press("tab")
  await app.keyboard.press("enter")
  await app.waitFor("text:External")
  expect(app.enabled("id:link-copy")).toBe(false)
  expect(app.enabled("id:link-external")).toBe(false)
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.shows("id:link-external"))
})

test("link confirmation gives long translations full width and enough height", async () => {
  const app = await dialog(320, "long")
  for (const width of [320, 420, 980]) {
    if (width !== 320) await app.setViewport(width, 650)
    const copy = fits(app, width, "copy"), external = fits(app, width, "external")
    expect(copy.y + copy.height < external.y).toBe(true)
    expect(copy.width).toBe(external.width)
    expect(external.height).toBeGreaterThan(36)
  }
  await app.press("id:link-copy")
  await app.waitFor("text:Copied")
  expect(app.enabled("id:link-external")).toBe(false)
  await app.press("id:link-cancel")
  expect(app.shows("id:link-external")).toBe(false)
})

test("link confirmation keeps the optional destination menu keyboard accessible", async () => {
  const app = await dialog(420, "menu")
  fits(app, 420, "open")
  await app.press("id:link-open")
  await app.waitFor("id:link-internal")
  await app.keyboard.press("enter")
  await app.waitFor("text:Internal")
  expect(app.enabled("id:link-open")).toBe(false)
})
