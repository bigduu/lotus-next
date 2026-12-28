import { expect, type Locator, type Page } from "@playwright/test"

export const reviewPrefill = "请审查这个工作区或仓库中的相关代码变更。先概述范围，再列出风险点、关键 diff，以及最值得优先修复的问题。"

/** Read the user's plain text, retaining whitespace and hard breaks exactly. */
export async function composerText(editor: Locator): Promise<string> {
  return editor.evaluate((element) => {
    type TextNode = {
      nodeType: number
      nodeName: string
      textContent: string | null
      childNodes: ArrayLike<TextNode>
      getAttribute?: (name: string) => string | null
    }
    const text = (node: TextNode): string => {
      if (node.nodeType === 3) return node.textContent ?? ""
      if (node.getAttribute?.("data-draft-completion") === "") return ""
      // ProseMirror's final BR is a caret placeholder, not a draft newline.
      if (node.nodeName === "BR") return node.getAttribute?.("class")?.includes("ProseMirror-trailingBreak") ? "" : "\n"
      return Array.from(node.childNodes, text).join("")
    }
    return Array.from(element.childNodes, text).join("\n")
  })
}

export async function expectComposerText(editor: Locator, expected: string): Promise<void> {
  await expect.poll(() => composerText(editor)).toBe(expected)
}

/** Let ProseMirror own the selection when a history menu or dialog returns focus. */
export async function clearComposerDraft(editor: Locator, expected: string): Promise<void> {
  await editor.press("ControlOrMeta+a")
  expect(await editor.evaluate(element => element.ownerDocument.getSelection()?.toString())).toBe(expected)
  await editor.press("Delete")
  await expectComposerText(editor, "")
}

/** Reveal low-frequency controls using the measured pane layout, not viewport breakpoints. */
export async function revealComposerSettings(page: Page): Promise<void> {
  const column = page.locator("[data-composer-column]").first()
  await expect(column).toBeVisible()
  // ResizeObserver has to measure the real pane before the responsive branch settles.
  await expect.poll(() => column.evaluate((element) => {
    const width = element.getBoundingClientRect().width
    return width > 0 && element.getAttribute("data-composer-compact") === String(width < 600)
  })).toBe(true)
  const more = column.getByRole("button", { name: /^(More|更多)$/ })
  if (await more.count()) {
    if (await more.getAttribute("aria-expanded") !== "true") await more.click()
    await expect(page.getByRole("dialog", { name: /^(More|更多)$/ })).toBeVisible()
  }
}

export async function openHomeTool(page: Page, name: "任务模板" | "继续会话" | "显示任务建议") {
  await expect(page.getByTestId("home-dashboard")).toBeVisible()
  await revealComposerSettings(page)
  await page.getByRole("dialog", { name: "更多", exact: true }).getByRole("button", { name, exact: true }).click()
}
