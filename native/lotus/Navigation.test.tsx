import { expect, open, test } from "nsh/test"

for (const width of [208, 252, 289]) {
  test(`the ${width}px sidebar keeps a single-line product name and four separate action targets`, async () => {
    const app = await open("./App.tsx", {
      platform: "macos",
      width: 1200,
      height: 800,
      storage: { "lotus.layout.v1": JSON.stringify({ left: width }) },
    })
    await app.waitUntil(() => app.layout("id:navigation")?.width === width)
    const title = app.layout("id:navigation-brand")!
    // The managed build spells the same label as Bamboo, which needs the wider slot.
    expect(title.width >= (width === 208 ? 56 : 64)).toBe(true)
    expect(title.y >= 0 && title.height <= 24 && !title.clipped).toBe(true)
    let right = title.x + title.width
    for (const id of ["projects", "open-dubhive-sidebar", "project-trees", "collapse"]) {
      const button = app.layout("id:" + id)!
      expect([button.width, button.height]).toEqual([32, 32])
      expect(!button.clipped && button.x >= right && button.x + button.width <= width).toBe(true)
      right = button.x + button.width
    }
  })
}
