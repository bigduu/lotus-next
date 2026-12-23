import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test("a lesson changes only after explicit review of the selected source", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const rows = Array.from({ length: 100 }, (_, index) => ({
    id: `answer-${index}`, role: "assistant" as const, content: `回答 ${index}`,
    created_at: new Date(Date.UTC(2026, 9, 22, 0, index)).toISOString(),
  }))
  await installArtifactRuntime(page, standaloneScenario, rows)
  const posts: unknown[] = []
  let reads = 0
  await page.route("**/messages/*/corrections", async route => {
    expect(route.request().url()).toContain("/sessions/all-surface-session/messages/answer-99/corrections")
    if (route.request().method() === "GET") {
      reads++
      await route.fulfill({ json: { items: [
        { target: "token", scope: "project", id: "parser-1", title: "拒绝带有首尾空格的答案", can_skip: true, can_withdraw: true, pending: false },
        { target: "other", scope: "section", id: "parser-2", title: "保留原始输入", can_skip: true, can_withdraw: false, pending: false },
      ] } })
    } else {
      posts.push(route.request().postDataJSON())
      await route.fulfill({ json: { status: posts.length === 1 ? "pending" : "withdrawn" } })
    }
  })
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  const more = page.locator('[data-message-actions="answer-99"]').getByRole("button", { name: "更多消息操作" })
  await more.click()
  const review = page.getByRole("menuitem", { name: "查看本条回复的经验" })
  await expect(review).toBeEnabled()
  expect(reads).toBe(0)
  await review.click()
  const dialog = page.getByRole("dialog", { name: "查看本条回复的经验" })
  await expect(dialog.getByText("拒绝带有首尾空格的答案")).toBeVisible()
  await expect(dialog.getByText("当前服务只支持临时跳过。")).toBeVisible()
  expect(reads).toBe(1)
  await test.info().attach("sources", { body: await page.screenshot({ animations: "disabled", path: test.info().outputPath("sources.png") }), contentType: "image/png" })
  const withdraw = dialog.getByRole("button", { name: "撤回这条经验" })
  await withdraw.click()
  await expect(dialog.getByText(/其他会话/)).toBeVisible()
  expect(posts).toHaveLength(0)
  await withdraw.click()
  await expect(dialog.getByText(/撤回待同步/)).toBeVisible()
  const retry = dialog.getByRole("button", { name: "重试同步" })
  await retry.click()
  await retry.click()
  await expect(dialog.getByText("已撤回这条经验。")).toBeVisible()
  expect(posts).toEqual(Array(2).fill({ target: "token", action: "withdraw" }))
})
