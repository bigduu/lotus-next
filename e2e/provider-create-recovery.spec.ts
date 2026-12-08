import { expect, test, type Locator, type Page } from "@playwright/test"
import type { CreateProviderInstanceRequest } from "../src/shared/types/providerConfig.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.js"

const providerLabel = "Relay with a shared label"
const providerKey = "synthetic-provider-key"
const providerBase = "https://relay.example.test/v1"

async function installProviderFixture(page: Page, options: {
  failure: "lost-response" | "pre-commit-network" | "rejection"
  legacy?: boolean
  lookupOffline?: boolean
}) {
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
  const receipts = new Map<string, { request: CreateProviderInstanceRequest; instance: typeof original }>()
  let lookupOffline = options.lookupOffline ?? false
  await page.route("**/api/v1/bamboo/settings/provider-instances", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: {
        default_provider_instance_id: original.id, instances,
        defaults: { chat: { provider: original.id, model: "fixture-model" } },
        features: { provider_model_ref: true },
        ...(!options.legacy ? { provider_create_operation_v1: true } : {}),
      } })
    }
    expect(route.request().method()).toBe("POST")
    const request = route.request().postDataJSON() as CreateProviderInstanceRequest
    writes.push(request)
    if (options.legacy) expect(request.operation_id).toBeUndefined()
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
    return route.fulfill({ status: 201, json: instance })
  })
  await page.route("**/api/v1/bamboo/settings/provider-instances/operations/*", (route) => {
    const key = new URL(route.request().url()).pathname.split("/").at(-1)!
    lookups.push(key)
    if (lookupOffline) return route.fulfill({ status: 503, json: {} })
    const receipt = receipts.get(key)
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(receipt ? { instance_id: receipt.instance.id, present: true } : null),
    })
  })
  await page.route("**/api/v1/bamboo/provider-catalog/fetch-models", (route) => route.fulfill({
    json: { fetched: [{ provider: route.request().postDataJSON().provider, models: [] }] },
  }))
  return { observation, writes, lookups, instances, allowLookup() { lookupOffline = false } }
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

async function startCreate(providers: Locator, baseUrl = providerBase) {
  await providers.getByRole("button", { name: "新增", exact: true }).click()
  await providers.getByLabel("名称", { exact: true }).fill(providerLabel)
  await providers.getByLabel("API Key", { exact: true }).fill(providerKey)
  await providers.getByLabel("Base URL(可选)", { exact: true }).fill(baseUrl)
  await providers.getByRole("button", { name: "保存", exact: true }).click()
}

test("recovers the exact committed provider after a lost acknowledgment without another create", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "lost-response" })
  const providers = await openProviders(page)
  await startCreate(providers)
  await expect(providers.getByText(/^实例已保存，但未发现模型。/)).toBeVisible()
  await expect(providers.getByLabel("名称", { exact: true })).toHaveValue(providerLabel)
  expect(fixture.writes).toHaveLength(1)
  expect(fixture.lookups).toEqual([fixture.writes[0]!.operation_id])
  expect(fixture.instances.map(({ id }) => id)).toEqual(["fixture-provider", "created-1"])
  expect(fixture.observation.pageErrors).toEqual([])

  // An intentional new provider can share the first provider's label.
  await providers.getByRole("button", { name: "取消", exact: true }).click()
  await startCreate(providers, "https://other.example.test/v1")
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
  await expect(providers.getByRole("alert")).toContainText("Failed to create provider instance")
  await expect(providers.getByRole("alert")).not.toContainText(providerKey)
  const base = providers.getByLabel("Base URL(可选)", { exact: true })
  await expect(base).toHaveValue(providerBase)
  await base.fill("https://changed.example.test/v1")
  await providers.getByRole("button", { name: "保存", exact: true }).click()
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

test("an older Bamboo requires a list review before allowing another create", async ({ page }) => {
  const fixture = await installProviderFixture(page, { failure: "lost-response", legacy: true })
  const providers = await openProviders(page)
  await startCreate(providers)
  await expect(providers.getByText(/^当前 Bamboo 无法确认这次保存。/)).toBeVisible()
  const save = providers.getByRole("button", { name: "保存", exact: true })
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
