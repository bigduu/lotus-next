import { expect, test } from "@playwright/test"
import type { ModelLimitOverride } from "../../src/shared/types/systemConfig"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"
import { selectSettingsCategory } from "../support/settingsNavigation"

const labelsByLocale = {
  "en-US": {
    menu: "Menu", settings: "System Settings", general: "General", provider: "Provider", limits: "Context & pricing", discard: "Discard changes",
    add: "Add model", pattern: "Model pattern", required: "Model pattern is required",
    context: "context window", margin: "safety margin (tokens)", marginHeading: "Safety margin (tokens)",
    save: "Save", saved: "Saved", draft: "Unsaved draft", overridden: "Overridden",
    configured: "Current output limit 8K · Settings", reported: "Current output limit 16K · Model",
    both: "Current output limit 8K · Model and settings", unknown: "Output limit unknown",
    unverified: "Saved, window unverified", effective: "Effective window", current: "Current effective window",
  },
  "zh-CN": {
    menu: "菜单", settings: "系统设置", general: "通用", provider: "提供方", limits: "上下文与价格", discard: "放弃更改",
    add: "新增模型", pattern: "模型匹配串", required: "模型匹配串不能为空",
    context: "对话容量", margin: "预留空间（Token）", marginHeading: "预留空间（Token）",
    save: "保存", saved: "已保存", draft: "未保存的草稿", overridden: "已覆盖",
    configured: "当前输出上限 8K · 设置", reported: "当前输出上限 16K · 模型",
    both: "当前输出上限 8K · 模型和设置", unknown: "输出上限未知",
    unverified: "已保存，容量待确认", effective: "实际容量", current: "当前容量",
  },
} as const

