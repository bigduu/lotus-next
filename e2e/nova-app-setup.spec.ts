import { expect, test, type Page } from "@playwright/test"
import { selectSettingsCategory } from "./support/settingsNavigation.ts"
import type { NovaAppSetupReport } from "../src/services/plugin/types.js"
import { officialSource } from "../src/lib/settings/officialPlugins.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

// Built frontend and fixture HTTP responses only. This does not install a
// native app, sign an executable, restart MCP, or validate macOS permissions.
const setup = (installed = false): NovaAppSetupReport => ({
  plugin_id: "nova", host: { os: "macos", arch: "aarch64", supported: true, reason: null },
  connector: { state: "verified", version: "0.3.1", reason: null }, capability: { supported: true, reason: null },
  app: installed ? { success: true, state: "installed", message: "Fixture app found", next_action: "Open and grant permissions",
    path: "/Applications/Nova.app", version: "0.3.1", signing: "ad_hoc", development: true, connector_compatible: true }
    : { success: true, state: "missing", message: "Fixture app missing", next_action: "Explicit install" },
  install: { available: !installed, reason: installed ? "app_not_missing" : null },
  artifact: { artifact_id: "fixture-reviewed-app", version: "0.3.1", url: "https://fixture.invalid/app.zip", sha256: "a".repeat(64), signing: "ad_hoc", install_mode: "local_ad_hoc", development: true },
  manual_guidance: "Open Nova.app and grant permissions manually", desktop_server_id: "nova", desktop_readiness: "not_tested",
})
const plugin = { id: "nova", name: "Nova Desktop Automation", version: "0.3.1", status: "installed", source: officialSource("nova", "0.3.1")!, registered: { mcp_server_ids: ["nova", "nova-chrome-devtools"] } }
const server = (id: string, enabled: boolean) => ({
  id, name: id === "nova" ? "Nova Desktop Automation" : "Chrome sidecar", enabled,
  config: { id, enabled, transport: { type: "stdio", command: "/fixture/nova", args: ["mcp"], env: {} } },
  runtime: { status: "stopped", tool_count: 0 },
})
async function openPlugins(page: Page) {
  const settings = page.getByRole("button", { name: /^(?:系统设置|System Settings)$/ })
  const bounds = await settings.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) await page.getByRole("button", { name: /^(?:菜单|Menu)$/ }).click()
  await settings.click()
  const categories = page.locator("#settings-category")
  await categories.waitFor({ state: "attached" })
  if (await categories.isVisible()) await categories.selectOption("plugins")
  else await page.getByRole("button", { name: /^(?:应用管理|Apps)$/ }).click()
}
async function manageNova(page: Page) {
  const discover = page.getByRole("article", { name: "Nova", exact: true })
  await expect(discover.getByRole("button")).toHaveCount(1)
  await discover.getByRole("button", { name: /管理 Nova|Manage Nova/ }).click()
  const card = page.getByRole("listitem", { name: "Nova", exact: true })
  await expect(card).toBeFocused()
  return card
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    if (!localStorage.getItem("lotus_ui_locale_v1")) localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("copilot_ui_theme_v1", "light")
  })
})

