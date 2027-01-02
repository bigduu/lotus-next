import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { expect, test, type Page, type TestInfo } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { modelEffortPicker, selectEffort } from "./support/modelEffortPicker.js"
import { openHomeTool, expectComposerText } from "./support/composer.js"

const mainId = "all-surface-session"
const sideId = "model-effort-side-root"
const provider = "fixture-provider"
const defaultModel = "fixture-model"
const alternateModel = "local-analysis-model-with-a-long-responsive-display-name"
const mainTitle = "Main model and effort"
const birth = "a".repeat(64)
const at = "2026-10-06T00:00:00.000Z"

function expectCloseBounds(actual: { x: number; y: number; width: number; height: number } | null,
  expected: { x: number; y: number; width: number; height: number } | null) {
  expect(actual).not.toBeNull()
  expect(expected).not.toBeNull()
  for (const key of ["x", "y", "width", "height"] as const) {
    // DOMRect frame sampling can differ by a few millionths of a CSS pixel.
    expect(actual![key]).toBeCloseTo(expected![key], 2)
  }
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  const file = info.outputPath(`${name}.png`)
  await page.screenshot({ path: file, animations: "disabled" })
  await info.attach(name, { path: file, contentType: "image/png" })
  const detailNames: Record<string, string> = {
    "combined-picker-high": "model-effort-high-detail",
    "combined-picker-ultra": "ultra-detail",
    "combined-picker-model-list": "model-list-detail",
    "combined-picker-model-menu": "model-menu-detail",
  }
  const detailName = detailNames[name]
  if (info.project.name !== "desktop-chromium" || !detailName) return
  const panel = await page.locator('[data-slot="popover-content"]').boundingBox()
  const trigger = await modelEffortPicker(page).boundingBox()
  const viewport = page.viewportSize()
  if (!panel || !trigger || !viewport) throw new Error("Picker screenshot region is unavailable")
  const x = Math.max(0, Math.min(panel.x, trigger.x) - 12)
  const y = Math.max(0, Math.min(panel.y, trigger.y) - 12)
  const right = Math.min(viewport.width, Math.max(panel.x + panel.width, trigger.x + trigger.width) + 12)
  const bottom = Math.min(viewport.height, Math.max(panel.y + panel.height, trigger.y + trigger.height) + 12)
  const detailFile = info.outputPath(`${detailName}.png`)
  await page.screenshot({ path: detailFile, animations: "disabled", clip: { x, y, width: right - x, height: bottom - y } })
  await info.attach(detailName, { path: detailFile, contentType: "image/png" })
}

function expectStableRightEdge(actual: { x: number; y: number; width: number; height: number } | null,
  expected: { x: number; y: number; width: number; height: number } | null) {
  expect(actual).not.toBeNull()
  expect(expected).not.toBeNull()
  // Labels fit their content; the popup anchor and neighboring send action
  // stay fixed while model/effort text legitimately changes the left edge.
  expect(actual!.x + actual!.width).toBeCloseTo(expected!.x + expected!.width, 2)
  expect(actual!.y).toBeCloseTo(expected!.y, 2)
  expect(actual!.height).toBeCloseTo(expected!.height, 2)
}

async function installPickerRuntime(page: Page, modelNames: string[], team = false) {
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    providerInstancesResponse: {
      default_provider_instance_id: provider,
      instances: [{ id: provider, type: "openai", label: "Fixture provider", enabled: true,
        config: { model: defaultModel, runtime_models: modelNames } }],
      defaults: { chat: { provider, model: defaultModel } },
      features: { provider_model_ref: true, ...(team && { chat_team_by_default: false }) },
    },
  })
  const models = modelNames.map((model) => ({
    reference: { provider, model }, display_name: model,
    provider_display_name: "Fixture provider",
    capabilities: { supports_tools: true, supports_vision: false, supports_reasoning: true },
  }))
  await page.route("**/api/v1/bamboo/provider-catalog/fetch-models", (route) =>
    route.fulfill({ json: { fetched: [{ provider, models }] } }))
  await page.route("**/api/v1/bamboo/provider-catalog", (route) =>
    route.fulfill({ json: { providers: [], models } }))
  return observation
}

async function setup(page: Page, beforeSessionRestoration?: () => Promise<void>, beforeModeCommit?: () => Promise<void>, running = false, pendingQuestion = false, team = false) {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, mainId)
  const observation = await installPickerRuntime(page, [defaultModel, alternateModel], team)
  const session = (id: string, title: string, effort: string) => ({
    id, title, kind: "root", title_version: 1, root_session_id: id,
    parent_session_id: null, spawn_depth: 0, root_orchestration_only: false,
    ...(team && { root_orchestration_prompt: false, root_tool_authority_revision: 0 }),
    thinking_mode: "standard", root_mode_transition_epoch: 0, root_mode_birth_token: birth,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    reasoning_effort: effort as string | undefined,
    created_at: at, updated_at: at, last_activity_at: at, message_count: 0,
    has_attachments: false, is_running: running, last_run_status: running ? "running" : "completed",
    live_model_selection: true,
    permission_mode: "default", bypass_permissions: false,
  })
  const main = session(mainId, mainTitle, "medium")
  const side = session(sideId, "Side model and effort", "low")
  const sessions = [main, side]
  const patches: Array<{ id: string; body: Record<string, unknown> }> = []
  const operations: Array<Record<string, unknown>> = []
  let restorationReleased = false
  let restorationGate: Promise<void> | undefined
  await page.route("**/api/v1/sessions?*", async (route) => {
    const child = new URL(route.request().url()).searchParams.get("kind") === "child"
    if (!child && beforeSessionRestoration && !restorationReleased) {
      // A feed-triggered refresh can overlap restoration. Hold the initial
      // responses together, then let subsequent refreshes through.
      restorationGate ??= beforeSessionRestoration()
      await restorationGate
      restorationReleased = true
    }
    const roots = child ? [] : sessions
    return route.fulfill({ json: { sessions: roots, total: roots.length, limit: 200, offset: 0 } })
  })
  for (const current of sessions) {
    await page.route(`**/api/v1/sessions/${current.id}`, (route) => {
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON() as Record<string, unknown>
        patches.push({ id: current.id, body })
        if (typeof body.model === "string") {
          current.model = body.model
          current.model_ref = { provider: "fixture-provider", model: body.model }
        }
        if (body.clear_reasoning_effort) current.reasoning_effort = undefined
        else if (typeof body.reasoning_effort === "string") current.reasoning_effort = body.reasoning_effort
      }
      return route.fulfill({ json: { session: current }, headers: { ETag: '"1"' } })
    })
    await page.route(`**/api/v1/history/${current.id}`, (route) =>
      route.fulfill({ json: { session_id: current.id, messages: [] } }))
    await page.route(`**/api/v1/task/${current.id}`, (route) =>
      route.fulfill({ json: { session_id: current.id, items: [] } }))
    await page.route(`**/api/v1/respond/${current.id}/pending`, (route) =>
      route.fulfill({ json: pendingQuestion && current.id === mainId ? {
        has_pending_question: true, interaction_kind: "clarification", question: "Which workspace?",
        options: ["Project workspace"], allow_custom: true, tool_call_id: "choose-workspace",
      } : { has_pending_question: false } }))
    await page.route(`**/api/v1/sessions/${current.id}/root-mode-operations/*`, async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>
      operations.push(body)
      await beforeModeCommit?.()
      expect(body.birth_token).toBe(birth)
      expect(body.expected_epoch).toBe(current.root_mode_transition_epoch)
      const expected = current.root_mode_transition_epoch++
      current.root_orchestration_only = body.enabled === true
      current.thinking_mode = current.root_orchestration_only ? "ultra" : "standard"
      const operationId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!)
      return route.fulfill({ json: {
        status: "committed", operation_id: operationId, expected_epoch: expected,
        resulting_epoch: current.root_mode_transition_epoch,
        enabled_at_completion: current.root_orchestration_only,
        thinking_mode_at_completion: current.thinking_mode,
        root_tool_authority_revision: current.root_mode_transition_epoch,
      } })
    })
  }
  await page.goto(standaloneScenario.entryUrl)
  await expect(modelEffortPicker(page)).toBeVisible()
  // A visible picker can still belong to the new-session draft. Wait for the
  // saved session's identity and validated Root authority before editing it.
  if (pendingQuestion) await expect(page.locator("[data-message-list-content] [data-clarification]")).toContainText("Which workspace?")
  else await expect(page.getByRole("banner")).toContainText(main.title)
  await expect(modelEffortPicker(page)).toContainText("fixture-model")
  await expect(modelEffortPicker(page)).toContainText("中")
  if (team) await expect(page.getByRole("button", { name: "小队", exact: true })).toHaveAttribute("aria-pressed", "false")
  else {
    await expect(page.getByRole("status").filter({ hasText: "服务器已确认普通模式" })).toHaveText("服务器已确认普通模式")
    await expect(page.getByRole("button", { name: "小队说明" })).toHaveCount(0)
  }
  return { observation, main, side, patches, operations }
}

