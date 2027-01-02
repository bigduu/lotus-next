import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.js"

const openProviders = async (page: Page) => {
  const settings = page.getByRole("button", { name: "系统设置", exact: true })
  const bounds = await settings.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
    await page.getByRole("button", { name: "菜单", exact: true }).click()
  }
  await settings.click()
  const categories = page.locator("#settings-category")
  await categories.waitFor({ state: "attached" })
  if (await categories.isVisible()) await categories.selectOption("providers")
  else await page.getByRole("button", { name: "提供方", exact: true }).click()
}

const preset = (page: Page, name: string) => page.locator(`[data-provider-preset="${name}"]`)
const stepAction = (page: Page, name: string) => page.locator(`[data-provider-action="${name}"]`)
const chooseSource = (page: Page, name: "上游模型" | "自定义 ID") =>
  page.getByTestId("runtime-models-editor").getByRole("button", { name, exact: true }).click()

for (const action of ["add", "edit"] as const) {
  for (const outcome of ["success", "failure"] as const) {
    test(`provider save freezes the ${action} draft during a delayed ${outcome}`, async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem("bodhi_onboarded_v1", "1")
        localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
      })
      const observation = await installArtifactRuntime(page, standaloneScenario)
      const original = {
        id: "fixture-provider", type: "openai", label: "Configured provider", enabled: true,
        config: { model: "fixture-model", api_key: "****...****", runtime_models: ["fixture-model"] },
        experiments: { litellm_wire_types: false },
      }
      const other = { ...original, id: "untouched-provider", label: "Untouched provider", enabled: false }
      const instances = [original, other]
      const writes: Array<{ label: string; config: Record<string, unknown> }> = []
      let releaseSave!: () => void
      const saveResponse = new Promise<void>((resolve) => { releaseSave = resolve })
      let refreshingCatalog = false
      let releaseCatalog!: () => void
      const catalogResponse = new Promise<void>((resolve) => { releaseCatalog = resolve })
      const providerEndpoint = "**/api/v1/bamboo/settings/provider-instances"
      await page.route(providerEndpoint, (route) => route.request().method() === "GET"
        ? route.fulfill({ json: {
          default_provider_instance_id: original.id, instances,
          defaults: { chat: { provider: original.id, model: "fixture-model" } },
          features: { provider_model_ref: true },
        } })
        : route.fallback())
      await page.route(action === "add" ? providerEndpoint : `${providerEndpoint}/${original.id}`, async (route) => {
        if (route.request().method() === "GET") return route.fallback()
        expect(route.request().method()).toBe(action === "add" ? "POST" : "PUT")
        const request = route.request().postDataJSON()
        writes.push(request)
        if (writes.length === 1) {
          await saveResponse
          if (outcome === "failure") return route.fulfill({ status: 422, json: { error: "Fixture rejected the save" } })
        }
        const saved = {
          ...original, ...request, id: action === "add" ? "created-provider" : original.id,
          config: { ...request.config, api_key: "****...****" },
        }
        if (action === "add") instances.push(saved)
        else instances[0] = saved
        await route.fulfill({ json: saved })
      })
      await page.route("**/api/v1/bamboo/provider-catalog/fetch-models", (route) =>
        route.fulfill({ json: { fetched: [{ provider: "created-provider", models: [] }] } }))
      if (action === "edit") {
        await page.route("**/api/v1/bamboo/provider-catalog", async (route) => {
          if (instances[0].label !== original.label) {
            refreshingCatalog = true
            await catalogResponse
          }
          return route.fallback()
        })
      }

      const editProvider = (label: string) => page.locator("li")
        .filter({ hasText: label }).getByRole("button", { name: "编辑", exact: true })
      await page.goto(standaloneScenario.entryUrl)
      await openProviders(page)
      const type = page.getByRole("combobox", { name: "提供方类型", exact: true })
      if (action === "add") {
        await page.getByRole("button", { name: "新增", exact: true }).click()
        await preset(page, "openai").click()
      } else {
        await editProvider(original.label).click()
        await stepAction(page, "replace").click()
      }

      const name = page.getByRole("textbox", { name: "名称", exact: true })
      const baseUrl = page.getByRole("textbox", { name: "Base URL(可选)", exact: true })
      const apiKey = page.getByLabel("API Key", { exact: true })
      const enabled = page.getByRole("switch", { name: "启用该实例", exact: true })
      const vendor = page.getByRole("button", { name: /^厂商预设 / })
      const overrides = page.getByRole("textbox", { name: /^请求覆写/ })
      const save = stepAction(page, action === "add" ? "discover" : "connection")
      const pending = page.locator(".connection-editor [data-provider-saving]")
      const submittedLabel = "Submitted relay"
      const submittedBaseUrl = "https://relay.example.test/v1"
      const submittedKey = "fixture-provider-key"
      const submittedOverrides = action === "add"
        ? JSON.stringify({ common: { headers: { "X-Magpie-Session": { type: "format", template: "{session_affinity}" } } } }, null, 2)
        : '{"common":{"headers":{"X-Fixture":"saved"}}}'
      const otherFields = [baseUrl, apiKey, enabled, overrides, ...(action === "add" ? [vendor] : [])]

      await name.fill(submittedLabel)
      await baseUrl.fill(submittedBaseUrl)
      await apiKey.fill(submittedKey)
      await expect(page.getByTestId("runtime-models-editor")).toHaveCount(0)
      await page.getByRole("button", { name: "高级设置", exact: true }).click()
      if (action === "add") {
        await expect(overrides).toHaveValue("")
        await page.getByText("Magpie 会话分组", { exact: true }).click()
        await page.getByRole("button", { name: "填入会话请求头" }).click()
        await expect(overrides).toHaveValue(submittedOverrides)
        expect(writes).toHaveLength(0)
      } else {
        await overrides.fill(submittedOverrides)
        await page.getByText("Magpie 会话分组", { exact: true }).click()
        await expect(page.getByText(/common\.headers/)).toBeVisible()
        await expect(page.getByRole("button", { name: "填入会话请求头" })).toHaveCount(0)
      }
      await save.focus()
      await page.keyboard.press("Enter")
      try {
        await expect.poll(() => writes.length).toBe(1)
        expect(writes[0]).toMatchObject({ label: submittedLabel, config: {
          base_url: submittedBaseUrl, request_overrides: JSON.parse(submittedOverrides),
        } })
        if (action === "add") expect(writes[0].config.runtime_models).toEqual([])
        else expect(writes[0].config).not.toHaveProperty("runtime_models")
        await expect(name).toBeDisabled({ timeout: 2_000 })
        const cancel = page.locator(".conn-actions").getByRole("button", { name: action === "add" ? "上一步" : "取消", exact: true })
        await Promise.all([...otherFields, type, save, cancel].map((control) => expect(control).toBeDisabled()))
        if (action === "edit") await expect(page.getByRole("switch", { name: "LiteLLM 协议适配", exact: true })).toBeDisabled()
        await expect(pending).toBeFocused()
        await expect(pending).toHaveText("保存中…")
        await page.keyboard.press("Enter")
        expect(writes).toHaveLength(1)
      } finally {
        releaseSave()
      }

      let savedLabel = submittedLabel
      if (outcome === "failure") {
        await expect(page.getByRole("alert").filter({ hasText: "未能保存提供方。请检查设置后重试。" })).toBeVisible()
        await expect(save).toBeFocused()
        await Promise.all([name, ...otherFields].map((control) => expect(control).toBeEnabled()))
        await expect(name).toHaveValue(submittedLabel)
        await expect(baseUrl).toHaveValue(submittedBaseUrl)
        await expect(apiKey).toHaveValue(submittedKey)
        await expect(overrides).toHaveValue(submittedOverrides)
        savedLabel = "Corrected relay"
        await name.fill(savedLabel)
        await save.click()
        await expect.poll(() => writes.length).toBe(2)
        expect(writes[1]).toMatchObject({ label: savedLabel, config: { base_url: submittedBaseUrl } })
      }
      if (action === "edit") {
        try {
          await expect.poll(() => refreshingCatalog).toBe(true)
          await expect(editProvider(savedLabel)).toBeVisible({ timeout: 2_000 })
          await expect(editProvider(savedLabel)).toBeFocused()
          await expect(editProvider(other.label)).not.toBeFocused()
        } finally {
          releaseCatalog()
        }
        await editProvider(savedLabel).click()
      } else {
        await expect(page.getByRole("heading", { name: `编辑“${savedLabel}”`, exact: true })).toBeFocused()
        await expect(page.getByTestId("runtime-models-editor")).toBeVisible()
        await stepAction(page, "edit-connection").click()
      }
      await expect(name).toHaveValue(savedLabel)
      await expect(baseUrl).toHaveValue(submittedBaseUrl)
      await expect(save).toBeEnabled()
      expect(writes).toHaveLength(outcome === "failure" ? 2 : 1)
      expect(observation.pageErrors).toEqual([])
    })
  }
}

