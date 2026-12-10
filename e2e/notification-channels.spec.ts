import { expect, test, type Page } from "@playwright/test"

import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.ts"

const sectionPath = "/api/v1/bamboo/config/notifications"
const sectionUrl = standaloneScenario.origin + sectionPath

function notificationAuthority(revision: number, topic: string, configured: ("ntfy" | "bark")[] = [], ntfyBaseUrl = "https://ntfy.example") {
  const time = "2026-09-04T01:02:03Z"
  const ntfy = { enabled: true, base_url: ntfyBaseUrl, topic }
  const bark = { enabled: false, base_url: "https://api.day.app" }
  const desktop = { enabled: true }
  const credential = (target: "ntfy" | "bark", name: string) => configured.includes(target)
    ? { credential_ref: `notification.${target}.${name}`, state: "configured", configured: true, source: "user", updated_at: time }
    : { credential_ref: null, state: "missing", configured: false }
  const ntfyCredential = credential("ntfy", "token")
  const barkCredential = credential("bark", "device_key")
  const metadata = ({ configured, credential_ref }: typeof ntfyCredential) => ({
    configured, ...(credential_ref ? { credential_ref } : {}),
  })
  const credentialHealth = configured.length
    ? { revision, status: "healthy", source: "file", last_error: null }
    : { revision: 0, status: "missing", source: "default", last_error: null }
  const section = {
    revision, status: revision ? "healthy" : "missing", source_path: "/fixture/notifications.json",
    loaded_at: time, last_error: null,
  }
  const source = revision ? "file" : "default"
  return {
    ...section, source,
    section: { ...section, source_kind: source, data: { notifications: {
      desktop, ntfy: { ...ntfy, ...metadata(ntfyCredential) }, bark: { ...bark, ...metadata(barkCredential) },
    } } },
    credential_revision: credentialHealth.revision,
    credential_status: credentialHealth.status,
    credential_source: credentialHealth.source,
    credential_last_error: credentialHealth.last_error,
    credential_health: credentialHealth,
    data: {
      desktop,
      ntfy: { ...ntfy, credential: ntfyCredential },
      bark: { ...bark, credential: barkCredential },
    },
  }
}

async function installNotificationsRuntime(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  await installArtifactRuntime(page, standaloneScenario)
  await page.route("**/api/v1/notifications/preferences", (route) => route.fulfill({
    json: { enabled: true, on_clarification: true, on_tool_approval: true, on_context_pressure: true,
      on_subagent_complete: true, on_background_task_complete: true, on_run_complete: true, on_run_failed: true },
  }))
}

async function openNotificationChannels(page: Page) {
  await page.goto(standaloneScenario.entryUrl)
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "菜单", exact: true }).click()
  }
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = settingsSurface(page)
  const wholeConfigRequests: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/bamboo/config") {
      wholeConfigRequests.push(request.method())
    }
  })
  await selectSettingsCategory(settings, "notifications", "通知")
  const channels = settings.getByRole("region", { name: "通知渠道", exact: true })
  return { channels, wholeConfigRequests }
}