test("Team sits beside the model and stays independent of reasoning effort", async ({ page }, info) => {
  const { observation, patches, operations } = await setup(page, undefined, undefined, false, false, true)
  const team = page.getByRole("button", { name: "小队", exact: true })
  const picker = modelEffortPicker(page)
  const draft = page.getByRole("textbox", { name: "消息", exact: true })
  await draft.fill("分别核对两个模块的测试覆盖率")
  await team.click()
  await expect(team).toHaveAttribute("aria-pressed", "true")
  await expect(team).toHaveAttribute("title", /下条.*消息生效/)
  await expect(picker).toContainText("中")
  expect(patches).toEqual([])
  await picker.click()
  await expect(page.getByRole("slider", { name: "推理强度" })).toHaveAttribute("max", "6")
  await selectEffort(page, "低")
  await expect(picker).toContainText("低")
  await expect(team).toHaveAttribute("aria-pressed", "true")
  await expectComposerText(draft, "分别核对两个模块的测试覆盖率")
  const toolbar = page.locator("[data-composer-surface]")
  await expect.poll(() => team.evaluate(el => {
    const model = el.nextElementSibling!
    const rect = el.getBoundingClientRect()
    const next = model.getBoundingClientRect()
    return model.matches('[data-testid="model-effort-picker"]') && next.x >= rect.right && next.x - rect.right < 10
      && Math.abs(rect.y + rect.height / 2 - next.y - next.height / 2) < 2
      && el.closest(".composer-delivery")!.scrollWidth <= el.closest(".composer-delivery")!.clientWidth
  })).toBe(true)
  await toolbar.screenshot({ path: info.outputPath("team-picker.png"), animations: "disabled" })
  await team.press("Space")
  await expect(team).toHaveAttribute("aria-pressed", "false")
  await expect(team).not.toHaveAttribute("title", /下条.*消息生效/)
  await expect(picker).toContainText("低")
  await team.press("Enter")
  await selectEffort(page, "关闭")
  await expect(picker).toContainText("关闭推理")
  await expect(team).toHaveAttribute("aria-pressed", "true")
  expect(patches.map(p => p.body)).toEqual([{ reasoning_effort: "low" }, { reasoning_effort: "none" }])
  expect(operations).toHaveLength(0)
  expect(observation.pageErrors).toEqual([])
})

test("Team details allow inspection, staging and cancellation before sending a draft", async ({ page, hasTouch }, info) => {
  if (info.project.name === "phone-chromium") await page.setViewportSize({ width: 320, height: 800 })
  const { observation, patches, operations } = await setup(page, undefined, undefined, false, false, true)
  const requests: unknown[] = []
  await page.route("**/api/v1/chat", route => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ json: { session_id: mainId, status: "started" } })
  })
  const draft = page.getByRole("textbox", { name: "消息", exact: true })
  await draft.fill("请核对图片")
  await page.locator('input[type="file"]').setInputFiles({
    name: "draft.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
  })
  const attachment = page.locator("[data-composer-surface]").getByAltText("draft.png")
  await expect(attachment).toBeVisible()
  const help = page.getByRole("button", { name: "小队说明" })
  const team = page.getByRole("button", { name: "小队", exact: true })
  const details = page.getByRole("dialog", { name: "小队说明" })
  const activate = (button: typeof team) => hasTouch ? button.tap() : button.press("Enter")
  await expect(help).toHaveText("小队")
  await activate(help)
  await expect(details).toContainText("小队 · 关闭")
  await expect(details).toContainText("已确认")
  await expect(details).toContainText("优先并行分工，可能增加用量。关闭后仍会按需分工")
  await expect(team).toHaveAttribute("aria-pressed", "false")
  await page.keyboard.press("Escape")
  await expect(details).toBeHidden()
  await expect(help).toBeFocused()
  await activate(team)
  await activate(help)
  await expect(details).toContainText("小队 · 开启")
  await expect(details).toContainText("下条普通消息生效")
  await expect(details).not.toContainText("已确认")
  await expect.poll(() => details.evaluate(panel => {
    const row = document.querySelector(".composer-delivery")!
    const { left, right } = panel.getBoundingClientRect()
    return left >= 0 && right <= innerWidth && panel.scrollWidth <= panel.clientWidth &&
      row.scrollWidth <= row.clientWidth && document.documentElement.scrollWidth <= innerWidth
  })).toBe(true)
  await details.screenshot({ path: info.outputPath("team-pending.png"), animations: "disabled" })
  await activate(help)
  await expect(details).toBeHidden()
  await activate(team)
  await activate(help)
  await expect(details).toContainText("已确认")
  await expect(team).toHaveAttribute("aria-pressed", "false")
  await activate(help)
  await activate(team)
  await expectComposerText(draft, "请核对图片")
  await expect(attachment).toBeVisible()
  await expect(modelEffortPicker(page)).toContainText("中")
  expect([patches, operations, requests]).toEqual([[], [], []])
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  await expect.poll(() => requests).toMatchObject([{
    session_id: mainId, message: "请核对图片", root_orchestration_prompt: true,
    images: [{ name: "draft.png" }],
  }])
  expect(observation.pageErrors).toEqual([])
})

test("Team keeps the model readable with running controls on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 })
  const { main } = await setup(page, undefined, undefined, true, false, true)
  Object.assign(main, {
    token_usage: {
      system_tokens: 10000, summary_tokens: 0, window_tokens: 803000, total_tokens: 813000,
      max_context_tokens: 1000000, budget_limit: 950000, truncation_occurred: false, segments_removed: 0,
      provider_prompt_usage: { input_tokens: 813000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  })
  await page.reload()
  const row = page.locator(".composer-delivery")
  await expect(row.locator("[data-prefix-cache]")).toBeAttached()
  await expect(row.locator("select")).toBeVisible()
  await expect(row.getByRole("button", { name: "小队", exact: true })).toBeDisabled()
  await expect(row.getByRole("button", { name: "小队说明" })).toBeEnabled()
  await expect.poll(() => row.evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.querySelector("[data-model-name]")!.clientWidth > 0
  )).toBe(true)
})