test("a custom gateway skips discovery and keeps model selections through a failed save", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const original = {
    id: "fixture-provider", type: "openai", label: "Configured provider", enabled: true,
    config: { model: "fixture-model", runtime_models: ["fixture-model"] },
  }
  const baseUrl = "https://relay.example.test/v1"
  const created = {
    id: "custom-provider", type: "openai", label: "Custom gateway", enabled: true,
    config: { base_url: baseUrl, api_key_configured: true, runtime_models: [] as string[] },
  }
  const custom = "relay/private-model"
  let creates = 0
  let discoveries = 0
  const writes: Array<{ config: Record<string, unknown> }> = []
  let release!: () => void
  const firstSave = new Promise<void>((resolve) => { release = resolve })
  const endpoint = "**/api/v1/bamboo/settings/provider-instances"
  await page.route(endpoint, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: {
      default_provider_instance_id: original.id, instances: creates ? [original, created] : [original],
      defaults: { chat: { provider: original.id, model: original.config.model } },
      features: { provider_model_ref: true },
    } })
    expect(route.request().method()).toBe("POST")
    expect(route.request().postDataJSON()).toMatchObject({
      label: created.label, type: "openai", config: { base_url: baseUrl, runtime_models: [] },
    })
    creates += 1
    return route.fulfill({ status: 201, json: created })
  })
  await page.route("**/api/v1/bamboo/provider-catalog/fetch-models", (route) => {
    discoveries += 1
    return route.fulfill({ json: { fetched: [] } })
  })
  await page.route(`${endpoint}/${created.id}`, async (route) => {
    expect(route.request().method()).toBe("PUT")
    const patch = route.request().postDataJSON()
    writes.push(patch)
    if (writes.length === 1) {
      await firstSave
      return route.fulfill({ status: 422, json: { error: "Fixture rejected the save" } })
    }
    created.config = { ...created.config, ...patch.config }
    return route.fulfill({ json: created })
  })

  await page.goto(standaloneScenario.entryUrl)
  await openProviders(page)
  await page.getByRole("button", { name: "新增", exact: true }).click()
  await preset(page, "custom").click()
  await page.getByLabel("名称", { exact: true }).fill(created.label)
  const address = page.getByLabel("Base URL", { exact: true })
  await address.fill(`${baseUrl}/chat/completions`)
  await page.getByRole("button", { name: "移除后缀", exact: true }).click()
  await expect(address).toHaveValue(baseUrl)
  await page.getByLabel("API Key", { exact: true }).fill("fixture-key")
  await stepAction(page, "manual").click()

  const editor = page.getByTestId("runtime-models-editor")
  const customId = editor.getByRole("textbox", { name: "自定义模型 ID", exact: true })
  const save = stepAction(page, "models")
  await customId.fill(custom)
  await customId.press("Enter")
  await editor.locator("summary").filter({ hasText: "此连接的默认模型" }).click()
  const model = editor.getByRole("combobox", { name: "默认模型(可选)", exact: true })
  await model.fill(custom)
  await customId.fill("second-draft")
  await chooseSource(page, "上游模型")
  await save.click()
  await expect(customId).toBeFocused()
  await expect(customId).toHaveValue("second-draft")
  await expect(editor.getByRole("alert")).toContainText("请先添加或清空")
  expect(writes).toHaveLength(0)
  await customId.fill("")
  const vision = editor.getByRole("combobox", { name: `${custom} 的 Vision 支持`, exact: true })
  await vision.selectOption("true")
  await save.focus()
  await page.keyboard.press("Enter")
  try {
    await expect.poll(() => writes.length).toBe(1)
    expect(writes[0].config).toMatchObject({ model: custom, runtime_models: [custom] })
    const checkbox = editor.locator(`input[type="checkbox"][aria-label="${custom}"]`)
    await Promise.all([customId, model, checkbox, vision, save].map((control) => expect(control).toBeDisabled()))
    await expect(page.locator("[data-provider-saving]")).toBeFocused()
    await page.keyboard.press("Enter")
    expect(writes).toHaveLength(1)
  } finally {
    release()
  }
  await expect(editor.getByRole("alert")).toContainText("未能保存提供方")
  await expect(save).toBeFocused()
  await expect(customId).toBeEnabled()
  await expect(model).toHaveValue(custom)
  await expect(vision).toHaveValue("true")
  await chooseSource(page, "上游模型")
  await expect(editor.getByRole("checkbox", { name: custom, exact: true })).toBeChecked()
  await save.click()
  await expect(page.locator(`[data-provider-models="${created.id}"]`)).toBeVisible()
  expect(creates).toBe(1)
  expect(discoveries).toBe(0)
  expect(writes).toHaveLength(2)
  expect(created.config).toMatchObject({ model: custom, runtime_models: [custom] })
  expect(observation.pageErrors).toEqual([])
})

test("new provider offers only the three general provider types", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.goto(standaloneScenario.entryUrl)
  await openProviders(page)

  await page.getByRole("button", { name: "新增", exact: true }).click()
  await expect(page.locator("[data-provider-preset]")).toHaveCount(10)
  await preset(page, "custom").click()
  await page.getByRole("combobox", { name: "提供方类型", exact: true }).click()
  await expect(page.getByRole("listbox", { name: "提供方类型", exact: true }).getByRole("option"))
    .toHaveText(["Anthropic", "OpenAI", "Google Gemini"])
  await testInfo.attach("provider-types", { body: await page.screenshot(), contentType: "image/png" })
  expect(observation.pageErrors).toEqual([])
})

