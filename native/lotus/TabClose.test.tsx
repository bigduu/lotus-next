import { expect, open, test } from "nsh/test"

function openTabs(mode: string, platform: "macos" | "linux" = "macos") {
  return open("./TabFixture.tsx", { platform, width: 720, height: 580, host: { params: { mode } } })
}

for (const mode of ["horizontal", "vertical", "popup"]) {
  for (const move of [false, true]) {
    test("close only the requested tab · " + mode + " · moved=" + move, async () => {
      const app = await openTabs(mode)
      if (mode === "popup") await app.press("id:menu")
      await app.waitFor("id:tools-close-files")
      if (move) {
        await app.drag("id:tools-files", "id:tools-browser")
        await app.waitFor("text:order details,browser,files")
      }
      await app.press("id:tools-close-files")
      await app.waitFor("text:closed files")
      expect(app.shows("text:order details,browser")).toBe(true)
      expect(app.shows("text:selected browser")).toBe(true)
      expect(app.shows("id:tools-close-files")).toBe(false)
    })
  }
}

for (const mode of ["horizontal", "vertical"]) {
  test("reorder the focused tab by keyboard · " + mode, async () => {
    // Linux simulation forwards raw shift+arrow. With --target macos AppKit handles the key event.
    const app = await openTabs(mode, "linux")
    await app.keyboard.press("tab")
    await app.keyboard.press(mode === "horizontal" ? "shift+right" : "shift+down")
    await app.waitFor("text:order files,details,browser")
    expect(app.shows("text:selected browser")).toBe(true)
    expect(app.shows("id:tools-close-details")).toBe(true)
  })

  test("close a tab by keyboard without selecting it · " + mode, async () => {
    const app = await openTabs(mode)
    expect(app.shows("role:button[× details]")).toBe(true)
    await app.keyboard.press("tab")
    await app.keyboard.press("tab")
    await app.keyboard.press("enter")
    await app.waitFor("text:closed details")
    expect(app.shows("text:order files,browser")).toBe(true)
    expect(app.shows("text:selected browser")).toBe(true)
  })
}
