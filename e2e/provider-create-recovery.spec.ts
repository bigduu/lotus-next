import { expect, test, type Locator, type Page } from "@playwright/test"
import type { CreateProviderInstanceRequest } from "../src/shared/types/providerConfig.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.js"

const providerLabel = "Relay with a shared label"
const providerKey = "synthetic-provider-key"
const providerBase = "https://relay.example.test/v1"
const disabledRuntimeModel = "manual-disabled-model"

async function installProviderFixture(page: Page, options: {
  failure?: "lost-response" | "pre-commit-network" | "rejection" | "list-unavailable"
  legacy?: boolean
  lookupOffline?: boolean
} = {}) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const original = {
    id: "fixture-provider", type: "openai", label: "Existing provider", enabled: true,
    config: { model: "fixture-model", api_key: "****...****", runtime_models: ["fixture-model"] },
  }
  const instances = [original]
  const writes: CreateProviderInstanceRequest[] = []
  const lookups: string[] = []
  const discoveries: string[] = []
  const receipts = new Map<string, { request: CreateProviderInstanceRequest; instance: typeof original }>()
  let legacy = options.legacy ?? false
  let lookupOffline = options.lookupOffline ?? false
  let listOffline = false
  await page.route("**/api/v1/bamboo/settings/provider-instances", async (route) => {
    if (route.request().method() === "GET") {
      if (listOffline) return route.fulfill({ status: 503, json: {} })
      return route.fulfill({ json: {
        default_provider_instance_id: original.id, instances,
        defaults: { chat: { provider: original.id, model: "fixture-model" } },
        features: { provider_model_ref: true },
        ...(!legacy ? { provider_create_operation_v1: true } : {}),
      } })
    }
    expect(route.request().method()).toBe("POST")
    const request = route.request().postDataJSON() as CreateProviderInstanceRequest
    writes.push(request)
    if (legacy) expect(request.operation_id).toBeUndefined()
    else expect(request.operation_id).toMatch(/^[0-9a-f-]{36}$/)
    if (writes.length === 1 && options.failure === "pre-commit-network") return route.abort("failed")
    if (writes.length === 1 && options.failure === "rejection") {
      return route.fulfill({ status: 422, json: { error: `Rejected fixture credential ${providerKey}` } })
    }
    const previous = request.operation_id && receipts.get(request.operation_id)
    if (previous) {
      expect(request).toEqual(previous.request)
      return route.fulfill({ json: previous.instance })
    }
    const instance = { ...original, type: request.type, label: request.label ?? "Fixture provider",
      enabled: request.enabled ?? true, id: `created-${instances.length}`,
      config: { ...original.config, ...request.config, api_key: "****...****" } }
    instances.push(instance)
    if (request.operation_id) receipts.set(request.operation_id, { request, instance })
    if (writes.length === 1 && options.failure === "lost-response") return route.abort("failed")
    if (writes.length === 1 && options.failure === "list-unavailable") listOffline = true
    return route.fulfill({ status: 201, json: instance })
  })
  await page.route(/\/bamboo\/settings\/provider-instances\/created-\d+$/, async (route) => {
    expect(route.request().method()).toBe("PUT")
    const id = new URL(route.request().url()).pathname.split("/").at(-1)
    const instance = instances.find((entry) => entry.id === id)
    expect(instance).toBeDefined()
    expect(route.request().postDataJSON()).toEqual({ base: { type: instance!.type, enabled: false }, enabled: true })
    instance!.enabled = true
    return route.fulfill({ json: instance })
  })
  await page.route("**/api/v1/bamboo/settings/provider-instances/operations/*", (route) => {
    const key = new URL(route.request().url()).pathname.split("/").at(-1)!
    lookups.push(key)
    if (legacy) return route.fulfill({ status: 404, json: {} })
    if (lookupOffline) return route.fulfill({ status: 503, json: {} })
    const receipt = receipts.get(key)
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(receipt ? { instance_id: receipt.instance.id, present: true } : null),
    })
  })
  await page.route("**/api/v1/bamboo/provider-catalog/fetch-models", (route) => {
    const { provider } = route.request().postDataJSON() as { provider: string }
    discoveries.push(provider)
    return route.fulfill({ json: { fetched: [{ provider, models: [] }] } })
  })
  return { observation, writes, lookups, instances, discoveries,
    allowLookup() { lookupOffline = false }, allowList() { listOffline = false },
    rollBackHost() { legacy = true },
    restoreHost() { legacy = false; lookupOffline = false },
  }
}

