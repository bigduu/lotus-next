import { expect, open, test } from "nsh/test"

test("cleanup of an old transcript view cannot detach its replacement from search", async () => {
  const app = await open("./TranscriptBoundsFixture.tsx", {
    width: 960, height: 600, platform: "macos", host: { params: { missing: "replaced" } },
  })
  await app.waitUntil(() => app.layout("id:m999")!.y < 600)
  await app.press("id:release")
  await app.wait(300)
  expect(app.shows("text:Resolve page")).toBe(true)
  const rect = app.layout("id:m900")!
  expect(rect.y >= 40 && rect.y + rect.height < 600).toBe(true)
})

for (const [missing, description] of [
  ["middle", "the binary search midpoint is unmounted"],
  ["head", "the first few views are missing"],
  ["all", "no layout callbacks arrived"],
  ["scroll", "the reader moved before the response"],
  ["before", "the initial measurement rejects, but the page can load"],
  ["after", "measurement rejects after insertion and layout arrives late"],
]) {
  test("pagination with missing layout measurements · " + description, async () => {
    const defer = missing === "scroll"
    const app = await open("./TranscriptBoundsFixture.tsx", {
      width: 960, height: 600, platform: "macos", host: { params: { missing, defer } },
    })
    const top = () => app.layout("id:transcript")!.y
    await app.waitUntil(() => app.layout("id:m999")!.y < top() + 600)
    try {
      await app.wheel("id:transcript", { y: -20000 })
    } catch (error) {
      if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
      await app.hover("id:transcript")
      await app.keyboard.press("home")
    }
    await app.waitUntil(() => app.layout("id:earlier")!.y === top())
    let mark = "id:m800", y = app.layout(mark)!.y
    await app.press("id:earlier")
    if (defer) {
      await app.scroll("id:transcript", 540)
      mark = "id:m815"
      y = app.layout(mark)!.y
      expect(y >= top() && y < top() + 300).toBe(true)
      await app.press("id:release")
    }
    await app.wait(300)
    expect(app.shows("text:Resolve page")).toBe(true)
    expect(app.count("id:m700")).toBe(1)
    if (missing !== "before") expect(app.layout(mark)!.y).toBe(y)
  })
}