test("notification conflicts retain the draft through refresh failure and retry only on demand", async ({ page }, testInfo) => {
  await installNotificationsRuntime(page)
  let reads = 0
  const writes: unknown[] = []
  const firstWrite = Promise.withResolvers<void>()
  await page.route(sectionUrl, async (route) => {
    if (route.request().method() === "GET") {
      reads += 1
      if (reads === 2) {
        await route.fulfill({ json: { error: "private-fixture-error" } })
      } else {
        await route.fulfill({ json: reads === 1
          ? notificationAuthority(7, "server-before", ["bark"])
          : notificationAuthority(8, "server-after", ["bark"]) })
      }
      return
    }
    expect(route.request().method()).toBe("PUT")
    writes.push(route.request().postDataJSON())
    if (writes.length === 1) {
      await firstWrite.promise
      await route.fulfill({ status: 409, json: { error: "unknown-conflict-format" } })
      return
    }
    await route.fulfill({ json: notificationAuthority(9, "local-draft", ["ntfy"]) })
  })

  const { channels, wholeConfigRequests } = await openNotificationChannels(page)
  const topic = channels.getByRole("textbox", { name: "Topic", exact: true })
  const token = channels.getByLabel("Token(可选,自托管实例)", { exact: true })
  const clear = channels.getByRole("button", { name: "清除凭据（Device Key）" })
  await expect(topic).toHaveValue("server-before")
  await topic.fill("local-draft")
  await token.fill("fixture-replacement")
  await clear.click()

  const save = channels.getByRole("button", { name: "保存渠道设置", exact: true })
  const writing = page.waitForRequest((request) => request.url() === sectionUrl && request.method() === "PUT")
  try {
    await save.click()
    await writing
    await expect(topic).toBeDisabled()
    await expect(token).toBeDisabled()
    await expect(clear).toBeDisabled()
    await expect(channels.getByRole("switch", { name: "启用 ntfy" })).toBeDisabled()
    await expect(channels.getByRole("button", { name: /^桌面通知/ })).toBeDisabled()
  } finally {
    firstWrite.resolve()
  }

  const retryLoad = channels.getByRole("button", { name: "重试刷新" })
  const retrySave = channels.getByRole("button", { name: "重试保存" })
  await expect(retryLoad).toBeFocused()
  await expect(channels.getByRole("alert")).toHaveCount(2)
  await expect(channels).not.toContainText("private-fixture-error")
  await expect(retrySave).toHaveCount(0)
  await expect(topic).toBeEnabled()
  await expect(topic).toHaveValue("local-draft")
  await expect(token).toHaveValue("fixture-replacement")
  await expect(clear).toHaveAttribute("aria-pressed", "true")
  expect(writes).toHaveLength(1)

  await retryLoad.click()
  await expect(channels.getByRole("button", { name: "加载最新设置" })).toBeFocused()
  await expect(channels.getByRole("alert")).toHaveText("保存通知渠道设置时发生冲突。")
  await expect(topic).toHaveValue("local-draft")
  expect(writes).toHaveLength(1)
  if (["desktop-chromium", "phone-chromium"].includes(testInfo.project.name)) {
    await testInfo.attach("Notification draft conflict", { body: await channels.screenshot(), contentType: "image/png" })
  }
  await retrySave.click()
  await expect(channels.getByRole("status")).toHaveText("已保存")
  await expect(token).toHaveValue("")
  await expect(clear).toHaveCount(0)
  expect(reads).toBe(3)
  expect(writes).toMatchObject([7, 8].map((expected_revision) => ({ expected_revision, data: {
    ntfy: { topic: "local-draft", credential_change: { action: "replace", value: "fixture-replacement" } },
    bark: { credential_change: { action: "clear" } },
  } })))
  expect(wholeConfigRequests).toEqual([])
})

test("loading the latest notification settings discards the draft without another write", async ({ page }) => {
  await installNotificationsRuntime(page)
  let writes = 0
  await page.route(sectionUrl, async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: writes
        ? notificationAuthority(8, "new-remote", ["ntfy"])
        : notificationAuthority(7, "old-remote", ["ntfy"]) })
      return
    }
    expect(route.request().method()).toBe("PUT")
    writes += 1
    await route.fulfill({ status: 409, json: { error: { code: "config_revision_conflict" } } })
  })

  const { channels, wholeConfigRequests } = await openNotificationChannels(page)
  const topic = channels.getByRole("textbox", { name: "Topic", exact: true })
  const token = channels.getByLabel("Token(可选,自托管实例)", { exact: true })
  await expect(token).toHaveValue("")
  await expect(token).toHaveAttribute("placeholder", "已配置，留空保持不变")
  await topic.fill("discard-this-topic")
  await token.fill("discard-this-placeholder-secret")
  await channels.getByRole("button", { name: "保存渠道设置", exact: true }).click()
  const loadLatest = channels.getByRole("button", { name: "加载最新设置" })
  await expect(loadLatest).toBeFocused()
  await expect(topic).toHaveValue("discard-this-topic")
  expect(writes).toBe(1)
  await loadLatest.click()
  await expect(topic).toHaveValue("new-remote")
  await expect(token).toHaveValue("")
  await expect(channels.getByRole("alert")).toHaveCount(0)
  expect(writes).toBe(1)
  expect(wholeConfigRequests).toEqual([])
})

