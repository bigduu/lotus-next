import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"
import { selectSettingsCategory, settingsSurface } from "../support/settingsNavigation.js"

const server = (id: string, ready = false) => ({
  id, name: id, enabled: ready,
  config: { id, transport: { type: "stdio", command: "fixture-only", args: [], env: {} } },
  runtime: { status: ready ? "ready" : "stopped", tool_count: ready ? 1 : 0 },
})
const syntheticValue = "SYNTHETIC_MCP_IMPORT_VALUE"
const configuration = {
  mcpServers: { incoming: { command: "fixture-only", disabled: true, env: { DEMO: syntheticValue } } },
}

test("MCP replacement rechecks the inventory and confirms only the reviewed configuration", async ({ page, baseURL, isMobile }) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observed = await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { serveStaticFromLocalServer: true })
  const writes: unknown[] = []
  let inventory = [server("existing")]
  await page.route("**/api/v1/mcp/servers", (route) => route.fulfill({ json: { servers: inventory } }))
  await page.route("**/api/v1/mcp/servers/import", (route) => {
    expect(route.request().method()).toBe("POST")
    writes.push(route.request().postDataJSON())
    inventory = [server("incoming", true)]
    return route.fulfill({ json: { mode: "replace", added: 1, updated: 0, removed: 2, server_ids: ["incoming"] } })
  })

  await page.goto(entryUrl)
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = settingsSurface(page)
  await selectSettingsCategory(settings, "mcp", "MCP")
  const trigger = settings.getByRole("button", { name: "导入 JSON", exact: true })
  const dialog = page.getByRole("dialog", { name: "导入 MCP JSON", exact: true })
  const draft = dialog.getByRole("textbox", { name: "MCP JSON 配置", exact: true })
  const submit = dialog.getByRole("button", { name: "导入", exact: true })

  const enable = settings.getByRole("switch", { name: "启用", exact: true })
  await expect(enable).toBeVisible()
  await expect(enable).not.toBeChecked()
  await trigger.click()
  const cancel = dialog.getByRole("button", { name: "取消", exact: true })
  await expect(cancel).toBeFocused()
  await expect(submit).toBeDisabled()
  await draft.fill(JSON.stringify(configuration))
  await cancel.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(draft).toHaveValue("")
  expect(writes).toEqual([])

  await draft.fill(JSON.stringify(configuration))
  const preview = dialog.getByRole("region", { name: "导入预览", exact: true })
  await expect(preview).toContainText("incoming")
  await expect(preview).not.toContainText(syntheticValue)
  await dialog.getByRole("radio", { name: "Replace（替换全部）", exact: true }).check()
  const confirmation = dialog.getByRole("checkbox")
  await expect(submit).toBeDisabled()
  await confirmation.check()
  inventory = [server("existing"), server("newly-discovered")]
  await submit.click()
  await expect(dialog.getByRole("alert")).toContainText("列表已变化")
  await expect(dialog.getByRole("list", { name: "将删除的服务器", exact: true })).toContainText("newly-discovered")
  await expect(confirmation).not.toBeChecked()
  await expect(submit).toBeDisabled()
  expect(writes).toEqual([])

  await confirmation.check()
  await submit.click()
  const result = dialog.getByRole("status", { name: "导入结果", exact: true })
  await expect(result).toContainText("删除 2")
  await expect(result).toContainText("实际服务器列表与运行状态已刷新")
  expect(writes).toEqual([{ ...configuration, mode: "replace" }])
  await dialog.getByRole("button", { name: "完成", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(settings.getByText("incoming", { exact: true })).toBeVisible()
  await expect(settings.getByText("newly-discovered", { exact: true })).toHaveCount(0)
  await expect(settings.getByText("已连接 · 1 工具", { exact: true })).toBeVisible()
  expect(observed.pageErrors).toEqual([])
})

