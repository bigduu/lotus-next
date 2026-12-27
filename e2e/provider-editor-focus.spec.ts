import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory } from "./support/settingsNavigation.js"

const existingName = "Fixture provider"
const otherName = "Another provider"
const instances = [
  { id: "fixture-provider", type: "openai", label: existingName, enabled: true,
    config: { model: "fixture-model", runtime_models: ["fixture-model"] } },
  { id: "other-provider", type: "anthropic", label: otherName, enabled: false,
    config: { runtime_models: [] } },
]

const labels = {
  "en-US": {
    settings: "System Settings", menu: "Menu", provider: "Provider", add: "Add", edit: "Edit", cancel: "Cancel",
    name: "Name", addTitle: "Add provider", editTitle: `Edit “${existingName}”`, preset: /^Vendor preset /,
  },
  "zh-CN": {
    settings: "系统设置", menu: "菜单", provider: "提供方", add: "新增", edit: "编辑", cancel: "取消",
    name: "名称", addTitle: "新增提供方", editTitle: `编辑“${existingName}”`, preset: /^厂商预设 /,
  },
} as const

for (const locale of ["en-US", "zh-CN"] as const) {
  test("restores keyboard focus across the inline provider editor in " + locale, async ({ page }, testInfo) => {
    const text = labels[locale]
    await page.addInitScript((language) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", language)
    }, locale)
    const observation = await installArtifactRuntime(page, standaloneScenario, [], { providerInstancesResponse: {
      default_provider_instance_id: instances[0].id,
      instances,
      defaults: { chat: { provider: instances[0].id, model: "fixture-model" } },
      features: { provider_model_ref: true },
    } })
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
    const row = settings.getByRole("listitem").filter({ hasText: existingName })
    const edit = row.getByRole("button", { name: text.edit, exact: true })
    const unrelatedEdit = settings.getByRole("listitem").filter({ hasText: otherName })
      .getByRole("button", { name: text.edit, exact: true })
    await expect(unrelatedEdit).toBeVisible()

    for (const [trigger, title] of [
      [settings.getByRole("button", { name: text.add, exact: true }), text.addTitle],
      [edit, text.editTitle],
    ] as const) {
      await trigger.focus()
      await page.keyboard.press("Enter")
      if (title === text.addTitle) {
        await expect(settings.locator(".provider-steps h3")).toBeFocused()
        await page.keyboard.press("Tab")
        await expect(settings.locator('[data-provider-preset="custom"]')).toBeFocused()
        await page.keyboard.press("Enter")
      }
      const editor = settings.getByRole("region", { name: title, exact: true })
      const heading = editor.getByRole("heading", { name: title, exact: true })
      await expect(heading).toBeFocused()
      await testInfo.attach(title, {
        body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
      })
      await page.keyboard.press("Tab")
      const firstField = title === text.addTitle
        ? editor.getByRole("button", { name: text.preset })
        : editor.getByRole("textbox", { name: text.name, exact: true })
      await expect(firstField).toBeFocused()

      const cancel = title === text.addTitle
        ? settings.locator(".provider-steps").getByRole("button", { name: text.provider, exact: true })
        : editor.getByRole("button", { name: text.cancel, exact: true })
      await cancel.focus()
      await page.keyboard.press("Enter")
      await expect(editor).toHaveCount(0)
      await expect(trigger).toBeFocused()
      await expect(unrelatedEdit).not.toBeFocused()
    }

    expect(observation.httpRequests.filter(({ method, url }) =>
      method !== "GET" && new URL(url).pathname.startsWith("/api/v1/bamboo/settings/provider-instances"),
    )).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}
