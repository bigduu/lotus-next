import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

async function installSettingsFixture(page: Page, baseURL: string | undefined, sessionFeatures?: readonly string[]) {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, origin: new URL(entryUrl).origin, entryUrl,
  }, [], { serveStaticFromLocalServer: true, sessionFeatures })
  await page.route("**/api/v1/metrics/summary", (route) => route.fulfill({ json: { total_sessions: 3 } }))
  return { entryUrl, observation }
}

async function openSettings(page: Page, entryUrl: string, isMobile: boolean) {
  await page.goto(entryUrl)
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  return page.locator('[data-slot="settings-page"]')
}

test("Solid Lotus keeps appearance and owner settings in the real application shell", async ({ page, baseURL, isMobile }) => {
  const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
  const settings = await openSettings(page, entryUrl, isMobile)
  await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "浅色", exact: true }).click()
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/)
  const root = page.locator("html")
  const defaultAccent = await root.evaluate((element) => element.style.getPropertyValue("--primary"))
  await settings.getByRole("button", { name: "蓝色", exact: true }).click()
  await expect.poll(() => root.evaluate((element) => element.style.getPropertyValue("--primary"))).not.toBe(defaultAccent)
  if (isMobile) await settings.getByRole("combobox", { name: "系统设置" }).selectOption("providers")
  else await settings.getByRole("button", { name: "提供方", exact: true }).click()
  await expect(settings.getByRole("heading", { name: "提供方", exact: true })).toBeVisible()
  await expect(settings.locator("li.provider-connection").getByText("Fixture provider", { exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "返回聊天", exact: true }).click()
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/)
  expect(observation.pageErrors).toEqual([])
})

test("Solid environment settings hide stored secret values and use the refreshed revision after a conflict", async ({ page, baseURL, isMobile }) => {
  const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
  let revision = 7
  const revisions: number[] = []
  const initial = { name: "FIXTURE_EXISTING", secret: true, has_value: true, value: "fixture-stored-value" }
  await page.route("**/api/v1/bamboo/env-vars", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { revision, entries: [initial] } })
    const submitted = route.request().postDataJSON()
    revisions.push(submitted.expected_revision)
    if (revision === 7) {
      revision = 8
      return route.fulfill({ status: 409, json: { message: "fixture-conflict-detail" } })
    }
    expect(submitted).toEqual({
      expected_revision: 8, name: "FIXTURE_NEW", secret: true,
      credential_change: { action: "replace", value: "fixture-new-value" },
    })
    return route.fulfill({ json: { revision: 9, entries: [initial, { name: submitted.name, secret: true, has_value: true }] } })
  })

  const settings = await openSettings(page, entryUrl, isMobile)
  if (isMobile) await settings.getByRole("combobox", { name: "系统设置" }).selectOption("env")
  else await settings.getByRole("button", { name: "环境变量", exact: true }).click()
  await expect(settings.getByText("FIXTURE_EXISTING", { exact: true })).toBeVisible()
  await expect(settings.getByText("fixture-stored-value", { exact: true })).toHaveCount(0)
  await settings.getByLabel("名称(如 OPENAI_API_KEY)").fill("FIXTURE_NEW")
  await settings.getByText("密钥(掩码)", { exact: true }).click()
  const value = settings.getByLabel("值", { exact: true })
  await expect(value).toHaveAttribute("type", "password")
  await value.fill("fixture-new-value")
  const add = settings.getByRole("button", { name: "添加", exact: true })
  await add.click()
  await expect(settings.getByRole("alert")).toContainText("已刷新实际列表")
  await expect(settings.getByText("fixture-conflict-detail", { exact: true })).toHaveCount(0)
  await expect(value).toHaveValue("fixture-new-value")
  await add.click()
  await expect(settings.getByText("FIXTURE_NEW", { exact: true })).toBeVisible()
  await expect(value).toHaveValue("")
  await expect(settings.getByText("fixture-new-value", { exact: true })).toHaveCount(0)
  expect(revisions).toEqual([7, 8])
  expect(observation.pageErrors).toEqual([])
})