test("enabled MCP without connection history can reconnect and reports only verified runtime state", async ({ page, baseURL, isMobile }) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { serveStaticFromLocalServer: true })
  const idle = { ...server("fixture.desktop"), name: "Desktop automation fixture", enabled: true }
  const writes: string[] = []
  let finish!: () => void
  const pending = new Promise<void>((resolve) => { finish = resolve })
  await page.route("**/api/v1/mcp/servers", (route) => route.fulfill({ json: {
    servers: [idle, server("off"), { ...server("failed"), enabled: true,
      runtime: { status: "error", last_error: "Timeout error: SECRET_FIXTURE_VALUE" } }],
  } }))
  await page.route("**/api/v1/mcp/servers/fixture.desktop/connect", async (route) => {
    writes.push(route.request().method())
    await pending
    idle.runtime = { status: "ready", tool_count: 1 }
    await route.fulfill({ json: { server_id: "fixture.desktop", message: "Connected" } })
  })
  await page.goto(entryUrl)
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = settingsSurface(page)
  await selectSettingsCategory(settings, "mcp", "MCP")
  const row = (name: string) => settings.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) })
  const target = row(idle.name)
  const serverEnabled = target.getByRole("switch", { name: "停用", exact: true })
  await expect(serverEnabled).toBeChecked()
  await expect(target).toContainText("已启用 · 未连接")
  await expect(row("off")).toContainText("已禁用")
  await expect(row("off").getByRole("button", { name: "重新连接" })).toHaveCount(0)
  await expect(row("failed")).toContainText("连接超时")
  await expect(settings).not.toContainText("SECRET_FIXTURE_VALUE")
  expect(await target.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  expect(writes).toEqual([])
  const reconnect = target.getByRole("button", { name: "重新连接" })
  await expect(reconnect).toHaveAccessibleDescription(idle.name)
  await reconnect.click()
  await expect(target).toContainText("连接中")
  await expect(serverEnabled).toBeDisabled()
  await expect.poll(() => writes).toEqual(["POST"])
  finish()
  await expect(target).toContainText("已连接 · 1 工具")
  await expect(serverEnabled).toBeEnabled()
  expect(writes).toEqual(["POST"])
})

test("Skill over MCP selects one server and keeps its choice when paused", async ({ page, baseURL, isMobile }, testInfo) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { serveStaticFromLocalServer: true })
  await page.route("**/api/v1/mcp/servers", (route) => route.fulfill({ json: { servers: [server("docs", true), server("git", true)] } }))
  const mode = { enabled: false, servers: [] as string[] }
  await page.route("**/api/v1/bamboo/config/sections/tools-skills", (route) => {
    if (route.request().method() === "PATCH") Object.assign(mode, route.request().postDataJSON().changes.skills.skill_over_mcp)
    return route.fulfill({ json: { status: "healthy", data: { skills: { skill_over_mcp: mode } } } })
  })
  await page.goto(entryUrl)
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = settingsSurface(page)
  await selectSettingsCategory(settings, "mcp", "MCP")
  const master = settings.getByRole("switch", { name: "Skill over MCP" })
  const docs = settings.getByRole("switch", { name: "通过 Skill 调用 · docs" })
  await expect(master).toHaveAccessibleDescription(/节省 Token.*首次调用可能更慢.*保留各服务器的选择/)
  await expect(docs).toBeDisabled()
  await master.click()
  await docs.click()
  await expect(docs).toBeChecked()
  await expect(settings.getByRole("switch", { name: "通过 Skill 调用 · git" })).not.toBeChecked()
  await master.click()
  await expect(docs).toBeDisabled()
  await expect(docs).toBeChecked()
  await expect(settings.getByText("已选中，开启总开关后生效")).toBeVisible()
  await testInfo.attach("Skill over MCP paused with saved selection", {
    body: await page.screenshot(), contentType: "image/png",
  })
  expect(mode).toEqual({ enabled: false, servers: ["docs"] })
  await master.click()
  await expect(docs).toBeEnabled()
  await expect(docs).toBeChecked()
  await expect(settings.getByText("已选中，开启总开关后生效")).toHaveCount(0)
})
