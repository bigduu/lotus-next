import { expect, test, type Page } from "@playwright/test"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory } from "./support/settingsNavigation.ts"
import type { ScheduleTimingRequest } from "../src/services/chat/AgentService"

const collection = "/api/v1/schedules"
const locales = {
  "en-US": {
    settings: "System Settings", menu: "Menu", schedules: "Scheduled tasks", add: "Add", cancel: "Cancel",
    enabled: "Enabled", name: "Name", content: "Task content", disabled: "Disabled",
    saveDisabled: "Save disabled", disabledOutcome: "This schedule will only trigger after you enable it.",
    createEnabled: "Create and enable", every: "Every", triggerType: "Trigger Type", daily: "Daily",
    advanced: "Advanced options (policies / time zone / effective period)", timezone: "Time zone (optional)",
    isolated: "Use a separate context for each run", autoExecute: "Auto execute", autoExecuteHint: "Starts the task when an enabled schedule triggers.",
    unavailable: "Preview unavailable. Bamboo will calculate the first trigger when you save.",
  },
  "zh-CN": {
    settings: "系统设置", menu: "菜单", schedules: "定时任务", add: "新增", cancel: "取消",
    enabled: "启用", name: "名称", content: "任务内容", disabled: "已停用",
    saveDisabled: "保存为停用", disabledOutcome: "启用后，此计划才会触发。",
    createEnabled: "创建并启用", every: "每隔", triggerType: "触发类型", daily: "每天",
    advanced: "高级选项(策略 / 时区 / 生效时间)", timezone: "时区(可选)",
    isolated: "每次使用独立上下文", autoExecute: "自动执行", autoExecuteHint: "已启用的计划触发时会自动执行任务。",
    unavailable: "暂时无法预览。Bamboo 会在保存时计算首次触发时间。",
  },
}

async function openSchedules(page: Page, copy: typeof locales[keyof typeof locales]) {
  await page.goto(standaloneScenario.entryUrl)
  const settingsButton = page.getByRole("button", { name: copy.settings, exact: true })
  await settingsButton.waitFor({ state: "attached" })
  const bounds = await settingsButton.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
    await page.getByRole("button", { name: copy.menu, exact: true }).click()
  }
  await settingsButton.click()
  const settings = page.getByRole("main", { name: copy.settings, exact: true })
  await selectSettingsCategory(settings, "schedules", copy.schedules)
  return settings.locator("[data-settings-schedules]")
}

async function installSchedules(
  page: Page,
  locale: string,
  preview?: (timing: ScheduleTimingRequest) => Promise<{ status?: number; json: unknown }>,
) {
  await page.addInitScript((uiLocale) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", uiLocale)
  }, locale)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const schedules: Record<string, unknown>[] = []
  const writes: unknown[] = []
  const otherActions: string[] = []
  await page.route((url) => url.pathname === collection || url.pathname.startsWith(collection + "/"), async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (request.method() === "GET" && path === collection) return route.fulfill({ json: { schedules } })
    if (preview && request.method() === "POST" && path === collection + "/preview") {
      return route.fulfill(await preview(request.postDataJSON()))
    }
    if (request.method() !== "POST" || path !== collection) {
      otherActions.push(`${request.method()} ${path}`)
      return route.fulfill({ status: 404, json: { error: "unexpected schedule action" } })
    }
    const body = request.postDataJSON()
    writes.push(body)
    const saved = { ...body, id: "fixture-schedule", state: { next_fire_at: "2030-04-22T01:00:00Z" } }
    schedules.push(saved)
    return route.fulfill({ json: saved })
  })
  return { observation, schedules, writes, otherActions }
}

