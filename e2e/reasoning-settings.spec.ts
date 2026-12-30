import { expect, test } from "@playwright/test"
import {
  installArtifactRuntime,
  standaloneScenario,
} from "./support/artifactRuntime.js"
import { modelEffortPicker, selectEffort } from "./support/modelEffortPicker.js"
import { closeSettings, selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.js"

const providerSnapshot = {
  default_provider_instance_id: "fixture-provider",
  instances: [
    {
      id: "fixture-provider",
      type: "openai",
      label: "Fixture provider",
      enabled: true,
      config: {
        model: "fixture-model",
        // Deliberately differs from the Chat-role setting below. The composer
        // must mirror the role selection, not resolve this instance fallback.
        reasoning_effort: "medium",
      },
    },
  ],
  defaults: {
    chat: {
      provider: "fixture-provider",
      model: "fixture-model",
      reasoning_effort: "max",
    },
  },
  features: { provider_model_ref: true },
}

test("new conversation mirrors the Chat reasoning setting instead of stale Medium state", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium", "desktop settings workflow")

  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("chat_input_reasoning_last_used_v1", "medium")
    localStorage.setItem(
      "chat_input_reasoning_by_session_v1",
      JSON.stringify({ "": "medium", __new_chat_pane2__: "medium" }),
    )
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    providerInstancesResponse: providerSnapshot,
  })

  await page.goto(standaloneScenario.entryUrl)

  // Existing sessions retain their own durable reasoning value.
  const composerReasoning = modelEffortPicker(page)
  await expect(composerReasoning).toContainText("中")

  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  await page.getByRole("button", { name: "提供方", exact: true }).click()
  await expect(
    page.getByRole("combobox", { name: "对话(必填)推理强度", exact: true }),
  ).toContainText("最大")
  await page.getByRole("button", { name: "返回聊天", exact: true }).click()

  await page.getByRole("button", { name: "新建会话", exact: true }).click()
  await expect(composerReasoning).toContainText("最大")

  const input = page.getByRole("textbox", { name: "消息", exact: true })
  await input.fill("typing must not reset the configured effort")
  await expect(composerReasoning).toContainText("最大")

  // Auto and Off are separate, selectable states.
  await selectEffort(page, "关闭")
  await expect(composerReasoning).toContainText("关闭")
  await selectEffort(page, "自动")
  await expect(composerReasoning).toContainText("自动")

  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("Chat preferences save Ultra orchestration and keep the model effort on new chat requests", async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const snapshot = {
    ...providerSnapshot,
    features: { ...providerSnapshot.features, chat_ultra_by_default: false },
  }
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { providerInstancesResponse: snapshot })
  const writes: Record<string, unknown>[] = []
  const chats: Record<string, unknown>[] = []
  await page.route("**/api/v1/bamboo/config", (route) => {
    const request = route.request()
    if (request.method() === "POST") {
      const patch = request.postDataJSON()
      writes.push(patch)
      Object.assign(snapshot.features, patch.features)
    }
    return route.fulfill({ json: { features: snapshot.features } })
  })
  await page.route("**/api/v1/chat", (route) => {
    chats.push(route.request().postDataJSON())
    return route.fulfill({ json: { session_id: "all-surface-session", status: "started" } })
  })
  const openMenuOnPhone = async () => {
    if ((page.viewportSize()?.width ?? 0) < 768) {
      await page.getByRole("button", { name: "菜单", exact: true }).click()
    }
  }
  await page.goto(standaloneScenario.entryUrl)
  const picker = modelEffortPicker(page)
  await expect(picker).toContainText("中")
  await openMenuOnPhone()
  await page.getByRole("button", { name: "系统设置", exact: true }).click()
  const settings = settingsSurface(page)
  await selectSettingsCategory(settings, "providers", "提供方")
  const chatEffort = settings.getByRole("combobox", { name: "对话(必填)推理强度", exact: true })
  await expect(chatEffort).toHaveText("最大")
  await chatEffort.click()
  await page.getByRole("option", { name: "Ultra", exact: true }).click()
  await expect(settings.getByText("新聊天以模型支持的最高推理档运行，并主动把独立工作分给 SubAgent。", { exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "保存偏好", exact: true }).click()
  await expect(settings.getByText("已保存", { exact: true })).toBeVisible()
  expect(writes).toHaveLength(1)
  // Enabling Ultra leaves the Host-owned chat binding and its effort intact.
  expect(writes[0]).toEqual({ features: { chat_ultra_by_default: true } })
  await settings.screenshot({ path: testInfo.outputPath("chat-ultra-preference.png") })
  await closeSettings(settings)
  await expect(picker).toContainText("中")
  await openMenuOnPhone()
  await page.getByRole("button", { name: "新建会话", exact: true }).click()
  await expect(picker).toContainText("Ultra")
  await page.getByRole("textbox", { name: "消息", exact: true }).fill("Review the fixture")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0]).toMatchObject({
    thinking_mode: "ultra",
    root_orchestration_only: true,
    reasoning_effort: "max",
    model_ref: { model: "fixture-model", provider: "fixture-provider" },
  })
  expect(observation.pageErrors).toEqual([])
})