for (const [locale, idle, stopped] of [["zh-CN", "已启用 · 未连接", "已停止"], ["en-US", "Enabled · Not connected", "Stopped"]] as const) {
  test(`Nova migration guidance survives reopening Apps (${locale})`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem("lotus_ui_locale_v1", value), locale)
    await installArtifactRuntime(page, standaloneScenario)
    const version = "0.3.8"
    const source = { type: "url", url: "https://github.com/bigduu/Nova/releases/download/v0.3.8/nova-plugin-v0.3.8.tar.gz" }
    const writes: string[] = []
    await page.route("**/api/v1/plugins**", route => {
      const request = route.request()
      if (request.method() !== "GET") writes.push(request.url())
      const path = new URL(request.url()).pathname
      if (path.endsWith("/official/nova/release")) return route.fulfill({ json: { id: "nova", version: "0.3.9" } })
      if (path.endsWith("/nova/app")) return route.fulfill({ json: {
        ...setup(), app: null, desktop_server_id: null, artifact: null,
        connector: { version, state: "unverified", reason: "unverified_install", migration_block: "nova_registration_unverified" },
        capability: { supported: false, reason: "unverified_install" }, install: { available: false, reason: "unverified_install" },
      } })
      if (path.endsWith("/plugins")) return route.fulfill({ json: { plugins: [{ ...plugin, version, source }] } })
      return route.fulfill({ status: 404, json: {} })
    })
    for (let visit = 0; visit < 2; visit++) {
      await page.goto(standaloneScenario.entryUrl)
      await expect(page.locator("#lotus-message-input")).toBeVisible()
      await openPlugins(page)
      const card = await manageNova(page)
      await expect(card.getByText(/无法验证 Nova 的原始注册信息|Cannot verify the original Nova registration/)).toBeVisible()
      await expect(card.getByRole("button", { name: /^(更新|Update)$/ })).toBeDisabled()
      await expect(card.getByRole("button", { name: /^(移除|Remove)$/ })).toBeEnabled()
    }
    expect(writes).toEqual([])
  })

  test(`Apps and MCP distinguish idle and stopped Nova connections (${locale})`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem("lotus_ui_locale_v1", value), locale)
    await installArtifactRuntime(page, standaloneScenario)
    const previous = server("nova-chrome-devtools", true)
    const servers = [server("nova", true), {
      ...previous, runtime: { ...previous.runtime, disconnected_at: "2026-12-12T12:00:00Z" },
    }]
    const writes: string[] = []
    await page.route("**/api/v1/plugins**", route => {
      if (route.request().method() !== "GET") writes.push(route.request().url())
      if (route.request().url().endsWith("/nova/app")) return route.fulfill({ json: setup() })
      if (route.request().url().endsWith("/jiandu/setup")) return route.fulfill({ status: 404, json: {} })
      return route.fulfill({ json: { plugins: [plugin] } })
    })
    await page.route("**/api/v1/mcp/servers**", route => {
      if (route.request().method() !== "GET") writes.push(route.request().url())
      return route.fulfill({ json: { servers } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.locator("#lotus-message-input")).toBeVisible()
    await openPlugins(page)
    const card = await manageNova(page)
    for (const [record, label] of [[servers[0], idle], [servers[1], stopped]] as const) {
      const row = card.getByText(record.name, { exact: true }).locator("..")
      await expect(row.getByRole("switch")).toBeChecked()
      await expect(row.locator('[data-slot="badge"]')).toHaveText(label)
    }
    await selectSettingsCategory(page.getByRole("main", { name: /^(系统设置|System Settings)$/ }), "mcp", "MCP")
    await expect(page.locator('[data-server-id="nova"] .mcp-state')).toHaveText(idle)
    await expect(page.locator('[data-server-id="nova-chrome-devtools"] .mcp-state')).toHaveText(stopped)
    expect(writes).toEqual([])
  })
}