async function openProviders(page: Page) {
  await page.goto(standaloneScenario.entryUrl)
  const settings = page.getByRole("button", { name: "系统设置", exact: true })
  const bounds = await settings.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
    await page.getByRole("button", { name: "菜单", exact: true }).click()
  }
  await settings.click()
  const surface = settingsSurface(page)
  await selectSettingsCategory(surface, "providers", "提供方")
  return surface
}

async function startCreate(providers: Locator, { baseUrl = providerBase, enabled = true } = {}) {
  await providers.getByRole("button", { name: "新增", exact: true }).click()
  await providers.locator('[data-provider-preset="anthropic"]').click()
  await providers.getByLabel("名称", { exact: true }).fill(providerLabel)
  await providers.getByLabel("Base URL(可选)", { exact: true }).fill(baseUrl)
  await providers.getByLabel("API Key", { exact: true }).fill(providerKey)
  if (!enabled) {
    await providers.getByRole("switch", { name: "启用该实例", exact: true }).click()
    await providers.getByRole("textbox", { name: "自定义模型 ID", exact: true }).fill(disabledRuntimeModel)
    await providers.getByRole("button", { name: "添加模型", exact: true }).click()
  }
  await providers.locator(enabled ? '[data-provider-action="discover"]' : '[data-provider-action="connection"]').click()
}

async function expectSavedDisabled(providers: Locator, fixture: Awaited<ReturnType<typeof installProviderFixture>>) {
  await expect(providers.getByRole("switch", { name: "启用该实例", exact: true })).toHaveAttribute("aria-checked", "false")
  const fetch = providers.getByRole("button", { name: "获取上游模型", exact: true })
  await expect(fetch).toHaveCount(0)
  expect(fixture.writes).toHaveLength(1)
  expect(fixture.writes[0]).toMatchObject({ enabled: false, config: { runtime_models: [disabledRuntimeModel] } })
  expect(fixture.discoveries).toEqual([])
  await expect(providers.getByRole("status").filter({ hasText: "实例已保存，当前已禁用。" })).toBeVisible()
  await expect(providers.getByRole("checkbox", { name: disabledRuntimeModel, exact: true })).toBeChecked()
  await expect(providers.locator('[data-provider-action="discover"]')).toHaveCount(0)
}

test("saving a disabled provider skips discovery and enabling allows a manual fetch", async ({ page }) => {
  const fixture = await installProviderFixture(page)
  const providers = await openProviders(page)
  await startCreate(providers, { enabled: false })
  await expectSavedDisabled(providers, fixture)

  await providers.getByRole("button", { name: "取消", exact: true }).click()
  const row = providers.getByRole("listitem").filter({ hasText: providerLabel })
  const discover = row.getByRole("button", { name: "拉取模型列表", exact: true })
  await expect(discover).toBeDisabled()
  await row.getByRole("switch", { name: `启用 ${providerLabel}`, exact: true }).click()
  await expect(discover).toBeEnabled()
  expect(fixture.discoveries).toEqual([])
  await discover.click()
  await expect(providers.getByText(/^未发现模型/)).toBeVisible()
  await expect(providers.getByRole("heading", { name: `编辑“${providerLabel}”`, exact: true })).toBeVisible()
  await expect(providers.getByRole("checkbox", { name: disabledRuntimeModel, exact: true })).toBeChecked()
  expect(fixture.discoveries).toEqual(["created-1"])
})

test("recovering a disabled provider after a lost acknowledgment skips discovery", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "lost-response" })
  const providers = await openProviders(page)
  await startCreate(providers, { enabled: false })
  await expectSavedDisabled(providers, fixture)
  expect(fixture.lookups).toEqual([fixture.writes[0]!.operation_id])
})

test("a legacy list reload confirms a disabled provider without starting discovery", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "list-unavailable", legacy: true })
  const providers = await openProviders(page)
  await startCreate(providers, { enabled: false })
  const unconfirmed = providers.getByRole("status").filter({ hasText: "实例列表重新加载失败" })
  await expect(unconfirmed).toBeVisible()
  fixture.allowList()
  await unconfirmed.getByRole("button", { name: "重新加载", exact: true }).click()
  await expectSavedDisabled(providers, fixture)
})