test("notification saves accept revision zero and install returned authority before the next save", async ({ page }) => {
  await installNotificationsRuntime(page)
  const writes: unknown[] = []
  await page.route(sectionUrl, async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: notificationAuthority(0, "") })
      return
    }
    expect(route.request().method()).toBe("PUT")
    writes.push(route.request().postDataJSON())
    await route.fulfill({ json: notificationAuthority(1, "configured-topic") })
  })
  const testUrl = standaloneScenario.origin + "/api/v1/notifications/test"
  await page.route(testUrl, async (route) => {
    expect(route.request().method()).toBe("POST")
    await route.fulfill({ json: { attempted: ["ntfy"] } })
  })

  const { channels, wholeConfigRequests } = await openNotificationChannels(page)
  const topic = channels.getByRole("textbox", { name: "Topic", exact: true })
  await expect(topic).toHaveValue("")
  await topic.fill("configured-topic")
  const save = channels.getByRole("button", { name: "保存渠道设置", exact: true })
  await save.click()
  await expect(channels.getByRole("status")).toHaveText("已保存")
  // A no-op retains the returned revision and leaves both credentials untouched.
  const secondWrite = page.waitForResponse((response) => response.url() === sectionUrl && response.request().method() === "PUT")
  await save.click()
  await secondWrite
  expect(writes).toMatchObject([0, 1].map((expected_revision) => ({ expected_revision, data: {
    ntfy: { credential_change: { action: "keep" } }, bark: { credential_change: { action: "keep" } },
  } })))
  await channels.getByRole("button", { name: "测试已保存的渠道", exact: true }).click()
  await expect(channels.getByText("已请求测试 ntfy", { exact: true })).toBeVisible()
  expect(wholeConfigRequests).toEqual([])
})

test("notification delivery tests use the saved endpoint and topic", async ({ page }, testInfo) => {
  await installNotificationsRuntime(page)
  const previousBaseUrl = "https://ntfy.example"
  const newBaseUrl = "http://127.0.0.1:37071"
  let authority = notificationAuthority(7, "previous-topic")
  const writes: unknown[] = []
  const requests: Array<{ baseUrl: string; topic: string; body: string | null }> = []
  await page.route(sectionUrl, async (route) => {
    if (route.request().method() === "PUT") {
      const request = route.request().postDataJSON()
      writes.push(request)
      authority = notificationAuthority(8, request.data.ntfy.topic, [], request.data.ntfy.base_url)
    } else {
      expect(route.request().method()).toBe("GET")
    }
    await route.fulfill({ json: authority })
  })
  await page.route(standaloneScenario.origin + "/api/v1/notifications/test", async (route) => {
    expect(route.request().method()).toBe("POST")
    requests.push({ baseUrl: authority.data.ntfy.base_url, topic: authority.data.ntfy.topic, body: route.request().postData() })
    await route.fulfill({ json: { attempted: ["ntfy"] } })
  })

  const { channels, wholeConfigRequests } = await openNotificationChannels(page)
  const baseUrl = channels.getByRole("textbox", { name: "Base URL", exact: true }).first()
  const topic = channels.getByRole("textbox", { name: "Topic", exact: true })
  const testButton = channels.getByRole("button", { name: "测试已保存的渠道", exact: true })
  const saveHint = "请先保存更改，再测试。"
  await expect(topic).toHaveValue("previous-topic")
  await expect(testButton).toBeEnabled()

  await topic.fill("new-topic")
  await expect(testButton).toBeDisabled()
  await expect(testButton).toHaveAccessibleDescription(saveHint)
  await baseUrl.fill(newBaseUrl)
  await topic.fill("previous-topic")
  await expect(testButton).toBeDisabled()
  await baseUrl.fill(previousBaseUrl)
  await expect(testButton).toBeEnabled()
  await expect(channels.getByText(saveHint, { exact: true })).toHaveCount(0)

  await baseUrl.fill(newBaseUrl)
  await topic.fill("new-topic")
  await expect(testButton).toBeDisabled()
  await expect(channels.getByText(saveHint, { exact: true })).toBeVisible()
  expect(requests).toEqual([])
  expect(writes).toEqual([])
  await testInfo.attach("notification-test-unsaved", { body: await channels.screenshot(), contentType: "image/png" })

  await channels.getByRole("button", { name: "保存渠道设置", exact: true }).click()
  await expect(channels.getByText("已保存", { exact: true })).toBeVisible()
  await expect(testButton).toBeEnabled()
  await expect(channels.getByText(saveHint, { exact: true })).toHaveCount(0)
  expect(writes).toMatchObject([{ expected_revision: 7, data: { ntfy: { base_url: newBaseUrl, topic: "new-topic" } } }])
  await testButton.click()
  const outcome = channels.getByText("已请求测试 ntfy", { exact: true })
  await expect(outcome).toBeVisible()
  expect(requests).toEqual([{ baseUrl: newBaseUrl, topic: "new-topic", body: null }])
  await testInfo.attach("notification-test-saved", { body: await channels.screenshot(), contentType: "image/png" })

  await topic.fill("another-draft")
  await expect(outcome).toHaveCount(0)
  await expect(testButton).toBeDisabled()
  expect(requests).toHaveLength(1)
  expect(wholeConfigRequests).toEqual([])
})