test("a task override can be found by group or search and kept as a draft until saved", async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  const snapshot = {
    ...providerSnapshot,
    instances: providerSnapshot.instances.map((instance) => ({
      ...instance,
      config: { ...instance.config, runtime_models: ["fixture-model", "review-model"] },
    })),
    defaults: { ...providerSnapshot.defaults },
  }
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { providerInstancesResponse: snapshot })
  const writes: unknown[] = []
  await page.route("**/api/v1/bamboo/config", (route) => {
    if (route.request().method() === "POST") {
      const patch = route.request().postDataJSON()
      writes.push(patch)
      Object.assign(snapshot.defaults, patch.defaults)
    }
    return route.fulfill({ json: {} })
  })
  await page.goto(standaloneScenario.entryUrl + "#settings/providers")
  const settings = settingsSurface(page)
  const tasks = settings.locator("details > summary").filter({ hasText: "按任务选择模型" })
  const model = settings.getByRole("combobox", { name: "工单审查模型", exact: true })
  await tasks.click()
  await expect(model).toHaveCount(0)
  await settings.getByRole("button", { name: "添加任务", exact: true }).click()
  const chooser = page.getByRole("dialog", { name: "添加任务", exact: true })
  const review = chooser.getByRole("button", { name: "工单审查", exact: true })
  await expect(review).toBeHidden()
  const group = chooser.locator("summary").filter({ hasText: "开发与审查" })
  await group.click()
  await expect(review).toBeVisible()
  await group.click()
  await chooser.getByRole("searchbox", { name: "搜索任务" }).fill("工单")
  await review.click()
  const editor = page.getByRole("dialog", { name: "工单审查", exact: true })
  const add = editor.getByRole("button", { name: "添加任务", exact: true })
  await expect(add).toBeDisabled()
  await editor.getByRole("combobox", { name: "工单审查推理强度", exact: true }).click()
  await page.getByRole("option", { name: "低", exact: true }).click()
  await editor.getByRole("searchbox", { name: "搜索模型或提供方" }).fill("review")
  await editor.getByRole("button", { name: "review-model · Fixture provider", exact: true }).click()
  await editor.screenshot({ path: testInfo.outputPath("task-model.png") })
  await add.click()
  await expect(model).toHaveValue("review-model")
  await tasks.click()
  await expect(model).toBeHidden()
  await tasks.click()
  await expect(model).toHaveValue("review-model")
  expect(writes).toEqual([])
  await settings.getByRole("button", { name: "保存偏好", exact: true }).click()
  await expect(settings.getByText("已保存", { exact: true })).toBeVisible()
  expect(writes).toEqual([{
    defaults: { work_review: { provider: "fixture-provider", model: "review-model", reasoning_effort: "low" } },
  }])
  await expect(model).toHaveValue("review-model")
  await expect(settings.getByRole("combobox", { name: "工单审查推理强度", exact: true })).toHaveText("低")
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("Subagent effort guidance in Add task keeps a labeled example when config is denied", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("bodhi_onboarded_v1", "1"))
  await installArtifactRuntime(page, standaloneScenario, [], { providerInstancesResponse: providerSnapshot })
  await page.goto(standaloneScenario.entryUrl + "#settings/providers")
  const settings = settingsSurface(page)
  await settings.locator("details > summary").filter({ hasText: "按任务选择模型" }).click()
  await settings.getByRole("button", { name: "添加任务", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByRole("button", { name: "子代理", exact: true }).click()
  const field = dialog.getByRole("combobox", { name: "子代理推理强度", exact: true })
  await expect(field).toHaveAccessibleDescription(/max.*Ultra/i)
  const requests: string[] = []
  await page.route("**/api/v1/bamboo/config", route => {
    requests.push(route.request().method())
    return route.fulfill({ status: 403, json: { error: "Access denied" } })
  })
  const denied = page.waitForResponse(response => response.url().endsWith("/bamboo/config") && response.status() === 403)
  await dialog.locator("summary").filter({ hasText: "最大、Ultra 与委派" }).click()
  await denied
  await expect(dialog.getByText(/默认四层.*3 → 4.*4 → 5/)).toBeVisible()
  await expect(dialog).not.toContainText("当前上限")
  await expect(field).toContainText("自动")
  expect(requests).toEqual(["GET"])
})