test("recovers the exact committed provider after a lost acknowledgment without another create", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "lost-response" })
  const providers = await openProviders(page)
  await startCreate(providers)
  await expect(providers.getByText(/^实例已保存，但未发现模型。/)).toBeVisible()
  await expect(providers.getByRole("heading", { name: `编辑“${providerLabel}”`, exact: true })).toBeVisible()
  expect(fixture.writes).toHaveLength(1)
  expect(fixture.writes[0]!.enabled).toBe(true)
  expect(fixture.lookups).toEqual([fixture.writes[0]!.operation_id])
  expect(fixture.discoveries).toEqual(["created-1"])
  expect(fixture.instances.map(({ id }) => id)).toEqual(["fixture-provider", "created-1"])
  expect(fixture.observation.pageErrors).toEqual([])

  // An intentional new provider can share the first provider's label.
  await providers.locator(".provider-steps button").click()
  await startCreate(providers, { baseUrl: "https://other.example.test/v1" })
  await expect.poll(() => fixture.instances.filter(({ label }) => label === providerLabel).length).toBe(2)
  expect(fixture.writes[1]!.operation_id).not.toBe(fixture.writes[0]!.operation_id)
})

test("offers an unchanged retry only after checking the original operation", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "pre-commit-network", lookupOffline: true })
  const providers = await openProviders(page)
  await startCreate(providers)
  const retry = providers.getByRole("button", { name: "重试原保存", exact: true })
  await expect(providers.getByText("无法核对提供方保存结果，请重新检查。")).toBeVisible()
  await expect(retry).toHaveCount(0)
  await expect(providers.getByRole("button", { name: "已核对列表", exact: true })).toHaveCount(0)
  const name = providers.getByLabel("名称", { exact: true })
  await expect(name).toHaveValue(providerLabel)
  await expect(name).toBeDisabled()
  expect(fixture.writes).toHaveLength(1)

  fixture.allowLookup()
  await providers.getByRole("button", { name: "核对保存结果", exact: true }).click()
  await expect(retry).toBeVisible()
  expect(fixture.writes).toHaveLength(1)
  await retry.click()
  await expect(providers.getByText(/^实例已保存，但未发现模型。/)).toBeVisible()
  expect(fixture.writes).toHaveLength(2)
  expect(fixture.writes[1]).toEqual(fixture.writes[0])
  expect(fixture.instances.map(({ id }) => id)).toEqual(["fixture-provider", "created-1"])
})

test("a refused write keeps the fields editable and a changed draft starts a new operation", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "rejection" })
  const providers = await openProviders(page)
  await startCreate(providers)
  await expect(providers.getByRole("alert")).toContainText("未能保存提供方。请检查设置后重试。")
  await expect(providers.getByRole("alert")).not.toContainText(providerKey)
  const base = providers.getByLabel("Base URL(可选)", { exact: true })
  await expect(base).toHaveValue(providerBase)
  await base.fill("https://changed.example.test/v1")
  await expect(providers.getByLabel("API Key", { exact: true })).toHaveValue("")
  await providers.getByLabel("API Key", { exact: true }).fill(providerKey)
  await providers.locator('[data-provider-action="discover"]').click()
  await expect(providers.getByText(/^实例已保存，但未发现模型。/)).toBeVisible()
  expect(fixture.writes).toHaveLength(2)
  expect(fixture.writes[1]!.operation_id).not.toBe(fixture.writes[0]!.operation_id)
  expect(fixture.writes[1]!.config.base_url).toBe("https://changed.example.test/v1")
  expect(fixture.lookups).toEqual([])
})

test("looks up a pending operation after reload without storing or resending the key", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "lost-response", lookupOffline: true })
  const providers = await openProviders(page)
  await startCreate(providers)
  await expect(providers.getByText("无法核对提供方保存结果，请重新检查。")).toBeVisible()
  const saved = await page.evaluate(() => JSON.stringify(window.sessionStorage))
  expect(saved).toContain(fixture.writes[0]!.operation_id!)
  expect(saved).not.toContain(providerKey)
  const lookupsBeforeReload = fixture.lookups.length

  fixture.allowLookup()
  const reopened = await openProviders(page)
  await expect(reopened.getByText(/^实例已保存，但未发现模型。/)).toBeVisible()
  expect(fixture.writes).toHaveLength(1)
  expect(fixture.lookups.slice(lookupsBeforeReload)).toEqual([fixture.writes[0]!.operation_id])
  expect(fixture.instances).toHaveLength(2)
})

