import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test("Model settings keep provider metadata, reference prices and saved windows distinct", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    providerInstancesResponse: {
      default_provider_instance_id: "relay", features: { provider_model_ref: true },
      instances: ["relay", "other"].map(id => ({
        id, label: id, type: "openai", enabled: true,
        config: { base_url: "https://relay.test", runtime_models: ["alias"], api_key_configured: true },
      })),
      defaults: { chat: { provider: "relay", model: "alias" } },
    },
  })
  await page.route("**/api/v1/bamboo/provider-catalog", route => route.fulfill({ json: {
    providers: [], models: ["other", "relay"].map(provider => ({
      reference: { provider, model: "alias" }, display_name: "alias", provider_display_name: provider,
      capabilities: { supports_tools: true, supports_vision: false, supports_reasoning: false,
        max_context_tokens: 200000, max_input_tokens: provider === "relay" ? 128000 : 16000 },
    })),
  } }))
  const existing = { model_pattern: "preserved", max_context_tokens: 64000, safety_margin: null }
  let saved = [existing]
  let writes = 0
  await page.route("**/api/v1/bamboo/model-limits/defaults", route => route.fulfill({
    json: { model_limits: [{ max_context_tokens: 475000, max_output_tokens: null, safety_margin: 4750 }] },
  }))
  await page.route("**/api/v1/bamboo/config/sections/model-limits", route => {
    if (route.request().method() === "PATCH") {
      const { base, changes } = route.request().postDataJSON()
      expect(base).toEqual(saved)
      saved = changes
      writes++
    }
    return route.fulfill({ json: { data: saved, revision: writes } })
  })
  await page.route("**/api/v1/bamboo/model-limits/effective", route => {
    expect(route.request().postDataJSON().models).toEqual([{ model: "alias", provider: "relay" }])
    return route.fulfill({ json: {
      model_windows: [{ provider: "relay", max_context_tokens: writes ? 96000 : 200000, uses_context_fallback: false }],
    } })
  })
  const catalogRequests: string[] = []
  const publicCatalog = { demo: {
    id: "demo", models: { example: { id: "example", limit: { context: 300000, output: 32000 },
      cost: { input: 0, output: 1.5, tiers: [{ tier: { type: "context", size: 100000 }, output: 3 }] } } },
  } }
  await page.route("https://models.dev/**", async route => {
    const request = route.request()
    catalogRequests.push(request.url())
    expect(request.url()).toBe("https://models.dev/api.json")
    expect(request.method()).toBe("GET")
    const headers = await request.allHeaders()
    for (const key of ["authorization", "cookie", "referer", "x-api-key"]) expect(headers[key]).toBeUndefined()
    if (catalogRequests.length > 1) return route.abort("failed")
    return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, json: publicCatalog })
  })
  await page.goto(standaloneScenario.entryUrl + "#settings/providers")
  await page.locator('[data-provider-models="relay"]').click()
  await page.locator(".model-rate-link").click()
  const dialog = page.getByRole("dialog")
  const card = dialog.locator("[data-model-reference]")
  await expect(card.locator('[data-limit-source="upstream"]')).toContainText("128K")
  await expect(card).toContainText("200K")
  await expect(card).toContainText("未精确匹配")
  await expect(dialog.getByRole("button", { name: "全部恢复默认" })).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "新增模型" })).toHaveCount(0)
  await expect(dialog.locator(".limit-row")).toHaveCount(1)
  await expect(dialog).not.toContainText("preserved")
  expect(catalogRequests).toHaveLength(0)
  const refresh = card.getByRole("button", { name: "更新价格" })
  await refresh.click()
  await expect(card).toContainText("已更新")
  await card.getByLabel("参考厂商").selectOption("demo")
  const model = card.getByRole("combobox", { name: "参考模型", exact: true })
  await model.selectOption("example")
  await expect(model).toHaveValue("example")
  await expect(card).toContainText("$0")
  await expect(card).toContainText("$1.5")
  await expect(card).toContainText("—")
  await card.locator("summary").click()
  await expect(card.getByText("$3", { exact: true })).toBeVisible()
  await refresh.click()
  await expect(card).toContainText("更新失败")
  const file = card.locator('input[type="file"]')
  await file.setInputFiles({ name: "broken.json", mimeType: "application/json", buffer: Buffer.from("{}") })
  await expect(card).toContainText("无法读取模型目录")
  await expect(card).toContainText("$1.5")
  publicCatalog.demo.models.example.cost.output = 2
  await file.setInputFiles({ name: "api.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(publicCatalog)) })
  await expect(card).toContainText("本地导入")
  await expect(card.getByText("$2", { exact: true })).toBeVisible()
  expect(catalogRequests).toHaveLength(2)
  await expect(card.locator('[data-limit-source="upstream"]')).toContainText("128K")
  await card.getByRole("button", { name: "填入参考上限" }).click()
  await expect(dialog.getByRole("combobox", { name: "alias 对话容量" })).toHaveValue("128K")
  await expect(dialog.getByRole("combobox", { name: "alias 单次回复上限" })).toHaveValue("32K")
  expect(writes).toBe(0)
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "继续编辑", exact: true }).click()
  await dialog.getByRole("button", { name: "保存", exact: true }).click()
  await expect(dialog).toContainText("实际容量 96K")
  expect(saved).toEqual([existing, { model_pattern: "alias", max_context_tokens: 128000, max_output_tokens: 32000 }])
  expect(writes).toBe(1)
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await dialog.getByRole("button", { name: "关闭", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator(".model-rate-link")).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})