for (const zh of [true, false]) for (const mapped of [true, false]) {
  test(`Subagent effort guidance with mapping=${mapped}, zh=${zh}`, async ({ page }, info) => {
    await page.addInitScript(locale => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", locale)
    }, zh ? "zh-CN" : "en-US")
    const observation = await installArtifactRuntime(page, standaloneScenario)
    const provider = "fixture-provider"
    const binding = { provider, model: "fixture-model", reasoning_effort: "max" }
    const defaults = { chat: binding, sub_agent: binding, ...(mapped && { subagent_models: { worker: binding } }) }
    const ultra = mapped && info.project.name !== "phone-chromium"
    const features = { provider_model_ref: true, chat_ultra_by_default: ultra }
    const writes: unknown[] = []
    await page.route("**/api/v1/bamboo/settings/provider-instances", route =>
      route.fulfill({ json: { ...providerSnapshot, defaults, features } }))
    await page.route("**/api/v1/bamboo/config", route => {
      if (route.request().method() === "POST") {
        const patch = route.request().postDataJSON()
        writes.push(patch)
        Object.assign(defaults, patch.defaults)
      }
      return route.fulfill({ json: { features, subagents: mapped ? { max_spawn_depth: writes.length ? 0 : 2 } : {} } })
    })
    await page.goto(standaloneScenario.entryUrl)
    const open = page.getByRole("button", { name: /^(系统设置|System Settings)$/ })
    const bounds = await open.boundingBox()
    if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
      await page.getByRole("button", { name: /^(菜单|Menu)$/ }).click()
    }
    await open.click()
    const settings = page.getByRole("main", { name: /^(系统设置|System Settings)$/ })
    await selectSettingsCategory(settings, "providers", zh ? "提供方" : "Provider")
    const expand = settings.locator("details > summary").filter({ hasText: zh ? "按任务选择模型" : "Models by task" })
    await expand.click()
    const effort = (name: string) => settings.getByRole("combobox", { name, exact: true })
    const general = effort(zh ? "子代理推理强度" : "Sub-agent reasoning level")
    const worker = effort(zh ? "子代理 worker 推理强度" : "Subagent worker reasoning level")
    const chat = effort(zh ? "对话(必填)推理强度" : "Chat (required) reasoning level")
    const max = zh ? "最大" : "Max"
    await expect(chat).toContainText(ultra ? "Ultra" : max)
    await expect(worker).toHaveCount(mapped ? 1 : 0)
    for (const field of mapped ? [general, worker] : [general]) {
      await expect(field).toContainText(max)
      await expect(field).toHaveAccessibleDescription(/max.*Ultra/i)
      const id = await field.getAttribute("aria-describedby")
      const help = settings.locator(`[id="${id}"]`).locator("xpath=ancestor::details[1]")
      const summary = help.locator("summary")
      if (info.project.name === "desktop-chromium") await summary.press("Enter")
      else await summary.tap()
      await expect(help).toHaveAttribute("open", "")
      await expect(help).toContainText(zh ? "明确允许" : "explicitly")
      await expect(help).toContainText(zh ? "优先" : "precedence")
      await expect(help).toContainText(mapped ? (zh ? "当前上限为 2" : "configured limit is 2") : "3 → 4")
      if (!mapped) await expect(help).toContainText("4 → 5")
      expect(await help.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
      if (field === general && mapped) await info.attach("Subagent delegation help", {
        body: await help.screenshot({ path: info.outputPath("delegation.png"), animations: "disabled" }), contentType: "image/png",
      })
      await summary.click()
      await field.click()
      const options = page.getByRole("listbox")
      await expect(options.getByRole("option")).toHaveText(zh
        ? ["自动", "关闭", "低", "中", "高", "极高", "最大"]
        : ["Auto", "None", "Low", "Medium", "High", "Extra high", "Max"])
      await options.getByRole("option", { name: field === general ? (zh ? "低" : "Low") : (zh ? "高" : "High"), exact: true }).click()
    }
    await settings.getByRole("button", { name: zh ? "保存偏好" : "Save preferences", exact: true }).click()
    await expect.poll(() => writes).toEqual([{ defaults: {
      sub_agent: { ...binding, reasoning_effort: "low" },
      ...(mapped && { subagent_models: { worker: { ...binding, reasoning_effort: "high" } } }),
    } }])
    await expect(settings.getByText(zh ? "已保存" : "Saved", { exact: true })).toBeVisible()
    await page.reload()
    await expand.click()
    await expect(chat).toContainText(ultra ? "Ultra" : max)
    await expect(general).toContainText(zh ? "低" : "Low")
    if (mapped) {
      await expect(worker).toContainText(zh ? "高" : "High")
      const help = settings.locator(`[id="${await worker.getAttribute("aria-describedby")}"]`).locator("xpath=ancestor::details[1]")
      await help.locator("summary").click()
      await expect(help).toContainText(zh ? "当前上限为 0" : "configured limit is 0")
    }
    expect(observation.pageErrors).toEqual([])
  })
}