test("Team sends low effort and proactive delegation together on a new chat", async ({ page }, info) => {
  if (info.project.name === "phone-chromium") await page.setViewportSize({ width: 320, height: 800 })
  await page.addInitScript(() => { localStorage.setItem("bodhi_onboarded_v1", "1") })
  await installPickerRuntime(page, [defaultModel], true)
  await page.route("**/api/v1/sessions?*", route =>
    route.fulfill({ json: { sessions: [], total: 0, limit: 200, offset: 0 } }))
  await page.route("**/api/v1/chat", route => route.fulfill({ json: { session_id: mainId, status: "started" } }))
  await page.goto(standaloneScenario.entryUrl)
  const help = page.getByRole("button", { name: "小队说明" })
  await help.click()
  await expect(page.getByRole("dialog", { name: "小队说明" })).toContainText("发送首条消息时生效")
  await help.click()
  const team = page.getByRole("button", { name: "小队", exact: true })
  await expect(team).toHaveAttribute("aria-pressed", "false")
  await selectEffort(page, "低")
  await team.click()
  await expect(modelEffortPicker(page)).toContainText("低")
  await expect(team).toHaveAttribute("aria-pressed", "true")
  const message = "请核对两份文档，列出差异及其影响"
  await page.getByRole("textbox", { name: "消息", exact: true }).fill(message)
  await expect.poll(() => team.evaluate((button) => {
    const row = button.closest(".composer-delivery")!
    const model = row.querySelector("[data-model-name]")!
    return model.clientWidth > 0 && row.scrollWidth <= row.clientWidth
  })).toBe(true)
  await page.locator("[data-composer-surface]").screenshot({ path: info.outputPath("team-new.png"), animations: "disabled" })
  const sent = page.waitForRequest("**/api/v1/chat")
  await page.getByRole("button", { name: "发送消息", exact: true }).click()
  const request = (await sent).postDataJSON()
  expect(request).toMatchObject({
    message,
    thinking_mode: "standard", reasoning_effort: "low", root_orchestration_prompt: true, root_orchestration_only: false,
  })
  expect(request.enhance_prompt).toContain("## Task Management Rules")
  expect(request.enhance_prompt).not.toMatch(/\bsub[- ]?agent(s)?\b|\bdelegat\w*/i)
  expect(request).not.toHaveProperty("expected_root_mode")
})

test("running conversation applies model and ordinary effort while keeping the draft", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "desktop composer")
  const { main, patches, operations } = await setup(page, undefined, undefined, true)
  const picker = modelEffortPicker(page)
  const draft = page.getByRole("textbox", { name: "消息", exact: true })
  await draft.fill("Keep this follow-up until I send it")
  await selectEffort(page, "高")
  await expect(picker).toContainText("高")
  await picker.click()
  await page.getByTestId("model-picker-model").click()
  await page.getByRole("searchbox").fill(alternateModel)
  await page.locator("[data-model-option]").click()
  await expect(picker).toContainText(alternateModel)
  expect(patches.map((entry) => entry.body)).toEqual([
    { reasoning_effort: "high" },
    { model: alternateModel, provider, model_ref: { provider, model: alternateModel } },
  ])
  expect(operations).toHaveLength(0)
  expect(main.is_running).toBe(true)
  await expectComposerText(draft, "Keep this follow-up until I send it")
  await screenshot(page, info, "running-session-model-and-effort")
})

test("changes ordinary effort while a tool question is waiting for its answer", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "desktop composer")
  const { patches, operations } = await setup(page, undefined, undefined, true, true)
  const question = page.getByText("Which workspace?", { exact: true }).first()
  await expect(question).toBeVisible()
  let release!: () => void
  let started!: () => void
  const pending = new Promise<void>((done) => { release = done })
  const writing = new Promise<void>((done) => { started = done })
  await page.route(`**/api/v1/sessions/${mainId}`, async (route) => {
    if (route.request().method() === "PATCH") { started(); await pending }
    await route.fallback()
  })
  const selection = selectEffort(page, "高")
  await writing
  try {
    await expect(page.getByRole("button", { name: "Project workspace" })).toBeDisabled()
  } finally { release() }
  await selection
  await expect(page.getByRole("button", { name: "Project workspace" })).toBeEnabled()
  await expect(modelEffortPicker(page)).toContainText("高")
  await expect(question).toBeVisible()
  expect(patches.map((entry) => entry.body)).toEqual([{ reasoning_effort: "high" }])
  expect(operations).toHaveLength(0)
})

