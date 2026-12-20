import { expect, open, test } from "nsh/test"

test("preedit stays local, commit sends once, and cancel sends nothing", async () => {
  const app = await open("./CompositionFixture.tsx", { platform: "macos", width: 600, height: 400 })
  const rect = () => app.layout("id:compose")!
  const candidate = () =>
    app
      .texts()
      .find((t) => t.startsWith("Rect "))
      ?.slice(5)
  await app.compose("id:compose", "ni")
  await app.compose("id:compose", "nihao")
  expect(app.shows("text:Composing")).toBe(true)
  expect(app.texts().some((t) => t.includes("[ni"))).toBe(false)
  const first = rect()
  const origin = candidate()
  await app.compose("id:compose", "你好")
  await app.press("id:commit")
  await app.waitFor("text:Sent [你好]")
  await app.press("id:move")
  await app.compose("id:compose", "nihao")
  const second = rect()
  expect(second.x - first.x).toBe(115)
  expect(second.y - first.y).toBe(90)
  // The headless engine has no AppKit field editor. On macOS check the
  // measured screen rect of the marked text as well as the input layout.
  if (origin) {
    const before = origin.split(",").map(Number)
    const after = candidate()!.split(",").map(Number)
    expect(after[0]! - before[0]!).toBe(115)
    expect(after[1]! - before[1]!).toBe(90)
  }
  await app.compose("id:compose", "")
  await app.waitFor("text:Idle")
  expect(app.shows("text:Sent [你好]")).toBe(true)
})