test("Solid masking settings preserve existing rules after a failed read", async ({ page, baseURL, isMobile }) => {
  const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
  const existing = { pattern: "fixture-existing", match_type: "exact", enabled: true }
  let allowRead = false
  let entries = [existing]
  let failSave = true
  const writes: unknown[] = []
  const validations: unknown[] = []
  await page.route("**/api/v1/bamboo/keyword-masking/validate", async (route) => {
    validations.push(route.request().postDataJSON())
    return route.fulfill({ json: { valid: true } })
  })
  await page.route("**/api/v1/bamboo/keyword-masking", async (route) => {
    if (route.request().method() === "GET") {
      return allowRead
        ? route.fulfill({ json: { policy_version: 1, entries, activity: {
          requests: entries.length, replacements: entries.length, restored_text: 0,
          restored_tool_arguments: 0, by_category: { MANUAL: entries.length },
        } } })
        : route.fulfill({ status: 403, json: { message: "fixture-read-unavailable" } })
    }
    const next = route.request().postDataJSON()
    writes.push(next)
    if (failSave) return route.fulfill({ status: 503, json: { message: "private-error-detail" } })
    entries = next
    return route.fulfill({ json: { entries } })
  })

  const settings = await openSettings(page, entryUrl, isMobile)
  const choose = async (tab: "masking" | "general") => {
    if (isMobile) await settings.locator("#settings-category").selectOption(tab)
    else await settings.getByRole("button", { name: tab === "masking" ? "发送前脱敏" : "通用", exact: true }).click()
  }
  await choose("masking")
  await expect(settings.getByRole("alert")).toBeVisible()
  const pattern = settings.getByLabel("要掩码的内容 / 模式")
  const add = settings.getByRole("button", { name: "新增规则" })
  const save = settings.getByRole("button", { name: "保存", exact: true })
  const custom = settings.getByText("高级 · 自定义规则", { exact: true })
  await expect(pattern).not.toBeVisible()
  await custom.click()
  await expect(pattern).toBeDisabled()
  await expect(add).toBeDisabled()
  await expect(save).toBeDisabled()
  expect(writes).toEqual([])

  allowRead = true
  await settings.getByRole("button", { name: "重试", exact: true }).click()
  await expect(settings.getByText("fixture-existing", { exact: true })).toBeVisible()
  const stats = settings.getByRole("region", { name: "脱敏统计" })
  const counts = stats.getByRole("status").locator("dd")
  await expect(counts).toHaveText(["1", "0"])
  await expect(stats).toContainText("1 次脱敏请求")
  await pattern.fill("fixture-new")
  await add.click()
  await expect(settings.getByText("fixture-new", { exact: true })).toBeVisible()
  const sample = settings.getByRole("textbox", { name: "原文", exact: true })
  await sample.fill("fixture-existing SAMPLE-LOCAL fixture-new")
  await expect(settings.getByText("[MASKED] SAMPLE-LOCAL [MASKED]", { exact: true })).toBeVisible()
  expect(writes).toEqual([])
  expect(validations).toEqual([])
  await choose("general")
  await expect(page.getByText("放弃未保存的脱敏规则？")).toBeVisible()
  await page.getByRole("button", { name: "继续编辑" }).click()
  await save.click()
  await expect(settings.getByRole("alert")).toContainText("无法确认保存结果")
  await expect(settings).not.toContainText("private-error-detail")
  await expect(settings.getByText("fixture-new", { exact: true })).toBeVisible()
  failSave = false
  await save.click()
  await expect(settings.getByText("规则已保存，尚未确认生效。")).toBeVisible()
  await expect(counts).toHaveText(["2", "0"])
  await expect(stats).toContainText("2 次脱敏请求")
  await expect(stats.getByRole("button", { name: "重播演示" })).toBeVisible()
  const next = [existing, { pattern: "fixture-new", match_type: "exact", enabled: true }]
  expect(writes).toEqual([next, next])
  expect(validations).toEqual([next, next])
  await choose("general")
  await choose("masking")
  await custom.click()
  await expect(settings.getByText("fixture-new", { exact: true })).toBeVisible()
  await expect(sample).toHaveValue("")
  await settings.getByRole("button", { name: "删除规则 2" }).click()
  entries = [existing]
  await pattern.fill("draft-after-conflict")
  await add.click()
  await save.click()
  await expect(settings.getByRole("alert")).toContainText("Host 上的规则已更改")
  await expect(save).toBeDisabled()
  expect(writes).toHaveLength(2)
  allowRead = false
  await settings.getByRole("button", { name: "取消", exact: true }).click()
  await expect(settings.getByRole("alert")).toContainText("无法读取规则")
  await expect(settings.getByText("draft-after-conflict")).toHaveCount(0)
  await expect(settings.getByText("fixture-existing", { exact: true })).toHaveCount(0)
  await expect(settings.getByText("有未保存的更改")).toHaveCount(0)
  await choose("general")
  await expect(settings.getByRole("heading", { name: "通用", exact: true })).toBeVisible()
  allowRead = true
  await choose("masking")
  await custom.click()
  await expect(settings.getByText("fixture-existing", { exact: true })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

for (const locale of ["zh-CN", "en-US"]) {
  test("Masking restoration and Host counters in " + locale, async ({ page, baseURL, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 390, height: 844 })
    const zh = locale === "zh-CN"
    const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
    await page.addInitScript((language) => {
      localStorage.setItem("lotus_ui_locale_v1", language)
      localStorage.setItem("lotus_experience_mode_v1", "simple")
    }, locale)
    const entries = [{ pattern: "manual-demo", enabled: true, match_type: "exact" }]
    const presets = { actions: {}, accounts: [], folder_names: [], strict: false }
    let data = { keyword_masking: { entries, presets_v2: presets } }
    let revision = 5
    let denied = false
    let requests = 3
    let runtimeState = "applied"
    let reportedEntries = entries
    await page.route("**/api/v1/bamboo/keyword-masking", (route) => {
      if (denied) return route.fulfill({ status: 403, json: { message: "private-error" } })
      return route.fulfill({ json: {
        policy_version: 2, entries: reportedEntries, provider_runtime: { state: runtimeState, published_revision: revision, applied_revision: revision },
        activity: { requests, replacements: 7, restored_text: 2, restored_tool_arguments: 1,
          by_category: { PATH: 4, MANUAL: 3 }, samples: ["private-data"] },
      } })
    })
    await page.route("**/api/v1/bamboo/keyword-masking/validate", (route) => route.fulfill({ json: { valid: true } }))
    await page.route("**/api/v1/bamboo/config/sections/model-policy", (route) => {
      if (route.request().method() === "PUT") {
        const payload = route.request().postDataJSON()
        expect(payload).toEqual({ expected_revision: revision, data: { keyword_masking: {
          entries, presets_v2: { ...presets, ...(revision === 5 ? { restore_replies: true } : { restore_file_paths: true }) },
        } } })
        data = payload.data
        revision++
      }
      return route.fulfill({ json: { revision, status: "healthy", data } })
    })
    const settings = page.locator('[data-slot="settings-page"]')
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click()
    await page.goto(entryUrl)
    if (isMobile) await click(zh ? "菜单" : "Menu")
    await click(zh ? "系统设置" : "System Settings")
    if (isMobile) await settings.locator("#settings-category").selectOption("masking")
    else await click(zh ? "发送前脱敏" : "Outbound masking")
    const stats = settings.getByRole("region", { name: zh ? "脱敏统计" : "Masking activity" })
    const values = stats.getByRole("status").locator("dd")
    const refresh = () => click(zh ? "刷新统计" : "Refresh counts")
    const replies = settings.getByRole("switch", { name: zh ? "还原智能体回复" : "Restore agent replies" })
    const paths = settings.getByRole("switch", { name: zh ? "还原文件路径" : "Restore file paths" })
    await expect(values).toHaveText(["7", "3"])
    await expect(stats).toContainText(zh ? "3 次脱敏请求" : "Masked requests · 3")
    await expect(stats.getByRole("status").locator("li")).toHaveText(zh
      ? ["个人路径 4", "自定义规则 3", "回复 2", "工具参数 1"]
      : ["Personal paths 4", "Custom rules 3", "Replies 2", "Tool inputs 1"])
    await expect(stats).toContainText(zh ? "自定义规则 3" : "Custom rules 3")
    await expect(stats).not.toContainText("private-data")
    await expect(replies).toBeDisabled()
    await expect(paths).toBeDisabled()
    await expect(paths).toHaveAccessibleDescription(zh ? /Read、Write、Edit 和 Glob 的路径参数/ : /Read, Write, Edit and Glob\./)
    await expect(replies).toHaveAccessibleDescription(/\[MASKED\].*\[MANUAL_…\]/)
    const demo = stats.locator("ol")
    await expect(demo.locator("code")).toHaveText(["alex@example.invalid", "[EMAIL_f3a1…]", "alex@example.invalid"])
    const replay = stats.getByRole("button", { name: zh ? "重播演示" : "Replay demo" })
    await replay.click()
    await expect.poll(() => demo.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBeGreaterThan(0)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await expect(replay).toBeHidden()
    await click(zh ? "路径" : "Path")
    await expect(demo.locator("code")).toHaveText(["/Users/demo/notes.txt", "/Users/[PATH_9bc2…]/notes.txt", "/Users/demo/notes.txt"])
    expect(await demo.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
    await expect(stats.getByText("/Users/[PATH_9bc2…]/notes.txt", { exact: true })).toBeVisible()
    await expect(stats.getByText("/Users/demo/notes.txt", { exact: true })).toHaveCount(2)
    expect(await settings.locator(".settings-panel").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await click(zh ? "切换到高级模式编辑规则" : "Switch to Advanced to edit rules")
    await expect(replies).toHaveAttribute("aria-checked", "false")
    await expect(paths).toHaveAttribute("aria-checked", "false")
    await replies.click()
    const sample = settings.getByRole("textbox", { name: zh ? "原文" : "Original text", exact: true })
    await sample.fill("synthetic draft")
    const loaded = settings.getByText(zh ? "版本 5" : "Rev. 5", { exact: true })
    const unknown = settings.getByRole("heading", { name: zh ? "生效范围未知" : "Coverage unknown" })
    await expect(loaded).toBeVisible()
    denied = true
    await refresh()
    await expect(values).toHaveCount(0)
    await expect(stats).not.toContainText("private-error")
    await expect(unknown).toBeVisible()
    await expect(loaded).toHaveCount(0)
    await expect(replies).toHaveAttribute("aria-checked", "true")
    denied = false
    requests++
    await refresh()
    await expect(values).toHaveText(["7", "3"])
    await expect(stats).toContainText(zh ? "4 次脱敏请求" : "Masked requests · 4")
    await expect(stats.getByRole("status").locator("li")).toHaveText(zh
      ? ["个人路径 4", "自定义规则 3", "回复 2", "工具参数 1"]
      : ["Personal paths 4", "Custom rules 3", "Replies 2", "Tool inputs 1"])
    await expect(loaded).toBeVisible()
    runtimeState = "failed"
    await refresh()
    await expect(settings.getByRole("heading", { name: zh ? /加载规则失败/ : /Loading failed/ })).toBeVisible()
    runtimeState = "applied"
    reportedEntries = []
    await refresh()
    await expect(unknown).toBeVisible()
    reportedEntries = entries
    await refresh()
    await expect(loaded).toBeVisible()
    revision++
    await refresh()
    await expect(unknown).toBeVisible()
    revision--
    await refresh()
    await expect(loaded).toBeVisible()
    await expect(sample).toHaveValue("synthetic draft")
    await expect(replies).toHaveAttribute("aria-checked", "true")
    await click(zh ? "保存" : "Save")
    await expect(settings.getByText(zh ? "版本 6" : "Rev. 6", { exact: true })).toBeVisible()
    await replies.click()
    await paths.click()
    await click(zh ? "保存" : "Save")
    await expect(settings.getByText(zh ? "版本 7" : "Rev. 7", { exact: true })).toBeVisible()
    await replies.click()
    await click(zh ? "取消" : "Cancel")
    await expect(replies).toHaveAttribute("aria-checked", "false")
    await expect(paths).toHaveAttribute("aria-checked", "true")
    expect(observation.pageErrors).toEqual([])
  })

  test("Masking presets preview, cancel, save and reopen in " + locale, async ({ page, baseURL, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 390, height: 844 })
    const zh = locale === "zh-CN"
    const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
    await page.addInitScript((language) => {
      localStorage.setItem("lotus_ui_locale_v1", language)
      localStorage.setItem("lotus_experience_mode_v1", "simple")
    }, locale)
    const entries = [{ pattern: "retained-demo", enabled: true, match_type: "exact" }]
    let data = { keyword_masking: { entries }, patrol_model: "retained-model" }
    let revision = 7
    const runtime = () => ({ state: "applied", published_revision: revision, applied_revision: revision })
    await page.route("**/api/v1/bamboo/keyword-masking", (route) =>
      route.fulfill({ json: { policy_version: 2, provider_runtime: runtime(), entries } }))
    await page.route("**/api/v1/bamboo/keyword-masking/validate", (route) => route.fulfill({ json: { valid: true } }))
    const selected = { actions: { china_resident_id: "mask", path: "mask", credential_mode: "block" }, accounts: [], folder_names: ["demo-folder"], strict: false }
    await page.route("**/api/v1/bamboo/config/sections/model-policy", (route) => {
      if (route.request().method() === "PUT") {
        if (revision === 8) return route.fulfill({ status: 409, json: { message: "conflict" } })
        const payload = route.request().postDataJSON()
        expect(payload).toEqual({ expected_revision: 7, data: {
          ...data, keyword_masking: { entries, presets_v2: selected },
        } })
        data = payload.data
        revision += 1
      }
      return route.fulfill({ json: { revision, status: "healthy", data } })
    })
    const path = "[PATH_0123456789abcdef01234567]"
    const id = "[CN_ID_9876543210abcdef98765432]"
    const converted = "/Users/" + path + "/notes.txt " + id
    const pending = Promise.withResolvers<void>()
    let checks = 0
    await page.route("**/api/v1/bamboo/keyword-masking/preview", async (route) => {
      const payload = route.request().postDataJSON()
      const n = ++checks
      if (n === 1) await pending.promise
      if (n === 3) return route.fulfill({ status: 403, json: { message: "denied" } })
      const held = payload.has_media && payload.presets_v2.strict
      const blockPath = payload.presets_v2.actions.path === "block"
      const action = blockPath ? "block" : "mask"
      expect(payload).toMatchObject({ version: 2, entries, presets_v2: { ...selected, actions: { ...selected.actions, path: action }, strict: held } })
      expect(payload.text).toContain("119999200002290015")
      return route.fulfill({ json: {
        version: 2, source: "draft", matches_published: false, enabled_rules: 1,
        provider_runtime: n === 2 ? { ...runtime(), state: "failed" } : runtime(),
        strict: held, placeholder_scope: "preview", replacements: 2,
        configured_roles: { chat: { provider: "fixture-a", model: "text-model" },
          vision: held ? null : { provider: "fixture-b", model: "image-model" } },
        ...(held ? { hold: "unchecked_media" } : blockPath ? { hold: "sensitive_value" } : { hold: null, text: n === 1 ? "stale-result" : converted }),
        categories: { credential_mode: { action: "block", count: 0 }, path: { action, count: 1 }, china_resident_id: { action: "mask", count: 1 } },
        coverage: { scope: "outbound_text", text: "checked", image_pixels: "not_checked", file_bytes: "not_checked",
          external_tools: "not_checked", protocol_fields: "not_checked" },
      } })
    })
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click()
    const settings = page.locator('[data-slot="settings-page"]')
    const open = async () => {
      await page.goto(entryUrl)
      if (isMobile) await click(zh ? "菜单" : "Menu")
      await click(zh ? "系统设置" : "System Settings")
      if (isMobile) await settings.locator("#settings-category").selectOption("masking")
      else await click(zh ? "发送前脱敏" : "Outbound masking")
    }
    await open()
    const summary = (name: string) => settings.locator("summary").filter({ hasText: name })
    const ids = summary(zh ? "证件与金融信息" : "IDs & finance")
    const paths = summary(zh ? "路径、设备与网络" : "Paths, devices & networks")
    const trigger = (label: string) => settings.locator('[data-slot="select-trigger"][aria-label="' + label + '"]')
    const idField = trigger(zh ? "中国居民身份证号" : "Mainland China resident ID")
    const pathField = trigger(zh ? "个人路径" : "Personal paths")
    await expect(settings.getByText(zh ? "策略已加载" : "Policy loaded", { exact: true })).toBeVisible()
    await expect(settings.getByRole("switch", { name: zh ? "还原智能体回复" : "Restore agent replies" })).toHaveCount(0)
    await expect(settings.getByText(zh ? /暂未提供脱敏统计/ : /did not return masking statistics/)).toBeVisible()
    await expect(idField).toHaveCount(0)
    await click(zh ? "切换到高级模式编辑规则" : "Switch to Advanced to edit rules")
    const contact = summary(zh ? "姓名与联系方式" : "Names & contact details")
    await contact.click()
    const user = trigger(zh ? "指定用户名" : "Account names")
    await user.click()
    await page.getByRole("option", { name: zh ? "脱敏" : "Mask", exact: true }).click()
    const names = settings.getByRole("textbox", { name: zh ? "用户名，每行一个" : "Account names, one per line" })
    await names.fill("demo_user\n")
    await user.click()
    await page.getByRole("option", { name: zh ? "关闭" : "Off", exact: true }).click()
    await expect(names).toBeVisible()
    await names.fill("")
    await contact.click()
    await ids.click()
    await paths.click()
    const credentials = summary(zh ? "凭据" : "Credentials")
    await credentials.click()
    const selectPresets = async () => {
      await trigger(zh ? "密钥与密码" : "Keys and passwords").click()
      await page.getByRole("option", { name: zh ? "阻止发送" : "Block", exact: true }).click()
      await settings.getByRole("textbox", { name: zh ? "私密目录名，每行一个" : "Private folder names, one per line" }).fill("demo-folder")
      for (const field of [idField, pathField]) {
        await field.click()
        await page.getByRole("option", { name: zh ? "脱敏" : "Mask", exact: true }).click()
      }
    }
    await selectPresets()
    await click(zh ? "取消" : "Cancel")
    await expect(pathField).toHaveText(zh ? "关闭" : "Off")
    await selectPresets()
    await expect(settings.getByText("retained-demo", { exact: true })).toBeHidden()
    await click(zh ? "试用示例" : "Try an example")
    const check = settings.getByRole("button", { name: zh ? "在 Host 检查" : "Check on Host", exact: true })
    const strict = settings.getByRole("switch", { name: zh ? "严格模式" : "Strict mode", exact: true })
    await check.click()
    await expect.poll(() => checks).toBe(1)
    await strict.click()
    pending.resolve()
    await settings.getByRole("switch", { name: zh ? "模拟附带截图" : "Simulate a screenshot" }).click()
    await check.click()
    await expect(settings.getByText(zh ? /不会发送/ : /Nothing would be sent/)).toBeVisible()
    await expect(settings.getByText(zh ? /消息文本已检查/ : /Message text checked/)).toBeVisible()
    await expect(settings.getByText(zh ? /视觉模型 · 未知/ : /Vision · Unknown/)).toBeVisible()
    await expect(settings.getByText("fixture-a / text-model", { exact: false })).toHaveCount(1)
    await expect(settings.getByText(zh ? /截图文字和文件字节未检查/ : /Screenshot text and file bytes/i)).toBeVisible()
    await expect(settings.locator("mark")).toHaveCount(0)
    await expect(settings).not.toContainText("stale-result")
    const failed = settings.getByRole("heading", { name: zh ? /加载规则失败/ : /Loading failed/ })
    await expect(failed).toBeVisible()
    await strict.click()
    await expect(failed).toBeVisible()
    await check.click()
    await expect(settings.getByText(zh ? /Host 未返回/ : /Host could not provide/)).toBeVisible()
    await expect(settings.getByText(zh ? "生效范围未知" : "Coverage unknown", { exact: true })).toBeVisible()
    await check.click()
    await expect(settings.locator("mark")).toHaveText([path, id])
    await expect(settings.getByText("fixture-b / image-model", { exact: false })).toBeVisible()
    await expect(check).toBeFocused()
    expect(revision).toBe(7)
    await pathField.click()
    await page.getByRole("option", { name: zh ? "阻止发送" : "Block", exact: true }).click()
    await check.click()
    await expect(settings).toContainText(zh ? "截图仍可能先发给视觉模型" : "screenshot may still go to Vision first")
    await expect(settings).not.toContainText(zh ? "不会发送" : "Nothing would be sent")
    await expect(settings.locator("mark")).toHaveCount(0)
    await pathField.click()
    await page.getByRole("option", { name: zh ? "脱敏" : "Mask", exact: true }).click()
    expect(await settings.locator(".settings-panel").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await click(zh ? "保存" : "Save")
    const loaded = settings.getByText(zh ? "版本 8" : "Rev. 8", { exact: true })
    await expect(loaded).toBeVisible()
    await open()
    await expect(loaded).toBeVisible()
    await paths.click()
    await expect(settings.getByText(zh ? "脱敏" : "Mask", { exact: true }).filter({ visible: true })).toHaveCount(1)
    await click(zh ? "切换到高级模式编辑规则" : "Switch to Advanced to edit rules")
    await strict.click()
    await click(zh ? "保存" : "Save")
    await expect(settings.getByText(zh ? /Host 上的规则已更改/ : /Rules changed on the Host/)).toBeVisible()
    await expect(settings.getByRole("button", { name: zh ? "保存" : "Save", exact: true })).toBeDisabled()
    await expect(strict).toHaveAttribute("aria-checked", "true")
    await click(zh ? "取消" : "Cancel")
    await expect(loaded).toBeVisible()
    await expect(strict).toHaveAttribute("aria-checked", "false")
    expect(observation.pageErrors).toEqual([])
  })

  test("Masking summary distinguishes unsupported presets and Unicode rules in " + locale, async ({ page, baseURL, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 390, height: 844 })
    const zh = locale === "zh-CN"
    const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
    await page.addInitScript((language) => {
      localStorage.setItem("lotus_ui_locale_v1", language)
      localStorage.setItem("lotus_experience_mode_v1", "simple")
    }, locale)
    const sent: string[] = []
    const pattern = "\\p{Han}+"
    page.on("request", (request) => {
      if ((request.url() + request.postData()).includes("LOCAL_1067")) sent.push(request.method())
    })
    await page.route("**/api/v1/bamboo/keyword-masking", (route) => {
      expect(route.request().method()).toBe("GET")
      return route.fulfill({ json: { entries: [{ pattern, match_type: "regex", enabled: true }] } })
    })
    await page.goto(entryUrl)
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click()
    if (isMobile) await click(zh ? "菜单" : "Menu")
    await click(zh ? "系统设置" : "System Settings")
    const settings = page.locator('[data-slot="settings-page"]')
    if (isMobile) await settings.locator("#settings-category").selectOption("masking")
    else await click(zh ? "发送前脱敏" : "Outbound masking")
    await expect(settings.getByText(zh ? "生效范围未知" : "Coverage unknown", { exact: true })).toBeVisible()
    await expect(settings.getByText(zh ? /暂不支持预设/ : /Presets unavailable/)).toBeVisible()
    await expect(settings.getByText(pattern, { exact: true })).toHaveCount(0)
    await settings.getByText("ID-DEMO-0000", { exact: true }).click()
    await expect(settings.getByText(zh ? /中国居民身份证号/ : /Chinese resident IDs/)).toBeVisible()
    await settings.getByText("/Users/demo/notes.txt", { exact: true }).click()
    await expect(settings.getByText(zh ? /主目录用户名/ : /Home folder usernames/)).toBeVisible()
    await click(zh ? "切换到高级模式编辑规则" : "Switch to Advanced to edit rules")
    await click(zh ? "试用示例" : "Try an example")
    const sample = settings.getByRole("textbox", { name: zh ? "原文" : "Original text", exact: true })
    await expect(sample).toHaveValue(/\/Users\/demo/)
    await sample.fill("青熊示例 LOCAL_1067")
    await expect(settings.getByText(zh ? /需由 Bamboo 判断/ : /Only Bamboo can evaluate/)).toBeVisible()
    await expect(settings.getByText(zh ? /截图中的文字/ : /Screenshot text/)).toBeVisible()
    await expect(settings.locator("mark")).toHaveCount(0)
    await expect(sample).toBeFocused()
    const fits = await settings.locator(".settings-panel").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
    expect(fits).toBe(true)
    expect(sent).toEqual([])
    const check = settings.getByRole("button", { name: zh ? "在 Host 检查" : "Check on Host", exact: true })
    const published = settings.getByText(zh ? "自定义规则已加载" : "Custom rules loaded", { exact: true })
    const requests: unknown[] = []
    const first = Promise.withResolvers<void>()
    const third = Promise.withResolvers<void>()
    const prefix = "a".repeat(2000)
    const full = prefix + "青熊 DEMO"
    await page.route("**/api/v1/bamboo/keyword-masking/preview", async (route) => {
      const payload = route.request().postDataJSON()
      requests.push(payload)
      const n = requests.length
      if (n === 1) await first.promise
      if (n === 3) await third.promise
      if (n === 5) return route.fulfill({ status: 403, json: { message: "private-preview-error" } })
      const draft = payload.entries.length === 0
      return route.fulfill({ json: {
        version: 1, source: "draft", matches_published: !draft, enabled_rules: draft ? 0 : 1,
        replacements: draft ? 0 : 1, text: draft ? payload.text : n === 2 ? prefix + "[MASKED] DEMO" : "stale-result",
        provider_runtime: { state: "applied", applied_revision: 14, published_revision: 14 },
        coverage: { scope: "manual_text", image_pixels: "not_checked", file_bytes: "not_checked",
          external_tools: "not_checked", protocol_fields: "not_checked" },
      } })
    })
    await sample.fill(full)
    await check.click()
    await expect.poll(() => requests.length).toBe(1)
    await sample.fill("青熊 DEMO changed")
    first.resolve()
    await expect(sample).toBeFocused()
    await expect(settings.getByText(zh ? /需由 Bamboo 判断/ : /Only Bamboo can evaluate/)).toBeVisible()
    await sample.fill("")
    await page.keyboard.insertText(full)
    await expect(sample).toHaveValue(full)
    await check.click()
    await expect(settings.getByText(prefix + "[MASKED] DEMO", { exact: true })).toBeVisible()
    await expect(settings.getByText(zh ? /已加载策略版本 14/ : /loaded policy revision 14/)).toBeVisible()
    await expect(check).toBeFocused()
    await expect(published).toBeVisible()
    expect(requests[1]).toEqual({ text: full, entries: [{ pattern, match_type: "regex", enabled: true }] })
    await check.click()
    await expect.poll(() => requests.length).toBe(3)
    await settings.getByText(zh ? "高级 · 自定义规则" : "Advanced · Custom rules", { exact: true }).click()
    await settings.getByRole("button", { name: zh ? "删除规则 1" : "Delete rule 1" }).click()
    third.resolve()
    await expect(published).toHaveCount(0)
    await check.click()
    await expect(settings.getByText(zh ? /本次检查仅使用草稿/ : /This check used the draft/)).toBeVisible()
    expect(requests[3]).toEqual({ text: full, entries: [] })
    await expect(settings).not.toContainText("stale-result")
    await check.click()
    await expect(settings.getByText(zh ? /Host 未返回/ : /Host could not provide/)).toBeVisible()
    await expect(settings).not.toContainText("private-preview-error")
    await expect(published).toHaveCount(0)
    await sample.fill("例".repeat(1400))
    await expect(check).toBeDisabled()
    await expect(settings.getByRole("alert")).toContainText("4096")
    await sample.fill("x".repeat(4096))
    await expect(check).toBeEnabled()
    await page.keyboard.insertText("x")
    await expect(sample).toHaveValue("x".repeat(4097))
    await expect(check).toBeDisabled()
    await expect(settings.getByRole("alert")).toContainText("4096")
    expect(requests).toHaveLength(5)
    expect(sent).toEqual([])
    expect(observation.pageErrors).toEqual([])
  })
}

test("Solid prompt settings save a custom preset and preserve built-in presets", async ({ page, baseURL, isMobile }) => {
  const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
  const builtIn = { id: "fixture-default", name: "Fixture default", content: "Built-in contents", is_default: true }
  let presets = [builtIn]
  await page.route("**/api/v1/prompt-presets", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { prompts: presets } })
    const submitted = route.request().postDataJSON()
    expect(submitted).toMatchObject({ name: "Fixture custom preset", content: "Fixture instruction" })
    const prompt = { ...submitted, is_default: false }
    presets = [...presets, prompt]
    return route.fulfill({ status: 201, json: { prompt } })
  })

  const settings = await openSettings(page, entryUrl, isMobile)
  if (isMobile) await settings.getByRole("combobox", { name: "系统设置" }).selectOption("prompts")
  else await settings.getByRole("button", { name: "提示词", exact: true }).click()
  const builtInItem = settings.getByRole("listitem").filter({ hasText: "Fixture default" })
  await expect(builtInItem.getByText("默认", { exact: true })).toBeVisible()
  await expect(builtInItem.getByRole("button")).toHaveCount(0)

  await settings.getByRole("button", { name: "新增", exact: true }).click()
  const editor = page.getByRole("dialog", { name: "新增预设" })
  await editor.getByLabel("名称", { exact: true }).fill("Fixture custom preset")
  await editor.getByLabel("提示词内容", { exact: true }).fill("Fixture instruction")
  await editor.getByRole("button", { name: "保存", exact: true }).click()
  await expect(editor).toBeHidden()
  const customItem = settings.getByRole("listitem").filter({ hasText: "Fixture custom preset" })
  await expect(customItem.getByText("Fixture instruction", { exact: true })).toBeVisible()
  await expect(customItem.getByRole("button", { name: "编辑", exact: true })).toBeEnabled()

  const enhancement = settings.getByLabel("提示词增强", { exact: true })
  await enhancement.fill("Fixture enhancement")
  await settings.getByRole("button", { name: "保存", exact: true }).click()
  await expect(settings.getByRole("status")).toHaveText("已保存")
  await settings.getByRole("button", { name: "返回聊天", exact: true }).click()
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  await expect(enhancement).toHaveValue("Fixture enhancement")
  expect(observation.pageErrors).toEqual([])
})

test("state-first selection survives reopening and can be switched off", async ({ page, baseURL, isMobile }) => {
  const { entryUrl, observation } = await installSettingsFixture(page, baseURL, ["context_state_first"])
  let strategy = "retrieval_window"
  const writes: unknown[] = []
  await page.route("**/api/v1/bamboo/config?effective_context_strategy=true", route => route.fulfill({
    json: { ...(strategy !== "retrieval_window" && { context_management: { strategy } }), effective_context_strategy: strategy },
  }))
  await page.route("**/api/v1/bamboo/config/sections/core", route => {
    expect(route.request().method()).toBe("PATCH")
    const { changes } = route.request().postDataJSON()
    writes.push(changes.context_management)
    strategy = changes.context_management.strategy
    return route.fulfill({ json: { data: changes, revision: writes.length } })
  })
  async function openContext() {
    const settings = await openSettings(page, entryUrl, isMobile)
    if (isMobile) await settings.getByRole("combobox", { name: "系统设置" }).selectOption("system")
    else await settings.getByRole("button", { name: "系统", exact: true }).click()
    return settings.locator("section").filter({ has: page.getByRole("radiogroup", { name: "上下文管理", exact: true }) })
  }
  for (const [from, to] of [["原文检索窗口", "目的与状态优先"], ["目的与状态优先", "完整对话摘要"]]) {
    const context = await openContext()
    await expect(context.getByRole("radio", { name: from, exact: true })).toBeChecked()
    await context.getByRole("radio", { name: to, exact: true }).check()
    await context.getByRole("button", { name: "保存", exact: true }).click()
    await expect(context.getByRole("status")).toContainText("已保存")
  }
  await expect((await openContext()).getByRole("radio", { name: "完整对话摘要", exact: true })).toBeChecked()
  expect(writes).toEqual([
    { strategy: "state_first", retrieval_window: { history_tool_required: true, fallback_strategy: "none" } }, { strategy: "summary" },
  ])
  expect(observation.pageErrors).toEqual([])
})

test("Solid system settings preserve current model limits and require explicit strategy readback", async ({ page, baseURL, isMobile }) => {
  const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
  const originalLimits = [{ model_pattern: "fixture-model", max_context_tokens: 80_000 }]
  const currentLimits = [{ model_pattern: "fixture-model", max_context_tokens: 96_000 }]
  let limits = originalLimits
  const config = { proxy_auth_mode: "auto", context_management: { strategy: "summary" }, features: { ticket_mutation: true, ticket_dispatch: false } }
  const writes: unknown[] = []
  let stored = config
  await page.route("**/api/v1/bamboo/config", (route) => {
    expect(route.request().method()).toBe("GET")
    return route.fulfill({ json: { ...stored, model_limits: limits } })
  })
  await page.route("**/api/v1/bamboo/config/sections/core", (route) => {
    expect(route.request().method()).toBe("PATCH")
    const { base, changes } = route.request().postDataJSON()
    expect(base).toEqual({ context_management: { strategy: "summary", retrieval_window: null } })
    writes.push(changes)
    // A successful write still needs to be confirmed by a fresh read.
    if (writes.length > 1) stored = { ...stored, ...changes }
    return route.fulfill({ json: { data: changes, revision: writes.length } })
  })

  const settings = await openSettings(page, entryUrl, isMobile)
  if (isMobile) await settings.getByRole("combobox", { name: "系统设置" }).selectOption("system")
  else await settings.getByRole("button", { name: "系统", exact: true }).click()
  await expect(settings.getByRole("heading", { name: "Supervisor", exact: true })).toBeVisible()
  const context = settings.locator("section").filter({ has: page.getByRole("radiogroup", { name: "上下文管理", exact: true }) })
  const strategy = context.getByRole("radio", { name: "原文检索窗口", exact: true })
  await strategy.check()
  limits = currentLimits
  const save = context.getByRole("button", { name: "保存", exact: true })
  await save.click()
  await expect(context.getByRole("alert")).toBeVisible()
  await expect(strategy).toBeChecked()
  await save.click()
  await expect(context.getByRole("status")).toHaveText("策略已保存，正在进行的压缩保持原策略。")
  const expected = {
    context_management: { strategy: "retrieval_window", retrieval_window: { history_tool_required: true, fallback_strategy: "none" } },
  }
  expect(writes).toEqual([expected, expected])
  expect(limits).toEqual(currentLimits)

  const compatibility = settings.getByRole("switch", { name: "图形兼容模式" })
  await compatibility.press("Space")
  await expect(page.locator("body")).toHaveAttribute("data-vdi-safe", "true")
  await compatibility.press("Space")
  await expect(page.locator("body")).toHaveAttribute("data-vdi-safe", "false")
  expect(observation.pageErrors).toEqual([])
})

test("Solid session maintenance only reads back after an unconfirmed conversation clear", async ({ page, baseURL, isMobile }) => {
  const { entryUrl, observation } = await installSettingsFixture(page, baseURL)
  let requested = 0
  await page.route("**/api/v1/sessions/all-surface-session/clear", async (route) => {
    expect(route.request().method()).toBe("POST")
    requested += 1
    return route.fulfill({ json: { success: true, session_id: "incorrect-receipt" } })
  })
  await page.goto(entryUrl)
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "All-surface acceptance", exact: true }).click()
  if (isMobile) await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = page.locator('[data-slot="settings-page"]')
  if (isMobile) await settings.getByRole("combobox", { name: "系统设置" }).selectOption("system")
  else await settings.getByRole("button", { name: "系统", exact: true }).click()
  await settings.getByRole("button", { name: "清除会话消息", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "清除这个会话的消息？", exact: true })
  await expect(dialog).toContainText("all-surface-session")
  await dialog.getByRole("button", { name: "清除会话消息", exact: true }).click()
  await expect(dialog.getByRole("alert")).toContainText("结果未知")
  await expect(dialog.getByRole("button", { name: "清除会话消息", exact: true })).toHaveCount(0)
  await dialog.getByRole("button", { name: "刷新存储状态", exact: true }).click()
  await expect(dialog.getByRole("status")).toContainText("未发送新的清理请求")
  expect(requested).toBe(1)
  expect(observation.pageErrors).toEqual([])
})