test("Settings can reopen schedule history after a download failure and retry a list error separately", async ({ page }) => {
  const { observation, schedules, writes, otherActions } = await installSchedules(page, "zh-CN")
  schedules.push({
    id: "review", name: "Review", enabled: false, trigger: { type: "interval", every_seconds: 3600 },
    misfire_policy: { type: "skip" }, overlap_policy: { type: "queue_one" },
  })
  const original = await artifactFileForSource("src/solid/schedules/ScheduleRuns.tsx")
  await page.route("**/" + original, route => route.abort("failed"))
  let reads = 0
  await page.route("**/api/v1/schedules/review/runs", route => ++reads === 1
    ? route.fulfill({ status: 400, json: { error: "Unavailable" } })
    : route.fulfill({ json: { schedule_id: "review", runs: [] } }))
  const settings = await openSchedules(page, locales["zh-CN"])
  const toggle = settings.getByRole("button", { name: "运行记录", exact: true })
  await toggle.click()
  await expect(settings.getByRole("alert")).toContainText("定时任务执行历史")
  expect(reads).toBe(0)
  await toggle.click()
  await expect(settings.getByRole("alert")).toHaveCount(0)
  await toggle.click()
  await expect.poll(() => reads).toBe(1)
  await settings.getByRole("button", { name: "重试", exact: true }).click()
  await expect(settings.getByText("暂无运行记录")).toBeVisible()
  expect(reads).toBe(2)
  expect(writes).toEqual([])
  expect(otherActions).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

for (const [locale, copy] of Object.entries(locales)) {
  test(`New schedules default to disabled and cancelling does not submit in ${locale}`, async ({ page }) => {
    const { observation, writes, otherActions } = await installSchedules(page, locale)
    const settings = await openSchedules(page, copy)
    const add = settings.getByRole("button", { name: copy.add, exact: true })
    const form = settings.locator("form")
    await add.click()
    await form.getByRole("textbox", { name: copy.name, exact: true }).fill("Cancelled schedule")
    await form.getByRole("button", { name: copy.cancel, exact: true }).click()
    await expect(form).toHaveCount(0)
    expect(writes).toEqual([])

    await add.click()
    await expect(form.getByRole("switch", { name: copy.enabled, exact: true })).not.toBeChecked()
    await expect(form.getByRole("switch", { name: copy.autoExecute, exact: true })).toBeChecked()
    const submit = form.getByRole("button", { name: copy.saveDisabled, exact: true })
    await expect(submit).toHaveAccessibleDescription(copy.disabledOutcome)
    await form.getByRole("textbox", { name: copy.name, exact: true }).fill("Disabled schedule")
    await form.getByRole("textbox", { name: copy.content, exact: true }).fill("Review the draft report.")
    await submit.click()

    const saved = settings.getByRole("listitem").filter({ hasText: "Disabled schedule" })
    await expect(saved.getByText(copy.disabled, { exact: true })).toBeVisible()
    await expect(saved.getByText(copy.disabledOutcome, { exact: true })).toBeVisible()
    expect(writes).toEqual([expect.objectContaining({
      enabled: false, run_config: expect.objectContaining({ auto_execute: true, isolated_context: false }),
    })])
    expect(otherActions).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })

  test(`Enabled drafts preview Bamboo's first trigger without starting a task in ${locale}`, async ({ page }) => {
    let releaseOldPreviews!: () => void
    const oldPreviewGate = new Promise<void>((resolve) => { releaseOldPreviews = resolve })
    const previewRequests: ScheduleTimingRequest[] = []
    let delayedResponses = 0
    const { observation, writes, otherActions } = await installSchedules(page, locale, async (timing) => {
      previewRequests.push(timing)
      if (timing.trigger.type === "interval") {
        if (timing.trigger.every_seconds !== 3600) {
          return { status: 404, json: { error: "preview endpoint unavailable" } }
        }
        await oldPreviewGate
        delayedResponses++
      }
      const next = timing.trigger.type === "cron" ? "2030-04-22T09:00:00Z" : "2030-04-22T01:00:00Z"
      return { json: { next_fire_at: next, timezone: timing.timezone ?? "UTC" } }
    })
    const settings = await openSchedules(page, copy)
    const add = settings.getByRole("button", { name: copy.add, exact: true })
    const form = settings.locator("form")
    const enabled = form.getByRole("switch", { name: copy.enabled, exact: true })
    const outcome = form.getByRole("status")

    try {
      await add.click()
      await enabled.click()
      await expect.poll(() => previewRequests.length).toBe(1)
      await form.getByRole("button", { name: copy.cancel, exact: true }).click()
      await expect(form).toHaveCount(0)
      expect(writes).toEqual([])

      await add.click()
      await enabled.click()
      await expect.poll(() => previewRequests.length).toBe(2)
      await form.getByRole("spinbutton", { name: copy.every, exact: true }).fill("2")
      await expect(outcome).toHaveText(copy.unavailable)

      const triggerType = form.getByRole("button", { name: new RegExp(`^${copy.triggerType}`) })
      await triggerType.click()
      await page.getByRole("option", { name: "Cron", exact: true }).click()
      await expect.poll(() => previewRequests.at(-1)?.trigger).toEqual({ type: "cron", expr: "0 0 9 * * *" })

      await triggerType.click()
      await page.getByRole("option", { name: copy.daily, exact: true }).click()
      await form.getByRole("button", { name: copy.advanced, exact: true }).click()
      await form.getByRole("textbox", { name: copy.timezone, exact: true }).fill("Asia/Shanghai")
      await expect(outcome).toContainText("Asia/Shanghai")
      await expect(outcome).toContainText("9:00:00")
    } finally {
      releaseOldPreviews()
    }
    await expect.poll(() => delayedResponses).toBe(2)
    await expect(outcome).toContainText("Asia/Shanghai")

    const isolated = form.getByRole("switch", { name: copy.isolated, exact: true })
    await expect(isolated).not.toBeChecked()
    await isolated.click()
    await expect(isolated).toBeChecked()
    const autoExecute = form.getByRole("switch", { name: copy.autoExecute, exact: true })
    await expect(autoExecute).toHaveAccessibleDescription(new RegExp(copy.autoExecuteHint))
    await autoExecute.click()
    await expect(autoExecute).not.toBeChecked()
    await expect(enabled).toBeChecked()
    expect(writes).toEqual([])

    await form.getByRole("textbox", { name: copy.name, exact: true }).fill("Enabled schedule")
    await form.getByRole("button", { name: copy.createEnabled, exact: true }).click()
    const saved = settings.getByRole("listitem").filter({ hasText: "Enabled schedule" })
    await expect(saved.getByRole("switch")).toBeChecked()
    expect(writes).toEqual([expect.objectContaining({
      enabled: true, timezone: "Asia/Shanghai", run_config: expect.objectContaining({ auto_execute: false, isolated_context: true }),
    })])
    expect(previewRequests.at(-1)).toEqual({
      trigger: { type: "daily", hour: 9, minute: 0, second: 0 },
      timezone: "Asia/Shanghai",
    })
    expect(otherActions).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}