for (const [condition, code, guidance] of [
  ["rejected provider credentials", "model_discovery_authentication", "提供方拒绝了身份验证。请检查此实例的 API Key，保存修改后重新获取模型。"],
  ["a catalog timeout", "model_discovery_network", "模型发现请求连接失败或已超时。请检查网络连接，然后重新获取模型。"],
  ["an unavailable catalog endpoint", "model_discovery_endpoint", "模型列表端点不可用。请检查 Base URL 后重试。对于需要手动配置的提供方，可在运行时模型中添加自定义模型 ID。"],
  ["an unclassified failure from an older Host", undefined, "模型发现失败。请检查实例配置后重试。"],
] as const) {
  test(`a saved provider gives model discovery guidance after ${condition}`, async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    })
    const observation = await installArtifactRuntime(page, standaloneScenario)
    const original = {
      id: "fixture-provider", type: "openai", label: "Configured provider", enabled: true,
      config: { model: "fixture-model", runtime_models: ["fixture-model"], api_key: "****...****" },
    }
    const created = {
      id: "new-fixture-provider", type: "openai", label: "New relay", enabled: true,
      config: { runtime_models: [], api_key: "****...****" },
    }
    const instances: Array<typeof original | typeof created> = [original]
    const upstreamCanary = "fixture-upstream-private-detail"
    let writes = 0
    let discoveries = 0
    await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: {
        default_provider_instance_id: original.id, instances,
        defaults: { chat: { provider: original.id, model: "fixture-model" } },
        features: { provider_model_ref: true },
      } })
      expect(route.request().method()).toBe("POST")
      expect(route.request().postDataJSON()).toMatchObject({ label: created.label })
      writes += 1
      instances.push(created)
      return route.fulfill({ status: 201, json: created })
    })
    const recoveredModel = "relay-recovered-model"
    await page.route("**/api/v1/bamboo/provider-catalog/fetch-models", (route) => {
      expect(route.request().postDataJSON()).toEqual({ provider: created.id })
      discoveries += 1
      if (discoveries > 1) return route.fulfill({ json: { fetched: [{
        provider: created.id,
        models: [{
          reference: { provider: created.id, model: recoveredModel },
          display_name: recoveredModel, provider_display_name: created.label,
          capabilities: { supports_tools: true, supports_vision: false, supports_reasoning: false },
        }],
      }] } })
      return route.fulfill({
        status: 400,
        json: { error: {
          code,
          type: "api_error",
          message: `Bad request: API error: OpenAI models API error: HTTP 401 Unauthorized: ${upstreamCanary}`,
        } },
      })
    })

    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await openProviders(page)
    await page.getByRole("button", { name: "新增", exact: true }).click()
    await preset(page, "openai").click()
    await page.getByRole("textbox", { name: "名称", exact: true }).fill(created.label)
    await page.getByRole("textbox", { name: "Base URL(可选)", exact: true }).fill("https://relay.example.test/v1")
    await page.getByLabel("API Key", { exact: true }).fill("fixture-provider-key")
    await stepAction(page, "discover").click()

    await expect(page.getByRole("heading", { name: `编辑“${created.label}”`, exact: true })).toBeVisible()
    const editor = page.getByTestId("runtime-models-editor")
    const notice = editor.getByRole("status").filter({ hasText: guidance })
    const emptyState = editor.getByText("没有匹配的候选模型。请获取模型或添加自定义模型 ID。", { exact: true })
    await expect(notice).toHaveText(`实例已保存。${guidance}`)
    await editor.getByRole("button", { name: "手动添加", exact: true }).click()
    await expect(editor.getByRole("textbox", { name: "自定义模型 ID", exact: true })).toBeFocused()
    await chooseSource(page, "上游模型")
    await expect(emptyState).toHaveCount(0)
    await expect(page.locator("body")).not.toContainText(upstreamCanary)
    expect([writes, discoveries]).toEqual([1, 1])

    if (code === "model_discovery_authentication" || code === "model_discovery_network") {
      const screenshot = testInfo.outputPath("provider-discovery-guidance.png")
      await editor.screenshot({ path: screenshot, animations: "disabled" })
      await testInfo.attach("provider-discovery-guidance", { path: screenshot, contentType: "image/png" })
    }
    if (code === "model_discovery_network") {
      await editor.getByRole("button", { name: "获取上游模型", exact: true }).click()
      const suggestion = editor.getByRole("checkbox", { name: recoveredModel, exact: true })
      await expect(suggestion).toBeVisible()
      await expect(suggestion).not.toBeChecked()
      await expect(notice).toHaveCount(0)
      expect([writes, discoveries]).toEqual([1, 2])
      await editor.getByRole("searchbox", { name: "搜索候选模型", exact: true }).fill("missing-model")
      await expect(emptyState).toBeVisible()
    }
    expect(observation.pageErrors).toEqual([])
  })
}

test("first-run model verification returns to the original draft", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const chat = { provider: "fixture-provider", model: "fixture-model" }
  const instance = {
    id: chat.provider, type: "openai", label: "Fixture provider", enabled: true,
    config: { runtime_models: [chat.model] },
  }
  let verified = false
  let saved = false
  await page.route("**/api/v1/bamboo/setup/status", (route) => route.fulfill({ json: {
    is_complete: false, model_setup_in_app: true, has_proxy_config: false, has_proxy_env: false, message: "",
  } }))
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({ json: { sessions: [], total: 0, limit: 200, offset: 0 } }))
  await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => route.fulfill({ json: {
    default_provider_instance_id: instance.id,
    instances: [instance],
    ...(saved ? { defaults: { chat } } : {}),
    features: { provider_model_ref: true },
  } }))
  await page.route(`**/api/v1/bamboo/settings/provider-instances/${instance.id}/probe`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ model: chat.model })
    await route.fulfill({ json: { status: verified ? "ready" : "authentication_failed" } })
  })
  await page.route("**/api/v1/bamboo/config", async (route) => {
    if (route.request().method() !== "POST") return route.fallback()
    expect(verified).toBe(true)
    expect(route.request().postDataJSON()).toMatchObject({ defaults: { chat } })
    saved = true
    await route.fulfill({ json: {} })
  })

  await page.goto(standaloneScenario.entryUrl)
  const editor = page.getByRole("textbox", { name: "消息", exact: true })
  const send = page.getByRole("button", { name: "发送消息", exact: true })
  const draft = "Continue with this first message"
  await editor.fill(draft)
  await expect(send).toBeDisabled()
  await page.getByRole("button", { name: "配置模型", exact: true }).click()
  const verify = page.getByRole("button", { name: "验证并使用模型", exact: true })
  await expect(verify).toBeEnabled()
  await page.getByRole("button", { name: "返回聊天", exact: true }).click()
  await expect(editor).toHaveText(draft)
  await page.getByRole("button", { name: "配置模型", exact: true }).click()
  await verify.click()
  await expect(page.getByRole("alert")).toContainText("请检查 API Key 和此模型的权限")
  expect(saved).toBe(false)
  if (testInfo.project.name === "desktop-chromium") {
    await testInfo.attach("first-run-model-verification", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  }
  verified = true
  await verify.click()
  await expect(editor).toHaveText(draft)
  await expect(send).toBeEnabled()
  expect(observation.httpRequests.some(({ method, url }) => method === "POST" && new URL(url).pathname === "/api/v1/sessions")).toBe(false)
  if (testInfo.project.name === "desktop-chromium") {
    await testInfo.attach("first-run-restored-draft", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  }
  expect(observation.pageErrors).toEqual([])
})

