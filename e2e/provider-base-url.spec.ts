import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory } from "./support/settingsNavigation.js"

const labels = {
  "en-US": { settings: "System Settings", menu: "Menu", provider: "Provider", add: "Add", edit: "Edit",
    discard: "Discard changes", baseUrl: "Base URL (optional)",
    invalid: "Enter a valid absolute HTTP or HTTPS URL.",
    unsupported: "Remove the username, password, query parameters, and fragment from the Base URL.",
    rejected: "Could not save the provider. Check the settings and try again." },
  "zh-CN": { settings: "系统设置", menu: "菜单", provider: "提供方", add: "新增", edit: "编辑",
    discard: "放弃更改", baseUrl: "Base URL(可选)",
    invalid: "请输入有效的完整 HTTP 或 HTTPS URL。",
    unsupported: "请移除 Base URL 中的用户名、密码、查询参数及片段。",
    rejected: "未能保存提供方。请检查设置后重试。" },
} as const

const knownRejection = "Bad request: provider base URL must not contain userinfo, query parameters, or a fragment"
const secret = "synthetic-error-detail"
const unknownRejection = "Bad request: provider base URL is invalid " + secret
const localUrl = "http://127.0.0.1:8765/proxy/v1"
const remoteUrl = "https://example.test/custom%20path/v1/"

for (const locale of ["en-US", "zh-CN"] as const) {
  test("reports Provider Base URL validation beside Add and Edit fields in " + locale, async ({ page }, testInfo) => {
    const text = labels[locale]
    await page.addInitScript((language) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", language)
    }, locale)
    const observation = await installArtifactRuntime(page, standaloneScenario, [], {
      providerInstancesResponse: {
        default_provider_instance_id: "fixture-provider",
        instances: [{
          id: "fixture-provider", type: "openai", label: "Fixture provider", enabled: true,
          config: { model: "fixture-model", base_url: localUrl, api_key_configured: true },
        }],
        defaults: { chat: { provider: "fixture-provider", model: "fixture-model" } },
        features: { provider_model_ref: true },
      },
    })
    const writes: { method: string; baseUrl: unknown }[] = []
    let rejection = knownRejection
    await page.route(/\/api\/v1\/bamboo\/settings\/provider-instances(?:\/fixture-provider)?$/, async (route) => {
      const method = route.request().method()
      if (method === "GET") return route.fallback()
      writes.push({ method, baseUrl: route.request().postDataJSON().config.base_url })
      return route.fulfill({ status: 400, json: { error: { type: "api_error", message: rejection } } })
    })

    await page.goto(standaloneScenario.entryUrl)
    const openSettings = page.getByRole("button", { name: text.settings, exact: true })
    await openSettings.waitFor({ state: "attached" })
    const box = await openSettings.boundingBox()
    if (!box || box.x < 0 || box.x + box.width > (page.viewportSize()?.width ?? Infinity)) {
      await page.getByRole("button", { name: text.menu, exact: true }).click()
    }
    await openSettings.click()
    const settings = page.getByRole("main", { name: text.settings, exact: true })
    await selectSettingsCategory(settings, "providers", text.provider)

    for (const mode of ["add", "edit"] as const) {
      await settings.getByRole("button", { name: text[mode], exact: true }).click()
      if (mode === "add") await settings.locator('[data-provider-preset="anthropic"]').click()
      else await settings.locator('[data-provider-action="replace"]').click()
      const baseUrl = settings.getByRole("textbox", { name: text.baseUrl, exact: true })
      if (mode === "edit") await expect(baseUrl).toHaveValue(localUrl)
      const save = settings.locator(mode === "add" ? '[data-provider-action="discover"]' : '[data-provider-action="connection"]')
      const alert = settings.getByRole("alert")
      const key = settings.getByLabel("API Key", { exact: true })
      await key.fill("synthetic-provider-key")
      const before = writes.length

      await baseUrl.fill("not-a-url")
      await save.click()
      await expect(baseUrl).toHaveValue("not-a-url")
      await expect(baseUrl).toHaveAttribute("aria-invalid", "true")
      await expect(baseUrl).toHaveAccessibleDescription(text.invalid)
      await expect(baseUrl).toBeFocused()
      await expect(alert).toHaveText(text.invalid)
      await testInfo.attach(mode + " Provider Base URL error", {
        body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
      })

      await baseUrl.fill(remoteUrl + "?")
      await expect(alert).toHaveCount(0)
      await save.click()
      await expect(baseUrl).toHaveAccessibleDescription(text.unsupported)
      expect(writes).toHaveLength(before)

      const validUrl = mode === "add" ? localUrl : remoteUrl
      rejection = knownRejection
      await baseUrl.fill(validUrl)
      await expect(key).toHaveValue("")
      await key.fill("synthetic-gateway-key")
      await expect(alert).toHaveCount(0)
      await save.click()
      await expect(baseUrl).toHaveAccessibleDescription(text.unsupported)
      await expect(baseUrl).toBeFocused()
      await expect(baseUrl).toHaveValue(validUrl)
      expect(writes).toHaveLength(before + 1)

      rejection = unknownRejection
      await baseUrl.clear()
      await expect(key).toHaveValue("")
      await key.fill("synthetic-default-key")
      await save.click()
      await expect(alert).toHaveText(text.rejected)
      await expect(baseUrl).not.toHaveAttribute("aria-invalid", "true")
      await expect(settings.getByText(secret, { exact: false })).toHaveCount(0)
      await settings.locator(".provider-steps").getByRole("button", { name: text.provider, exact: true }).click()
      await page.getByRole("dialog").getByRole("button", { name: text.discard, exact: true }).click()
    }

    expect(writes).toEqual([
      { method: "POST", baseUrl: localUrl },
      { method: "POST", baseUrl: undefined },
      { method: "PUT", baseUrl: remoteUrl },
      { method: "PUT", baseUrl: null },
    ])
    expect(observation.pageErrors).toEqual([])
    expect(observation.consoleErrors.join(" ")).not.toContain(secret)
  })
}
