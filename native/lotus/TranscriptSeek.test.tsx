import { expect, open, test, type App } from "nsh/test"

const view = "id:history"
const visible = (a: App, id: number) => {
  const v = a.layout(view), row = a.layout("id:row-" + id)
  return !!v && !!row && row.y >= v.y && row.y + row.height <= v.y + v.height + 1
}

for (const scenario of ["late", "reject", "duplicate", "conflict", "replacement", "cancel"]) {
  test("a live row commits during its original measurement · " + scenario, async () => {
    const a = await open("./TranscriptCommitFixture.tsx", {
      host: { params: { scenario } }, platform: "macos", width: 980, height: 580,
    })
    const offset = (id: string) => a.layout(view)!.y - a.layout("id:row-" + id)!.y
    await a.waitUntil(() => offset("live") === 600)
    await a.scroll(view, -280)
    await a.waitFor("text:Reading")
    const y = offset("live")
    expect(y).toBe(320)
    await a.press("id:toggle")
    await a.press("id:toggle")
    await a.waitFor("text:Measuring")
    await a.press("id:publish")
    await a.waitUntil(() => !!a.layout("id:row-2"))
    if (scenario === "cancel") await a.press("id:latest")
    await a.press("id:release")
    await a.waitUntil(() => !a.count("text:Seeking"))
    await a.wait(160)
    if (scenario === "late" || scenario === "reject") {
      expect(a.shows("text:Reads 1")).toBe(true)
      expect(a.shows("text:OK")).toBe(true)
      expect(offset("2")).toBe(y)
      expect(a.shows("text:Reading")).toBe(true)
    } else {
      expect(a.shows(scenario === "conflict" ? "text:Reads 1" : "text:Reads 0")).toBe(true)
      expect(a.shows("text:Latest")).toBe(true)
      expect(offset("3")).toBe(600)
    }
  })
}
async function start(scenario: string) {
  const a = await open("./TranscriptSeekFixture.tsx", {
    host: { params: { scenario } }, platform: "macos", width: 960, height: 560,
    // Keep JS timers in the registration gap while the driver moves the pointer.
    clock: scenario === "page" ? {} : undefined,
  })
  if (scenario !== "tail") await a.waitUntil(() => visible(a, 199))
  else await a.wait(160)
  expect(a.count("id:row-80")).toBe(0)
  await a.press("id:jump")
  return a
}

for (const scenario of ["search", "side", "tail", "refine", "queued"]) {
  test("lazy transcript lookup reaches the exact row after reflow · " + scenario, async () => {
    const a = await start(scenario)
    await a.waitFor("text:idle")
    await a.wait(200)
    expect(a.shows("text:OK")).toBe(true)
    expect(a.shows("text:pages 0")).toBe(true)
    expect(visible(a, 80)).toBe(true)
    if (scenario === "refine") expect(a.shows("text:approaches 2")).toBe(true)
    const y = a.layout("id:row-80")!.y
    expect(Math.abs(y - a.layout(view)!.y - 240) < 2).toBe(true)
    if (scenario === "search") {
      await a.press("id:switch")
      await a.press("id:switch")
      await a.wait(500)
      expect(a.shows("text:approaches 2")).toBe(true)
      expect(a.shows("text:pages 0")).toBe(true)
      expect(a.layout("id:row-80")?.y).toBe(y)
    }
  })
}

for (const scenario of [
  "actor", "revoke", "duplicate", "changed", "moved", "replace", "reject", "never", "empty", "missing", "hidden", "removed",
]) {
  test("lazy transcript lookup discards stale and unreachable targets · " + scenario, async () => {
    const a = await start(scenario)
    await a.waitFor("text:idle", { timeout: 2400 })
    await a.wait(260)
    expect(a.shows("text:pages 0")).toBe(true)
    const skipped = ["empty", "missing", "hidden", "removed"].includes(scenario)
    expect(a.shows("text:approaches " + (skipped ? 0 : 1))).toBe(true)
    expect(visible(a, 80)).toBe(false)
    expect(visible(a, scenario === "replace" ? 10 : 199)).toBe(true)
    if (skipped || scenario === "reject" || scenario === "never") expect(a.shows("text:OK")).toBe(false)
  })
}

test("lazy transcript lookup yields to a wheel step or AppKit Home key", async () => {
  const a = await start("manual")
  await a.waitFor("text:approaches 1")
  try {
    await a.wheel(view, { y: -20000 })
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
    await a.hover(view)
    await a.keyboard.press("home")
  }
  await a.wait(630)
  expect(a.shows("text:idle")).toBe(true)
  expect(visible(a, 0)).toBe(true)
  expect(visible(a, 80)).toBe(false)
})

test("lazy transcript lookup yields to PageUp over the transcript with focus outside it", async () => {
  const a = await start("page")
  await a.waitFor("text:approaches 1")
  const y = () => Math.round(a.layout(view)!.y - a.layout("id:row-0")!.y)
  const before = y()
  let keyboard = false
  try {
    await a.wheel(view, { y: -455 })
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
    await a.hover(view)
    expect(a.shows("text:seeking")).toBe(true)
    await a.keyboard.press("pageup")
    keyboard = true
  }
  await a.wait(630)
  if (keyboard) expect(a.shows("text:PageUp")).toBe(true)
  expect(a.shows("text:idle")).toBe(true)
  expect(a.shows("text:pages 0")).toBe(true)
  expect(before - y()).toBeGreaterThan(250)
  expect(visible(a, 68)).toBe(true)
  expect(visible(a, 80)).toBe(false)
})