for (const [readback, reload] of [
  ["match"], ["provider"], ["model"], ["missing"], ["instance"],
  ["provider", true], ["instance", true], ["match", true], ["missing", true], ["configured", true],
] as const) {
  test(`first-run Chat Defaults confirms the verified pair on ${readback} readback${reload ? " after reload" : ""}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet-chromium", "desktop and phone first-send contract")
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    })
    const auth: { bootstrapRequestState: "local_bypass" | "unauthenticated" } = { bootstrapRequestState: "local_bypass" }
    const observation = await installArtifactRuntime(page, standaloneScenario, [], auth)
    const a = { provider: "provider-a", model: "fixture-model" }
    const b = { ...a, provider: "provider-b" }
    const other = { ...a, model: "other-model" }
    const instances = [a, b].map(({ provider }) => ({
      id: provider, type: "openai", label: provider, enabled: true,
      config: { api_key: "****...****", runtime_models: [a.model, other.model] },
    }))
    const probes: typeof a[] = []
    const writes: typeof a[] = []
    const sends: Record<string, unknown>[] = []
    let chat: typeof a | undefined = readback === "configured" ? b : undefined
    await page.route("**/api/v1/bamboo/setup/status", route => route.fulfill({ json: {
      is_complete: !!chat, model_setup_in_app: true, has_proxy_config: false, has_proxy_env: false, message: "",
    } }))
    await page.route("**/api/v1/sessions?*", route => route.fulfill({ json: { sessions: [], total: 0, limit: 200, offset: 0 } }))
    await page.route("**/api/v1/bamboo/settings/provider-instances", route => route.fulfill({ json: {
      default_provider_instance_id: chat?.provider ?? a.provider, instances,
      ...(chat ? { defaults: { chat } } : {}), features: { provider_model_ref: true },
    } }))
    await page.route("**/api/v1/bamboo/settings/provider-instances/*/probe", route => {
      const provider = new URL(route.request().url()).pathname.split("/").at(-2)!
      probes.push({ provider, model: route.request().postDataJSON().model })
      return route.fulfill({ json: { status: "ready" } })
    })
    await page.route("**/api/v1/bamboo/config", route => {
      if (route.request().method() !== "POST") return route.fallback()
      const selected = route.request().postDataJSON().defaults.chat
      writes.push(selected)
      chat = writes.length === 1 ? { match: a, provider: b, model: other, missing: undefined, instance: b, configured: b }[readback] : selected
      return route.fulfill({ json: {} })
    })
    await page.route("**/api/v1/chat", route => {
      sends.push(route.request().postDataJSON())
      return route.fulfill({ json: { session_id: "all-surface-session", status: "started" } })
    })
    await page.goto(standaloneScenario.entryUrl)
    const editor = page.getByRole("textbox", { name: "消息", exact: true })
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    const draft = "Keep this unsent draft"
    const reloadAndType = async () => {
      await page.reload()
      await editor.fill(draft)
      expect(sends).toEqual([])
    }
    if (readback === "configured") {
      await editor.fill(draft)
      await expect(send).toBeEnabled()
      await reloadAndType()
      await send.click()
      await expect.poll(() => sends.length).toBe(1)
      expect(sends[0]).toMatchObject({ model_ref: b })
      expect(probes).toEqual([])
      expect(writes).toEqual([])
      expect(observation.pageErrors).toEqual([])
      return
    }
    await editor.fill(draft)
    await expect(send).toBeDisabled()
    await page.getByRole("button", { name: "配置模型", exact: true }).click()
    const selectA = async () => {
      await page.locator(".preference-model input").click()
      await page.getByRole("option", { name: "fixture-model · provider-a", exact: true }).click()
    }
    const verify = page.getByRole("button", { name: "验证并使用模型", exact: true })
    if (readback === "instance") {
      await page.locator('[data-provider-models="provider-a"]').click()
      await page.locator("[data-provider-chat]").selectOption(a.model)
    } else {
      await selectA()
    }
    await verify.click()
    await expect.poll(() => writes.length).toBe(1)
    expect(probes).toEqual([a])
    expect(writes).toEqual([a])
    if (readback !== "match") {
      if (readback === "instance") {
        await expect(page.getByRole("status").filter({ hasText: "默认模型尚未确认" })).toBeVisible()
      } else {
        await expect(page.getByRole("alert")).toContainText("无法确认默认模型")
      }
      await expect(editor).toBeHidden()
      expect(sends).toEqual([])
      expect(writes).toEqual([a])
      if (readback === "provider") {
        const settings = settingsSurface(page)
        await selectSettingsCategory(settings, "general", "通用")
        await expect(verify).toBeHidden()
        await selectSettingsCategory(settings, "providers", "提供方")
        await expect(verify).toBeEnabled()
      }
      await page.getByRole("button", { name: "返回聊天", exact: true }).click()
      if (readback === "instance") {
        await page.getByRole("dialog").getByRole("button", { name: "放弃更改" }).click()
      }
      await expect(editor).toHaveText(draft)
      await expect(send).toBeDisabled()
      if (reload) {
        if (readback === "instance") {
          // A guest on the same endpoint cannot open the owner's provider settings.
          auth.bootstrapRequestState = "unauthenticated"
          await reloadAndType()
          await expect(send).toBeEnabled()
          await expect(page.getByRole("button", { name: "配置模型", exact: true })).toHaveCount(0)
          auth.bootstrapRequestState = "local_bypass"
        }
        await reloadAndType()
        await editor.press("Enter")
        await expect(send).toBeDisabled()
        await expect(editor).toHaveText(draft)
        expect(sends).toEqual([])
      }
      if (readback !== "missing") await expect(page.getByText(/无法确认默认模型/)).toBeVisible()
      await editor.press("Enter")
      await expect(editor).toHaveText(draft)
      expect(sends).toEqual([])
      await page.getByRole("button", { name: "配置模型", exact: true }).click()
      // Accept the concurrent provider only after probing it. In the other
      // cases explicitly select A again, with one intentional replacement.
      if (readback === "missing" || readback === "model") await selectA()
      await verify.click()
    }
    await expect(editor).toHaveText(draft)
    await expect(send).toBeEnabled()
    if (reload) await reloadAndType()
    const expected = readback === "provider" || readback === "instance" ? b : a
    expect(probes).toEqual(readback === "match" ? [a] : [a, expected])
    expect(writes).toEqual(readback === "match" || expected === b ? [a] : [a, a])
    expect(sends).toEqual([])
    expect(observation.httpRequests.some(({ method, url }) => method === "POST" && new URL(url).pathname === "/api/v1/sessions")).toBe(false)
    await send.click()
    await expect.poll(() => sends.length).toBe(1)
    expect(sends[0]).toMatchObject({ model: expected.model, model_ref: expected })
    expect(observation.pageErrors).toEqual([])
  })
}

test("the LiteLLM experiment saves per provider and reloads with its effective state", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const instance = {
    id: "fixture-provider", type: "gemini", label: "Fixture Gemini", enabled: true,
    config: { model: "fixture-model", api_key: "****...****", runtime_models: ["fixture-model"] },
  }
  const olderInstance = {
    ...instance, id: "older-provider", label: "Legacy Gemini",
    config: { ...instance.config, litellm_wire_types: false },
  }
  const writes: Array<{ config: Record<string, unknown> }> = []
  let liteLlmOverride: boolean | undefined
  const readInstance = () => ({
    ...instance,
    config: { ...instance.config, litellm_wire_types: liteLlmOverride },
    experiments: { litellm_wire_types: liteLlmOverride ?? false },
  })
  await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => route.fulfill({ json: {
    default_provider_instance_id: instance.id,
    instances: [readInstance(), olderInstance],
    defaults: { chat: { provider: instance.id, model: "fixture-model" } },
    features: { provider_model_ref: true },
  } }))
  await page.route("**/api/v1/bamboo/settings/provider-instances/fixture-provider", async (route) => {
    expect(route.request().method()).toBe("PUT")
    const patch = route.request().postDataJSON() as (typeof writes)[number]
    writes.push(patch)
    if ("label" in patch && typeof patch.label === "string") instance.label = patch.label
    if (typeof patch.config.litellm_wire_types === "boolean") {
      liteLlmOverride = patch.config.litellm_wire_types
    }
    await route.fulfill({ json: readInstance() })
  })

  const editProvider = (label: string) => page.locator("li")
    .filter({ hasText: label }).getByRole("button", { name: "编辑", exact: true })
  const save = stepAction(page, "connection")
  const experiment = page.getByRole("group", { name: "实验功能", exact: true })
  const toggle = experiment.getByRole("switch", { name: "LiteLLM 协议适配", exact: true })

  await page.goto(standaloneScenario.entryUrl)
  await openProviders(page)
  await editProvider(olderInstance.label).click()
  await page.getByRole("button", { name: "高级设置", exact: true }).click()
  await expect(save).toBeVisible()
  await expect(experiment).toHaveCount(0)
  await page.getByRole("button", { name: "取消", exact: true }).click()

  await editProvider(instance.label).click()
  await page.getByRole("button", { name: "高级设置", exact: true }).click()
  await expect(toggle).not.toBeChecked()
  await testInfo.attach("litellm-experiment-default-off", {
    body: await experiment.screenshot({ animations: "disabled" }),
    contentType: "image/png",
  })
  // An unrelated update must not pin the experimental default in the configuration.
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("Updated Gemini")
  await save.click()
  await expect(editProvider("Updated Gemini")).toBeVisible()
  expect(writes).toHaveLength(1)
  expect(writes[0].config).not.toHaveProperty("litellm_wire_types")

  await editProvider(instance.label).click()
  await page.getByRole("button", { name: "高级设置", exact: true }).click()
  await toggle.click()
  await save.click()
  await expect(editProvider(instance.label)).toBeVisible()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toMatchObject({ config: { litellm_wire_types: true } })

  await page.reload()
  await expect(page.locator("#settings-category")).toHaveValue("providers")
  await editProvider(instance.label).click()
  await page.getByRole("button", { name: "高级设置", exact: true }).click()
  await expect(toggle).toBeVisible()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await save.click()
  await expect(editProvider(instance.label)).toBeVisible()
  expect(writes).toHaveLength(3)
  expect(writes[2]).toMatchObject({ config: { litellm_wire_types: false } })
  expect(observation.pageErrors).toEqual([])
})

// Stateful HTTP fixtures verify the UI contract; backend admission has separate Rust coverage.
test("Code review purpose survives unrelated edits and can be explicitly unset", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const provider = "fixture-provider"
  const review = { provider, model: "code-review", reasoning_effort: "none" }
  const chat = { provider, model: "fixture-model" }
  const worker = { worker: { provider, model: "worker-model" } }
  let defaults: Record<string, unknown> = {
    chat, fast: { provider, model: "fixture-fast", reasoning_effort: "max" },
    code_review: review, subagent_models: worker,
  }
  const writes: Array<Record<string, unknown>> = []
  const models = ["fixture-model", "fixture-fast", "code-review", "worker-model"]
  await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => route.fulfill({ json: {
    default_provider_instance_id: provider,
    instances: [{ id: provider, type: "openai", label: "Configured provider", enabled: true,
      config: { model: "fixture-model", runtime_models: models } }],
    defaults, features: { provider_model_ref: true },
  } }))
  await page.route("**/api/v1/bamboo/provider-catalog", (route) => route.fulfill({ json: {
    providers: [], models: models.map((model) => ({
      reference: { provider, model }, display_name: model, provider_display_name: "Configured provider",
      capabilities: { supports_tools: true, supports_vision: false, supports_reasoning: true },
    })),
  } }))
  await page.route("**/api/v1/bamboo/config", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as Record<string, unknown>
      writes.push(body)
      const merged = { ...defaults, ...body.defaults as Record<string, unknown> }
      defaults = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null))
    }
    await route.fulfill({ json: { model_limits: {} } })
  })
  const expandPurposes = () => page.locator("details > summary").filter({ hasText: "按任务选择模型" }).click()
  await page.goto(standaloneScenario.entryUrl)
  await openProviders(page)
  await expandPurposes()
  await expect(page.getByRole("combobox", { name: "代码审查模型", exact: true })).toHaveValue("code-review")
  await expect(page.getByRole("combobox", { name: "代码审查推理强度", exact: true })).toHaveText("关闭")
  // Exercise pointer selection below the last row of the disclosure. A clipped
  // menu can still be present in the accessibility tree and accept key events.
  const workerModel = page.getByRole("combobox", { name: "子代理 worker 模型", exact: true })
  await workerModel.fill("")
  await page.getByRole("option", { name: "worker-model", exact: true }).click()
  await expect(workerModel).toHaveValue("worker-model")
  await page.getByRole("combobox", { name: "快速推理强度", exact: true }).click()
  await page.getByRole("option", { name: "低", exact: true }).click()
  await page.getByRole("button", { name: "保存偏好", exact: true }).click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes[0].defaults).toEqual({ fast: { provider, model: "fixture-fast", reasoning_effort: "low" } })
  expect(defaults).toMatchObject({ chat, code_review: review, subagent_models: worker })
  await expect(page.getByText("已保存", { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.locator("#settings-category")).toHaveValue("providers")
  await expandPurposes()
  await expect(page.getByRole("combobox", { name: "代码审查模型", exact: true })).toHaveValue("code-review")
  await expect(page.getByRole("combobox", { name: "快速推理强度", exact: true })).toHaveText("低")
  const screenshot = testInfo.outputPath(`code-review-purpose-${testInfo.project.name}.png`)
  const reviewProvider = page.getByRole("combobox", { name: "代码审查提供方", exact: true })
  const reviewPurpose = page.getByRole("group", { name: "高级模型用途", exact: true })
    .locator(":scope > *").filter({ has: reviewProvider })
  await reviewPurpose.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("code-review-purpose-controlled-ui", { path: screenshot, contentType: "image/png" })
  await reviewProvider.click()
  await page.getByRole("option", { name: "未设置", exact: true }).click()
  await page.getByRole("button", { name: "保存偏好", exact: true }).click()
  await expect.poll(() => writes.length).toBe(2)
  expect(writes[1].defaults).toEqual({ code_review: null })
  expect(defaults).toMatchObject({ chat, fast: { provider, model: "fixture-fast", reasoning_effort: "low" }, subagent_models: worker })
  await expect(page.getByText("已保存", { exact: true })).toBeVisible()
  expect(defaults.code_review).toBeUndefined()
  expect(observation.pageErrors).toEqual([])
})

test("discovery requires explicit admission and preserves custom models after reload", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const custom = "relay-custom/model-without-upstream-entry"
  const chosen = "relay-usable-model"
  const excluded = "relay-unavailable-model"
  const otherOnly = "other-provider-only"
  const instance = {
    id: "fixture-provider", type: "openai", label: "Relay provider", enabled: true,
    config: { model: "fixture-model", api_key: "****...****", runtime_models: ["fixture-model"] },
  }
  const other = {
    id: "other-provider", type: "openai", label: "Other provider", enabled: true,
    config: { model: otherOnly, runtime_models: [otherOnly] },
  }
  const descriptor = (provider: string, model: string) => ({
    reference: { provider, model }, display_name: model, provider_display_name: provider,
    capabilities: { supports_tools: true, supports_vision: false, supports_reasoning: false },
  })
  const candidates = [chosen, excluded, ...Array.from({ length: 120 }, (_, i) => `relay-candidate-${i}`)]
  const writes: Array<Record<string, unknown>> = []
  let discoveries = 0
  let failDiscovery = false
  let finishDiscovery!: () => void
  const firstDiscovery = new Promise<void>((resolve) => { finishDiscovery = resolve })
  await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => route.fulfill({ json: {
    default_provider_instance_id: instance.id, instances: [instance, other],
    defaults: { chat: { provider: instance.id, model: "fixture-model" } },
    features: { provider_model_ref: true },
  } }))
  await page.route("**/api/v1/bamboo/settings/provider-instances/fixture-provider", async (route) => {
    expect(route.request().method()).toBe("PUT")
    const patch = route.request().postDataJSON() as Record<string, unknown>
    writes.push(patch)
    instance.config = { ...instance.config, ...(patch.config as typeof instance.config) }
    await route.fulfill({ json: instance })
  })
  await page.route("**/api/v1/bamboo/provider-catalog", (route) => route.fulfill({ json: {
    providers: [], models: [
      ...instance.config.runtime_models.map((model) => descriptor(instance.id, model)),
      descriptor(other.id, otherOnly),
    ],
  } }))
  await page.route("**/api/v1/bamboo/provider-catalog/fetch-models", async (route) => {
    discoveries += 1
    expect(route.request().postDataJSON()).toEqual({ provider: instance.id })
    if (discoveries === 1) await firstDiscovery
    if (failDiscovery) {
      return route.fulfill({ json: { fetched: [{ provider: instance.id, error: "upstream-secret-canary" }] } })
    }
    return route.fulfill({ json: { fetched: [{ provider: instance.id,
      models: [...candidates.map((model) => descriptor(instance.id, model)), descriptor(other.id, otherOnly)],
    }] } })
  })

  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  expect(discoveries, "normal chat must read runtime models without discovering upstream").toBe(0)
  await openProviders(page)
  const models = page.locator(`[data-provider-models="${instance.id}"]`)
  await models.click()
  const editor = page.getByTestId("runtime-models-editor")
  await expect(editor).toBeVisible()
  const fetchModels = editor.getByRole("button", { name: "获取上游模型", exact: true })
  await fetchModels.click()
  await expect(fetchModels).toBeDisabled()
  await expect(fetchModels).toHaveAttribute("aria-busy", "true")
  finishDiscovery()
  await expect(fetchModels).toBeEnabled()
  await expect(editor.getByRole("checkbox", { name: chosen, exact: true })).not.toBeChecked()
  await expect(editor.getByRole("checkbox", { name: excluded, exact: true })).not.toBeChecked()
  await expect(editor.getByRole("checkbox", { name: otherOnly, exact: true })).toHaveCount(0)
  expect(writes).toHaveLength(0)
  expect(instance.config.runtime_models).toEqual(["fixture-model"])
  await editor.getByRole("checkbox", { name: chosen, exact: true }).check()
  await chooseSource(page, "自定义 ID")
  await editor.getByRole("textbox", { name: "自定义模型 ID", exact: true }).fill(custom)
  await editor.getByRole("button", { name: "添加模型", exact: true }).click()
  await chooseSource(page, "上游模型")
  await expect(editor.getByRole("checkbox", { name: custom, exact: true })).toBeChecked()
  await expect(editor.getByRole("combobox", { name: `${chosen} 的 Vision 支持`, exact: true })).toHaveValue("unknown")
  await expect(editor.getByRole("combobox", { name: `${custom} 的 Vision 支持`, exact: true })).toHaveValue("unknown")
  await editor.getByRole("combobox", { name: `${chosen} 的 Vision 支持`, exact: true }).selectOption("true")
  await editor.getByRole("combobox", { name: `${custom} 的 Vision 支持`, exact: true }).selectOption("false")

  failDiscovery = true
  await fetchModels.click()
  await expect(editor.getByRole("alert")).toContainText("模型发现失败")
  await expect(page.locator("body")).not.toContainText("upstream-secret-canary")
  await expect(editor.getByRole("checkbox", { name: chosen, exact: true })).toBeChecked()
  await expect(editor.getByRole("checkbox", { name: custom, exact: true })).toBeChecked()
  failDiscovery = false
  await fetchModels.click()
  await expect(fetchModels).toBeEnabled()
  await expect(editor.getByRole("alert")).toHaveCount(0)
  await expect(editor.getByRole("checkbox", { name: chosen, exact: true })).toBeChecked()
  await expect(editor.getByRole("combobox", { name: `${custom} 的 Vision 支持`, exact: true })).toHaveValue("false")
  expect(writes).toHaveLength(0)

  const search = editor.getByRole("searchbox", { name: "搜索候选模型", exact: true })
  await expect(editor.getByRole("checkbox", { name: "fixture-model", exact: true })).toBeDisabled()
  await search.fill("relay-candidate-11")
  const match = editor.getByRole("checkbox", { name: "relay-candidate-110", exact: true })
  await editor.getByRole("button", { name: "全选", exact: true }).click()
  await expect(match).toBeChecked()
  await editor.getByRole("button", { name: "取消全选", exact: true }).click()
  await expect(match).not.toBeChecked()
  await search.fill("usable")
  await expect(editor.getByRole("checkbox", { name: chosen, exact: true })).toBeVisible()
  await search.fill("")
  await expect(editor.getByRole("checkbox", { name: chosen, exact: true })).toBeChecked()
  await expect(editor.getByRole("checkbox", { name: custom, exact: true })).toBeChecked()
  const screenshot = testInfo.outputPath(`runtime-model-selection-${testInfo.project.name}.png`)
  await page.screenshot({ path: screenshot, animations: "disabled" })
  await testInfo.attach("runtime-model-selection", { path: screenshot, contentType: "image/png" })
  if (testInfo.project.name !== "desktop-chromium") {
    await editor.getByRole("button", { name: "确认选择", exact: true }).click()
    await expect(stepAction(page, "models")).toBeInViewport()
  }
  await stepAction(page, "models").click()
  await expect(editor).toHaveCount(0)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ config: { runtime_models: ["fixture-model", chosen, custom] } })
  expect(writes[0]).toMatchObject({ config: { model_capabilities: {
    [chosen]: { supports_vision: true }, [custom]: { supports_vision: false },
  } } })

  await models.click()
  await expect(editor.getByRole("combobox", { name: `${chosen} 的 Vision 支持`, exact: true })).toHaveValue("true")
  await expect(editor.getByRole("combobox", { name: `${custom} 的 Vision 支持`, exact: true })).toHaveValue("false")
  await editor.getByRole("button", { name: "稍后设置", exact: true }).click()
  await page.getByRole("button", { name: "返回聊天", exact: true }).click()
  const modelButton = page.getByTestId("model-effort-picker")
  await modelButton.click()
  await page.getByTestId("model-picker-model").click()
  await expect(page.locator("[data-model-option]").filter({ hasText: chosen })).toBeVisible()
  await expect(page.locator("[data-model-option]").filter({ hasText: custom })).toBeVisible()
  await expect(page.locator("[data-model-option]").filter({ hasText: excluded })).toHaveCount(0)
  await expect(page.getByRole("group", { name: "Other provider" }).getByRole("button", { name: otherOnly, exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await page.reload()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openProviders(page)
  await models.click()
  await expect(editor.getByRole("checkbox", { name: custom, exact: true })).toBeChecked()
  await expect(editor.getByRole("checkbox", { name: chosen, exact: true })).toBeChecked()
  await expect(editor.getByRole("checkbox", { name: excluded, exact: true })).toHaveCount(0)
  expect(discoveries).toBe(3)
  expect(observation.pageErrors).toEqual([])
  const fits = await page.evaluate(() => {
    const browser = globalThis as unknown as {
      document: { documentElement: { scrollWidth: number } }; innerWidth: number
    }
    return browser.document.documentElement.scrollWidth <= browser.innerWidth + 1
  })
  expect(fits, "selection must fit the viewport").toBe(true)
})

for (const typedDefault of [true, false]) {
  test(`a fresh chat sends a second provider's model with ${typedDefault ? "a Chat preference" : "instance-only defaults"}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium", "desktop new-chat submission contract")
    await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
    const custom = "relay-custom/offline-alias"
    const observation = await installArtifactRuntime(page, standaloneScenario, [], {
      providerInstancesResponse: {
        default_provider_instance_id: "fixture-provider",
        instances: [
          { id: "fixture-provider", type: "openai", label: "Default relay", enabled: true,
            config: { model: custom, runtime_models: [custom] } },
          { id: "second-provider", type: "openai", label: "Alternate relay", enabled: true,
            config: { runtime_models: [custom] } },
        ],
        defaults: typedDefault ? { chat: { provider: "fixture-provider", model: custom } } : null,
        features: { provider_model_ref: typedDefault },
      },
    })
    // No custom-model metadata is needed to use the independently saved admission.
    const chatRequests: Array<Record<string, unknown>> = []
    const executeRequests: Array<Record<string, unknown>> = []
    await page.route("**/api/v1/chat", async (route) => {
      chatRequests.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fulfill({ json: { session_id: "all-surface-session", status: "started" } })
    })
    await page.route("**/api/v1/execute/all-surface-session", async (route) => {
      executeRequests.push(route.request().postDataJSON() as Record<string, unknown>)
      await route.fulfill({ json: { status: "started", session_id: "all-surface-session" } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await page.getByRole("button", { name: "新建会话", exact: true }).click()
    await expect(page.getByRole("heading", { name: "今天想做什么？", exact: true })).toBeVisible()
    await page.getByTestId("model-effort-picker").click()
    await page.getByTestId("model-picker-model").click()
    const firstOption = page.getByRole("group", { name: "Default relay" }).getByRole("button", { name: custom, exact: true })
    const secondOption = page.getByRole("group", { name: "Alternate relay" }).getByRole("button", { name: custom, exact: true })
    await expect(firstOption).toHaveAttribute("aria-pressed", "true")
    await expect(secondOption).toHaveAttribute("aria-pressed", "false")
    await secondOption.click()
    await expect(page.getByTestId("model-effort-picker")).toContainText("Alternate relay")
    await page.getByRole("textbox", { name: "消息", exact: true }).fill("Use my selected custom relay model")
    await page.getByRole("button", { name: "发送消息", exact: true }).click()
    await expect.poll(() => chatRequests.length).toBe(1)
    expect(executeRequests).toHaveLength(0)
    expect(chatRequests[0].session_id).toBeUndefined()
    expect(chatRequests[0]).toMatchObject({
      model: custom, model_ref: { provider: "second-provider", model: custom },
    })
    expect(observation.httpRequests.some((request) => request.url.endsWith("/provider-catalog/fetch-models"))).toBe(false)
    expect(observation.pageErrors).toEqual([])
    expect(observation.errorResponses).toEqual([])
  })
}

for (const action of ["add", "edit"] as const) {
  test(`unsaved provider ${action} stays until discard across section and chat navigation`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
      localStorage.setItem("lotus_experience_mode_v1", "simple")
    })
    const observation = await installArtifactRuntime(page, standaloneScenario)
    const root = standaloneScenario.entryUrl
    const url = root + "#settings/providers"
    await page.goto(url)
    const settings = settingsSurface(page)
    const open = settings.getByRole("button", { name: action === "add" ? "新增" : "编辑", exact: true })
    const name = settings.getByRole("textbox", { name: "名称", exact: true })
    const base = settings.getByRole("textbox", { name: "Base URL(可选)", exact: true })
    const key = settings.getByLabel("API Key", { exact: true })
    const categories = settings.locator("#settings-category")
    const search = settings.getByRole("textbox", { name: "搜索设置" })
    const back = settings.getByRole("button", { name: "返回聊天", exact: true })
    const dialog = page.getByRole("dialog", { name: "放弃未保存的提供方更改？" })
    const stay = dialog.getByRole("button", { name: "继续编辑", exact: true })
    const discard = dialog.getByRole("button", { name: "放弃更改", exact: true })
    const general = async () => {
      if (await categories.isVisible()) await categories.selectOption("general")
      else await settings.getByRole("button", { name: "通用", exact: true }).click()
    }
    const draftUrl = "https://draft.example.test/v1"
    const canary = "synthetic-key-989"
    const logged: string[] = []
    page.on("console", (message) => { if (message.text().includes(canary)) logged.push(message.type()) })
    await open.click()
    if (action === "add") await preset(page, "openai").click()
    const original = await name.inputValue()
    const originalBase = await base.inputValue()
    await name.fill("Draft relay")
    await base.fill(draftUrl)
    await general()
    await expect(stay).toBeFocused()
    await expect(page).toHaveURL(url)
    await stay.click()
    await expect(categories).toHaveValue("providers")
    await expect(name).toHaveValue("Draft relay")
    await expect(base).toHaveValue(draftUrl)
    await key.fill(canary)
    await search.fill("Clusters")
    await search.press("Enter")
    await page.keyboard.press("Enter")
    await expect(stay).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(key).toHaveValue(canary)
    expect(await page.evaluate(() => localStorage.getItem("lotus_experience_mode_v1"))).toBe("simple")
    await search.press("Escape")
    await back.click()
    await expect(stay).toBeFocused()
    await stay.press("Enter")
    await expect(key).toHaveValue(canary)
    await key.press("Escape")
    await expect(stay).toBeFocused()
    await stay.click()
    await expect(key).toBeFocused()
    await page.goBack()
    await expect(stay).toBeFocused()
    await expect(page).toHaveURL(url)
    await stay.click()
    await expect(key).toHaveValue(canary)
    expect(await page.evaluate((marker) =>
      JSON.stringify([localStorage, sessionStorage, history.state, location.href]).includes(marker), canary)).toBe(false)
    expect(logged).toEqual([])
    await search.fill("General")
    await search.press("Enter")
    await expect(stay).toBeFocused()
    await discard.click()
    await expect(page).toHaveURL(root + "#settings/general")
    await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible()
    await search.fill("API key")
    await search.press("Enter")
    await open.click()
    if (action === "add") await preset(page, "openai").click()
    await expect(name).toHaveValue(original)
    await expect(base).toHaveValue(originalBase)
    await expect(key).toHaveValue("")
    await key.fill(canary)
    await page.goBack()
    await expect(stay).toBeFocused()
    await discard.click()
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await expect(page).toHaveURL(root)
    expect(observation.httpRequests.filter((request) =>
      request.url.includes("/settings/provider-instances") && request.method !== "GET")).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}

test("unsaved provider checks detach after Cancel and ignore pristine or reverted forms", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const url = standaloneScenario.entryUrl + "#settings/providers"
  await page.goto(url)
  const settings = settingsSurface(page)
  const add = settings.getByRole("button", { name: "新增", exact: true })
  const edit = settings.getByRole("button", { name: "编辑", exact: true })
  const search = settings.getByRole("textbox", { name: "搜索设置" })
  const name = settings.getByRole("textbox", { name: "名称", exact: true })
  const chat = page.getByRole("textbox", { name: "消息", exact: true })
  const dialog = page.getByRole("dialog", { name: "放弃未保存的提供方更改？" })
  await add.click()
  await preset(page, "openai").click()
  await name.press("Escape")
  await expect(chat).toBeVisible()
  await page.goForward()
  await edit.click()
  const original = await name.inputValue()
  await name.fill("test")
  await name.fill(original)
  await search.fill("General")
  await search.press("Enter")
  await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible()
  await search.fill("Provider")
  await search.press("Enter")
  await add.click()
  await preset(page, "openai").click()
  await settings.getByLabel("API Key", { exact: true }).fill("dummy-989")
  await page.locator(".conn-actions").getByRole("button", { name: "上一步", exact: true }).click()
  await dialog.getByRole("button", { name: "放弃更改", exact: true }).click()
  await page.locator(".provider-steps").getByRole("button", { name: "提供方", exact: true }).click()
  await edit.click()
  await name.fill("retained edit")
  await expect(add).toHaveCount(0)
  await name.press("Control+k")
  const command = page.getByPlaceholder("搜索会话或操作…")
  await command.fill("新建对话")
  await command.press("Enter")
  await expect(dialog.getByRole("button", { name: "继续编辑" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(name).toHaveValue("retained edit")
  await settings.getByRole("button", { name: "取消", exact: true }).click()
  await dialog.getByRole("button", { name: "放弃更改", exact: true }).click()
  const model = settings.getByRole("combobox", { name: "对话(必填)模型", exact: true })
  const defaultModel = await model.inputValue()
  await model.fill("new-draft-model")
  const back = settings.getByRole("button", { name: "返回聊天", exact: true })
  await back.click()
  await dialog.getByRole("button", { name: "继续编辑" }).click()
  await expect(model).toHaveValue("new-draft-model")
  await model.fill(defaultModel)
  await back.click()
  await expect(chat).toBeVisible()
  await expect(page).toHaveURL(standaloneScenario.entryUrl)
  expect(observation.pageErrors).toEqual([])
})

test("direct provider discard focuses the destination so Escape still returns to chat", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.goto(standaloneScenario.entryUrl + "#settings/providers")
  const settings = settingsSurface(page)
  await settings.getByRole("button", { name: "新增", exact: true }).click()
  await preset(page, "anthropic").click()
  await settings.getByLabel("名称", { exact: true }).fill("new draft")
  const categories = settings.locator("#settings-category")
  if (await categories.isVisible()) await categories.selectOption("general")
  else await settings.getByRole("button", { name: "通用", exact: true }).press("Enter")
  await page.getByRole("dialog").getByRole("button", { name: "放弃更改" }).press("Enter")
  await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("provider editor never prefills or echoes an unexpected credential in a read response", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  await installArtifactRuntime(page, standaloneScenario)
  const provider = {
    id: "fixture-provider", type: "openai", label: "Saved relay", enabled: true,
    config: { model: "fixture-model", runtime_models: ["fixture-model"], api_key: "fixture-unmasked-response" },
  }
  const endpoint = "**/api/v1/bamboo/settings/provider-instances"
  await page.route(endpoint, (route) => route.fulfill({ json: {
    default_provider_instance_id: provider.id, instances: [provider],
    defaults: { chat: { provider: provider.id, model: provider.config.model } },
    features: { provider_model_ref: true },
  } }))
  const writes: unknown[] = []
  await page.route(endpoint + "/" + provider.id, (route) => {
    writes.push(route.request().postDataJSON())
    provider.label = "Renamed relay"
    return route.fulfill({ json: provider })
  })
  await page.goto(standaloneScenario.entryUrl)
  await openProviders(page)
  const row = page.locator("li").filter({ hasText: provider.label })
  await row.getByRole("button", { name: "编辑", exact: true }).click()
  const field = page.getByLabel("API Key", { exact: true })
  await expect(field).toHaveCount(0)
  await expect(page.getByText("已配置，保留原密钥", { exact: true })).toBeVisible()
  await stepAction(page, "replace").click()
  await expect(field).toHaveValue("")
  await expect(field).not.toHaveAttribute("placeholder", "fixture-unmasked-response")
  await expect(page.locator("body")).not.toContainText("fixture-unmasked-response")
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("Renamed relay")
  await stepAction(page, "connection").click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes).toEqual([{ base: { type: provider.type, label: "Saved relay", config: {} }, label: "Renamed relay", config: {} }])
})

test("provider keys require explicit replacement on a new origin and explicit removal on a disabled instance", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("bamboo_proxy_auth", JSON.stringify({ username: "fixture", password: "stale-browser-password" }))
  })
  const outgoing: string[] = []
  page.on("request", (request) => { if (request.postData()) outgoing.push(request.postData()!) })
  await installArtifactRuntime(page, standaloneScenario)
  const active = {
    id: "fixture-provider", type: "openai", label: "Default relay", enabled: true,
    config: { model: "fixture-model", runtime_models: ["fixture-model"], api_key_configured: true },
  }
  const relay = {
    ...active, id: "disabled-relay", label: "Disabled relay", enabled: false,
    config: { ...active.config, base_url: "https://first.example/v1" },
  }
  const endpoint = "**/api/v1/bamboo/settings/provider-instances"
  await page.route(endpoint, (route) => route.fulfill({ json: {
    provider_credential_actions_v1: true, default_provider_instance_id: active.id, instances: [active, relay],
    defaults: { chat: { provider: active.id, model: active.config.model } },
    features: { provider_model_ref: true },
  } }))
  const writes: unknown[] = []
  await page.route(endpoint + "/" + relay.id, (route) => {
    const change = route.request().postDataJSON()
    writes.push(change)
    if (change.config.base_url) relay.config.base_url = change.config.base_url
    relay.config.api_key_configured = change.config.credential_change?.action !== "clear"
    return route.fulfill({ json: relay })
  })
  await page.goto(standaloneScenario.entryUrl)
  await openProviders(page)
  const row = page.locator("li").filter({ hasText: relay.label })
  const edit = row.getByRole("button", { name: "编辑", exact: true })
  const save = stepAction(page, "connection")
  const key = page.getByLabel("API Key", { exact: true })
  await edit.click()
  await expect(key).toHaveCount(0)
  await page.getByRole("textbox", { name: "Base URL(可选)", exact: true }).fill("https://second.example/v1")
  await save.click()
  await expect(page.getByText(/请为新地址输入/)).toBeVisible()
  expect(writes).toHaveLength(0)
  await stepAction(page, "replace").click()
  await expect(key).toHaveValue("")
  await key.fill("synthetic-rotation")
  await save.click()
  await expect(key).toBeHidden()
  expect(writes).toEqual([{
    base: { type: relay.type, config: { base_url: "https://first.example/v1" } },
    config: { base_url: "https://second.example/v1", credential_change: { action: "replace", value: "synthetic-rotation" } },
  }])
  await edit.click()
  await expect(key).toHaveCount(0)
  await page.getByLabel("保存时清除已存的 API 密钥").check()
  await expect(page.getByText("已配置，保留原密钥", { exact: true })).toHaveCount(0)
  await save.click()
  await expect(edit).toBeVisible()
  expect(writes[1]).toEqual({ base: { type: relay.type, config: {} }, config: { credential_change: { action: "clear" } } })
  expect(outgoing.some((data) => data.includes("stale-browser-password"))).toBe(false)
})

