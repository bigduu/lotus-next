import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { settingsSurface } from "./support/settingsNavigation.ts"

test("an owner can share a manually installed MiniLM model and edit retrieval settings", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    if (!localStorage.getItem("lotus_experience_mode_v1")) localStorage.setItem("lotus_experience_mode_v1", "simple")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const defaults = { min_recent_user_turns: 4, fallback_strategy: "summary" }
  const enabled = { adaptive_remaining_rounds: 5, semantic_recovery: true }
  const context = (fields: object) => ({ context_management: { strategy: "retrieval_window", retrieval_window: fields } })
  let writes = 0
  let installs = 0
  let ready = false
  await page.route("**/api/v1/bamboo/config", route =>
    route.fulfill({ json: context(writes === 1 ? { ...defaults, ...enabled } : defaults) }))
  await page.route("**/api/v1/bamboo/config/sections/core", route => {
    expect(route.request().method()).toBe("PATCH")
    expect(route.request().postDataJSON()).toEqual(writes === 0 ? {
      base: context({ adaptive_remaining_rounds: null, semantic_recovery: null }), changes: context(enabled),
    } : {
      base: context(enabled), changes: context({ adaptive_remaining_rounds: null, semantic_recovery: false }),
    })
    return route.fulfill({ json: { data: {}, revision: ++writes } })
  })
  await page.route("**/api/v1/plugins", route => route.fulfill({ json: { plugins: [] } }))
  await page.route("**/api/v1/mcp/servers", route => route.fulfill({ json: { servers: [] } }))
  await page.route("**/api/v1/plugins/publishers", route => route.fulfill({ json: {
    publisher_mode: "follow_defaults", expected_revision: 1, enforcement: "strict", custom_key_count: 0,
    publishers: [{ id: "nova", trusted: true, revoked: false,
      key: { label: "Nova", algorithm: "ed25519", public_key: "a".repeat(64) } }],
  } }))
  const total_bytes = 45053742
  await page.route("**/api/v1/plugins/models/minilm/install", route => {
    expect(route.request().method()).toBe("POST")
    expect(route.request().postData()).toBeFalsy()
    installs++
    return route.fulfill({ json: { status: "downloading", received_bytes: 17500000, total_bytes } })
  })
  await page.route("**/api/v1/plugins/models/minilm", route => {
    expect(route.request().method()).toBe("GET")
    const status = ready ? "ready" : installs ? "downloading" : "missing"
    return route.fulfill({ json: { status, received_bytes: ready ? total_bytes : installs ? 17500000 : 0, total_bytes } })
  })
  await page.goto(standaloneScenario.entryUrl + "#settings/plugins")
  const settings = settingsSurface(page)
  await settings.getByRole("tab", { name: "本地模型" }).click()
  await expect(settings.getByText("尚未下载")).toBeVisible()
  expect(installs).toBe(0)
  await settings.getByRole("button", { name: "下载模型" }).click()
  await expect(settings.getByRole("progressbar")).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("model.png") })
  ready = true
  await expect(settings.getByText("模型已就绪")).toBeVisible()
  const search = settings.getByRole("textbox", { name: "搜索设置" })
  await search.fill("语义恢复")
  await settings.getByRole("button", { name: /切换到高级模式.*系统/ }).click()
  const section = settings.getByRole("region", { name: "上下文管理" })
  const adaptive = section.getByLabel("自适应检索窗口", { exact: true })
  const semantic = section.getByLabel("语义恢复", { exact: true })
  const save = section.getByRole("button", { name: "保存", exact: true })
  await expect(semantic).toBeDisabled()
  await adaptive.click()
  await section.getByRole("spinbutton").fill("5")
  await semantic.click()
  await save.click()
  await expect(save).toBeDisabled()
  await expect(section.getByText(/已保存/)).toBeVisible()
  await section.evaluate(node => { node.scrollIntoView({ block: "center" }); window.scrollTo(0, 0) })
  await page.screenshot({ path: testInfo.outputPath("context.png") })
  await page.reload()
  await expect(semantic).toBeChecked()
  await expect(section.getByRole("spinbutton")).toHaveValue("5")
  await adaptive.click()
  await save.click()
  await expect(section.getByText(/已保存/)).toBeVisible()
  await expect(semantic).not.toBeChecked()
  await expect(adaptive).not.toBeChecked()
  expect(installs).toBe(1)
  expect(writes).toBe(2)
  expect(observation.pageErrors).toEqual([])
})
