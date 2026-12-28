import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.js"

async function openProviders(page: Page) {
  await page.goto(standaloneScenario.entryUrl)
  const settings = page.getByRole("button", { name: "系统设置", exact: true })
  const bounds = await settings.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
    await page.getByRole("button", { name: "菜单", exact: true }).click()
  }
  await settings.click()
  await selectSettingsCategory(settingsSurface(page), "providers", "提供方")
}

async function setup(page: Page, supported: boolean) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const instances = ["first", "second"].map((id) => ({
    id, type: "openai", label: id, enabled: true,
    config: {
      api_key_configured: true, model: "alias", runtime_models: ["alias"], responses_only_models: ["ali*"],
      ...(!supported && id === "first" ? { openai_wire_protocol: "chat_completions" } : {}),
    },
  }))
  const writes: Array<{ label?: string; config: Record<string, unknown> }> = []
  await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapCapabilities: supported ? ["providers.openai_wire_protocol.v1"] : [],
    providerInstancesResponse: {
      default_provider_instance_id: "first", instances,
      defaults: { chat: { provider: "first", model: "alias" } },
      features: { provider_model_ref: true },
    },
  })
  await page.route("**/api/v1/bamboo/settings/provider-instances/*", async (route) => {
    expect(route.request().method()).toBe("PUT")
    const id = route.request().url().split("/").pop()
    const instance = instances.find((item) => item.id === id)!
    const patch = route.request().postDataJSON() as (typeof writes)[number]
    writes.push(patch)
    Object.assign(instance.config, patch.config)
    if (patch.label) instance.label = patch.label
    await route.fulfill({ json: instance })
  })
  await openProviders(page)
  const row = (label: string) => page.locator("li.provider-connection").filter({ hasText: label })
  const edit = (label: string) => row(label).getByRole("button", { name: "编辑", exact: true }).click()
  const selector = page.getByRole("group", { name: "OpenAI 接口" })
  const select = async (name: string) => {
    const button = selector.getByRole("button", { name, exact: true })
    await button.click()
    await expect(button).toHaveAttribute("aria-pressed", "true")
  }
  const patterns = page.getByRole("textbox", { name: /Responses-only/ })
  const save = () => settingsSurface(page).locator('[data-provider-action="connection"]').click()
  return { row, edit, selector, select, patterns, save, writes }
}

test("OpenAI protocol pins survive label edits and keep saved rules inactive until Legacy", async ({ page }, testInfo) => {
  const { row, edit, select, patterns, save, writes } = await setup(page, true)
  for (const [id, name, mode] of [
    ["first", "Chat Completions", "chat_completions"],
    ["second", "Responses", "responses"],
  ]) {
    await expect(row(id)).toContainText("兼容模式")
    await edit(id)
    await expect(patterns).toBeEditable()
    await select(name)
    await expect(patterns).not.toBeEditable()
    await expect(page.getByText(/已固定接口/)).toBeVisible()
    await save()
    await expect(row(id).locator(".connection-row")).toContainText(name)
    expect(writes.at(-1)?.config).toEqual({ openai_wire_protocol: mode })
    await edit(id)
    await page.getByRole("textbox", { name: "名称", exact: true }).fill(id + " updated")
    await save()
    await expect(row(id + " updated")).toContainText(name)
    expect(writes.at(-1)?.config).toEqual({})
  }
  await openProviders(page)
  await expect(row("first updated")).toContainText("Chat Completions")
  await expect(row("second updated")).toContainText("Responses")
  await testInfo.attach("protocols", { body: await page.screenshot(), contentType: "image/png" })
  await edit("first updated")
  await expect(patterns).toHaveValue("ali*")
  await expect(patterns).not.toBeEditable()
  await select("兼容模式（自动选择）")
  await expect(page.getByText(/保存后将重新启用/)).toBeVisible()
  await expect(patterns).toBeEditable()
  await save()
  await expect(row("first updated").locator(".connection-row")).toContainText("兼容模式")
  expect(writes.at(-1)?.config).toEqual({ openai_wire_protocol: "legacy" })
})

test("a reflected pin alone does not confirm protocol support", async ({ page }) => {
  const { row, edit, selector, patterns, save, writes } = await setup(page, false)
  await expect(row("first")).toContainText("协议未确认")
  await expect(row("first")).not.toContainText("Chat Completions")
  await edit("first")
  await expect(selector).toHaveCount(0)
  await expect(page.getByText(/无法确认此 Host/)).toBeVisible()
  await expect(patterns).toHaveValue("ali*")
  await expect(patterns).not.toBeEditable()
  await page.getByRole("textbox", { name: "名称", exact: true }).fill("older")
  await save()
  await expect(row("older")).toContainText("协议未确认")
  expect(writes[0].config).toEqual({})
  await edit("second")
  await expect(selector).toHaveCount(0)
  await expect(patterns).toBeEditable()
  await patterns.fill("foo*, bar")
  await save()
  await expect(row("second").locator(".connection-row")).toBeVisible()
  expect(writes[1].config).toEqual({ responses_only_models: ["foo*", "bar"] })
})

test("only OpenAI offers protocol selection when adding a provider", async ({ page }) => {
  const { selector, select } = await setup(page, true)
  await page.getByRole("button", { name: "新增", exact: true }).click()
  await settingsSurface(page).locator('[data-provider-preset="anthropic"]').click()
  const type = page.getByRole("combobox", { name: "提供方类型", exact: true })
  await expect(selector).toHaveCount(0)
  await type.click()
  await page.getByRole("option", { name: "OpenAI", exact: true }).click()
  await expect(selector).toBeVisible()
  await select("Responses")
  await type.click()
  await page.getByRole("option", { name: "Google Gemini", exact: true }).click()
  await expect(selector).toHaveCount(0)
})