test("saved-session restoration completes before the picker test edits its draft", async ({ page }) => {
  const draft = "Preserve this draft while changing model and effort"
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  const toolbar = page.locator("[data-composer-toolbar]")
  const savedPermission = toolbar.getByRole("region", { name: "会话权限", exact: true })
  let restorationChecks = 0
  const { observation, patches } = await setup(page, async () => {
    restorationChecks += 1
    await expect(toolbar.getByRole("combobox", { name: /^权限模式 · .+$/ })).toBeVisible()
    await expect(savedPermission).toHaveCount(0)
    await expect(toolbar.getByTestId("model-effort-picker")).toBeVisible()
    await expect(page.getByRole("banner")).not.toContainText(mainTitle)
    await expect(page.getByRole("status").filter({ hasText: "下次创建时使用普通模式" })).toHaveText("下次创建时使用普通模式")
    await expectComposerText(input, "")
  })
  expect(restorationChecks).toBe(1)
  await expect(savedPermission.getByRole("combobox", { name: /^权限模式 · .+$/ })).toBeVisible()
  await expect(toolbar.getByTestId("model-effort-picker")).toBeVisible()
  await expect(page.getByRole("banner").getByRole("combobox", { name: /^权限模式(?: · .+)?$/ })).toHaveCount(0)
  await expect(page.getByRole("banner").getByTestId("model-effort-picker")).toHaveCount(0)
  await input.fill(draft)
  await expectComposerText(input, draft)
  await selectEffort(page, "高")
  await expect(modelEffortPicker(page)).toContainText("高")
  await expectComposerText(input, draft)
  expect(patches).toEqual([{ id: mainId, body: { reasoning_effort: "high" } }])
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("short model and effort labels align with the composer toolbar without a spacer", async ({ page }, info) => {
  const { observation } = await setup(page)
  const picker = modelEffortPicker(page)
  const geometry = await picker.evaluate((trigger) => {
    const composer = trigger.closest("[data-composer-surface]")!
    const permission = composer.querySelector('[aria-haspopup="listbox"][data-slot="select-trigger"]')!
    const send = composer.querySelector('button[aria-label="发送消息"]')!
    const model = trigger.querySelector("[data-model-name]")!
    const effort = trigger.querySelector(".effort-trigger-label")!
    const text = trigger.ownerDocument.createRange()
    text.selectNodeContents(model)
    const center = (element: { getBoundingClientRect(): { y: number; height: number } }) => {
      const rect = element.getBoundingClientRect()
      return rect.y + rect.height / 2
    }
    const styles = trigger.ownerDocument.defaultView!.getComputedStyle(trigger)
    return {
      textGap: effort.getBoundingClientRect().left - text.getBoundingClientRect().right,
      labelCenterDifference: Math.abs(center(model) - center(effort)),
      permissionCenterDifference: Math.abs(center(trigger) - center(permission)),
      sendCenterDifference: Math.abs(center(trigger) - center(send)),
      borderWidth: styles.borderTopWidth,
      width: trigger.getBoundingClientRect().width,
      compact: trigger.closest("[data-composer-column]")?.getAttribute("data-composer-compact") === "true",
    }
  })
  expect(geometry.textGap).toBeGreaterThanOrEqual(4)
  expect(geometry.textGap).toBeLessThanOrEqual(8)
  expect(geometry.labelCenterDifference).toBeLessThanOrEqual(0.5)
  if (!geometry.compact) expect(geometry.permissionCenterDifference).toBeLessThanOrEqual(0.5)
  expect(geometry.sendCenterDifference).toBeLessThanOrEqual(0.5)
  expect(geometry.borderWidth).toBe("0px")
  expect(geometry.width).toBeLessThan(160)
  const file = info.outputPath("aligned-composer-toolbar.png")
  await page.locator("[data-composer-surface]").screenshot({ path: file, animations: "disabled" })
  await info.attach("Aligned composer toolbar", { path: file, contentType: "image/png" })
  expect(observation.pageErrors).toEqual([])
})

test("the toolbar keeps the model name readable when the provider prefix cannot fit", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Explicit desktop and phone sizes")
  const { main, observation } = await setup(page)
  const model = "auto/deepseek-flash"
  Object.assign(main, { model, model_ref: { provider, model } })
  for (const locale of ["en-US", "zh-CN"]) {
    await page.evaluate(value => localStorage.setItem("lotus_ui_locale_v1", value), locale)
    await page.reload()
    const picker = modelEffortPicker(page)
    await expect(picker).toHaveAccessibleName(/auto\/deepseek-flash/)
    for (const [width, wideFont] of [[1000, false], [390, false], [390, true]] as const) {
      await page.setViewportSize({ width, height: 720 })
      // Exercise wider glyphs even on hosts where the default system font fits.
      if (wideFont) await picker.evaluate(element => { element.style.fontFamily = "monospace" })
      const name = picker.locator("[data-model-name]")
      await expect(name).toHaveText("deepseek-flash")
      await expect.poll(() => picker.evaluate(control => {
        const bounds = control.getBoundingClientRect()
        const element = control.querySelector("[data-model-name]")!
        const label = control.querySelector(".effort-trigger-label")!
        const frame = element.parentElement!.getBoundingClientRect()
        const box = element.getBoundingClientRect()
        const effort = label.getBoundingClientRect()
        return {
          height: bounds.height,
          nameFits: element.scrollWidth <= element.clientWidth && box.top >= frame.top && box.bottom <= frame.bottom,
          effortFits: label.scrollWidth <= label.clientWidth && effort.top >= bounds.top && effort.bottom <= bounds.bottom,
          aligned: box.right <= effort.left && Math.abs(box.y + box.height / 2 - effort.y - effort.height / 2) <= 0.5,
        }
      })).toEqual({ height: 32, nameFits: true, effortFits: true, aligned: true })
    }
  }
  expect(observation.pageErrors).toEqual([])
})

test("a running chat keeps the model and effort on one line next to context, timing, stop and send", async ({ page }) => {
  const { observation, main, patches } = await setup(page, undefined, undefined, true)
  const model = "auto/dashscope.glm-5.4"
  Object.assign(main, {
    model, model_ref: { provider, model }, reasoning_effort: "max",
    token_usage: {
      system_tokens: 10000, summary_tokens: 0, window_tokens: 803000, total_tokens: 813000,
      max_context_tokens: 1000000, budget_limit: 950000, truncation_occurred: false, segments_removed: 0,
      provider_prompt_usage: { input_tokens: 813000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  })
  await page.reload()
  const picker = modelEffortPicker(page)
  const column = page.locator("[data-composer-column]").first()
  await expect(picker).toHaveAccessibleName("模型与推理强度 · " + model + " · 最大")
  await expect(picker).toHaveAttribute("title", model + " · 最大")
  await expect(picker.locator("[data-model-name]")).toHaveText("dashscope.glm-5.4")
  await expect(column.locator("[data-prefix-cache]")).toHaveText("Cache 0%")
  await expect(column.getByRole("button", { name: "停止生成", exact: true })).toBeVisible()
  for (const width of ["", "320px", ""]) {
    await column.evaluate((el, limit) => { el.style.maxWidth = limit }, width)
    await expect.poll(() => picker.evaluate(trigger => {
      const group = trigger.closest(".composer-delivery")!
      const name = trigger.querySelector("[data-model-name]")!
      const effort = trigger.querySelector(".effort-trigger-label")!
      const actions = group.querySelectorAll("button.composer-touch")
      const controls = [group.querySelector("[data-prefix-cache]")!.parentElement!, trigger, group.querySelector("select")!, ...actions]
      const center = (el: Element) => el.getBoundingClientRect().y + el.getBoundingClientRect().height / 2
      const rects = controls.map(el => el.getBoundingClientRect())
      return actions.length === 2 && name.clientWidth > 0 && effort.clientWidth >= effort.scrollWidth
        && name.getBoundingClientRect().right <= effort.getBoundingClientRect().left
        && [name, effort, ...controls].every(el => Math.abs(center(el) - center(trigger)) < 1)
        && rects.every((rect, index) => !index || rect.left >= rects[index - 1].right)
        && group.scrollWidth <= group.clientWidth
    })).toBe(true)
  }
  expect(patches).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

for (const width of [390, 820, 1440]) {
  test(`compact picker keeps long model names, modes, context and send usable at ${width}px`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "explicit responsive viewport and localized geometry")
    await page.setViewportSize({ width, height: 1000 })
    const { observation, main, patches, operations } = await setup(page)
    const english = width === 820
    await page.locator("html").evaluate((element, locale) => {
      element.ownerDocument.defaultView!.localStorage.setItem("lotus_ui_locale_v1", locale)
    }, english ? "en-US" : "zh-CN")
    Object.assign(main, {
      model: alternateModel, model_ref: { provider: "fixture-provider", model: alternateModel }, reasoning_effort: "max",
      token_usage: {
        system_tokens: 10_000, summary_tokens: 0, window_tokens: 610_000, total_tokens: 620_000,
        max_context_tokens: 1_000_000, budget_limit: 950_000, truncation_occurred: false, segments_removed: 0,
        cache_read_input_tokens: 620_000,
        provider_prompt_usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 620_000 },
      },
    })
    await page.reload()
    const picker = modelEffortPicker(page)
    const composer = page.locator("[data-composer-surface]").first()
    const input = composer.getByRole("textbox").first()
    const send = composer.getByRole("button", { name: english ? "Send message" : "发送消息", exact: true })
    const usage = composer.locator("[data-prefix-cache]").locator("..")
    const max = english ? "Max" : "最大"
    const ultra = "Ultra"
    await expect(picker).toHaveAttribute("title", `${alternateModel} · ${max}`)
    await expect(picker).toHaveAccessibleName(`${english ? "Model and reasoning effort" : "模型与推理强度"} · ${alternateModel} · ${max}`)
    await expect(picker).toHaveAccessibleDescription("Fixture provider")
    await expect(usage).toHaveAttribute("title", /62%/)
    await expect(usage).toHaveAttribute("title", /100%/)
    if (width === 1440) {
      // A desktop viewport can have a phone-sized chat column beside the workbench.
      const column = page.locator("[data-composer-column]").first()
      await page.setViewportSize({ width, height: 380 })
      await input.fill("A draft that wraps across several lines. ".repeat(16))
      for (const size of [416, 360, 320, 280]) {
        await column.evaluate((element, width) => { element.style.maxWidth = width + "px" }, size)
        await expect.poll(async () => {
          const boxes = await Promise.all([usage.boundingBox(), picker.boundingBox(), send.boundingBox(), composer.boundingBox()])
          const [context, model, submit, outer] = boxes
          return !!context && !!model && !!submit && !!outer && Math.abs(outer.width - size) < 1
            && context.y === model.y && model.y === submit.y && context.x >= outer.x
            && submit.x + submit.width <= outer.x + outer.width && model.width > 80 && submit.width === 32
        }).toBe(true)
        await expect(usage).toHaveAttribute("title", /100%/)
        expect((await input.boundingBox())!.height).toBeLessThanOrEqual(95)
        await expect(send).toBeInViewport()
      }
      await page.setViewportSize({ width, height: 1000 })
      await column.evaluate(element => { element.style.maxWidth = "" })
      await expect(usage.locator("[data-prefix-cache]")).toBeVisible()
    }
    await input.fill("Synthetic compact picker draft")
    await expect(send).toBeEnabled()
    const triggerBefore = await picker.boundingBox()
    expect(triggerBefore!.width).toBeLessThanOrEqual(200.5)
    expect(triggerBefore!.width).toBeLessThanOrEqual(width * 0.45 + 0.5)
    expect(triggerBefore!.height).toBeGreaterThanOrEqual(32)
    const composerBounds = await composer.boundingBox()
    const sendBefore = await send.boundingBox()
    for (const box of [triggerBefore!, sendBefore!, (await usage.boundingBox())!]) {
      expect(box.x).toBeGreaterThanOrEqual(composerBounds!.x - 0.5)
      expect(box.x + box.width).toBeLessThanOrEqual(composerBounds!.x + composerBounds!.width + 0.5)
      expect(box.y).toBeGreaterThanOrEqual(composerBounds!.y - 0.5)
      expect(box.y + box.height).toBeLessThanOrEqual(composerBounds!.y + composerBounds!.height + 0.5)
    }
    await picker.focus()
    await picker.press("Enter")
    const panel = page.locator(".model-effort-panel")
    const slider = page.getByRole("slider")
    await expect(slider).toBeFocused()
    await expect(slider).toHaveAttribute("aria-valuetext", max)
    // Measure the settled control rather than the popover's opening scale.
    await expect(panel).toHaveCSS("transform", "none")
    const panelBefore = await panel.boundingBox()
    const sliderBefore = await slider.boundingBox()
    expect(panelBefore!.width).toBeLessThanOrEqual(256.5)
    expect(panelBefore!.height).toBeLessThanOrEqual(124)
    expect(panelBefore!.x).toBeGreaterThanOrEqual(0)
    expect(panelBefore!.x + panelBefore!.width).toBeLessThanOrEqual(width)
    expect(panelBefore!.y).toBeGreaterThanOrEqual(0)
    expect(panelBefore!.y + panelBefore!.height).toBeLessThanOrEqual(1000)
    expect(sliderBefore!.height).toBeGreaterThanOrEqual(32)
    await expect(page.getByTestId("model-picker-model")).toHaveAttribute("title", alternateModel)
    expect((await page.getByTestId("model-picker-model").boundingBox())!.height).toBeGreaterThanOrEqual(32)
    await screenshot(page, info, `compact-picker-${width}-max`)
    await slider.press("ArrowLeft")
    await expect(slider).toHaveAttribute("aria-valuetext", english ? "Extra high" : "极高")
    expectStableRightEdge(await picker.boundingBox(), triggerBefore)
    await slider.press("ArrowRight")
    await expect(slider).toHaveAttribute("aria-valuetext", max)
    const operationsBeforeUltra = operations.length
    await slider.press("End")
    await expect(picker).toHaveAttribute("title", `${alternateModel} · ${ultra}`)
    await expect(picker).toHaveAccessibleName(`${english ? "Model and reasoning effort" : "模型与推理强度"} · ${alternateModel} · ${ultra}`)
    await expect(picker).toHaveAccessibleDescription("Fixture provider")
    await expect(slider).toHaveAttribute("aria-valuetext", ultra)
    expect(main.reasoning_effort).toBe("max")
    expect(operations).toHaveLength(operationsBeforeUltra + 1)
    expect(operations.at(-1)).toMatchObject({ enabled: true, thinking_mode: "ultra" })
    expectStableRightEdge(await picker.boundingBox(), triggerBefore)
    expectCloseBounds(await panel.boundingBox(), panelBefore)
    expectCloseBounds(await slider.boundingBox(), sliderBefore)
    expectCloseBounds(await send.boundingBox(), sendBefore)
    await screenshot(page, info, `compact-picker-${width}-ultra`)
    await page.getByTestId("model-picker-model").focus()
    await page.keyboard.press("Enter")
    const search = page.getByRole("searchbox")
    await expect(search).toBeFocused()
    await search.fill("fixture-model")
    const beforeComposition = patches.length
    await search.dispatchEvent("compositionstart")
    await search.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true })
    await expect(search).toBeFocused()
    await expect(panel).toBeVisible()
    expect(patches).toHaveLength(beforeComposition)
    await search.dispatchEvent("compositionend")
    await search.press("Tab")
    await expect(search.locator("..").getByRole("button")).toBeFocused()
    await page.keyboard.press("Tab")
    const option = page.locator("[data-model-option]")
    await expect(option).toBeFocused()
    await expect(option).toHaveAttribute("title", "fixture-model")
    await page.keyboard.press("Enter")
    await expect(picker).toHaveAttribute("title", `fixture-model · ${ultra}`)
    await expect(picker).toBeFocused()
    expect(main.model).toBe("fixture-model")
    expect(main.thinking_mode).toBe("ultra")
    expectStableRightEdge(await picker.boundingBox(), triggerBefore)
    await expectComposerText(input, "Synthetic compact picker draft")
    await send.click({ trial: true })
    expect(await page.locator("html").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    expect(observation.pageErrors).toEqual([])
    expect(observation.errorResponses).toEqual([])
  })
}

test("the combined picker persists effort and model, supports keyboard, and fits the viewport", async ({ page }, info) => {
  const { observation, main, patches, operations } = await setup(page)
  const picker = modelEffortPicker(page)
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  await input.fill("Preserve this draft while changing model and effort")
  await expect(picker).toContainText("fixture-model")
  await expect(picker).toContainText("中")

  if (info.project.name === "desktop-chromium") {
    await picker.click()
    const dragSlider = page.getByRole("slider", { name: "推理强度", exact: true })
    await expect(dragSlider).toBeEnabled()
    const bounds = await dragSlider.boundingBox()
    if (!bounds) throw new Error("Reasoning slider bounds are unavailable")
    const position = (index: number) => bounds.x + 10 + (bounds.width - 20) * index / 7
    const center = bounds.y + bounds.height / 2
    await page.mouse.move(position(3), center)
    await page.mouse.down()
    await page.mouse.move(position(6), center, { steps: 6 })
    await page.mouse.move(position(4), center, { steps: 4 })
    await page.mouse.move(position(4), bounds.y - 24, { steps: 3 })
    expect(patches).toEqual([])
    expect(operations).toEqual([])
    await page.mouse.up()
    await page.keyboard.press("Escape")
    await expect(dragSlider).not.toBeVisible()
  } else {
    await selectEffort(page, "高")
  }
  await expect(picker).toContainText("高")
  expect(patches).toEqual([{ id: mainId, body: { reasoning_effort: "high" } }])
  await picker.click()
  const slider = page.getByRole("slider", { name: "推理强度", exact: true })
  await expect(slider).toHaveValue("4")
  await screenshot(page, info, "combined-picker-high")
  const panelBeforeUltra = await page.locator(".model-effort-panel").boundingBox()
  await expect(slider).toHaveAccessibleDescription("按任务需要使用 SubAgent。")
  const triggerBeforeUltra = await picker.boundingBox()
  const sliderBeforeUltra = await slider.boundingBox()
  const duringUltra = page.locator(".model-effort-panel").evaluate(async (panel) => {
    const view = panel.ownerDocument.defaultView!
    const samples: number[][] = []
    for (let frame = 0; frame < 24; frame++) {
      await new Promise<void>((resolve) => view.requestAnimationFrame(() => resolve()))
      const { x, y, width, height } = panel.getBoundingClientRect()
      samples.push([x, y, width, height])
    }
    return samples
  })
  const operationsBeforeUltra = operations.length
  await slider.focus()
  await slider.press("End")
  await expect(picker).toContainText("Ultra")
  await expect.poll(() => operations.length).toBe(operationsBeforeUltra + 1)
  await expect(slider).toHaveAccessibleDescription("最高推理档，主动调度 SubAgent。")
  expect(main.reasoning_effort).toBe("high")
  expect(patches).toHaveLength(1)
  for (const sample of await duringUltra) {
    const expected = [panelBeforeUltra!.x, panelBeforeUltra!.y, panelBeforeUltra!.width, panelBeforeUltra!.height]
    sample.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, 2))
  }
  expect(await page.locator(".model-effort-panel").boundingBox()).toEqual(panelBeforeUltra)
  expectStableRightEdge(await picker.boundingBox(), triggerBeforeUltra)
  expect(await slider.boundingBox()).toEqual(sliderBeforeUltra)
  await expect(page.locator(".effort-meteors i")).toHaveCount(3)
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(page.locator(".effort-meteors i").first()).toHaveCSS("animation-name", "none")
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await expect(page.locator(".effort-meteors i").first()).toHaveCSS("animation-name", "effort-meteor")
  await screenshot(page, info, "combined-picker-ultra")
  await page.keyboard.press("Escape")

  await selectEffort(page, "自动")
  await expect(picker).toContainText("自动")
  expect(main.thinking_mode).toBe("standard")
  expect(patches.at(-1)).toEqual({ id: mainId, body: { clear_reasoning_effort: true } })
  await expectComposerText(input, "Preserve this draft while changing model and effort")

  await picker.click()
  await page.getByTestId("model-picker-model").click()
  const search = page.getByRole("searchbox", { name: "搜索模型", exact: true })
  await expect(search).toBeFocused()
  await screenshot(page, info, "combined-picker-model-list")
  await search.fill("LOCAL-ANALYSIS")
  await expect(page.locator("[data-model-option]")).toHaveCount(1)
  await screenshot(page, info, "combined-picker-model-menu")
  await page.locator("[data-model-option]").click()
  await expect(picker).toContainText(alternateModel)
  expect(patches.at(-1)).toMatchObject({ id: mainId, body: {
    model: alternateModel, provider: "fixture-provider",
    model_ref: { provider: "fixture-provider", model: alternateModel },
  } })
  await expectComposerText(input, "Preserve this draft while changing model and effort")
  await page.reload()
  await expect(picker).toContainText(alternateModel)
  await expect(picker).toContainText("自动")
  expect(await page.locator("html").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await screenshot(page, info, "combined-picker-after-reload")
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("scrolling the model picker keeps the new-session page in place", async ({ page, hasTouch }) => {
  test.skip(hasTouch, "desktop mouse wheel interaction")
  await page.setViewportSize({ width: 1200, height: 600 })
  await page.addInitScript(() => { localStorage.setItem("bodhi_onboarded_v1", "1") })
  const modelNames = [defaultModel, ...Array.from({ length: 30 }, (_, index) => `extra-model-${index}`)]
  const observation = await installPickerRuntime(page, modelNames)
  await page.route("**/api/v1/sessions?*", (route) =>
    route.fulfill({ json: { sessions: [], total: 0, limit: 200, offset: 0 } }))
  await page.goto(standaloneScenario.entryUrl)

  const home = page.getByTestId("home-dashboard")
  await expect(home).toBeVisible()
  await openHomeTool(page, "任务模板")
  await home.hover({ position: { x: 40, y: 160 } })
  await page.mouse.wheel(0, 80)
  await expect.poll(() => home.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  const scrollState = () => home.evaluate((element) => ({
    dashboardOffset: element.scrollTop,
    pageOffset: window.scrollY,
    bodyOffset: document.body.scrollTop,
    pageOverflow: document.documentElement.scrollHeight - window.innerHeight,
  }))
  const before = await scrollState()
  expect(before.pageOverflow).toBe(0)

  await modelEffortPicker(page).click()
  await page.getByTestId("model-picker-model").click()
  const search = page.getByRole("searchbox", { name: "搜索模型", exact: true })
  await expect(search).toBeFocused()

  const list = page.getByLabel("模型列表", { exact: true })
  const options = list.locator("[data-model-option]")
  await expect(options).toHaveCount(modelNames.length)
  expect(await scrollState()).toEqual(before)
  const listOffset = () => list.evaluate((element) => element.scrollTop)
  const wheel = async (delta: number) => {
    await page.mouse.wheel(0, delta)
    // Mouse wheel dispatch completes before the browser applies scrolling.
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
  }
  await list.hover()
  await wheel(140)
  await expect.poll(listOffset).toBeGreaterThan(0)
  expect(await scrollState()).toEqual(before)

  await wheel(-3000)
  await expect.poll(listOffset).toBe(0)
  await wheel(-240)
  expect(await scrollState()).toEqual(before)

  await wheel(3000)
  await expect.poll(() => list.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThanOrEqual(1)
  await wheel(240)
  expect(await scrollState()).toEqual(before)

  await search.hover()
  await wheel(240)
  expect(await scrollState()).toEqual(before)

  await search.fill("extra-model-29")
  await expect(options).toHaveCount(1)
  await options.first().hover()
  await wheel(240)
  expect(await scrollState()).toEqual(before)

  await search.fill("no matching model")
  const empty = list.getByRole("status")
  await expect(empty).toBeVisible()
  await empty.hover()
  await wheel(240)
  expect(await scrollState()).toEqual(before)

  await home.hover({ position: { x: 40, y: 160 } })
  await wheel(80)
  await expect.poll(async () => (await scrollState()).dashboardOffset).toBeGreaterThan(before.dashboardOffset)
  await expect(search).toBeVisible()

  // Chromium has no document overflow here. Check that the search still
  // cancels an outward wheel event even when the page has nowhere to scroll.
  const eventCanceled = await search.evaluate((element) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 80 })
    element.dispatchEvent(event)
    return event.defaultPrevented
  })
  expect(eventCanceled).toBe(true)
  expect(observation.pageErrors).toEqual([])
})

test("switching sessions updates only the active session's model and effort", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop sidebar navigation")
  const { observation, main, side, patches } = await setup(page)
  await page.getByRole("button", { name: "Side model and effort", exact: true }).click()
  const sidePicker = modelEffortPicker(page)
  await expect(sidePicker).toHaveCount(1)
  await expect(sidePicker).toContainText("低")
  await selectEffort(page, "高", sidePicker)
  await expect(sidePicker).toContainText("高")
  expect(patches).toEqual([{ id: sideId, body: { reasoning_effort: "high" } }])
  expect(main.reasoning_effort).toBe("medium")

  await sidePicker.click()
  await page.getByTestId("model-picker-model").click()
  await page.getByRole("searchbox", { name: "搜索模型", exact: true }).fill("local-analysis")
  await page.locator("[data-model-option]").click()
  await expect(sidePicker).toContainText(alternateModel)
  expect(side.model).toBe(alternateModel)
  expect(main.model).toBe("fixture-model")
  expect(patches.every((patch) => patch.id === sideId)).toBe(true)
  await page.getByRole("button", { name: mainTitle, exact: true }).click()
  await expect(modelEffortPicker(page)).toContainText("中")
  await screenshot(page, info, "combined-picker-after-switching-sessions")
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("a pending Ultra selection keeps the composer geometry stable", async ({ page }) => {
  let release!: () => void
  const confirmation = new Promise<void>((resolve) => { release = resolve })
  const { operations, observation } = await setup(page, undefined, () => confirmation)
  const picker = modelEffortPicker(page)
  const surfaces = page.locator("[data-composer-surface]")
  const before = await surfaces.evaluateAll((elements) => elements.map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return { x, y, width, height }
  }))
  await picker.click()
  const slider = page.getByRole("slider", { name: "推理强度", exact: true })
  try {
    await slider.press("End")
    await expect.poll(() => operations.length).toBe(1)
    await expect(surfaces.getByRole("alert")).toHaveCount(0)
    await expect(surfaces.getByRole("status").filter({ hasText: "等待服务器确认" })).toHaveCount(1)
    await expect(slider).toBeFocused()
    await expect(slider).toBeDisabled()
    await page.keyboard.press("Home")
    expect(operations).toHaveLength(1)
    const pendingSamples = await surfaces.evaluateAll(async (elements) => {
      const view = elements[0]!.ownerDocument.defaultView!
      const samples = []
      for (let frame = 0; frame < 24; frame++) {
        await new Promise<void>((resolve) => view.requestAnimationFrame(() => resolve()))
        samples.push(elements.map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect()
          return { x, y, width, height }
        }))
      }
      return samples
    })
    for (const sample of pendingSamples) {
      sample.forEach((bounds, index) => expectCloseBounds(bounds, before[index]!))
    }
  } finally {
    release()
  }
  await expect(picker).toContainText("Ultra")
  await expect(slider).toBeEnabled()
  await expect(slider).toBeFocused()
  await expect(slider).toHaveAttribute("aria-valuetext", "Ultra")
  await expect(surfaces.getByRole("alert")).toHaveCount(0)
  for (let index = 0; index < before.length; index++) {
    expect(await surfaces.nth(index).boundingBox()).toEqual(before[index]!)
  }
  expect(observation.pageErrors).toEqual([])
})

