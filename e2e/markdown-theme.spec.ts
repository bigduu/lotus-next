import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { markdownThemeFixture } from "./support/markdownThemeFixture.js"

for (const theme of ["light", "dark"] as const) {
  test(`rich Markdown stays readable in ${theme} at wide and narrow widths`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "one paired-theme viewport regression")
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" })
    await page.addInitScript((mode) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("copilot_ui_theme_v1", mode)
    }, theme)
    const observation = await installArtifactRuntime(page, standaloneScenario, [{ role: "assistant", content: markdownThemeFixture, timestamp: "2026-09-03T00:00:00.000Z" }])
    await page.goto(standaloneScenario.entryUrl)
    const markdown = page.locator(".assistant-streamdown").filter({ hasText: "Markdown 主题检查" })
    await expect(markdown).toBeVisible()
    await expect(markdown.locator('[data-streamdown="code-block-body"] span[style]').first()).toBeVisible()
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1100 })
      await expect(markdown).toBeVisible()
      const result = await markdown.evaluate((node) => {
        const document = node.ownerDocument
        const window = document.defaultView!
        const style = window.getComputedStyle(node)
        const foreground = style.getPropertyValue("--foreground").trim()
        const temp = document.createElement("span"); temp.style.color = foreground; node.append(temp)
        const expected = window.getComputedStyle(temp).color; temp.remove()
        const color = (selector: string) => window.getComputedStyle(node.querySelector(selector)!).color
        const luminance = (color: string) => {
          const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map((value) => {
            const channel = Number(value) / 255
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
          })
          return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
        }
        const contrast = (selector: string) => {
          const element = node.querySelector(selector)!
          let parent = element
          while (parent.parentElement && window.getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)") parent = parent.parentElement
          const foreground = luminance(window.getComputedStyle(element).color)
          const background = luminance(window.getComputedStyle(parent).backgroundColor)
          return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
        }
        return {
          body: style.color, expected,
          heading: color("h1"), code: color('[data-streamdown="inline-code"]'),
          h1Size: parseFloat(window.getComputedStyle(node.querySelector("h1")!).fontSize),
          h2Size: parseFloat(window.getComputedStyle(node.querySelector("h2")!).fontSize),
          headingMargin: parseFloat(window.getComputedStyle(node.querySelector("h2")!).marginTop),
          overflow: node.scrollWidth - node.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
          table: !!node.querySelector("table"),
          contrast: {
            body: contrast("p"), quote: contrast("blockquote"), link: contrast('[data-streamdown="link"]'),
            inline: contrast('[data-streamdown="inline-code"]'), table: contrast("td"),
            comment: contrast('[data-streamdown="code-block-body"] span[style]'),
          },
        }
      })
      expect(result.body).toBe(result.expected)
      expect(result.heading).toBe(result.expected)
      expect(result.code).toBe(result.expected)
      expect(result.h1Size).toBeGreaterThan(result.h2Size)
      expect(result.headingMargin).toBeGreaterThanOrEqual(16)
      expect(result.overflow).toBeLessThanOrEqual(1)
      expect(result.pageOverflow).toBeLessThanOrEqual(1)
      expect(result.table).toBe(true)
      for (const [kind, ratio] of Object.entries(result.contrast)) {
        expect(ratio, `${theme} ${kind} contrast`).toBeGreaterThanOrEqual(4.5)
      }
      await markdown.locator("h1").scrollIntoViewIfNeeded()
      await testInfo.attach(`markdown-${theme}-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" })
    }
    expect(observation.pageErrors).toEqual([])
    expect(observation.consoleErrors).toEqual([])
  })
}

test("repeated wide tables and long code share a single frame with local overflow", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "paired viewport and theme matrix")
  const code = "check --input " + "a".repeat(300)
  const table = "| A | B | C | D | E | F | G | H |\n|---|---|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |"
  const block = table + "\n\n~~~sh\n" + code + "\n~~~\n\n"
  const observation = await installArtifactRuntime(page, standaloneScenario, [
    { id: "wide", role: "assistant", content: block + block + "~~~sh\n" + code, created_at: "2026-09-03T00:00:00Z" },
  ])
  await page.goto(standaloneScenario.entryUrl)
  const markdown = page.locator('[data-message-row="wide"] .assistant-streamdown')
  await expect(markdown.getByRole("table")).toHaveCount(2)
  await expect(markdown.locator("pre")).toHaveCount(3)
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme })
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 980 })
      const result = await markdown.evaluate((root) => {
        const table = root.querySelector('[data-streamdown="table-wrapper"]')!
        return {
          scroll: table.scrollWidth - table.clientWidth,
          overflow: root.scrollWidth - root.clientWidth,
          code: Array.from(root.querySelectorAll("pre"), (pre) => pre.textContent),
          borders: Array.from(root.querySelectorAll('[data-streamdown="code-block-body"], table'), (el) =>
            getComputedStyle(el).borderTopWidth),
        }
      })
      expect(result.overflow).toBeLessThanOrEqual(1)
      expect(result.borders).toEqual(Array(5).fill("0px"))
      expect(result.code).toEqual([code, code, code])
      if (width === 390) expect(result.scroll).toBeGreaterThan(0)
    }
  }
  expect(observation.pageErrors).toEqual([])
})
