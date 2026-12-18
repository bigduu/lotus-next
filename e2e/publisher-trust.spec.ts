import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import type { PublisherPolicy, PublisherPolicyChange } from "../src/services/plugin/types.js"

// Built UI with fixture APIs. Backend CAS/migration/signature authority is
// covered separately in Bamboo; this is not native installation evidence.
const initial = (): PublisherPolicy => ({ npm_source: { source: "auto" }, expected_revision: 7, publisher_mode: "follow_defaults", enforcement: "strict", custom_key_count: 1,
  publishers: [
    ["jiandu", "bba9d0e5553401125f939bc3d844e891706d579a611fea9215545771d5306676"],
    ["nova", "e3c429e1be50098b12c6f45737abf457189b668535875b5b3e2b4349be86ea59"],
    ["magpie", "47e971c39cd93adb18cff50e097cb387df49e9c4d33b0ed62f693eabbe7fc66e"],
  ].map(([id, key]) => ({ id: id!, key: { label: `${id} (bigduu official)`, algorithm: "ed25519", public_key: key! }, trusted: true, revoked: false })) })

async function openPlugins(page: Page, expand: boolean) {
  const settings = page.getByRole("button", { name: "系统设置", exact: true })
  const bounds = await settings.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? 0)) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await settings.click()
  const categories = page.locator("#settings-category")
  await categories.waitFor({ state: "attached" })
  if (await categories.isVisible()) await categories.selectOption("plugins")
  else await page.getByRole("button", { name: "插件", exact: true }).click()
  if (expand) await page.getByRole("button", { name: "发布者信任", exact: true }).click()
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("copilot_ui_theme_v1", "light")
  })
})

async function fixture(page: Page, expand = true) {
  const runtime = await installArtifactRuntime(page, standaloneScenario)
  const policy = initial()
  const posts: { path: string; body: { expected_revision: number; expected_publishers: Record<string, string>; change: PublisherPolicyChange } }[] = []
  const controls = { conflict: false, uncertain: false, unavailable: false, unapplied: false, loseSourceRead: false, loseAppliedSourceAck: false }
  await page.route("**/api/v1/plugins**", async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/publishers")) {
      if (route.request().method() === "GET") return controls.unavailable ? route.fulfill({ status: 503, json: { error: "fixture offline" } }) : route.fulfill({ json: policy })
      const body = route.request().postDataJSON()
      posts.push({ path, body })
      if (controls.conflict) return route.fulfill({ status: 409, json: { error: "fixture changed" } })
      if (controls.unapplied) {
        controls.unavailable = controls.loseSourceRead
        return route.fulfill({ status: 500, json: { error: "fixture unconfirmed" } })
      }
      const change = body.change as PublisherPolicyChange
      policy.expected_revision += 1
      if (change.type === "set_npm_source") policy.npm_source = change.npm_source
      else if (change.type === "set_mode") policy.publisher_mode = change.publisher_mode
      else {
        const publisher = policy.publishers.find(({ id }) => id === change.publisher_id)!
        publisher.trusted = change.type === "trust"
        publisher.revoked = change.type === "revoke"
      }
      if (controls.loseAppliedSourceAck) return route.fulfill({ status: 500, json: { error: "fixture lost response" } })
      if (controls.uncertain) { controls.unavailable = true; return route.fulfill({ status: 500, json: { error: "fixture lost response" } }) }
      return route.fulfill({ status: 204 })
    }
    if (path.endsWith("/official/jiandu/release")) {
      return policy.publishers[0]!.trusted
        ? route.fulfill({ json: { id: "jiandu", version: "0.10.0" } })
        : route.fulfill({ status: 403, json: { error: "publisher_not_trusted" } })
    }
    if (path.endsWith("/official/nova/release")) return route.fulfill({ status: 404 })
    if (path.endsWith("/jiandu/setup")) {
      const publisher = policy.publishers[0]!
      return route.fulfill({ json: {
        plugin_id: "jiandu", host: { os: "linux", arch: "x86_64", libc: "2.35", supported: true, reason: null },
        npm_version: "0.10.0",
        release: { version: "0.10.0", manifest_url: "https://registry.npmjs.org/@bigduu/jiandu-plugin/-/jiandu-plugin-0.10.0.tgz", sha256: "a".repeat(64) },
        trust: { trusted: publisher.trusted, reason: publisher.trusted ? null : "publisher_not_trusted" },
        trust_action: { available: !publisher.trusted, reason: publisher.trusted ? "publisher_already_trusted" : null,
          expected_revision: policy.expected_revision, publisher: publisher.key },
        install: { available: publisher.trusted, reason: publisher.trusted ? null : "publisher_not_trusted" },
        installed: { state: "missing", version: null, reason: null }, external_client: null,
      } })
    }
    if (path.endsWith("/nova/app")) return route.fulfill({ status: 404 })
    return route.fulfill({ json: { plugins: [] } })
  })
  await page.route("**/api/v1/mcp/servers**", (route) => route.fulfill({ json: { servers: [] } }))
  await page.goto(standaloneScenario.entryUrl)
  await openPlugins(page, expand)
  return { policy, posts, controls, runtime }
}

