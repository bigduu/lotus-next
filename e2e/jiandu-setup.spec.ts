import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory } from "./support/settingsNavigation.js"
import type { JianduSetupReport } from "../src/services/plugin/types.js"

// Built frontend + fixture APIs and clipboard only. This does not certify a
// published download, native executable, OS clipboard, or an external MCP host.
const setup = (ready = false) => ({
  plugin_id: "jiandu", host: { os: "linux", arch: "x86_64", libc: "2.35", supported: true, reason: null as string | null },
  release: { version: "0.9.0", manifest_url: "https://registry.npmjs.org/@bigduu/jiandu-plugin/-/jiandu-plugin-0.9.0.tgz", sha256: "a".repeat(64) },
  trust: { trusted: true, reason: null as string | null }, install: { available: !ready, reason: ready ? "already_installed" : null },
  installed: { state: ready ? "ready" : "missing", version: ready ? "0.9.0" : null, reason: null as string | null },
  external_client: ready ? { command: "/fixture/jiandu/bin/linux/jiandu", args: ["--data-dir", "/fixture/custom memory"] } : null,
})
const plugin = { id: "jiandu", name: "Jiandu Memory Connector", version: "0.9.0", status: "installed", source: { type: "npm", package: "@bigduu/jiandu-plugin", version: "0.9.0" }, registered: {} }
async function openSettings(page: Page) {
  const settings = page.getByRole("button", { name: /^(?:系统设置|System Settings)$/ })
  const bounds = await settings.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) await page.getByRole("button", { name: /^(?:菜单|Menu)$/ }).click()
  await settings.click()
}
async function openPlugins(page: Page) {
  await openSettings(page)
  const categories = page.locator("#settings-category")
  await categories.waitFor({ state: "attached" })
  if (await categories.isVisible()) await categories.selectOption("plugins")
  else await page.getByRole("button", { name: /^(?:应用管理|Apps)$/ }).click()
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    if (!localStorage.getItem("lotus_ui_locale_v1")) localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("copilot_ui_theme_v1", "light")
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value: string) => {
      (globalThis as unknown as { fixtureCopied: string }).fixtureCopied = value
    } } })
  })
})

for (const locale of ["zh-CN", "en-US"]) {
  test("Jiandu overview guides passive setup without a session (" + locale + ")", async ({ page }) => {
    const zh = locale === "zh-CN"
    await page.addInitScript(value => localStorage.setItem("lotus_ui_locale_v1", value), locale)
    const observation = await installArtifactRuntime(page, standaloneScenario)
    await page.route(/\/api\/v1\/sessions(?:\?.*)?$/, route => route.fulfill({
      json: { sessions: [], total: 0, limit: 200, offset: 0 },
    }))
    let pending = false
    let installed = false
    const writes: string[] = []
    await page.route("**/api/v1/plugins**", route => {
      const path = new URL(route.request().url()).pathname
      if (route.request().method() !== "GET") {
        writes.push(path)
        installed = true
        return route.fulfill({ status: 201, json: plugin })
      }
      if (path.endsWith("/jiandu/setup")) {
        const report = setup(installed)
        if (pending) {
          report.installed.state = "installing"
          report.install = { available: false, reason: "installing" }
        }
        return route.fulfill({ json: report })
      }
      if (path.endsWith("/official/jiandu/release")) return route.fulfill({ json: { id: "jiandu", version: plugin.version } })
      return route.fulfill({ json: { plugins: installed ? [plugin] : [] } })
    })
    await page.route("**/api/v1/metrics/memory/summary**", route => route.fulfill(installed ? {
      json: { total_memories: 0, project_count: 0, by_scope: { global: 0, project: 0 },
        by_type: {}, by_status: {}, last_reindex_at: null, last_dream_at: null },
    } : { status: 500, json: { error: "Statistics unavailable" } }))
    await page.goto(standaloneScenario.entryUrl)
    await openSettings(page)
    const settings = page.getByRole("main", { name: /^(系统设置|System Settings)$/ })
    const openOverview = () => selectSettingsCategory(settings, "jiandu", zh ? "Jiandu 记忆" : "Jiandu memory")
    await openOverview()
    const overview = settings.locator("[data-settings-jiandu]")
    const refresh = overview.getByRole("button", { name: zh ? "刷新总览" : "Refresh overview" })
    const status = overview.getByRole("status")
    const missing = zh ? "无需安装 Jiandu.app" : "Jiandu.app is optional"
    await expect(status).toContainText(missing)
    pending = true
    await refresh.click()
    await expect(status).toContainText(zh ? "Jiandu 接入尚未完成" : "Jiandu setup is incomplete")
    pending = false
    await refresh.click()
    await expect(status).toContainText(missing)
    await overview.getByRole("button", { name: zh ? "应用管理" : "Apps", exact: true }).click()
    const card = settings.getByRole("article", { name: "Jiandu", exact: true })
    await expect(card).toBeFocused()
    const add = card.getByRole("button", { name: zh ? "接入 Jiandu" : "Add Jiandu", exact: true })
    await expect(add).toBeEnabled()
    expect(writes).toEqual([])
    await add.click()
    await expect(card.getByRole("button", { name: /管理 Jiandu|Manage Jiandu/ })).toBeVisible()
    await openOverview()
    const total = overview.locator("dl > div").filter({ hasText: zh ? "持久记忆总数" : "Durable memories" }).locator("dd")
    await expect(total).toHaveText("0")
    await refresh.click()
    await expect(total).toHaveText("0")
    expect(writes).toEqual(["/api/v1/plugins/official/jiandu/install"])
    expect(observation.pageErrors).toEqual([])
  })
}

