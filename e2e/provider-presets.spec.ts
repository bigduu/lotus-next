import { expect, test, type Locator, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory } from "./support/settingsNavigation.js"

const labels = {
  "en-US": {
    settings: "System Settings", menu: "Menu", provider: "Provider", add: "Add",
    preset: "Vendor preset", name: "Name", type: "Provider type", baseUrl: "Base URL (optional)",
    hint: "provider type and Base URL",
    anthropic: "DeepSeek (Anthropic protocol)",
  },
  "zh-CN": {
    settings: "系统设置", menu: "菜单", provider: "提供方", add: "新增",
    preset: "厂商预设", name: "名称", type: "提供方类型", baseUrl: "Base URL(可选)",
    hint: "提供方类型和 Base URL",
    anthropic: "DeepSeek (Anthropic 协议)",
  },
} as const

async function choosePreset(
  page: Page, trigger: Locator, label: string, hasTouch: boolean,
) {
  const listbox = page.getByRole("listbox")
  const option = listbox.getByRole("option", { name: label, exact: true })
  if (hasTouch) {
    await trigger.tap()
    await option.tap()
  } else {
    await trigger.click()
    await option.click()
  }
  await expect(listbox).toBeHidden()
  await expect(trigger).toHaveText(label)
}

for (const locale of ["en-US", "zh-CN"] as const) {
  test("provider presets refresh suggested names and preserve entered names in " + locale, async ({ page }, testInfo) => {
    const text = labels[locale]
    const hasTouch = testInfo.project.use.hasTouch === true
    await page.addInitScript((language) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", language)
    }, locale)
    const observation = await installArtifactRuntime(page, standaloneScenario)
    const providerWrites = () => observation.httpRequests.filter(({ method, url }) =>
      method !== "GET" && new URL(url).pathname.startsWith("/api/v1/bamboo/settings/provider-instances"),
    )

    await page.goto(standaloneScenario.entryUrl)
    const openSettings = page.getByRole("button", { name: text.settings, exact: true })
    await openSettings.waitFor({ state: "attached" })
    const bounds = await openSettings.boundingBox()
    if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
      await page.getByRole("button", { name: text.menu, exact: true }).click()
    }
    await openSettings.click()
    const settings = page.getByRole("main", { name: text.settings, exact: true })
    await selectSettingsCategory(settings, "providers", text.provider)
    await settings.getByRole("button", { name: text.add, exact: true }).click()

    await settings.locator('[data-provider-preset="anthropic"]').click()
    const preset = settings.getByRole("button", { name: new RegExp("^" + text.preset + " ") })
    const name = settings.getByRole("textbox", { name: text.name, exact: true })
    const providerType = settings.getByRole("combobox", { name: text.type, exact: true })
    const baseUrl = settings.getByRole("textbox", { name: text.baseUrl, exact: true })

    await expect(preset).toHaveAccessibleDescription(new RegExp(text.hint))
    await choosePreset(page, preset, "DeepSeek", hasTouch)
    await expect(name).toHaveValue("DeepSeek")
    await expect(baseUrl).toHaveValue("https://api.deepseek.com/v1")

    if (hasTouch) {
      await choosePreset(page, preset, "Kimi (Moonshot)", hasTouch)
    } else {
      await preset.press("k")
      await expect(preset).toHaveText("Kimi (Moonshot)")
    }
    await expect(providerType).toHaveText("OpenAI")
    await expect(baseUrl).toHaveValue("https://api.moonshot.cn/v1")
    expect(providerWrites()).toEqual([])
    await expect(name).toHaveValue("Kimi (Moonshot)")
    await testInfo.attach("Kimi provider preset", {
      body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
    })

    // A manually entered name can match the previous suggestion.
    await name.fill("My provider")
    await name.fill("Kimi (Moonshot)")
    await choosePreset(page, preset, text.anthropic, hasTouch)
    await expect(name).toHaveValue("Kimi (Moonshot)")
    await expect(providerType).toHaveText("Anthropic")
    await expect(baseUrl).toHaveValue("https://api.deepseek.com/anthropic")

    await name.clear()
    await choosePreset(page, preset, "DeepSeek", hasTouch)
    await expect(name).toHaveValue("DeepSeek")
    await expect(providerType).toHaveText("OpenAI")
    await expect(baseUrl).toHaveValue("https://api.deepseek.com/v1")
    expect(providerWrites()).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}