for (const committed of [true, false]) {
  test(`same-tab Bamboo rollback unlocks Add after review of a ${committed ? "committed" : "missing"} save`, async ({ page }) => {
    const fixture = await installProviderFixture(page, {
      failure: committed ? "lost-response" : "pre-commit-network", lookupOffline: true,
    })
    const providers = await openProviders(page)
    await startCreate(providers)
    await expect(providers.getByText("无法核对提供方保存结果，请重新检查。")).toBeVisible()
    await expect(providers.getByRole("button", { name: "已核对列表", exact: true })).toHaveCount(0)
    const operationId = fixture.writes[0]!.operation_id!
    const capableLookups = [...fixture.lookups]

    fixture.rollBackHost()
    const older = await openProviders(page)
    await expect(older.getByRole("listitem").filter({ hasText: "Existing provider" })).toBeVisible()
    await expect(older.getByRole("listitem").filter({ hasText: providerLabel })).toHaveCount(committed ? 1 : 0)
    await expect(older.getByText("当前 Bamboo 版本无法核对先前的保存。", { exact: false })).toBeVisible()
    const add = older.getByRole("button", { name: "新增", exact: true })
    await expect(add).toHaveCount(0)
    await expect(older.getByRole("button", { name: "重试原保存", exact: true })).toHaveCount(0)
    await older.getByRole("button", { name: "已核对列表", exact: true }).click()
    await expect(add).toBeVisible()
    await add.click()
    await older.locator('[data-provider-preset="anthropic"]').click()
    await expect(older.getByLabel("API Key", { exact: true })).toHaveValue("")
    expect(fixture.writes).toHaveLength(1)
    expect(fixture.lookups).toEqual(capableLookups)
    expect(fixture.discoveries).toEqual([])
    if (committed) {
      await older.getByLabel("名称", { exact: true }).fill("Deliberate legacy provider")
      await older.getByLabel("API Key", { exact: true }).fill(providerKey)
      await older.locator('[data-provider-action="discover"]').click()
      await expect(older.getByText(/^实例已保存，但未发现模型。/)).toBeVisible()
      expect(fixture.writes[1]).toMatchObject({ label: "Deliberate legacy provider" })
      expect(fixture.writes[1]!.operation_id).toBeUndefined()
    }
    const afterReview = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))
    expect(afterReview).toContain(operationId)
    expect(afterReview).not.toContain(providerKey)

    const stillOlder = await openProviders(page)
    await expect(stillOlder.getByRole("button", { name: "新增", exact: true })).toBeVisible()
    fixture.restoreHost()
    const restored = await openProviders(page)
    if (committed) {
      await expect(restored.getByText(/^实例已保存，但未发现模型。/)).toBeVisible()
      await expect(restored.getByRole("heading", { name: `编辑“${providerLabel}”`, exact: true })).toBeVisible()
    } else {
      await expect(restored.getByRole("button", { name: "重新填写原设置", exact: true })).toBeVisible()
    }
    expect(fixture.lookups.at(-1)).toBe(operationId)
    expect(fixture.writes).toHaveLength(committed ? 2 : 1)
  })
}

test("an older Bamboo requires a list review before allowing another create", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "lost-response", legacy: true })
  const providers = await openProviders(page)
  await startCreate(providers)
  await expect(providers.getByText(/^当前 Bamboo 无法确认这次保存。/)).toBeVisible()
  const save = providers.locator('[data-provider-action="discover"]')
  await expect(save).toBeDisabled()
  await expect(providers.getByRole("button", { name: "重试原保存", exact: true })).toHaveCount(0)
  await providers.getByRole("button", { name: "重新加载", exact: true }).click()
  await expect(providers.getByRole("listitem").filter({ hasText: providerLabel })
    .getByRole("button", { name: "编辑", exact: true })).toBeVisible()
  await expect(save).toBeDisabled()
  await providers.getByRole("button", { name: "已核对列表", exact: true }).click()
  await expect(save).toBeEnabled()
  await expect(providers.getByLabel("API Key", { exact: true })).toHaveValue(providerKey)
  expect(fixture.writes).toHaveLength(1)
  expect(fixture.lookups).toEqual([])
})