test("model failures remain readable with keyboard details and dismissal", async ({ page }, info) => {
  const { observation } = await setup(page)
  await page.emulateMedia({ reducedMotion: "reduce" })
  const input = page.getByRole("textbox", { name: "消息", exact: true })
  const before = await input.boundingBox()
  const diagnostic = `Fixture diagnostic: ${"long-unbroken-diagnostic-".repeat(80)}`
  await page.route(`**/api/v1/sessions/${mainId}`, async (route) => {
    if (route.request().method() === "PATCH") {
      return route.fulfill({ status: 500, json: { message: diagnostic } })
    }
    return route.fallback()
  })
  await modelEffortPicker(page).click()
  await page.getByTestId("model-picker-model").click()
  await page.getByRole("searchbox", { name: "搜索模型", exact: true }).fill("LOCAL-ANALYSIS")
  await page.locator("[data-model-option]").click()
  const alert = page.getByRole("alert").filter({ hasText: "模型保存失败" })
  await expect(alert).toBeVisible()
  await expect(alert.locator("strong")).toHaveText("操作失败")
  const card = alert.locator("../..")
  await expect(card).toHaveCSS("animation-name", "none")
  // Past both the old 2.5s timeout and the new informational timeout.
  await page.waitForTimeout(5500)
  await expect(alert).toBeVisible()
  const summary = card.locator("summary")
  await input.focus()
  await summary.focus()
  await summary.press("Enter")
  await expect(card.locator("details")).toHaveAttribute("open", "")
  await expect(card).toContainText(diagnostic)
  expect(await input.boundingBox()).toEqual(before)
  expect(await page.locator("html").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  const box = await card.boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.y).toBeGreaterThanOrEqual(0)
  await screenshot(page, info, "persistent-model-error-details")
  await card.getByRole("button", { name: "关闭", exact: true }).focus()
  await page.keyboard.press("Enter")
  await expect(alert).toHaveCount(0)
  await expect(input).toBeFocused()
  expect(observation.pageErrors).toEqual([])
})

