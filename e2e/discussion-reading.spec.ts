import { expect, test } from "@playwright/test"
import { messagesFor, openReadingRoom, paragraph } from "./support/discussionReadingFixture.js"

for (const surface of ["owner", "guest"] as const) {
  test(`${surface} Discussion shares a responsive reading and composing column`, async ({ page }, info) => {
    const desktop = info.project.name === "desktop-chromium"
    if (desktop) await page.setViewportSize({ width: 1440, height: 980 })
    const messages = messagesFor("markdown")
    const structuredHandoff = messages[0]!
    messages[0] = messagesFor("plain")[0]!
    messages.push({ ...structuredHandoff, sequence: 4 })
    const posts = await openReadingRoom(page, surface, messages)
    const bodies = posts.locator(".discussion-message-body")
    await expect(bodies).toHaveCount(4)
    const first = bodies.nth(0)
    await expect(first.locator("mark")).toHaveText("@评审 Agent")
    expect(await first.locator("p").first().innerText()).toContain("\n下一步")
    await expect(first.locator("ol > li")).toHaveCount(2)
    await expect(first).toContainText("https://fixture.test/releases/pagination")
    await expect(bodies.nth(1).locator("table")).toBeVisible()
    await expect(bodies.nth(1).locator("pre")).toContainText("check --route /api/v1/sessions")
    await expect(bodies.nth(2).locator("p")).toHaveText(paragraph)
    await expect(bodies.nth(2).locator("pre, h1, h2, h3")).toHaveCount(0)
    await expect(bodies.nth(3).locator("strong")).toHaveText("下一步请先读下面两项，再决定是否开启灰度。")
    await expect(bodies.nth(3).locator("code")).toHaveText("request_id")

    const geometry = () => first.evaluate(element => {
      const main = element.closest("main")!
      const article = element.closest("article")!
      const composer = main.querySelector("textarea")!.closest("form")!.getBoundingClientRect()
      const column = (article.closest("[data-message-list-content]") ?? article.parentElement!).getBoundingClientRect()
      const body = element.getBoundingClientRect()
      return { width: body.width, leftDifference: Math.abs(column.left - composer.left),
        rightDifference: Math.abs(column.right - composer.right),
        overflow: main.scrollWidth - main.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }
    })
    if (desktop) {
      expect((await geometry()).width).toBeGreaterThan(700)
      await page.setViewportSize({ width: 1920, height: 980 })
      expect((await geometry()).width).toBeLessThan(940)
      await page.setViewportSize({ width: 1024, height: 980 })
    }
    await expect.poll(geometry).toMatchObject({ overflow: 0, pageOverflow: 0 })
    const aligned = await geometry()
    expect(aligned.leftDifference).toBeLessThanOrEqual(2)
    expect(aligned.rightDifference).toBeLessThanOrEqual(2)
    const draft = page.locator(surface === "owner" ? "main[data-discussion-channel] textarea" : "main textarea")
    await draft.fill("@评审")
    await page.getByRole("listbox").getByRole("option", { name: /评审 Agent/ }).click()
  })

  test(`${surface} Discussion preserves the reading position and draft through resize`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "Resize an open desktop Discussion")
    await page.setViewportSize({ width: 1440, height: 570 })
    const messages = messagesFor("markdown")
    messages.push(...messages.map(message => ({ ...message, sequence: message.sequence + 3 })))
    const posts = await openReadingRoom(page, surface, messages)
    const postAttribute = surface === "owner" ? "data-discussion-message" : "data-discussion-guest-message"
    const main = page.locator(surface === "owner" ? "main[data-discussion-channel]" : "main")
    const viewport = main.locator("[data-history-viewport]")
    const draft = main.locator("textarea")
    const distanceToEnd = () => viewport.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)
    const visiblePost = `[${postAttribute}='3']`
    const offset = () => viewport.evaluate((element, selector) => element.querySelector(selector)!.getBoundingClientRect().top
      - element.getBoundingClientRect().top, visiblePost)

    await expect(posts).toHaveCount(6)
    await draft.fill("保留这条未发送的交接说明")
    await viewport.hover()
    await page.mouse.wheel(0, 4000)
    await expect.poll(distanceToEnd).toBeLessThanOrEqual(2)
    await page.setViewportSize({ width: 1024, height: 510 })
    await expect.poll(distanceToEnd).toBeLessThanOrEqual(2)

    await viewport.hover()
    await page.mouse.wheel(0, -230)
    await expect.poll(distanceToEnd).toBeGreaterThan(100)
    const readingOffset = -8
    await viewport.evaluate((element, { selector, readingOffset }) => {
      const post = element.querySelector(selector)!
      element.scrollTop += post.getBoundingClientRect().top - element.getBoundingClientRect().top - readingOffset
    }, { selector: visiblePost, readingOffset })
    await expect.poll(async () => Math.abs(await offset() - readingOffset)).toBeLessThan(1)
    await page.setViewportSize({ width: 1440, height: 570 })
    await expect.poll(async () => Math.abs(await offset() - readingOffset)).toBeLessThan(12)
    await expect(draft).toHaveValue("保留这条未发送的交接说明")
    await expect(draft).toBeFocused()
  })
}