for (const verifyLaunch of [true, false]) for (const locale of ["zh-CN", "en-US"]) {
  for (const action of ["install", "update"] as const) {
    test(`Jiandu.app ${action} stays separate from Bamboo integration (${verifyLaunch ? "launch" : "legacy"}, ${locale})`, async ({ page }, info) => {
      await page.addInitScript(value => localStorage.setItem("lotus_ui_locale_v1", value), locale)
      if (info.project.name === "phone-chromium") await page.setViewportSize({ width: 320, height: 740 })
      const observation = await installArtifactRuntime(page, standaloneScenario)
      const update = action === "update"
      const path = "/Applications/Jiandu.app"
      let changed = false
      let reads = 0
      const posts: { path: string; body: unknown; reads: number }[] = []
      const current = (): JianduSetupReport => ({
        ...setup(update), plugin_id: "jiandu",
        host: { os: "macos", arch: "aarch64", supported: true, reason: null, libc: null },
        installed: { state: update ? "ready" : "missing", version: update ? plugin.version : null, reason: null },
        external_client: update ? { command: "/fixture/bin/jiandu", args: ["--data-dir", "/fixture/Memory"] } : null,
        desktop: {
          local_signing: true, launch_verification: verifyLaunch || undefined,
          artifact: { artifact_id: "jiandu-0.10.2", version: "0.10.2", url: "https://fixture.invalid/Jiandu.zip",
            sha256: "f".repeat(64), signing: "ad_hoc", install_mode: "local_ad_hoc", development: true },
          app: changed || update ? { state: "installed", path, version: changed ? "0.10.2" : "0.10.1", signing: "ad_hoc", development: true }
            : { state: "missing", path },
          install: { available: !update && !changed, reason: update || changed ? "app_not_missing" : null },
          update: { available: update && !changed, reason: changed ? "app_not_older" : update ? null : "app_not_installed" },
        },
      })
      await page.route("**/api/v1/plugins**", async route => {
        const pathname = new URL(route.request().url()).pathname
        if (pathname.endsWith("/jiandu/setup")) {
          reads++
          return route.fulfill({ json: current() })
        }
        if (pathname.endsWith("/official/jiandu/release")) return route.fulfill({ json: { id: "jiandu", version: plugin.version } })
        if (route.request().method() === "GET") return route.fulfill({ json: { plugins: update ? [plugin] : [] } })
        posts.push({ path: pathname, body: route.request().postDataJSON(), reads })
        changed = true
        if (verifyLaunch) {
          const receipt = current()
          receipt.desktop!.launch_result = update ? "repaired" : "opened"
          return route.fulfill({ json: receipt })
        }
        return route.fulfill({ status: 500, json: { error: "Fixture response lost" } })
      })
      await page.goto(standaloneScenario.entryUrl)
      await openPlugins(page)
      const discover = page.getByRole("article", { name: "Jiandu", exact: true })
      if (update) await discover.getByRole("button", { name: /管理 Jiandu|Manage Jiandu/ }).click()
      const card = update ? page.getByRole("listitem", { name: "Jiandu", exact: true }) : discover
      const button = card.getByRole("button", { name: update ? /^(更新|Update) Jiandu\.app$/ : /^(安装|Install) Jiandu\.app$/ })
      await expect(button).toBeEnabled()
      await expect(card).toContainText(update ? "v0.10.1 → v0.10.2" : "v0.10.2")
      await expect(card).toContainText("0.9.0")
      await expect(card).toContainText(locale === "zh-CN" ? "此签名不等于 Apple 公证" : "This does not provide Apple notarization")
      const notice = locale === "zh-CN" ? "自动打开应用" : "automatically open the app"
      if (verifyLaunch) {
        await expect(card).toContainText(notice)
        await expect(card).not.toContainText(/手动|manually/)
      } else await expect(card).not.toContainText(notice)
      await button.scrollIntoViewIfNeeded()
      expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right + 1)).toBe(true)
      await info.attach(`jiandu-app-${verifyLaunch ? "launch" : "legacy"}-${action}-${locale}-${info.project.name}`, {
        body: await page.screenshot({ animations: "disabled" }), contentType: "image/png",
      })
      expect(posts).toEqual([])
      const initial = reads
      await button.click()
      await expect(button).toHaveCount(0)
      await expect(card.getByRole("heading").filter({ hasText: "Jiandu.app" })).toContainText("v0.10.2")
      if (verifyLaunch) await expect(card).toContainText(update ? /已修复应用|repaired the app/ : /已确认应用成功打开|confirmed that the app opened/)
      await expect(page.getByRole("alert")).toHaveCount(0)
      expect(posts).toHaveLength(1)
      expect(posts[0].reads).toBeGreaterThan(initial)
      expect(posts[0].path).toBe(`/api/v1/plugins/jiandu/app/${action}`)
      expect(posts[0].body).toEqual({ artifact_id: "jiandu-0.10.2", ...(update ? { app_version: "0.10.1" } : {}) })
      expect(observation.pageErrors).toEqual([])
    })
  }
}