for (const locale of ["en-US", "zh-CN"] as const) {
  test("Model Limits separates drafts from Bamboo-verified limits (" + locale + ")", async ({ page, baseURL, isMobile }, testInfo) => {
    const labels = labelsByLocale[locale]
    const entryUrl = new URL("/", baseURL).href
    await page.addInitScript((language) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", language)
    }, locale)
    const observation = await installArtifactRuntime(page, {
      ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
    }, [], { serveStaticFromLocalServer: true })
    const original: ModelLimitOverride = {
      model_pattern: "fixture-existing", max_context_tokens: 96_000, max_output_tokens: 8_000,
    }
    const added: ModelLimitOverride = {
      model_pattern: "fixture-model", max_context_tokens: 128_000, max_output_tokens: null, safety_margin: 2_500,
    }
    let persisted = [original]
    let verifyNewWindow = false
    let legacyHost = false
    let wrongProvider = false
    const saves: ModelLimitOverride[][] = []
    const lookups: string[][] = []
    await page.route("**/api/v1/bamboo/config/sections/model-limits", async (route) => {
      if (route.request().method() === "PATCH") {
        const { base, changes } = route.request().postDataJSON()
        expect(base).toEqual(persisted)
        persisted = changes
        saves.push(persisted)
      } else {
        expect(route.request().method()).toBe("GET")
      }
      return route.fulfill({ json: { revision: saves.length, data: persisted } })
    })
    await page.route("**/api/v1/bamboo/model-limits/defaults", (route) => route.fulfill({
      json: { model_limits: [{ max_context_tokens: 475_000, max_output_tokens: null, safety_margin: 4_750 }] },
    }))
    await page.route("**/api/v1/bamboo/model-limits/effective", async (route) => {
      const { models } = route.request().postDataJSON() as { models: { model: string; provider?: string }[] }
      lookups.push(models.map(({ model }) => model))
      return route.fulfill({
        json: {
          model_windows: models.map(({ model, provider }) => {
            const limit = persisted.find(({ model_pattern }) => model_pattern === model)
            if (!limit || (model === added.model_pattern && !verifyNewWindow)) return null
            return {
              provider: wrongProvider ? "previous-provider" : provider ?? "fixture-provider",
              ...(!legacyHost && (model === original.model_pattern
                ? { max_output_tokens: 8_000, output_limit_source: provider ? "both" : "configured" }
                : provider === "unknown-provider"
                  ? { max_output_tokens: null, output_limit_source: "unknown" }
                  : { max_output_tokens: 16_000, output_limit_source: "reported" })),
              max_context_tokens: Math.min(limit.max_context_tokens, model === original.model_pattern ? 72_000 : 112_000),
              uses_context_fallback: false,
            }
          }),
        },
      })
    })

    const settings = page.getByRole("main", { name: labels.settings, exact: true })
    const openLimits = async () => {
      if (!(await settings.isVisible())) {
        if (isMobile) await page.getByRole("button", { name: labels.menu, exact: true }).click()
        await page.getByRole("button", { name: labels.settings, exact: true }).click()
      }
      await selectSettingsCategory(settings, "providers", labels.provider)
      await settings.getByRole("button", { name: labels.limits, exact: true }).click()
    }
    await page.goto(entryUrl)
    await openLimits()
    const panel = settings.locator("[data-settings-model-limits]")
    const existing = panel.getByRole("listitem").filter({
      has: page.getByRole("combobox", { name: original.model_pattern + " " + labels.context, exact: true }),
    })
    await expect(existing.getByText(labels.effective + " 72K", { exact: true })).toBeVisible()
    await expect(existing.getByText(labels.configured, { exact: true })).toBeVisible()
    await expect(existing.getByText("fixture-provider", { exact: true })).toBeVisible()
    await expect(existing.getByText(labels.overridden, { exact: true })).toBeVisible()

    const add = panel.getByRole("button", { name: labels.add, exact: true })
    const save = panel.getByRole("button", { name: labels.save, exact: true })
    await add.click()
    const draft = panel.getByRole("listitem").last()
    const model = draft.getByRole("combobox", { name: labels.pattern, exact: true })
    await expect(model).toHaveValue("")
    await expect(draft.getByText(labels.overridden, { exact: true })).toHaveCount(0, { timeout: 1000 })
    const draftStatus = draft.getByText(labels.draft, { exact: true })
    await expect(draftStatus).toBeInViewport()
    await expect(model).toHaveAccessibleDescription(labels.required)
    await expect(draft.getByText(labels.marginHeading, { exact: true })).toBeVisible()
    await testInfo.attach("model-limit-draft-" + locale, {
      body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
    })
    await save.click()
    await expect(panel.getByRole("alert")).toHaveText(labels.required)
    expect(saves).toEqual([])

    const choose = async () => {
      await model.click()
      await page.getByRole("option", { name: added.model_pattern, exact: true }).click()
      await expect(model).toHaveValue(added.model_pattern)
    }
    await choose()
    await expect(draftStatus).toBeVisible()
    expect(lookups.flat()).not.toContain(added.model_pattern)
    const editedContext = existing.getByRole("combobox", {
      name: original.model_pattern + " " + labels.context, exact: true,
    })
    await editedContext.fill("88K")
    await expect(editedContext).toHaveAttribute("aria-expanded", "false")
    await expect(existing.getByText(labels.draft, { exact: true })).toBeVisible()
    await expect(existing.getByText(labels.current + " 72K", { exact: true })).toBeVisible()
    await expect(existing.getByText(labels.configured, { exact: true })).toBeVisible()
    await selectSettingsCategory(settings, "general", labels.general)
    await page.getByRole("dialog").getByRole("button", { name: labels.discard, exact: true }).click()
    await openLimits()
    await expect(panel.getByRole("listitem")).toHaveCount(1)
    await expect(editedContext).toHaveValue("96K")
    await expect(existing.getByText(labels.overridden, { exact: true })).toBeVisible()
    expect(saves).toEqual([])

    await add.click()
    await choose()
    const context = draft.getByRole("combobox", { name: added.model_pattern + " " + labels.context, exact: true })
    await context.fill("128K")
    await expect(context).toHaveAttribute("aria-expanded", "false")
    const margin = draft.getByRole("textbox", { name: added.model_pattern + " " + labels.margin, exact: true })
    await margin.fill("2500")
    await save.click()
    await expect(panel.getByRole("status")).toHaveText(labels.saved)
    expect(saves).toEqual([[original, added]])
    await expect(draft.getByText(labels.unverified, { exact: true })).toBeVisible()
    await expect(draft.locator("[data-output-limit]")).toHaveCount(0)
    await expect(draft.getByText(labels.overridden, { exact: true })).toHaveCount(0)

    verifyNewWindow = true
    await page.reload()
    await expect(page.locator("#settings-category")).toHaveValue("model-limits")
    await expect(draft.getByText(labels.overridden, { exact: true })).toBeVisible()
    const effective = draft.getByText(labels.effective + " 112K", { exact: true })
    await expect(effective).toBeVisible()
    await expect(draft.getByText(labels.reported, { exact: true })).toBeVisible()
    expect(await panel.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await expect(context).toHaveValue("128K")
    await expect(margin).toHaveValue("2500")
    await effective.scrollIntoViewIfNeeded()
    await testInfo.attach("model-limit-effective-" + locale, {
      body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
    })
    expect(saves).toEqual([[original, added]])
    // A new acknowledged provider for the same alias must replace the old explanation.
    await page.evaluate(([first, second]) => {
      localStorage.setItem("zenith.usedModels.v1", JSON.stringify([first, second]))
      localStorage.setItem("zenith.usedModelProviders.v1", JSON.stringify({
        [first]: "second-provider", [second]: "unknown-provider",
      }))
    }, [original.model_pattern, added.model_pattern])
    await page.reload()
    await expect(existing.getByText(labels.both, { exact: true })).toBeVisible()
    await expect(existing.getByText("second-provider", { exact: true })).toBeVisible()
    await expect(draft.getByText(labels.unknown, { exact: true })).toBeVisible()
    await expect(draft.getByText(labels.reported, { exact: true })).toHaveCount(0)

    wrongProvider = true
    await page.reload()
    await expect(existing.getByText(labels.unverified, { exact: true })).toBeVisible()
    await expect(panel.locator("[data-output-limit]")).toHaveCount(0)

    wrongProvider = false
    legacyHost = true
    await page.reload()
    await expect(effective).toBeVisible()
    await expect(panel.locator("[data-output-limit]")).toHaveCount(0)
    expect(saves).toEqual([[original, added]])
    expect(observation.pageErrors).toEqual([])
    expect(observation.errorResponses).toEqual([])
  })
}