for (const [locale, label] of [["zh-CN", "安装 Nova.app（本地 ad-hoc）"], ["en-US", "Install Nova.app (local ad-hoc)"]]) {
  test(`Nova setup keeps the entire localized action inside its panel (${locale})`, async ({ page }, info) => {
    await page.addInitScript(value => localStorage.setItem("lotus_ui_locale_v1", value), locale)
    if (info.project.name === "phone-chromium") await page.setViewportSize({ width: 320, height: 740 })
    await installArtifactRuntime(page, standaloneScenario)
    const report = setup()
    report.artifact = null
    report.install = { available: false, reason: "artifact_unavailable" }
    await page.route("**/api/v1/plugins**", route => {
      if (route.request().url().endsWith("/nova/app")) return route.fulfill({ json: report })
      if (route.request().url().endsWith("/jiandu/setup")) return route.fulfill({ status: 404, json: { error: "Not Found" } })
      return route.fulfill({ json: { plugins: [plugin] } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.locator("#lotus-message-input")).toBeVisible()
    await openPlugins(page)
    const card = await manageNova(page)
    const install = card.getByRole("button", { name: label, exact: true })
    await expect(install).toBeDisabled()
    await install.scrollIntoViewIfNeeded()
    await info.attach(`nova-action-${locale}-${info.project.name}`, {
      body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
    })
    const bounds = await install.evaluate(button => {
      const action = button.getBoundingClientRect()
      const row = button.parentElement!.getBoundingClientRect()
      return { left: action.left - row.left, right: row.right - action.right,
        overflowX: button.scrollWidth - button.clientWidth, overflowY: button.scrollHeight - button.clientHeight }
    })
    expect(bounds.left).toBeGreaterThanOrEqual(-1)
    expect(bounds.right).toBeGreaterThanOrEqual(-1)
    expect(bounds.overflowX).toBeLessThanOrEqual(1)
    expect(bounds.overflowY).toBeLessThanOrEqual(1)
  })
}

for (const [locale, label, guidance, running, confirmed] of [
  ["zh-CN", "更新 Nova.app", "请先退出 Nova.app", "仍在运行", "已检测到 Nova.app"],
  ["en-US", "Update Nova.app", "Quit Nova.app before updating", "Nova.app is running", "Nova.app was found"],
]) {
  test(`Nova.app shows both versions, retries only by explicit choice and recovers a lost response (${locale})`, async ({ page }, info) => {
    await page.addInitScript(value => localStorage.setItem("lotus_ui_locale_v1", value), locale)
    if (info.project.name === "phone-chromium") await page.setViewportSize({ width: 320, height: 740 })
    const observation = await installArtifactRuntime(page, standaloneScenario)
    let report = setup(true)
    report.app = { ...report.app!, version: "0.3.0", connector_compatible: false }
    report.update = { available: true, reason: null }
    let reads = 0
    const posts: { path: string; body: unknown; afterReads: number }[] = []
    await page.route("**/api/v1/plugins**", async route => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith("/nova/app")) {
        reads++
        return route.fulfill({ json: report })
      }
      if (path.endsWith("/official/nova/release")) return route.fulfill({ json: { id: "nova", version: plugin.version } })
      if (path.endsWith("/jiandu/setup")) return route.fulfill({ status: 404, json: { error: "Not Found" } })
      if (route.request().method() === "GET") return route.fulfill({ json: { plugins: [plugin] } })
      posts.push({ path, body: route.request().postDataJSON(), afterReads: reads })
      if (posts.length === 1) return route.fulfill({ status: 409, json: { error: { type: "official_nova_unavailable", reason: "app_running" } } })
      report = setup(true)
      report.update = { available: false, reason: "app_not_older" }
      return route.fulfill({ status: 500, json: { error: "Fixture response lost after replacement" } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.locator("#lotus-message-input")).toBeVisible()
    await openPlugins(page)
    const card = await manageNova(page)
    const update = card.getByRole("button", { name: label, exact: true })
    await expect(update).toBeEnabled()
    await expect(card).toContainText(guidance)
    await expect(card).toContainText(locale === "zh-CN" ? "此签名不等于 Apple 公证" : "This does not provide Apple notarization")
    await expect(card).toContainText("v0.3.0 → v0.3.1")
    await expect(card.getByRole("button", { name: /^(安装|Install) Nova\.app/ })).toHaveCount(0)
    await update.scrollIntoViewIfNeeded()
    expect(await update.evaluate(button => button.scrollWidth <= button.clientWidth + 1 &&
      button.getBoundingClientRect().right <= button.parentElement!.getBoundingClientRect().right + 1)).toBe(true)
    await info.attach(`nova-update-${locale}-${info.project.name}`, {
      body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
    })
    expect(posts).toEqual([])
    const initial = reads
    await update.click()
    await expect(page.getByRole("alert")).toContainText(running)
    await expect(update).toBeEnabled()
    expect(posts).toHaveLength(1)
    expect(posts[0].afterReads).toBeGreaterThan(initial)
    await update.click()
    await expect(update).toHaveCount(0)
    await expect(page.getByRole("alert")).toHaveCount(0)
    await expect(card).toContainText(confirmed)
    await expect(card.getByRole("heading")).toContainText("v0.3.1")
    expect(posts).toHaveLength(2)
    for (const post of posts) {
      expect(post.path).toBe("/api/v1/plugins/nova/app/update")
      expect(post.body).toEqual({ artifact_id: "fixture-reviewed-app", app_version: "0.3.0" })
    }
    expect(observation.pageErrors).toEqual([])
  })
}

for (const locale of ["zh-CN", "en-US"]) {
  test("Nova.app launch verification explains rollback and an explicit repaired update in " + locale, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem("lotus_ui_locale_v1", value), locale)
    await installArtifactRuntime(page, standaloneScenario)
    const report = setup(true)
    report.launch_verification = true
    report.app!.version = "0.3.0"
    report.update = { available: true, reason: null }
    const posts: string[] = []
    await page.route("**/api/v1/plugins**", route => {
      const path = new URL(route.request().url()).pathname
      if (path.endsWith("/nova/app")) return route.fulfill({ json: report })
      if (path.endsWith("/jiandu/setup")) return route.fulfill({ status: 404, json: {} })
      if (path.endsWith("/official/nova/release")) return route.fulfill({ json: { id: "nova", version: plugin.version } })
      if (route.request().method() === "GET") return route.fulfill({ json: { plugins: [plugin] } })
      posts.push(path)
      if (posts.length === 1) return route.fulfill({ status: 409, json: {
        error: { type: "official_nova_unavailable", reason: "launch_rolled_back" },
      } })
      report.app!.version = "0.3.1"
      report.update = { available: false, reason: "app_not_older" }
      return route.fulfill({ json: { ...report, launch_result: "repaired" } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await openPlugins(page)
    const card = await manageNova(page)
    const update = card.getByRole("button", { name: /^(更新|Update) Nova\.app$/ })
    await expect(card).toContainText(/自动打开应用|automatically open the app/)
    await expect(card).toContainText(/最多尝试修复一次|attempt one repair/)
    await expect(card).not.toContainText(/请重新打开|Reopen Nova.app/)
    await update.click()
    await expect(page.getByRole("alert")).toContainText(/已恢复旧版|restored the previous version/)
    expect(posts).toEqual(["/api/v1/plugins/nova/app/update"])
    await update.click()
    await expect(card).toContainText(/已修复应用|repaired the app/)
    await expect(card).toContainText(/启动检查无法验证这些权限|launch check cannot verify these permissions/)
    await expect(page.getByRole("alert")).toHaveCount(0)
    expect(posts).toEqual(["/api/v1/plugins/nova/app/update", "/api/v1/plugins/nova/app/update"])
  })
}

test("Nova explicitly installs the selected app, reconciles a lost response, and reconnects only its enabled desktop ID", async ({ page }, testInfo) => {
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let report = setup()
  let unavailable = false
  const posts: { path: string; body: unknown }[] = []
  await page.route("**/api/v1/plugins**", async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/nova/app")) return route.fulfill(unavailable ? { status: 503, json: { error: "Fixture status unavailable" } } : { json: report })
    if (path.endsWith("/jiandu/setup")) return route.fulfill({ status: 404, json: { error: "Not Found" } })
    if (route.request().method() === "GET") return route.fulfill({ json: { plugins: [plugin] } })
    posts.push({ path, body: route.request().postDataJSON() })
    report = setup(true); unavailable = true
    return route.fulfill({ status: 500, json: { error: "Fixture response lost after install" } })
  })
  await page.route("**/api/v1/mcp/servers**", async (route) => {
    if (route.request().method() === "POST") {
      posts.push({ path: new URL(route.request().url()).pathname, body: route.request().postData() })
      return route.fulfill({ json: { server_id: "nova", message: "Server connected" } })
    }
    return route.fulfill({ json: { servers: [server("nova", true), server("nova-chrome-devtools", false)] } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openPlugins(page)
  const card = await manageNova(page)
  await expect(card).toContainText("运行 Bamboo 的 Mac 会自动为开发版签名（ad-hoc）")
  await expect(card).toContainText("更新后可能需要重新授权")
  await expect(card.getByRole("button", { name: "重连 Nova 桌面连接" })).toHaveCount(0)
  await testInfo.attach(`nova-companion-${testInfo.project.name}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await card.getByRole("button", { name: "安装 Nova.app（本地 ad-hoc）" }).click()
  await expect(page.getByRole("alert")).toContainText("尚未确认 Nova.app 安装结果")
  await expect(card.getByRole("button", { name: "安装 Nova.app（本地 ad-hoc）" })).toHaveCount(0)
  unavailable = false
  await page.getByRole("button", { name: "刷新应用与连接", exact: true }).click()
  await expect(page.getByRole("alert")).toHaveCount(0)
  await expect(card).toContainText("已检测到 Nova.app")
  const installed = card
  await installed.getByRole("button", { name: "重连 Nova 桌面连接" }).click()
  await expect(installed).toContainText("重连请求已发送，请查看实际连接状态")
  await expect(installed).toContainText("尚未验证桌面权限")
  await expect(installed).toContainText("已启用 · 未连接")
  await expect(installed.getByRole("switch", { name: "Chrome sidecar 连接" })).not.toBeChecked()
  expect(posts).toEqual([
    { path: "/api/v1/plugins/nova/app/install", body: { artifact_id: "fixture-reviewed-app" } },
    { path: "/api/v1/mcp/servers/nova/connect", body: null },
  ])
  await testInfo.attach(`nova-installed-${testInfo.project.name}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  expect(await page.evaluate(() => {
    const browser = globalThis as unknown as { document: { documentElement: { scrollWidth: number } }; innerWidth: number }
    return browser.document.documentElement.scrollWidth <= browser.innerWidth + 1
  })).toBe(true)
  expect(observation.pageErrors).toEqual([])
})

for (const state of ["legacy-backend", "legacy-cli", "unknown", "windows", "linux", "existing-app", "developer-id-app", "missing-artifact", "missing-app-mismatch"]) {
  test(`Nova ${state} withholds app installation and keeps truthful guidance`, async ({ page }, testInfo) => {
    await installArtifactRuntime(page, standaloneScenario)
    const report = setup(state === "existing-app" || state === "developer-id-app")
    report.install = { available: false, reason: "artifact_unavailable" }
    if (state === "legacy-cli" || state === "unknown") {
      report.app = null
      const reason = state === "legacy-cli" ? "legacy_cli_unavailable" : "status_timeout"
      report.capability = { supported: false, reason }; report.install.reason = reason
    }
    if (state === "windows" || state === "linux") {
      const reason = state === "windows" ? "app_not_required" : "unsupported_host"
      report.host = { os: state, arch: "x86_64", supported: false, reason }
      report.app = null; report.capability = { supported: false, reason }; report.install.reason = reason
    }
    if (state === "existing-app") report.app = { ...report.app!, version: "0.2.1", connector_compatible: false }
    if (state === "developer-id-app") report.app = { ...report.app!, signing: "developer_id", development: false }
    if (state === "missing-artifact") report.artifact = null
    if (state === "missing-app-mismatch") {
      report.artifact = { ...report.artifact!, version: "0.3.2" }
      report.install.reason = "connector_version_mismatch"
    }
    const posts: string[] = []
    await page.route("**/api/v1/plugins**", async (route) => {
      if (route.request().method() !== "GET") posts.push(route.request().url())
      if (route.request().url().endsWith("/nova/app")) return route.fulfill(state === "legacy-backend" ? { status: 404, json: { error: "Not Found" } } : { json: report })
      if (route.request().url().endsWith("/jiandu/setup")) return route.fulfill({ status: 404, json: { error: "Not Found" } })
      return route.fulfill({ json: { plugins: [plugin] } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await openPlugins(page)
    const card = await manageNova(page)
    const messages: Record<string, string> = { "legacy-backend": "尚不支持 Nova.app 设置", "legacy-cli": "当前集成不支持设置 Nova.app", unknown: "无法确认 Nova.app 状态", windows: "无需单独安装 Nova.app", linux: "支持运行 macOS", "existing-app": "现有应用将保留", "developer-id-app": "已检测到 Nova.app", "missing-artifact": "尚无已接受的匹配 Nova.app 安装包", "missing-app-mismatch": "尚未安装 Nova.app。可用安装包与 Bamboo 集成版本不匹配，请先使用匹配的集成版本。" }
    await expect(card).toContainText(messages[state])
    if (["windows", "linux", "existing-app", "developer-id-app", "legacy-backend"].includes(state)) await expect(card.getByRole("button", { name: "安装 Nova.app（本地 ad-hoc）" })).toHaveCount(0)
    else await expect(card.getByRole("button", { name: "安装 Nova.app（本地 ad-hoc）" })).toBeDisabled()
    if (state === "existing-app") {
      await expect(card).toContainText("v0.2.1")
      await expect(card.getByRole("button", { name: "重连 Nova 桌面连接" })).toHaveCount(0)
      await expect(card.getByRole("heading")).toContainText("桌面应用")
      await card.scrollIntoViewIfNeeded()
      await testInfo.attach(`nova-mismatch-${testInfo.project.name}`, { body: await card.screenshot({ animations: "disabled" }), contentType: "image/png" })
    }
    if (state === "missing-app-mismatch") {
      await expect(card).not.toContainText("现有应用将保留")
      await expect(card.getByRole("button", { name: "启动 Nova.app", exact: true })).toHaveCount(0)
      await expect(card.getByRole("button", { name: "重连 Nova 桌面连接" })).toHaveCount(0)
      await testInfo.attach(`nova-missing-mismatch-${testInfo.project.name}`, {
        body: await card.screenshot({ animations: "disabled" }), contentType: "image/png",
      })
    }
    if (state === "developer-id-app") {
      await expect(card).not.toContainText("自动为开发版签名")
      await expect(card).toContainText("此页面无法检查这些权限")
    }
    expect(posts).toEqual([])
  })
}


test("explicit Nova start refreshes authority, preserves a rejected attempt, and never implies desktop readiness", async ({ page }, testInfo) => {
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const report = setup(true)
  report.start = { available: true, reason: null }
  report.observation = {
    schema_version: 1, observed_at: new Date().toISOString(), app_runtime: "not_verified", permissions: "not_verified",
    mcp: { server_id: "nova", state: "stopped", tool_count: 0, configuration_applied: "not_verified" },
  }
  let reads = 0
  const posts: { path: string; body: unknown; afterReads: number; observedAt: string }[] = []
  await page.route("**/api/v1/plugins**", async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/nova/app") && route.request().method() === "GET") {
      reads += 1
      report.observation!.observed_at = new Date().toISOString()
      return route.fulfill({ json: report })
    }
    if (path.endsWith("/jiandu/setup")) return route.fulfill({ status: 404, json: { error: "Not Found" } })
    if (route.request().method() === "GET") return route.fulfill({ json: { plugins: [plugin] } })
    posts.push({ path, body: route.request().postDataJSON(), afterReads: reads, observedAt: report.observation!.observed_at })
    if (posts.length === 1) return route.fulfill({ status: 409, json: { error: { type: "official_nova_unavailable", reason: "observation_expired" } } })
    return route.fulfill({ status: 202, json: { action: "start_requested", setup: report } })
  })
  const mcpPosts: string[] = []
  await page.route("**/api/v1/mcp/servers**", async (route) => {
    if (route.request().method() === "POST") mcpPosts.push(route.request().url())
    return route.fulfill({ json: { servers: [server("nova", true), server("nova-chrome-devtools", false)] } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openPlugins(page)
  const card = await manageNova(page)
  const start = card.getByRole("button", { name: "启动 Nova.app", exact: true })
  await expect(start).toBeEnabled()
  await expect(card).toContainText("应用运行与桌面权限尚未验证")
  await expect(card).toContainText("MCP 最近观测：已停止。当前配置是否生效及桌面操作仍未验证")
  const initialReads = reads
  expect(posts).toEqual([])
  await start.click()
  await expect(page.getByRole("alert")).toContainText("尚未确认 Nova 启动结果")
  await expect(start).toBeEnabled()
  expect(posts).toHaveLength(1)
  expect(posts[0].afterReads).toBeGreaterThan(initialReads)
  await expect(card).not.toContainText("启动请求已发送")
  await start.click()
  await expect(card).toContainText("启动请求已发送。请在菜单栏确认 Nova")
  await expect(card).toContainText("应用运行与桌面权限尚未验证")
  await expect(card).toContainText("MCP 最近观测：已停止。当前配置是否生效及桌面操作仍未验证")
  expect(posts).toHaveLength(2)
  for (const post of posts) {
    expect(post.path).toBe("/api/v1/plugins/nova/app/start")
    expect(post.body).toEqual({ observed_at: post.observedAt, app_version: "0.3.1" })
  }
  expect(mcpPosts).toEqual([])
  expect(observation.pageErrors).toEqual([])
  await testInfo.attach(`nova-start-requested-${testInfo.project.name}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
})