for (const outcome of ["same", "other-provider", "other-effort", "compatibility", "no-commit", "changed-readback"] as const) {
  test(`first-run retry reconciles uncertain write: ${outcome}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet-chromium", "desktop and phone first-send contract")
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    })
    const observation = await installArtifactRuntime(page, standaloneScenario)
    const a = { provider: "provider-a", model: "fixture-model" }
    const b = { ...a, provider: "provider-b" }
    const instances = [a, b].map(({ provider }) => ({
      id: provider, type: "openai", label: provider, enabled: true,
      config: { runtime_models: [a.model] },
    }))
    const probes: typeof a[] = []
    const writes: typeof a[] = []
    const sends: Record<string, unknown>[] = []
    let chat: (typeof a & { reasoning_effort?: string }) | undefined
    let divergentCompatibility = false
    let postProbeReads = 0
    await page.route("**/api/v1/bamboo/setup/status", route => route.fulfill({ json: {
      is_complete: !!chat, model_setup_in_app: true, has_proxy_config: false, has_proxy_env: false, message: "",
    } }))
    await page.route("**/api/v1/sessions?*", route => route.fulfill({ json: { sessions: [], total: 0, limit: 200, offset: 0 } }))
    await page.route("**/api/v1/bamboo/settings/provider-instances", route => {
      if (outcome === "changed-readback" && probes.length === 2 && ++postProbeReads >= 2) chat = { ...a, reasoning_effort: "low" }
      return route.fulfill({ json: {
        default_provider_instance_id: divergentCompatibility ? b.provider : chat?.provider ?? a.provider,
        instances, ...(chat ? { defaults: { chat } } : {}), features: { provider_model_ref: true },
      } })
    })
    await page.route("**/api/v1/bamboo/settings/provider-instances/*/probe", route => {
      probes.push({ provider: new URL(route.request().url()).pathname.split("/").at(-2)!, model: route.request().postDataJSON().model })
      return route.fulfill({ json: { status: "ready" } })
    })
    await page.route("**/api/v1/bamboo/config", route => {
      if (route.request().method() !== "POST") return route.fallback()
      writes.push(route.request().postDataJSON().defaults.chat)
      if (writes.length === 1) {
        chat = outcome === "no-commit" ? undefined : outcome === "other-provider" ? b : outcome === "other-effort" ? { ...a, reasoning_effort: "low" } : a
        divergentCompatibility = outcome === "compatibility"
        return route.abort("failed")
      }
      chat = a
      return route.fulfill({ json: {} })
    })
    await page.route("**/api/v1/chat", route => {
      sends.push(route.request().postDataJSON())
      return route.fulfill({ json: { session_id: "all-surface-session", status: "started" } })
    })
    await page.goto(standaloneScenario.entryUrl)
    const editor = page.getByRole("textbox", { name: "消息", exact: true })
    const send = page.getByRole("button", { name: "发送消息", exact: true })
    const draft = "Keep the original unsent draft"
    await editor.fill(draft)
    await expect(send).toBeDisabled()
    await page.getByRole("button", { name: "配置模型", exact: true }).click()
    await page.locator(".provider-defaults").getByRole("combobox").first().click()
    await page.getByRole("option", { name: /provider-a/ }).click()
    const verify = page.getByRole("button", { name: "验证并使用模型", exact: true })
    await verify.click()
    await expect(page.getByRole("alert")).toContainText("无法确认默认模型")
    await expect(verify).toBeEnabled()
    expect(writes).toEqual([a])
    expect(sends).toEqual([])
    await verify.click()
    if (outcome === "same" || outcome === "no-commit") {
      await expect(editor).toHaveText(draft)
      await expect(send).toBeEnabled()
      expect(writes).toEqual(outcome === "same" ? [a] : [a, a])
      await send.click()
      await expect.poll(() => sends.length).toBe(1)
      expect(sends[0]).toMatchObject({ model_ref: a })
    } else {
      await expect(page.getByRole("alert")).toContainText("同一项设置已在别处修改")
      await expect(page.getByRole("button", { name: "仅重新加载对话默认模型" })).toBeVisible()
      expect(writes).toEqual([a])
      expect(sends).toEqual([])
    }
    expect(probes).toEqual([a, a])
    expect(observation.pageErrors).toEqual([])
  })
}
