import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory } from "./support/settingsNavigation.js"

const labels = {
  "en-US": {
    settings: "System Settings", menu: "Menu", permissions: "Permission",
    summary: "Choose a default for new sessions and manage additional rules for tool approvals.",
    newSessions: "Default permissions for new sessions",
    modes: ["Use policy", "Forced only", "Skip prompts"],
    effects: [
      "Use Bamboo’s approval policy, which can ask before dangerous operations.",
      "Skip ordinary approvals. Mandatory confirmations still apply.",
      "Skip all prompts, including mandatory confirmations. Hard denials still apply.",
    ],
    empty: "No additional approval rules. Each session still follows its permission mode and built-in policies.",
    failed: "Could not save. Please try again.",
  },
  "zh-CN": {
    settings: "系统设置", menu: "菜单", permissions: "权限",
    summary: "设置新会话的默认权限，并管理工具调用的附加审批规则。",
    newSessions: "新会话默认权限",
    modes: ["按需确认", "仅强制确认", "不再询问"],
    effects: [
      "沿用 Bamboo 的审批策略。危险操作可能需要确认。",
      "跳过常规审批。强制确认规则仍然生效。",
      "跳过所有审批提示，包括强制确认。硬性拒绝策略仍然生效。",
    ],
    empty: "暂无附加审批规则。每个会话仍遵循自己的权限模式和内置策略。",
    failed: "保存失败，请重试",
  },
} as const

for (const locale of ["en-US", "zh-CN"] as const) {
  test("explains empty approval rules and keeps the confirmed permission mode selected in " + locale, async ({ page }, testInfo) => {
    const text = labels[locale]
    await page.addInitScript((language) => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", language)
    }, locale)
    const observation = await installArtifactRuntime(page, standaloneScenario)
    let policy = { mode: "bypass", revision: 3 }
    let rejectUpdate = true
    const writes: unknown[] = []
    await page.route("**/api/v1/bamboo/permission/ask-rules", (route) =>
      route.fulfill({ json: { rules: [] } }))
    await page.route("**/api/v1/bamboo/permission/default-session-mode", async (route) => {
      if (route.request().method() === "PUT") {
        const update = route.request().postDataJSON()
        writes.push(update)
        expect(update.expected_revision).toBe(policy.revision)
        if (rejectUpdate) return route.fulfill({ status: 400, json: { error: { message: "Fixture rejected update" } } })
        policy = { mode: update.mode, revision: policy.revision + 1 }
      }
      return route.fulfill({ json: policy })
    })

    const openPermissions = async () => {
      const openSettings = page.getByRole("button", { name: text.settings, exact: true })
      await openSettings.waitFor({ state: "attached" })
      const box = await openSettings.boundingBox()
      if (!box || box.x < 0 || box.x + box.width > (page.viewportSize()?.width ?? Infinity)) {
        await page.getByRole("button", { name: text.menu, exact: true }).click()
      }
      await openSettings.click()
      const settings = page.getByRole("main", { name: text.settings, exact: true })
      await selectSettingsCategory(settings, "permissions", text.permissions)
      return settings
    }

    await page.goto(standaloneScenario.entryUrl)
    const settings = await openPermissions()
    await expect(settings.getByText(text.empty, { exact: true })).toBeVisible()
    await expect(settings.getByText(text.summary, { exact: true })).toBeVisible()
    const modes = settings.getByRole("region", { name: text.newSessions, exact: true })
    const defaultMode = modes.getByRole("button", { name: text.modes[0], exact: true })
    const bypass = modes.getByRole("button", { name: text.modes[1], exact: true })
    for (let index = 0; index < text.modes.length; index += 1) {
      const mode = modes.getByRole("button", { name: text.modes[index], exact: true })
      await expect(mode.getByText(text.effects[index], { exact: true })).toBeVisible()
      await expect(mode).toHaveAccessibleDescription(text.effects[index])
      await expect(mode).toHaveAttribute("aria-pressed", index === 1 ? "true" : "false")
    }

    await defaultMode.focus()
    await defaultMode.press("Enter")
    await expect(settings.getByRole("alert")).toHaveText(text.failed)
    await expect(defaultMode).toHaveAttribute("aria-pressed", "false")
    await expect(bypass).toHaveAttribute("aria-pressed", "true")

    rejectUpdate = false
    await defaultMode.click()
    await expect(defaultMode).toHaveAttribute("aria-pressed", "true")
    await expect(bypass).toHaveAttribute("aria-pressed", "false")
    await expect(settings.getByRole("alert")).toHaveCount(0)
    expect(writes).toEqual([
      { mode: "default", expected_revision: 3 },
      { mode: "default", expected_revision: 3 },
    ])

    await page.reload()
    await expect(page.locator("#settings-category")).toHaveValue("permissions")
    await expect(defaultMode).toHaveAttribute("aria-pressed", "true")
    await expect(bypass).toHaveAttribute("aria-pressed", "false")
    await expect(settings.getByText(text.empty, { exact: true })).toBeVisible()
    expect(writes).toHaveLength(2)
    expect(observation.pageErrors).toEqual([])
    await testInfo.attach("Permissions settings", {
      body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
    })
  })
}