async function openFixtureSubagent(page: Page, workbench: ReturnType<Page["locator"]>) {
  const snapshot = actorSnapshotFixture(mainId, 2)
  snapshot.nodes[1].title = "Capture evidence"
  snapshot.nodes[2].title = "Compare evidence"
  await page.route("**/api/v1/actors/" + mainId + "/snapshot?*", (route) => route.fulfill({ json: snapshot }))
  await page.route("**/api/v1/sessions/actor-*/history?*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2)
    return route.fulfill({ json: { session_id: id, projection: "messages", is_delta: false,
      truncated: false, total_message_count: 1,
      messages: [{ id: "fixture-answer", role: "assistant", created_at: at, content: "Evidence transcript" }],
    } })
  })
  await workbench.getByRole("button", { name: "打开工作面板标签页" }).click()
  await page.getByRole("menuitem", { name: "子代理", exact: true }).click()
  await workbench.getByRole("treeitem", { name: /Capture evidence/ }).click()
  await expect(workbench.getByText("Evidence transcript")).toBeVisible()
  return workbench.getByRole("button", { name: "切换子代理", exact: true })
}

test("narrow workbench survives repeated Tab and keeps the nested subagent picker usable across resizing", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Explicit narrow and wide breakpoint acceptance")
  await page.setViewportSize({ width: 1024, height: 900 })
  const { observation } = await setup(page)
  const launcher = page.getByRole("button", { name: "打开侧边面板", exact: true })
  await launcher.click()
  const workbench = page.locator("#right-workbench")
  await expect(workbench).toHaveAttribute("aria-modal", "true")
  const close = workbench.getByRole("button", { name: "收起工作面板", exact: true })
  await close.focus()
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press(key)
      expect(observation.pageErrors).toEqual([])
      await expect(workbench).toBeVisible()
      expect(await workbench.evaluate((node) => node.contains(node.ownerDocument.activeElement))).toBe(true)
    }
  }
  const switcher = await openFixtureSubagent(page, workbench)
  const popover = page.locator('[data-slot="popover-content"]')
  await switcher.click()
  await expect(popover).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(popover).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(popover).toBeVisible()
  const search = page.getByRole("combobox", { name: "搜索子代理", exact: true })
  await search.fill("Compare")
  await expect(page.getByRole("option", { name: /Compare evidence/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(popover).not.toBeVisible()
  await expect(workbench).toBeVisible()
  await expect(switcher).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(workbench).not.toBeVisible()
  await expect(launcher).toBeFocused()
  expect(observation.pageErrors).toEqual([])
  await screenshot(page, info, "workbench-modal-focus-return")
})

for (const width of [1024, 390]) {
  test(`global command search owns keyboard focus over a ${width}px workbench`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "Explicit tablet and phone viewport acceptance")
    await page.setViewportSize({ width, height: 900 })
    const { observation } = await setup(page)
    await page.getByRole("button", { name: "打开侧边面板", exact: true }).click()
    const workbench = page.locator("#right-workbench")
    // Keep two sortable targets: one tab alone cannot move with ArrowRight.
    await workbench.getByRole("button", { name: "打开工作面板标签页" }).click()
    await page.getByRole("menuitem", { name: "审阅", exact: true }).click()
    const switcher = await openFixtureSubagent(page, workbench)
    await switcher.focus()
    const expectTranscript = () => expect(workbench.getByText("Evidence transcript")).toBeAttached()
    await page.keyboard.press("Control+k")
    const search = page.getByPlaceholder("搜索会话或操作…")
    await expect(search).toBeFocused()
    await page.keyboard.type("系统设置")
    await expect(search).toHaveValue("系统设置")
    await expectTranscript()
    await page.keyboard.press("Escape")
    await expect(search).toBeHidden()
    await expect(switcher).toBeFocused()
    await page.keyboard.press("Control+k")
    await expect(search).toBeFocused()
    await page.keyboard.type("系统设置")
    await page.keyboard.press("Enter")
    const settings = page.locator('[data-slot="settings-page"]')
    await expect(settings.getByRole("heading", { name: "系统设置", exact: true })).toBeFocused()
    await settings.getByRole("button", { name: "返回聊天", exact: true }).click()
    await expect(switcher).toBeFocused()
    await expectTranscript()
    await expect(workbench.getByRole("tab")).toHaveCount(2)
    const handle = workbench.locator("button[aria-keyshortcuts]").first()
    const tabOrder = await workbench.getByRole("tab").allTextContents()
    await handle.focus()
    await handle.press("Space")
    await expect(handle.locator("..")).toHaveCSS("opacity", "0.6")
    const sourceId = await handle.getAttribute("data-workbench-tab-handle")
    const movingSource = page.locator("[data-dnd-dragging]").filter({ has: page.locator(`[data-workbench-tab-handle=${JSON.stringify(sourceId)}]`) })
    await expect(movingSource).toHaveCount(1)
    const dragX = (await movingSource.boundingBox())!.x
    await page.keyboard.press("ArrowRight")
    await expect.poll(async () => (await movingSource.boundingBox())?.x ?? -Infinity).toBeGreaterThan(dragX + 1)
    await page.keyboard.press("Control+k")
    await expect(search).toBeFocused()
    await page.keyboard.type("Alpha movable")
    await expect(search).toHaveValue("Alpha movable")
    await expect(page.locator("[data-dnd-placeholder]")).toHaveCount(0)
    await page.keyboard.type(" tail")
    await expect(search).toHaveValue("Alpha movable tail")
    await expectTranscript()
    await page.keyboard.press("Escape")
    await expect(handle).toBeFocused()
    await expect(workbench.getByRole("tab")).toHaveText(tabOrder)
    // Settings must retain the same pickup identity after focus leaves the preview.
    await handle.press("Space")
    await expect(movingSource).toHaveCount(1)
    const settingsDragX = (await movingSource.boundingBox())!.x
    await page.keyboard.press("ArrowRight")
    await expect.poll(async () => (await movingSource.boundingBox())?.x ?? -Infinity).toBeGreaterThan(settingsDragX + 1)
    await page.keyboard.press("Control+k")
    await expect(search).toBeFocused()
    await page.keyboard.type("系统设置")
    await page.keyboard.press("Enter")
    await expect(settings.getByRole("heading", { name: "系统设置", exact: true })).toBeFocused()
    await settings.getByRole("button", { name: "返回聊天", exact: true }).click()
    await expect(handle).toBeFocused()
    await expectTranscript()
    await expect(workbench.getByRole("tab")).toHaveText(tabOrder)
    await handle.press("Space")
    await expect(handle.locator("..")).toHaveCSS("opacity", "0.6")
    await handle.press("Escape")
    await expect(workbench).toBeVisible()
    await expect(workbench.getByRole("tab")).toHaveText(tabOrder)
    await switcher.click()
    await expect(page.locator('[data-slot="popover-content"]')).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.locator('[data-slot="popover-content"]')).toBeHidden()
    await expect(workbench).toBeVisible()
    expect(observation.pageErrors).toEqual([])
  })
}

