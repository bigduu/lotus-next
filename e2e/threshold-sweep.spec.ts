import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.js"

const sample = {
  provider: "anthropic", model: "claude-sonnet-4-6", windowTokens: 1_000_000, rounds: 340, epochs: 10,
  currentTriggerRatio: 0.8, observedTriggerTokens: 780000,
  candidates: [
    { triggerRatio: 0.4, triggerTokens: 400000, expectedCompactions: 3.1, deltaVsCurrentPercent: -6.2 },
    { triggerRatio: 0.55, triggerTokens: 550000, expectedCompactions: 1.0, deltaVsCurrentPercent: -18.4 },
    { triggerRatio: 0.7, triggerTokens: 700000, expectedCompactions: 0.8, deltaVsCurrentPercent: -17.9 },
    { triggerRatio: 0.8, triggerTokens: 800000, expectedCompactions: 0.3, deltaVsCurrentPercent: 0 },
    { triggerRatio: 0.95, triggerTokens: 950000, expectedCompactions: 0.1, deltaVsCurrentPercent: 7.1 },
  ],
  recommendation: {
    kind: "band", band: { fromRatio: 0.55, toRatio: 0.7 }, bestRatio: 0.55, bestTokens: 550000, savingVsCurrentPercent: 18.4,
  },
}

for (const theme of ["light", "dark"] as const) {
  test(`Settings metrics shows the selected compression estimate in ${theme} mode`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.addInitScript((mode) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
      localStorage.setItem("copilot_ui_theme_v1", mode)
    }, theme)
    await installArtifactRuntime(page, standaloneScenario)
    await page.route("**/api/v1/metrics/**", (route) => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith("/v2/summary")) return route.fulfill({ json: { chat: {}, forward: {}, memory: {}, combined: {} } })
      if (path.endsWith("/usage-breakdown")) return route.fulfill({ json: {
        top_core_tools: [], top_skills: [], top_mcp_tools: [], total_tool_calls: 0, core_tool_calls: 0, skill_load_calls: 0, mcp_calls: 0,
      } })
      if (path.endsWith("/summary")) return route.fallback()
      return route.fulfill({ json: [] })
    })
    const queries: Record<string, string>[] = []
    await page.route("**/api/v1/agent/metrics/compression-threshold-sweep**", (route) => {
      expect(route.request().method()).toBe("GET")
      const range = Object.fromEntries(new URL(route.request().url()).searchParams)
      queries.push(range)
      if (range.startDate === range.endDate) return route.fulfill({ status: 404, json: {} })
      return route.fulfill({ json: {
        scannedAt: range.endDate + "T10:20:00Z", cached: false, range, localUsageLoggingEnabled: true,
        assumptions: { cacheReadMultiplier: 0.1, cacheWriteMultiplier: 2, outputMultiplier: 1, timeAxis: "unavailable" },
        excluded: { callsWithoutEpoch: 0, rowsWithoutWindow: 0 },
        groups: [
          { ...sample, model: "small", rounds: 4, epochs: 1, candidates: [], observedTriggerTokens: null,
            recommendation: { kind: "insufficient_sample", reason: "requires ten rounds, three measured compactions and positive prompt growth" } },
          sample,
        ],
      } })
    })
    await page.goto(standaloneScenario.entryUrl)
    const settingsButton = page.getByRole("button", { name: "系统设置", exact: true })
    const bounds = await settingsButton.boundingBox()
    if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? 0)) {
      await page.getByRole("button", { name: "菜单", exact: true }).click()
    }
    await settingsButton.click()
    const settings = settingsSurface(page)
    await selectSettingsCategory(settings, "metrics", "指标")
    await settings.getByRole("button", { name: "记忆与压缩", exact: true }).click()
    const card = settings.getByRole("region", { name: "压缩阈值", exact: true })
    await expect(card).toContainText("预计可节省 18.4%")
    await expect(card).toContainText("阈值不会自动修改")
    await expect(card.getByRole("columnheader")).toHaveCount(4)
    await settings.getByRole("button", { name: "自定义日期", exact: true }).click()
    const dialog = page.getByRole("dialog")
    const startDate = await dialog.getByLabel("开始日期").inputValue()
    const endDate = await dialog.getByLabel("结束日期").inputValue()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    expect(queries[0]).toEqual({ startDate, endDate })
    const select = card.getByRole("combobox")
    await expect(select.locator("option:checked")).toContainText(sample.model)
    expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await card.scrollIntoViewIfNeeded()
    const path = info.outputPath(`threshold-${theme}.png`)
    await card.screenshot({ path, animations: "disabled" })
    await info.attach("threshold-" + theme, { path, contentType: "image/png" })
    await select.selectOption({ index: 1 })
    await expect(card).toContainText("样本不足")
    await expect(card.getByRole("table")).toHaveCount(0)
    await settings.getByRole("button", { name: "今天", exact: true }).click()
    await expect(card).toContainText("数据源未就绪")
    expect(queries.at(-1)).toEqual({ startDate: endDate, endDate })
    await expect(settings.getByRole("alert")).toHaveCount(0)
  })
}
