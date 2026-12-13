import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const sessionId = "all-surface-session"
const session = {
  id: sessionId, title: "Permission mode acceptance", kind: "root", title_version: 1,
  root_session_id: sessionId, parent_session_id: null, spawn_depth: 0,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  permission_mode: "default", thinking_mode: "standard", root_orchestration_only: false,
  root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
  created_at: "2026-09-26T00:00:00.000Z", updated_at: "2026-09-26T00:00:00.000Z",
  last_activity_at: "2026-09-26T00:00:00.000Z", message_count: 0,
  has_attachments: false, is_running: false, last_run_status: "completed",
}

test("composer shows a failed permission read and recovers only after manual refresh", async ({ page }) => {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let reads = 0
  // Root mode and permission state can read the session concurrently.
  let revisionAvailable = false
  await page.route(`**/api/v1/sessions/${sessionId}`, (route) => {
    reads += 1
    return route.fulfill({ json: { session }, ...(revisionAvailable ? { headers: { ETag: '"7"' } } : {}) })
  })
  await page.goto(standaloneScenario.entryUrl)
  const permission = page.locator('[data-variant="composer"][aria-label="会话权限"]')
  const mode = permission.getByRole("combobox", { name: /^权限模式 · .+$/ })
  await expect(permission.getByRole("alert")).toBeVisible()
  await expect(permission.getByRole("alert")).toContainText("暂不能更改权限")
  await expect(mode).toBeDisabled()
  const readsBeforeRefresh = reads
  revisionAvailable = true
  await permission.getByRole("button", { name: "刷新权限模式" }).click()
  await expect(mode).toBeEnabled()
  await expect(mode).toHaveText("按需确认")
  await expect(permission.getByRole("alert")).toHaveCount(0)
  expect(reads).toBe(readsBeforeRefresh + 1)
  const permissionWrites = () => observation.httpRequests.filter((request) => request.method === "PATCH" && request.url.endsWith(`/sessions/${sessionId}`))
  const writesBeforeSelection = permissionWrites().length
  await mode.click()
  await page.getByRole("option", { name: "不再询问", exact: true }).click()
  const confirmation = page.getByRole("dialog", { name: "允许这个会话跳过所有确认？", exact: true })
  await expect(confirmation).toBeVisible()
  await expect(confirmation.getByRole("button", { name: "取消", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(confirmation).toHaveCount(0)
  await expect(mode).toBeFocused()
  await expect(mode).toHaveText("按需确认")
  expect(permissionWrites()).toHaveLength(writesBeforeSelection)
  expect(observation.pageErrors).toEqual([])
})

test("Supervisor uses one permission mode for its new execution sessions", async ({ page }, testInfo) => {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let revision = 7
  let currentMode = "default"
  const writes: unknown[] = []
  await page.route(`**/api/v1/sessions/${sessionId}`, async (route) => {
    if (route.request().method() === "PATCH") {
      expect(route.request().headers()["if-match"]).toBe(`"${revision}"`)
      const update = route.request().postDataJSON()
      writes.push(update)
      revision += 1
      currentMode = update.permission_mode
    }
    await route.fulfill({
      headers: { ETag: `"${revision}"` },
      json: { session: { ...session, title: "Supervisor", permission_mode: currentMode, supervisor_dispatch_inherits_permission_mode: true } },
    })
  })
  await page.goto(standaloneScenario.entryUrl)
  const permission = page.locator('[data-variant="composer"][aria-label="会话权限"]')
  const mode = permission.getByRole("combobox", { name: /^权限模式 · .+$/ })
  await expect(mode).toHaveText("按需确认")
  await expect(permission).toHaveAttribute("title", /新建的执行会话会沿用此权限模式/)
  await mode.click()
  await expect(page.getByRole("listbox")).toHaveAccessibleDescription("此 Supervisor 及其新建的执行会话")
  await expect(page.getByText("此 Supervisor 及其新建的执行会话", { exact: true })).toBeVisible()
  await expect(page.getByRole("option")).toHaveCount(3)
  for (const label of ["按需确认", "仅强制确认", "不再询问"]) {
    await expect(page.getByRole("option", { name: label, exact: true })).toBeVisible()
  }
  await page.getByRole("option", { name: "不再询问", exact: true }).click()
  const confirmation = page.getByRole("dialog", { name: "允许这个会话跳过所有确认？" })
  await expect(confirmation).toContainText("由此 Supervisor 新建的执行会话会沿用此权限模式")
  expect(writes).toEqual([])
  await testInfo.attach("supervisor-permission-inheritance", { body: await confirmation.screenshot(), contentType: "image/png" })
  await confirmation.getByRole("button", { name: "跳过所有确认" }).click()
  await expect(mode).toHaveText("不再询问")
  expect(writes).toEqual([{ permission_mode: "auto", expected_supervisor_dispatch_inheritance: true }])
  await mode.click()
  await page.getByRole("option", { name: "仅强制确认", exact: true }).click()
  await expect(mode).toHaveText("仅强制确认")
  await expect(confirmation).toHaveCount(0)
  expect(writes).toEqual([
    { permission_mode: "auto", expected_supervisor_dispatch_inheritance: true },
    { permission_mode: "bypass", expected_supervisor_dispatch_inheritance: true },
  ])
  expect(observation.pageErrors).toEqual([])
})

for (const locale of ["en-US", "zh-CN"]) {
  test(`new chat explains each permission choice before selection in ${locale}`, async ({ page }) => {
    await page.addInitScript((language) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", language)
    }, locale)
    const observation = await installArtifactRuntime(page, standaloneScenario)
    await page.goto(standaloneScenario.entryUrl)
    const english = locale === "en-US"
    await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
    const create = page.getByRole("button", { name: english ? "New Session" : "新建会话", exact: true })
    const bounds = await create.boundingBox()
    if (!bounds || bounds.x < 0) await page.getByRole("button", { name: english ? "Menu" : "菜单", exact: true }).click()
    await create.click()
    const mode = page.locator('[data-permission-scope="new-session"]').getByRole("combobox")
    if (english) {
      await mode.press("s")
      await expect(mode).toHaveText("Use policy")
    } else {
      await mode.click()
    }
    const menu = page.locator('[data-slot="select-content"]')
    const options = menu.getByRole("option")
    await expect(options).toHaveCount(3)
    const hints = english
      ? [/Bamboo’s approval policy/, /Mandatory confirmations still apply/, /including mandatory confirmations/]
      : [/Bamboo 的审批策略/, /强制确认规则仍然生效/, /包括强制确认/]
    for (const [index, hint] of hints.entries()) {
      const option = options.nth(index)
      await expect(option.getByText(hint)).toBeVisible()
      await expect(option).toHaveAccessibleDescription(hint)
      await expect(option).toBeInViewport({ ratio: 0.99 })
    }
    await expect(menu.getByText(english ? "Next session only" : "仅适用于下一个会话")).toBeVisible()
    expect(await menu.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    if (english) {
      await page.keyboard.press("ArrowDown")
      await expect(options.nth(1)).toBeFocused()
      await expect(mode).toHaveText("Use policy")
      await page.keyboard.press("Enter")
    } else {
      await options.nth(1).click()
    }
    await expect(mode).toHaveText(english ? "Forced only" : "仅强制确认")
    expect(observation.httpRequests.filter(r => ["PATCH", "PUT"].includes(r.method) && /sessions|default-session-mode/.test(r.url))).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}