test("picker keyboard traversal closes at the boundary", async ({ page }) => {
  const { patches, operations } = await setup(page)
  const picker = modelEffortPicker(page)
  const panel = page.locator(".model-effort-panel")
  const slider = page.getByRole("slider")
  const model = page.getByTestId("model-picker-model")
  const reset = page.getByRole("button", { name: "恢复自动推理" })
  await picker.press("Enter")
  await expect(slider).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(model).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(reset).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(panel.getByRole("button", { name: "全部档位" })).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(panel).toBeHidden()
  await expect(picker).toBeFocused()
  await picker.press("Enter")
  await expect(slider).toBeFocused()
  await page.keyboard.press("Shift+Tab")
  await expect(panel).toBeHidden()
  await expect(picker).toBeFocused()
  expect(patches).toEqual([])
  expect(operations).toEqual([])
})

test("picker keyboard traversal moves from search to matching results", async ({ page }) => {
  const { patches, operations } = await setup(page)
  const picker = modelEffortPicker(page)
  const panel = page.locator(".model-effort-panel")
  await picker.press("Enter")
  await page.getByTestId("model-picker-model").press("Enter")
  const search = page.getByRole("searchbox")
  await search.fill("no such model")
  await search.press("ArrowDown")
  await expect(search).toBeFocused()
  await search.fill("model")
  const results = panel.locator("[data-model-option]")
  await expect(results).toHaveCount(2)
  await search.dispatchEvent("keydown", { key: "ArrowDown", isComposing: true })
  await expect(search).toBeFocused()
  await search.press("ArrowDown")
  await expect(results.first()).toBeFocused()
  await page.keyboard.press("ArrowDown")
  await expect(results.last()).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await page.keyboard.press("ArrowUp")
  await expect(search).toBeFocused()
  await search.fill("LOCAL-ANALYSIS")
  await search.press("ArrowDown")
  await expect(results).toHaveCount(1)
  await expect(results).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(panel).toBeHidden()
  await expect(picker).toBeFocused()
  await expect(picker).toContainText(alternateModel)
  expect(patches.map(patch => patch.body.model)).toEqual([alternateModel])
  expect(operations).toEqual([])
})