test("revocation survives reviewed mode changes and restoration refreshes Jiandu setup without installing", async ({ page }, testInfo) => {
  const { policy, posts } = await fixture(page)
  const panel = page.getByRole("region", { name: "发布者信任", exact: true })
  const install = page.getByRole("button", { name: "安装 Jiandu 连接器", exact: true })
  await expect(install).toBeEnabled()
  await panel.getByRole("button", { name: "撤销 jiandu 发布者信任" }).click()
  const dialog = page.getByRole("dialog", { name: "确认发布者策略更改" })
  await expect(dialog).toContainText(policy.publishers[0]!.key.public_key)
  await dialog.getByRole("button", { name: "取消", exact: true }).click()
  expect(posts).toEqual([])
  await panel.getByRole("button", { name: "撤销 jiandu 发布者信任" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "确认策略更改", exact: true }).click()
  await expect(panel).toContainText("已撤销")
  await expect(install).toBeDisabled()
  for (const mode of ["使用自定义信任列表", "跟随官方默认"]) {
    await panel.getByRole("button", { name: mode, exact: true }).click()
    if (mode === "跟随官方默认") await testInfo.attach(`publisher-policy-review-${testInfo.project.name}`, { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
    await page.getByRole("dialog").getByRole("button", { name: "确认策略更改", exact: true }).click()
    await expect(panel).toContainText("已撤销")
    await expect(install).toBeDisabled()
  }
  await expect(panel).toContainText("保留的自定义公钥：1")
  await panel.getByRole("button", { name: "信任 jiandu 发布者" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "确认策略更改", exact: true }).click()
  await expect(install).toBeEnabled()
  await expect(panel.getByText("已撤销", { exact: true })).toHaveCount(0)
  expect(posts.map(({ body }) => body.expected_revision)).toEqual([7, 8, 9, 10])
  expect(posts.every(({ path }) => path === "/api/v1/plugins/publishers")).toBe(true)
  expect(posts[0]!.body.expected_publishers.jiandu).toBe(`ed25519:${policy.publishers[0]!.key.public_key}`)
  expect(policy.enforcement).toBe("strict")
  expect(await page.evaluate(() => {
    const browser = globalThis as unknown as { document: { documentElement: { scrollWidth: number } }; innerWidth: number }
    return browser.document.documentElement.scrollWidth <= browser.innerWidth + 1
  })).toBe(true)
})

test("conflict keeps the reviewed revision and sends no automatic retry", async ({ page }) => {
  const { policy, posts, controls } = await fixture(page)
  await page.getByRole("button", { name: "撤销 jiandu 发布者信任" }).click()
  policy.expected_revision = 8
  controls.conflict = true
  await page.getByRole("dialog").getByRole("button", { name: "确认策略更改", exact: true }).click()
  await expect(page.getByRole("region", { name: "发布者信任" })).toContainText("策略在确认后已变化")
  await page.getByRole("button", { name: "刷新发布者策略" }).click()
  expect(posts).toHaveLength(1)
  expect(posts[0]!.body.expected_revision).toBe(7)
})

test("a fresh policy observation reconciles an uncertain response without another mutation", async ({ page }) => {
  const { posts, controls } = await fixture(page)
  controls.uncertain = true
  await page.getByRole("button", { name: "撤销 jiandu 发布者信任" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "确认策略更改", exact: true }).click()
  const panel = page.getByRole("region", { name: "发布者信任", exact: true })
  await expect(panel).toContainText("尚无法确认更改结果")
  controls.unavailable = false
  await page.getByRole("button", { name: "刷新发布者策略" }).click()
  await expect(panel).toContainText("已撤销")
  await expect(panel.getByRole("alert")).toHaveCount(0)
  expect(posts).toHaveLength(1)
})

test("plugin source can be pinned, customized and switched back to automatic", async ({ page }, testInfo) => {
  const { posts } = await fixture(page, false)
  const panel = page.getByRole("region", { name: "插件下载源" })
  const source = panel.getByRole("combobox")
  const save = panel.getByRole("button", { name: "保存", exact: true })
  await expect(source).toHaveValue("auto")
  await expect(source.getByRole("option", { name: "阿里云（npmmirror）", exact: true })).toHaveCount(1)
  await expect(panel).toContainText("腾讯云和阿里云")
  await expect(source).toBeInViewport({ ratio: 0.9 })
  await expect(save).toBeDisabled()
  await testInfo.attach("npm-sources", { body: await page.screenshot({ animations: "disabled" }), contentType: "image/png" })
  for (const choice of ["tencent", "npm", "npmmirror", "custom", "auto"]) {
    if (choice === "npmmirror") await source.selectOption({ label: "阿里云（npmmirror）" })
    else await source.selectOption(choice)
    if (choice === "custom") {
      const url = panel.getByRole("textbox")
      await url.fill("https://user:secret@host.invalid")
      await expect(save).toBeDisabled()
      await url.fill("https://registry.example.org/npm/")
    }
    await save.click()
    await expect(save).toBeDisabled()
    await expect(source).toBeEnabled()
    await expect(source).toHaveValue(choice)
    await expect(panel.getByRole("status")).toHaveText("已保存")
    expect(posts.at(-1)?.body.change).toEqual({ type: "set_npm_source", npm_source: choice === "custom"
      ? { source: choice, registry: "https://registry.example.org/npm" } : { source: choice } })
  }
  expect(posts.map((post) => post.body.expected_revision)).toEqual([7, 8, 9, 10, 11])
})

test("a conflicting source save restores the server selection without retrying", async ({ page }) => {
  const { posts, controls, policy } = await fixture(page, false)
  const panel = page.getByRole("region", { name: "插件下载源" })
  await panel.getByRole("combobox").selectOption("tencent")
  policy.expected_revision += 1
  policy.npm_source = { source: "npm" }
  controls.conflict = true
  await panel.getByRole("button", { name: "保存", exact: true }).click()
  await expect(page.getByRole("alert").filter({ hasText: "策略在确认后已变化" })).toBeVisible()
  await expect(panel.getByRole("combobox")).toHaveValue("npm")
  await expect(panel.getByRole("status")).toBeEmpty()
  expect(posts).toHaveLength(1)
  expect(posts[0]!.body.expected_revision).toBe(7)
})

const attemptedRegistry = "https://retry.example.org/team/npm/"
const normalizedRegistry = "https://retry.example.org/team/npm"

for (const outcome of ["conflict", "unchanged readback", "unavailable readback"] as const) {
  test(`custom URL draft survives ${outcome} without changing the effective source`, async ({ page }) => {
    const { policy, posts, controls, runtime } = await fixture(page, false)
    const panel = page.getByRole("region", { name: "插件下载源" })
    const source = panel.getByRole("combobox")
    const url = panel.getByRole("textbox")
    const save = panel.getByRole("button", { name: "保存", exact: true })
    await source.selectOption("custom")
    await url.fill(attemptedRegistry)
    if (outcome === "conflict") {
      controls.conflict = true
      policy.expected_revision += 1
      policy.npm_source = { source: "npm" }
    } else {
      controls.unapplied = true
      controls.loseSourceRead = outcome === "unavailable readback"
    }
    await save.click()
    const alert = page.getByRole("alert").filter({ hasText: /策略在确认后已变化|未能确认下载源已保存/ })
    await expect(alert).toBeVisible()
    expect(posts).toHaveLength(1)
    if (outcome === "unavailable readback") {
      await expect(panel).toHaveCount(0)
      controls.unavailable = false
      await alert.locator("..").getByRole("button").click()
    }
    await expect(source).toHaveValue(outcome === "conflict" ? "npm" : "auto")
    await expect(panel.getByRole("status")).toBeEmpty()
    const restore = panel.getByRole("button", { name: "恢复未保存的网址", exact: true })
    if (page.viewportSize()!.width > 600) await restore.press("Enter")
    else await restore.tap()
    await expect(source).toHaveValue("custom")
    await expect(url).toHaveValue(attemptedRegistry)
    await expect(url).toBeFocused()
    expect(posts).toHaveLength(1)
    controls.conflict = false
    controls.unapplied = false
    await save.click()
    await expect(panel.getByRole("status")).toHaveText("已保存")
    await expect(url).toHaveValue(normalizedRegistry)
    await expect(restore).toHaveCount(0)
    expect(posts.map((post) => post.body.expected_revision)).toEqual([7, outcome === "conflict" ? 8 : 7])
    expect(runtime.pageErrors).toEqual([])
  })
}

test("a matching policy after a lost source save response confirms it and clears recovery", async ({ page }) => {
  const { posts, controls } = await fixture(page, false)
  const panel = page.getByRole("region", { name: "插件下载源" })
  controls.loseAppliedSourceAck = true
  await panel.getByRole("combobox").selectOption("custom")
  await panel.getByRole("textbox").fill(attemptedRegistry)
  await panel.getByRole("button", { name: "保存", exact: true }).click()
  await expect(panel.getByRole("status")).toHaveText("已保存")
  await expect(panel.getByRole("textbox")).toHaveValue(normalizedRegistry)
  await expect(panel.getByRole("button", { name: "恢复未保存的网址", exact: true })).toHaveCount(0)
  expect(posts).toHaveLength(1)
})

for (const mismatch of ["changed publisher key", "unchanged revision"] as const) {
  test(`a matching URL remains unconfirmed with ${mismatch}`, async ({ page }) => {
    const { policy, posts, controls } = await fixture(page, false)
    const panel = page.getByRole("region", { name: "插件下载源" })
    const url = panel.getByRole("textbox")
    const restore = panel.getByRole("button", { name: "恢复未保存的网址", exact: true })
    await panel.getByRole("combobox").selectOption("custom")
    await url.fill(attemptedRegistry)
    policy.npm_source = { source: "custom", registry: normalizedRegistry }
    if (mismatch === "changed publisher key") {
      controls.conflict = true
      policy.expected_revision += 1
      policy.publishers[0]!.key.public_key = "ab".repeat(32)
    } else {
      controls.unapplied = true
    }
    await panel.getByRole("button", { name: "保存", exact: true }).click()
    const alert = page.getByRole("alert").filter({ hasText: /策略在确认后已变化|未能确认下载源已保存/ })
    await expect(alert).toBeVisible()
    await expect(url).toHaveValue(normalizedRegistry)
    await expect(panel.getByRole("status")).toBeEmpty()
    await expect(restore).toBeVisible()
    if (mismatch === "changed publisher key") {
      await restore.click()
      await expect(url).toHaveValue(attemptedRegistry)
    } else {
      policy.expected_revision += 1
      await alert.locator("..").getByRole("button").click()
      await expect(alert).toHaveCount(0)
      await expect(restore).toHaveCount(0)
    }
    expect(posts).toHaveLength(1)
  })
}