const publisherKey = "bba9d0e5553401125f939bc3d844e891706d579a611fea9215545771d5306676"
const adoptionSetup = (): JianduSetupReport => ({
  ...setup(), plugin_id: "jiandu", external_client: null, installed: { state: "missing", version: null, reason: null },
  trust: { trusted: false, reason: "publisher_not_trusted" },
  install: { available: false, reason: "publisher_not_trusted" },
  trust_action: { available: true, reason: null, expected_revision: 4,
    publisher: { label: "jiandu (bigduu official)", algorithm: "ed25519", public_key: publisherKey } },
})

for (const [reason, guidance] of [
  ["memory_root_overlaps_plugin", "请将记忆目录移出 Jiandu 插件安装目录后刷新"],
  ["memory_root_unavailable", "无法确认记忆目录安全性"],
  ["artifact_unavailable", "尚无已接受的插件版本"],
]) {
  test(`Jiandu preserves ${reason} guidance when publisher adoption is already satisfied`, async ({ page }) => {
    await installArtifactRuntime(page, standaloneScenario)
    const report: JianduSetupReport = { ...adoptionSetup(), trust: { trusted: true, reason: null },
      trust_action: { ...adoptionSetup().trust_action!, available: false, reason: "publisher_already_trusted" },
      install: { available: false, reason },
      installed: { state: reason === "artifact_unavailable" ? "missing" : "unverified", version: null, reason: reason === "artifact_unavailable" ? null : reason },
      release: reason === "artifact_unavailable" ? null : adoptionSetup().release }
    await page.route("**/api/v1/plugins**", async (route) => {
      if (route.request().url().endsWith("/official/jiandu/release")) return route.fulfill({ json: { id: "jiandu", version: plugin.version } })
      expect(route.request().method()).toBe("GET")
      return route.fulfill({ json: route.request().url().endsWith("/jiandu/setup") ? report : { plugins: [] } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await openPlugins(page)
    const card = page.getByRole("article", { name: "Jiandu", exact: true })
    await expect(card).toContainText(guidance)
    await expect(card.getByRole("button", { name: "接入 Jiandu" })).toBeDisabled()
    await expect(card.getByRole("button", { name: "信任 Jiandu 官方发布者" })).toHaveCount(0)
  })
}

test("Jiandu reviews publisher adoption, cancels without mutation and enables installation from fresh evidence", async ({ page }, testInfo) => {
  await installArtifactRuntime(page, standaloneScenario)
  let report = adoptionSetup()
  const posts: { path: string; body: unknown }[] = []
  await page.route("**/api/v1/plugins**", async (route) => {
    if (route.request().url().endsWith("/official/jiandu/release")) return route.fulfill({ json: { id: "jiandu", version: plugin.version } })
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/jiandu/setup")) return route.fulfill({ json: report })
    if (route.request().method() === "GET") return route.fulfill({ json: { plugins: [] } })
    posts.push({ path, body: route.request().postDataJSON() })
    report = { ...report, trust: { trusted: true, reason: null }, install: { available: true, reason: null },
      trust_action: { ...report.trust_action!, available: false, reason: "publisher_already_trusted", expected_revision: 5 } }
    return route.fulfill({ status: 204 })
  })
  await page.route("**/api/v1/mcp/servers**", (route) => route.fulfill({ json: { servers: [] } }))
  await page.goto(standaloneScenario.entryUrl)
  await openPlugins(page)
  const card = page.getByRole("article", { name: "Jiandu", exact: true })
  await expect(card.getByRole("button", { name: "接入 Jiandu" })).toBeDisabled()
  await card.getByRole("button", { name: "信任 Jiandu 官方发布者" }).click()
  const dialog = page.getByRole("dialog", { name: "信任 Jiandu 官方发布者" })
  await expect(dialog).toContainText(publisherKey)
  await expect(dialog).toContainText("npm · @bigduu/jiandu-plugin@0.9.0")
  await expect(dialog).not.toContainText(".tgz")
  await expect(dialog).toContainText("运行 Bamboo 的电脑")
  await expect(dialog).toContainText("签名和哈希校验继续生效")
  await testInfo.attach(`jiandu-publisher-review-${testInfo.project.name}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await dialog.getByRole("button", { name: "取消", exact: true }).click()
  expect(posts).toEqual([])
  await card.getByRole("button", { name: "信任 Jiandu 官方发布者" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "确认信任发布者" }).click()
  await expect(card.getByRole("button", { name: "接入 Jiandu" })).toBeEnabled()
  expect(posts).toEqual([{ path: "/api/v1/plugins/official/jiandu/trust", body: { expected_revision: 4, expected_public_key: publisherKey } }])
  await expect(page.getByRole("alert")).toHaveCount(0)
  await testInfo.attach(`jiandu-install-enabled-${testInfo.project.name}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  expect(await page.evaluate(() => {
    const browser = globalThis as unknown as { document: { documentElement: { scrollWidth: number } }; innerWidth: number }
    return browser.document.documentElement.scrollWidth <= browser.innerWidth + 1
  })).toBe(true)
})

test("Jiandu retains a stale publisher review on conflict and does not auto-retry adoption", async ({ page }) => {
  await installArtifactRuntime(page, standaloneScenario)
  const report = adoptionSetup()
  const posts: unknown[] = []
  await page.route("**/api/v1/plugins**", async (route) => {
    if (route.request().url().endsWith("/official/jiandu/release")) return route.fulfill({ json: { id: "jiandu", version: plugin.version } })
    if (route.request().url().endsWith("/jiandu/setup")) return route.fulfill({ json: report })
    if (route.request().method() === "GET") return route.fulfill({ json: { plugins: [] } })
    posts.push(route.request().postDataJSON())
    return route.fulfill({ status: 409, json: { error: "configuration changed" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await openPlugins(page)
  await page.getByRole("button", { name: "信任 Jiandu 官方发布者" }).click()
  report.trust_action!.expected_revision = 5
  await page.getByRole("dialog").getByRole("button", { name: "确认信任发布者" }).click()
  await expect(page.getByRole("alert")).toContainText("信任设置已变更")
  await expect(page.getByRole("button", { name: "接入 Jiandu" })).toBeDisabled()
  expect(posts).toEqual([{ expected_revision: 4, expected_public_key: publisherKey }])
})

test("Jiandu reconciles an uncertain installation and copies the fresh same-host configuration", async ({ page }, testInfo) => {
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let report = setup()
  let installed = false
  let setupUnavailable = false
  const posts: { path: string; body: unknown }[] = []
  await page.route("**/api/v1/plugins**", async (route) => {
    if (route.request().url().endsWith("/official/jiandu/release")) return route.fulfill({ json: { id: "jiandu", version: plugin.version } })
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/jiandu/setup")) {
      // Keep the outage across HTTP retries until the deliberate refresh below.
      if (setupUnavailable) return route.fulfill({ status: 503, json: { error: "Fixture setup unavailable" } })
      return route.fulfill({ json: report })
    }
    if (route.request().method() === "GET") return route.fulfill({ json: { plugins: installed ? [plugin] : [] } })
    posts.push({ path, body: route.request().postDataJSON() })
    installed = true; report = setup(true); setupUnavailable = true
    return route.fulfill({ status: 500, json: { error: "Fixture response lost after install" } })
  })
  await page.route("**/api/v1/mcp/servers**", (route) => route.fulfill({ json: { servers: [] } }))
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await openPlugins(page)
  const card = page.getByRole("article", { name: "Jiandu", exact: true })
  await expect(card).toContainText("在 Jiandu.app 中")
  await expect(card).toContainText("自动验证插件签名")
  await expect(card).toContainText("npm · v0.9.0")
  await expect(card.getByRole("button", { name: "接入 Jiandu" })).toBeEnabled()
  await testInfo.attach(`jiandu-discover-${testInfo.project.name}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  await card.getByRole("button", { name: "接入 Jiandu" }).click()
  await expect(page.getByRole("alert")).toContainText("尚未确认 Jiandu")
  await card.getByRole("button", { name: "管理 Jiandu" }).click()
  const managed = page.getByRole("listitem", { name: "Jiandu", exact: true })
  await expect(managed).toBeFocused()
  await expect(managed.getByRole("button", { name: "接入 Jiandu" })).toHaveCount(0)
  setupUnavailable = false
  await page.getByRole("button", { name: "刷新应用与连接", exact: true }).click()
  await expect(managed.getByRole("button", { name: "复制 MCP 配置" })).toBeEnabled()
  await expect(page.getByRole("alert")).toHaveCount(0)
  await expect(managed).toContainText("同一台电脑")
  report = { ...setup(true), external_client: { command: "/new/managed/jiandu", args: ["--data-dir", '/new/active memory/"shared"'] } }
  await managed.getByRole("button", { name: "复制 MCP 配置" }).click()
  await expect(managed).toContainText("已复制配置")
  expect(await page.evaluate(() => (globalThis as unknown as { fixtureCopied: string }).fixtureCopied)).toBe(JSON.stringify({ mcpServers: { jiandu: report.external_client } }, null, 2))
  expect(posts).toEqual([{ path: "/api/v1/plugins/official/jiandu/install", body: { version: plugin.version } }])
  await testInfo.attach(`jiandu-config-${testInfo.project.name}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  expect(await page.evaluate(() => {
    const browser = globalThis as unknown as { document: { documentElement: { scrollWidth: number } }; innerWidth: number }
    return browser.document.documentElement.scrollWidth <= browser.innerWidth + 1
  })).toBe(true)
  expect(observation.pageErrors).toEqual([])
})

for (const state of ["legacy", "unsupported", "untrusted", "unverified", "installing"]) {
  test(`Jiandu ${state} setup withholds install and client configuration`, async ({ page }) => {
    await installArtifactRuntime(page, standaloneScenario)
    const report = setup()
    report.install.available = false
    if (state === "unsupported") report.host = { ...report.host, supported: false, reason: "unsupported_host" }
    if (state === "untrusted") report.trust = { trusted: false, reason: "publisher_not_trusted" }
    if (state === "unverified" || state === "installing") report.installed = { state, version: "0.9.0", reason: state === "installing" ? "incomplete_install" : "invalid_managed_files" }
    const posts: string[] = []
    await page.route("**/api/v1/plugins**", async (route) => {
      if (route.request().url().endsWith("/official/jiandu/release")) return route.fulfill({ json: { id: "jiandu", version: plugin.version } })
      if (route.request().method() !== "GET") posts.push(route.request().url())
      if (route.request().url().endsWith("/jiandu/setup")) return route.fulfill(state === "legacy" ? { status: 404, json: { error: "Not Found" } } : { json: report })
      return route.fulfill({ json: { plugins: [] } })
    })
    await page.goto(standaloneScenario.entryUrl)
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await openPlugins(page)
    const card = page.getByRole("article", { name: "Jiandu", exact: true })
    await expect(card).toContainText("在 Jiandu.app 中")
    const messages: Record<string, string> = { legacy: "请先更新服务", unsupported: "不支持此插件版本", untrusted: "尚未信任", unverified: "尚未通过验证", installing: "安装尚未完成" }
    await expect(card).toContainText(messages[state])
    await expect(card.getByRole("button", { name: "接入 Jiandu" })).toBeDisabled()
    await expect(card.getByRole("button", { name: "复制 MCP 配置" })).toHaveCount(0)
    expect(posts).toEqual([])
  })
}