test("reasoning levels explain the current selection and show only available choices", async ({ page }, info) => {
  const running = info.project.name === "phone-chromium"
  if (running) await page.setViewportSize({ width: 390, height: 844 })
  const { main, patches, operations } = await setup(page, undefined, undefined, running)
  const picker = modelEffortPicker(page)
  if (running) {
    Object.assign(main, { model: alternateModel, model_ref: { provider, model: alternateModel } })
    await page.reload()
    await expect(picker).toContainText(alternateModel)
  }
  await picker.click()
  const panel = page.locator(".model-effort-panel")
  const slider = panel.getByRole("slider")
  await expect(panel.getByText("兼顾推理深度和响应速度。")).toBeVisible()
  await expect(panel.getByRole("button", { name: "恢复自动推理" })).toContainText("自动")
  await expect(slider).toHaveAttribute("max", running ? "6" : "7")
  await panel.getByRole("button", { name: "全部档位" }).click()
  const choices = panel.locator("[data-effort-option]")
  await expect(choices).toHaveCount(running ? 7 : 8)
  await expect(panel.getByText("Ultra", { exact: true })).toHaveCount(running ? 0 : 1)
  await expect(choices.nth(3)).toHaveAttribute("aria-pressed", "true")
  await expect(choices.nth(3)).toBeFocused()
  await expect(choices.nth(0)).toContainText("默认")
  await screenshot(page, info, "reasoning-levels")
  expect(patches).toEqual([])
  expect(operations).toEqual([])
  expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await panel.getByRole("button", { name: "后退" }).click()
  await expect(slider).toBeFocused()
  await panel.getByRole("button", { name: "全部档位" }).click()
  await choices.nth(4).click()
  await expect(slider).toHaveAttribute("aria-valuetext", "高")
  await expect(picker).toContainText("高")
  expect(patches.map(patch => patch.body)).toEqual([{ reasoning_effort: "high" }])
  expect(operations).toEqual(running ? [] : [expect.objectContaining({ enabled: false, thinking_mode: "standard" })])
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
})

test("read-only level explanations remain reachable while Ultra confirmation is pending", async ({ page }) => {
  let release!: () => void
  const confirmation = new Promise<void>(resolve => { release = resolve })
  const { operations, patches } = await setup(page, undefined, () => confirmation)
  const panel = page.locator(".model-effort-panel")
  await modelEffortPicker(page).press("Enter")
  try {
    await panel.getByRole("slider").press("End")
    await expect.poll(() => operations.length).toBe(1)
    await expect(panel.getByRole("slider")).toBeDisabled()
    await panel.getByRole("button", { name: "全部档位" }).press("Enter")
    const options = panel.locator("[data-effort-option]")
    await expect(options).toHaveCount(8)
    for (let i = 1; i < 8; i++) await page.keyboard.press("ArrowDown")
    await expect(options.last()).toBeFocused()
    await expect(options.last()).toBeDisabled()
    await expect(options.last()).toBeInViewport()
    await page.keyboard.press("ArrowUp")
    await expect(options.nth(6)).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(options.nth(6)).toBeFocused()
    expect(operations).toHaveLength(1)
    expect(patches).toEqual([])
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
  } finally {
    release()
  }
  await expect(modelEffortPicker(page)).toContainText("Ultra")
})
