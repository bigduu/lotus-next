import { expect, open, test, type App } from "nsh/test"

const trigger = "id:model-effort-picker"
const slider = "id:effort-slider"
const search = "id:model-search"
const pop = async (app: App) => {
  await app.press(trigger)
  await app.waitFor(slider)
}
const models = async (app: App) => {
  await app.press("id:model-picker-model")
  await app.waitFor(search)
}

for (const width of [1180, 760]) {
  test("opens against the composer and switches provider at " + width, async () => {
    const app = await open("./PickerFixture.tsx", { platform: "macos", width, height: 680 })
    const anchor = app.layout(trigger)!
    await pop(app)
    const range = app.layout(slider)!
    expect(app.layout(trigger)).toEqual(anchor)
    // Panel border and padding, 32pt bottom row, 4pt gap, 4pt trigger offset.
    expect(Math.abs(anchor.x + anchor.width - range.x - range.width - 9) <= 1).toBe(true)
    expect(Math.abs(anchor.y - range.y - range.height - 49) <= 1).toBe(true)
    await models(app)
    await app.type(search, "QWEN")
    await app.waitFor("id:model-option-remote-qwen3")
    expect(app.shows("id:model-option-local-qwen3")).toBe(true)
    expect(app.shows("id:model-option-local-deepseek-reasoner")).toBe(false)
    await app.press("id:model-option-remote-qwen3")
    await app.waitUntil(() => !app.shows(search))
    await pop(app)
    await app.waitFor("text:远程模型")
    await models(app)
    await app.waitFor("id:model-option-local-deepseek-reasoner")
    await app.keyboard.press("escape")
    await app.waitUntil(() => !app.shows(search))
  })
}

// The headless Linux backend delivers raw onKeyDown/up. --target macos uses AppKit.
test("separates auto, off and Ultra and restores the default", async () => {
  const app = await open("./PickerFixture.tsx", { platform: "linux", width: 940, height: 680 })
  await pop(app)
  await app.keyboard.press("home")
  await app.keyboard.press("right")
  await app.waitFor("text:关闭")
  await app.keyboard.press("end")
  await app.waitFor("text:Ultra")
  await app.press("role:button[恢复自动推理]")
  await app.waitFor("text:自动")
  await app.waitUntil(() => app.accessibility(slider)?.value === "自动")
})

test("searches by provider, clears an empty result, and goes back", async () => {
  const app = await open("./PickerFixture.tsx", { platform: "macos", width: 760, height: 480 })
  await pop(app)
  await models(app)
  await app.keyboard.press("r")
  await app.waitUntil(() => app.value(search) === "r")
  await app.type(search, "EMOTE")
  await app.waitFor("id:model-option-remote-gpt-6")
  expect(app.shows("id:model-option-local-qwen3")).toBe(false)
  await app.type(search, "-missing")
  await app.waitFor("text:没有匹配的模型")
  await app.press("role:button[清空模型搜索]")
  await app.waitFor("id:model-option-local-deepseek-reasoner")
  await app.press("role:button[后退]")
  await app.waitFor(slider)
  expect(app.shows(search)).toBe(false)
})

test("scrolls forty models inside the popup in a short window", async () => {
  const app = await open("./PickerFixture.tsx", { platform: "macos", width: 560, height: 370 })
  const anchor = app.layout(trigger)!
  await pop(app)
  await models(app)
  const list = app.layout("id:model-list")!
  const last = "id:model-option-remote-model-39"
  expect(list.y >= 8 && list.y + list.height <= anchor.y).toBe(true)
  const lastIsVisible = () => {
    const row = app.layout(last)
    return Boolean(row && row.y >= list.y - 1 && row.y + row.height <= list.y + list.height + 1)
  }
  expect(lastIsVisible()).toBe(false)
  await app.scroll("id:model-list", 2500)
  await app.waitUntil(lastIsVisible)
  expect(app.layout("id:picker-back")!.y >= 8).toBe(true)
  expect(app.layout(trigger)).toEqual(anchor)
})

test("supports keyboard navigation on the level list", async () => {
  const app = await open("./PickerFixture.tsx", { platform: "linux", width: 560, height: 370 })
  await pop(app)
  await app.press("id:effort-levels")
  await app.waitFor("id:effort-option-high")
  await app.keyboard.press("up")
  await app.keyboard.press("enter")
  await app.waitFor(slider)
  expect(app.accessibility(slider)?.value).toBe("中")
})

test("read-only session permits inspection but prevents edits", async () => {
  const app = await open("./PickerFixture.tsx", { platform: "macos", width: 760, height: 480 })
  await app.press("id:lock")
  await pop(app)
  expect(app.enabled(slider)).toBe(false)
  expect(app.enabled("id:model-picker-model")).toBe(false)
})

test("search and select a result with arrow keys", async () => {
  const app = await open("./PickerFixture.tsx", { platform: "linux", width: 760, height: 480 })
  await app.press("id:model-effort-picker")
  await app.press("id:model-picker-model")
  await app.type("id:model-search", "qwen")
  await app.waitFor("id:model-option-remote-qwen3")
  await app.keyboard.press("down")
  await app.keyboard.press("down")
  await app.keyboard.press("enter")
  await app.waitUntil(() => !app.shows("id:model-search"))
  await app.press("id:model-effort-picker")
  await app.waitFor("text:远程模型")
})
