import { expect, test, type Page } from "@playwright/test"
import { artifactFileForSource, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { modelEffortPicker, selectEffort } from "./support/modelEffortPicker.js"
import { expectComposerText } from "./support/composer.js"
import { closeSettings, selectSettingsCategory, settingsSurface } from "./support/settingsNavigation.js"
import { ticketSnapshot } from "../src/services/tickets/testFixtures.js"

const supervisor = "bamboo-default-supervisor"
const incarnation = "11111111-1111-4111-8111-111111111111"
const birth = "a".repeat(64)
const legacyReason = "authority_unavailable: existing Supervisor needs explicit attach/import; no automatic takeover"

type WorkFlags = { ticket_mutation: boolean; ticket_dispatch: boolean }

async function fixture(page: Page, initial: string, flags?: WorkFlags) {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, supervisor)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const snapshot = { scope: {
    available: true, mutation_enabled: true, dispatch_enabled: true, health: "writable",
    binding: { scope_id: "supervisor/" + incarnation, supervisor_session_id: supervisor, binding_revision: 1 },
    capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true, semantic_messages_v1: true, message_references_v1: true },
    overview: { snapshot: { seq: 0, authority_epoch: 1, commit: "fixture-empty" }, index_seq: 0,
      coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null,
      data: { ticket_count: 0, work_count: 0, states: {}, open_questions: 0, open_approvals: 0, needs_acceptance: 0 } },
  } }
  let current = initial, ultra = true, epoch = 1
  let bindingRevision = initial.startsWith("v1-") ? 41 : 1
  let storedRevision = bindingRevision
  let initializeOutcome = "created"
  const initializeCalls: unknown[] = []
  let initializationHold: Promise<void> | null = null
  let canonicalHold: Promise<void> | null = null
  const scopeV1 = () => {
    const ready = current === "v1-ready" || current === "v1-read-only"
    const cause = !ultra ? ["forbidden", "supervisor_mode_required"]
      : ready && storedRevision !== bindingRevision ? ["forbidden", "scope_binding_mismatch"]
      : current === "v1-disabled" ? ["disabled", "ticket_mutation_disabled"]
      : current === "v1-stale" ? ["forbidden", "scope_binding_mismatch"]
      : current === "v1-recovery" ? ["error", "scope_requires_recovery"]
      : current === "v1-io" ? ["error", "scope_io_error"]
      : current === "v1-identity" ? ["forbidden", "supervisor_identity_mismatch"]
      : ready ? ["ready", "scope_ready"] : ["uninitialized", "scope_uninitialized"]
    const readable = cause[0] === "ready"
    const canInitialize = current === "v1-uninitialized" && ultra
    return { ...(readable ? snapshot.scope : {}), available: readable, readable,
      reason: readable ? undefined : "v1 fixture service detail",
      availability: { kind: cause[0], reason_code: cause[1] },
      mutation_enabled: flags?.ticket_mutation ?? (current !== "v1-disabled" && current !== "v1-read-only"),
      dispatch_enabled: flags?.ticket_dispatch ?? (current !== "v1-read-only"),
      capabilities: { ...snapshot.scope.capabilities, scope_initialize_v1: current !== "v1-no-capability" },
      ...(readable ? { binding: { ...snapshot.scope.binding, binding_revision: storedRevision } } : {}),
      can_initialize: canInitialize,
      initialization: canInitialize ? { supervisor_session_id: supervisor, incarnation_id: incarnation, binding_revision: bindingRevision } : null,
    }
  }
  let ordinary: string | null = "high"
  const ordinaryPatches: unknown[] = []
  const writes: string[] = []
  const session = () => ({ id: supervisor, title: "Supervisor", title_version: 1, kind: "root", root_session_id: supervisor,
    parent_session_id: null, spawn_depth: 0, pinned: false, model: "fixture-model",
    model_ref: { provider: "fixture-provider", model: "fixture-model" }, created_at: "2026-10-05T00:00:00Z",
    updated_at: "2026-10-05T00:00:00Z", message_count: 0, is_running: false, root_orchestration_only: ultra,
    thinking_mode: ultra ? "ultra" : "standard", root_tool_authority_revision: bindingRevision, root_mode_transition_epoch: epoch,
    root_mode_birth_token: birth, reasoning_effort: ordinary })
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (request.method() !== "GET") writes.push(path)
    if (path === "/api/v1/sessions" && request.method() === "GET") return route.fulfill({ json: { sessions: [session()], total: 1, limit: 200, offset: 0 } })
    if (path === `/api/v1/sessions/${supervisor}`) {
      if (request.method() === "PATCH") {
        const patch = request.postDataJSON(); ordinaryPatches.push(patch)
        expect(patch).toEqual({ clear_reasoning_effort: true }); ordinary = null
      }
      return route.fulfill({ json: request.method() === "GET" ? { session: session() } : {} })
    }
    if (path === `/api/v1/history/${supervisor}`) return route.fulfill({ json: { session_id: supervisor, messages: [] } })
    if (path === `/api/v1/respond/${supervisor}/pending`) return route.fulfill({ json: { has_pending_question: false } })
    if (path === "/api/v1/tickets/initialize") {
      const command = request.postDataJSON(); initializeCalls.push(command)
      expect(request.method()).toBe("POST")
      expect(command).toEqual({ supervisor_session_id: supervisor, incarnation_id: incarnation, binding_revision: bindingRevision })
      if (initializationHold) await initializationHold
      if (!ultra || command.binding_revision !== bindingRevision) return route.fulfill({ status: 409,
        json: { error: { type: "api_error", message: "scope binding changed" }, code: "scope_binding_mismatch", scope: scopeV1() } })
      if (["mode-denied", "identity-denied"].includes(initializeOutcome)) {
        const mode = initializeOutcome === "mode-denied"
        if (mode) ultra = false
        current = mode ? "v1-mode-required" : "v1-identity"
        return route.fulfill({ status: 403, json: { error: { type: "api_error", message: "scope authority refused" },
          code: mode ? "supervisor_mode_required" : "supervisor_identity_mismatch", scope: scopeV1() } })
      }
      if (initializeOutcome === "denied") {
        current = "forbidden"
        return route.fulfill({ status: 403, json: { error: { type: "api_error", message: "owner initialization denied" } } })
      }
      if (["recovery", "stale", "disabled"].includes(initializeOutcome)) {
        current = "v1-" + initializeOutcome
        const code = initializeOutcome === "recovery" ? "scope_requires_recovery"
          : initializeOutcome === "stale" ? "scope_binding_mismatch" : "ticket_mutation_disabled"
        return route.fulfill({ status: initializeOutcome === "disabled" ? 503 : 409,
          json: { error: { type: "api_error", message: "explicit initialization refusal" }, code, scope: scopeV1() } })
      }
      current = initializeOutcome === "conflict" ? "v1-read-only" : "v1-ready"; storedRevision = bindingRevision
      if (["conflict", "stale-readable"].includes(initializeOutcome)) return route.fulfill({ status: 409,
        json: { error: { type: "api_error", message: "another owner initialized this scope" }, code: initializeOutcome === "conflict" ? "initialization_conflict" : "scope_binding_mismatch", scope: scopeV1() } })
      if (initializeOutcome === "unknown") return route.abort("failed")
      return route.fulfill({ json: { created: initializeOutcome === "malformed" ? "yes" : initializeOutcome !== "existing", scope: scopeV1() } })
    }
    if (path === "/api/v1/tickets/scope") {
      if (current.startsWith("v1-")) {
        if (current === "v1-ready" && canonicalHold) await canonicalHold
        return route.fulfill({ json: scopeV1() })
      }
      if (current === "forbidden" || current === "error") return route.fulfill({ status: current === "forbidden" ? 403 : 503, json: { error: { type: "api_error", message: "availability fixture failure" } } })
      if (current === "unsupported") return route.fulfill({ status: 404, json: { error: "unsupported endpoint" } })
      if (current === "uninitialized" || current === "disabled") return route.fulfill({ json: { available: false,
        reason: current === "uninitialized" ? legacyReason : "authority_unavailable: Ticket mutation feature is disabled",
        mutation_enabled: current !== "disabled", dispatch_enabled: false } })
      return route.fulfill({ json: { ...snapshot.scope, binding: { ...snapshot.scope.binding, supervisor_session_id: current === "unbound" ? "other-session" : supervisor },
        mutation_enabled: current !== "read-only", dispatch_enabled: current !== "read-only" } })
    }
    if (path === "/api/v1/tickets/search" || path === "/api/v1/tickets/changes") return route.fulfill({ json: { ...snapshot.scope.overview, data: [] } })
    if (path.includes(`/sessions/${supervisor}/root-mode-operations/`)) {
      const body = request.postDataJSON() as { enabled: boolean; expected_epoch: number }
      expect(body.expected_epoch).toBe(epoch); ultra = body.enabled
      bindingRevision += 1
      const operation = decodeURIComponent(path.split("/").at(-1)!)
      return route.fulfill({ json: { status: "committed", operation_id: operation, expected_epoch: epoch, resulting_epoch: ++epoch,
        enabled_at_completion: ultra, thinking_mode_at_completion: ultra ? "ultra" : "standard", root_tool_authority_revision: bindingRevision } })
    }
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  return { observation, writes, ordinaryPatches, initializeCalls, setStatus: (next: string) => { current = next },
    setInitializeOutcome: (next: string) => { initializeOutcome = next },
    holdInitialization: () => { let release!: () => void; initializationHold = new Promise((resolve) => { release = resolve }); return release },
    holdCanonicalRead: () => { let release!: () => void; canonicalHold = new Promise((resolve) => { release = resolve }); return release },
  }
}

async function openWork(page: Page) {
  await page.locator('button[aria-controls="right-workbench"]').click()
  const workbench = page.locator("#right-workbench")
  await workbench.getByRole("button", { name: "打开工作面板标签页", exact: true }).click()
  await page.getByRole("menuitem", { name: "工单", exact: true }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  return workbench
}

test("Work panel reviews and marks the exact oldest chat message", async ({ page }, testInfo) => {
  await fixture(page, "v1-ready")
  const { scope } = ticketSnapshot()
  scope.binding = { scope_id: "supervisor/" + incarnation, supervisor_session_id: supervisor, binding_revision: 41 }
  scope.overview.data = { ticket_count: 0, work_count: 0, states: {}, open_questions: 0,
    open_approvals: 0, needs_acceptance: 0, pending_ingress: { count: 1, oldest: { message_id: "old-chat", proposal_saved: false } } }
  const preview = { message_id: "old-chat", proposal_saved: false, text: "Hello, Supervisor." }
  let read = 0, dismissed = 0
  await page.route("**/api/v1/tickets/scope", (route) => route.fulfill({ json: scope }))
  await page.route("**/api/v1/tickets/{search,changes}", (route) => route.fulfill({ json: { ...scope.overview, data: [] } }))
  await page.route("**/api/v1/tickets/ingress/old-chat", (route) => {
    expect(route.request().method()).toBe("GET")
    read++
    return route.fulfill({ json: preview })
  })
  await page.route("**/api/v1/tickets/ingress/old-chat/dismiss", (route) => {
    expect(route.request().method()).toBe("POST")
    expect(route.request().postDataJSON()).toEqual({ binding: scope.binding })
    dismissed++
    scope.overview.snapshot = { ...scope.overview.snapshot, seq: scope.overview.snapshot.seq + 1, commit: "dismissed-chat" }
    scope.overview.index_seq = scope.overview.snapshot.seq
    scope.overview.data.pending_ingress = { count: 0, oldest: null }
    return route.fulfill({ json: { message_id: "old-chat" } })
  })
  const overview = (await openWork(page)).getByTestId("ticket-work-overview")
  await expect(overview.getByText("整个看板有 1 条消息待分类", { exact: true })).toBeVisible()
  await expect(overview.getByText(/查看最早的消息只会预览内容/)).toBeVisible()
  await expect(overview.getByText(preview.text, { exact: true })).toHaveCount(0)
  expect(read).toBe(0)
  await overview.getByRole("button", { name: "查看最早的消息", exact: true }).click()
  await expect(overview.getByText(preview.text, { exact: true })).toBeVisible()
  await overview.screenshot({ path: testInfo.outputPath("pending-work-message.png") })
  await overview.getByRole("button", { name: "标记为聊天", exact: true }).click()
  await expect(overview.getByText("整个看板有 1 条消息待分类", { exact: true })).toHaveCount(0)
  await expect(overview).toContainText("此范围内还没有工单")
  expect(read).toBe(1)
  expect(dismissed).toBe(1)
})

test("Supervisor settings save Work flags, reasoning, and parallel limit with confirmed readback", async ({ page }, testInfo) => {
  type WorkPolicy = { reasoning_effort: string | null; max_parallel: number | null }
  type WorkSettings = WorkFlags & { provider_model_ref: boolean; work_ultra_by_default?: boolean; work_execution: WorkPolicy }
  const features: WorkSettings = {
    ticket_mutation: false, ticket_dispatch: false, provider_model_ref: true,
    work_ultra_by_default: false,
    work_execution: { reasoning_effort: null, max_parallel: null },
  }
  await fixture(page, "v1-ready", features)
  const patches: unknown[] = []
  await page.route("**/api/v1/bamboo/config", async (route) => {
    const request = route.request()
    if (request.method() === "POST") {
      const patch = request.postDataJSON() as {
        features: Partial<Omit<WorkSettings, "work_execution">> & { work_execution?: Partial<WorkPolicy> }
      }
      patches.push(patch)
      // A success response can still fail to confirm the requested setting.
      if (patches.length > 1) {
        const { work_execution, ...flags } = patch.features
        Object.assign(features, flags)
        Object.assign(features.work_execution, work_execution)
      }
    }
    return route.fulfill({ json: { features } })
  })
  const settings = settingsSurface(page)
  const openSystemSettings = async () => {
    if ((page.viewportSize()?.width ?? 0) < 768) {
      await page.getByRole("button", { name: "菜单", exact: true }).click()
    }
    await page.getByRole("button", { name: "系统设置", exact: true }).click()
    await selectSettingsCategory(settings, "system", "系统")
  }
  await openSystemSettings()
  const work = settings.getByRole("region", { name: "Supervisor", exact: true })
  const mutation = work.getByRole("switch", { name: "启用工单", exact: true })
  const dispatch = work.getByRole("switch", { name: "允许工单派发", exact: true })
  const save = work.getByRole("button", { name: "保存", exact: true })
  await expect(mutation).not.toBeChecked()
  await expect(dispatch).not.toBeChecked()
  await expect(save).toBeDisabled()

  await mutation.click()
  await save.click()
  await expect(work).toContainText("服务未确认请求的工单设置。")
  await save.click()
  await expect(work).toContainText("已保存")
  await expect(dispatch).not.toBeChecked()

  await dispatch.click()
  const reasoning = work.getByRole("combobox", { name: "工单推理强度", exact: true })
  const parallel = work.getByRole("textbox", { name: "工单并行上限", exact: true })
  await expect(reasoning).toHaveText("自动")
  await reasoning.click()
  await page.getByRole("option", { name: "最大", exact: true }).click()
  await parallel.fill("0")
  await expect(save).toBeDisabled()
  await expect(parallel).toHaveAttribute("aria-invalid", "true")
  await parallel.fill("6")
  await save.click()
  await expect(work).toContainText("已保存")
  expect(patches).toEqual([
    { features: { ticket_mutation: true } },
    { features: { ticket_mutation: true } },
    { features: { ticket_dispatch: true, work_execution: { reasoning_effort: "max", max_parallel: 6 } } },
  ])
  expect(features.provider_model_ref).toBe(true)
  await reasoning.click()
  await page.getByRole("option", { name: "Ultra", exact: true }).click()
  await save.click()
  await expect(work).toContainText("已保存")
  expect(patches.at(-1)).toEqual({ features: { work_ultra_by_default: true } })
  expect(features.work_execution.reasoning_effort).toBe("max")
  await work.screenshot({ path: testInfo.outputPath("work-settings.png") })
  await closeSettings(settings)
  await openSystemSettings()
  await expect(reasoning).toHaveText("Ultra")
  await expect(parallel).toHaveValue("6")
  await reasoning.click()
  await page.getByRole("option", { name: "自动", exact: true }).click()
  await parallel.clear()
  await save.click()
  await expect(work).toContainText("已保存")
  expect(patches.at(-1)).toEqual({
    features: { work_ultra_by_default: false, work_execution: { reasoning_effort: null, max_parallel: null } },
  })
  await closeSettings(settings)

  delete features.work_ultra_by_default
  await openSystemSettings()
  await expect(reasoning).toHaveText("自动")
  await reasoning.click()
  await expect(page.getByRole("option", { name: "Ultra", exact: true })).toHaveCount(0)
  await expect(page.getByRole("option", { name: "最大", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await closeSettings(settings)

  const workbench = await openWork(page)
  const overview = workbench.getByTestId("ticket-work-overview")
  await expect(overview).toContainText("此范围内还没有工单")
  await expect(overview).not.toContainText("此服务已禁用工单变更")
  await expect(overview).not.toContainText("此服务已禁用工单派发")
})

for (const [status, message] of [
  ["uninitialized", "此 Supervisor 尚未初始化工单范围"], ["disabled", "此服务尚未启用工单功能"],
  ["unbound", "工单面板未绑定到此会话"], ["unsupported", "此服务未提供工单面板所需能力"],
  ["forbidden", "查看工单需要已验证的所有者访问权限"], ["error", "无法确认工单面板状态"],
] as const) {
  test(`Supervisor Work ${status} retains cause and explicitly re-reads a ready empty scope`, async ({ page }, testInfo) => {
    const runtime = await fixture(page, status)
    const picker = modelEffortPicker(page)
    await expect(picker).toContainText("Ultra")
    const composer = page.getByRole("textbox", { name: "消息", exact: true })
    await composer.fill("保留我的任务草稿")
    const workbench = await openWork(page)
    const availability = workbench.getByTestId("ticket-work-availability")
    await expect(availability).toContainText(message)
    await expect(workbench).not.toContainText("当前 Supervisor 暂不支持工单面板")
    if (["uninitialized", "disabled", "forbidden", "error", "unsupported"].includes(status)) {
      await availability.getByText("服务详情", { exact: true }).click()
      if (status === "uninitialized") await expect(availability).toContainText(legacyReason)
    }
    await page.screenshot({ path: testInfo.outputPath(`work-${status}.png`) })
    runtime.setStatus("ready")
    await availability.getByRole("button", { name: "重新读取", exact: true }).click()
    await expect(workbench.getByTestId("ticket-work-overview")).toContainText("此范围内还没有工单")
    if (status === "uninitialized") await page.screenshot({ path: testInfo.outputPath("work-empty-after-check.png") })
    await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
    await expectComposerText(composer, "保留我的任务草稿")
    expect(runtime.writes.every((path) => ["/api/v1/tickets/search", "/api/v1/tickets/changes"].includes(path))).toBe(true)
    expect(runtime.observation.pageErrors).toEqual([])
  })
}

test("Supervisor Work remains uninitialized across Ultra exit/entry and keeps the task draft", async ({ page }, testInfo) => {
  const runtime = await fixture(page, "uninitialized")
  await expect(modelEffortPicker(page)).toContainText("Ultra")
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  await composer.fill("模式切换保留草稿")
  await expectComposerText(composer, "模式切换保留草稿")
  const workbench = await openWork(page)
  await expect(workbench).toContainText("此 Supervisor 尚未初始化工单范围")
  await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await selectEffort(page, "自动")
  await expect(modelEffortPicker(page)).not.toContainText("Ultra")
  await selectEffort(page, "Ultra")
  await expect(modelEffortPicker(page)).toContainText("Ultra")
  await expectComposerText(composer, "模式切换保留草稿")
  await page.locator('button[aria-controls="right-workbench"]').click()
  await expect(workbench).toContainText("此 Supervisor 尚未初始化工单范围")
  await page.screenshot({ path: testInfo.outputPath("work-uninitialized-after-mode-switch.png") })
  expect(runtime.writes.filter((path) => !path.includes("root-mode-operations"))).toEqual([`/api/v1/sessions/${supervisor}`])
  expect(runtime.ordinaryPatches).toEqual([{ clear_reasoning_effort: true }])
  expect(runtime.observation.pageErrors).toEqual([])
})

test("an initialized disabled scope remains readable with no write actions", async ({ page }) => {
  await fixture(page, "read-only")
  const workbench = await openWork(page)
  await expect(workbench).toContainText("此服务已禁用工单变更")
  await expect(workbench).toContainText("此服务已禁用工单派发")
  await expect(workbench).toContainText("此范围内还没有工单")
})

for (const outcome of ["created", "existing"] as const) {
  test(`v1 explicit initialization ${outcome} waits for canonical ready without extra fields or replay`, async ({ page }, testInfo) => {
    const runtime = await fixture(page, "v1-uninitialized")
    runtime.setInitializeOutcome(outcome)
    const releaseInitialize = runtime.holdInitialization(), releaseRead = runtime.holdCanonicalRead()
    await expect(modelEffortPicker(page)).toContainText("Ultra")
    const composer = page.getByRole("textbox", { name: "消息", exact: true })
    await composer.fill("显式初始化保留草稿")
    const workbench = await openWork(page)
    await expect(workbench).toContainText("不导入或关联已有历史")
    const button = workbench.getByRole("button", { name: "初始化空工单范围", exact: true })
    if (outcome === "created") await page.screenshot({ path: testInfo.outputPath("work-v1-initialization-offered.png") })
    await button.click()
    await expect(workbench.getByRole("button", { name: "正在初始化工单…", exact: true })).toBeDisabled()
    await expect.poll(() => runtime.initializeCalls.length).toBe(1)
    releaseInitialize()
    await expect(workbench.getByTestId("ticket-work-overview")).toHaveCount(0)
    await expect(workbench.getByRole("button", { name: "正在初始化工单…", exact: true })).toBeDisabled()
    releaseRead()
    await expect(workbench).toContainText("此范围内还没有工单")
    if (outcome === "created") await page.screenshot({ path: testInfo.outputPath("work-v1-initialized-empty.png") })
    expect(runtime.initializeCalls).toEqual([{ supervisor_session_id: supervisor, incarnation_id: incarnation, binding_revision: 41 }])
    expect(runtime.writes.every((path) => ["/api/v1/tickets/initialize", "/api/v1/tickets/search", "/api/v1/tickets/changes"].includes(path))).toBe(true)
    await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
    await expectComposerText(composer, "显式初始化保留草稿")
    expect(runtime.observation.pageErrors).toEqual([])
  })
}

for (const [outcome, message, readable] of [
  ["conflict", "初始化期间工单范围已变化", true], ["stale-readable", "初始化期间工单范围已变化", true],
  ["recovery", "已有工单存储需要审阅后恢复", false],
  ["stale", "已有工单绑定与当前身份或版本不匹配", false], ["disabled", "此服务尚未启用工单功能", false],
  ["denied", "查看工单需要已验证的所有者访问权限", false],
  ["mode-denied", "此工单范围需要 Supervisor 使用 Ultra 模式", false],
  ["identity-denied", "当前会话与服务确认的 Supervisor 身份不匹配", false],
  ["unknown", "无法确认初始化响应", true], ["malformed", "无法确认初始化响应", true],
] as const) {
  test(`v1 initialization ${outcome} preserves refusal and reads canonical state without replay`, async ({ page }) => {
    const runtime = await fixture(page, "v1-uninitialized"); runtime.setInitializeOutcome(outcome)
    const workbench = await openWork(page)
    await workbench.getByRole("button", { name: "初始化空工单范围", exact: true }).click()
    await expect(workbench).toContainText(message)
    await expect(workbench).not.toContainText("[object Object]")
    if (["conflict", "stale-readable"].includes(outcome)) await expect(workbench).toContainText("another owner initialized this scope")
    if (["recovery", "stale", "disabled"].includes(outcome)) await expect(workbench).toContainText("explicit initialization refusal")
    if (readable) {
      await expect(workbench).toContainText("此范围内还没有工单")
      await expect(workbench).not.toContainText("离线恢复流程")
    }
    else await expect(workbench.getByTestId("ticket-work-overview")).toHaveCount(0)
    if (outcome === "conflict") {
      await expect(workbench).toContainText("此服务已禁用工单变更")
      await expect(workbench).toContainText("此服务已禁用工单派发")
    }
    await expect(workbench.getByRole("button", { name: "初始化空工单范围", exact: true })).toHaveCount(0)
    expect(runtime.initializeCalls).toHaveLength(1)
    expect(runtime.writes.filter((path) => !["/api/v1/tickets/search", "/api/v1/tickets/changes"].includes(path))).toEqual(["/api/v1/tickets/initialize"])
    expect(runtime.observation.pageErrors).toEqual([])
  })
}

for (const status of ["v1-no-capability", "v1-uninitialized-ineligible"] as const) {
  test(`v1 ${status} never exposes an initialization action`, async ({ page }) => {
    const runtime = await fixture(page, status)
    const workbench = await openWork(page)
    await expect(workbench).toContainText("服务尚未提供可执行的空范围初始化条件")
    await expect(workbench.getByRole("button", { name: "初始化空工单范围", exact: true })).toHaveCount(0)
    expect(runtime.initializeCalls).toEqual([])
  })
}

test("v1 mode switching re-reads eligibility and leaves initialized old binding for reviewed recovery", async ({ page }, testInfo) => {
  const runtime = await fixture(page, "v1-uninitialized")
  await expect(modelEffortPicker(page)).toContainText("Ultra")
  const workbench = await openWork(page)
  await expect(workbench.getByRole("button", { name: "初始化空工单范围", exact: true })).toBeEnabled()
  await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await selectEffort(page, "自动")
  await expect(modelEffortPicker(page)).not.toContainText("Ultra")
  await page.locator('button[aria-controls="right-workbench"]').click()
  await expect(workbench).toContainText("此工单范围需要 Supervisor 使用 Ultra 模式")
  await expect(workbench.getByRole("button", { name: "初始化空工单范围", exact: true })).toHaveCount(0)
  await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await selectEffort(page, "Ultra")
  await expect(modelEffortPicker(page)).toContainText("Ultra")
  await page.locator('button[aria-controls="right-workbench"]').click()
  await workbench.getByRole("button", { name: "初始化空工单范围", exact: true }).click()
  await expect(workbench).toContainText("此范围内还没有工单")
  expect(runtime.initializeCalls).toEqual([{ supervisor_session_id: supervisor, incarnation_id: incarnation, binding_revision: 43 }])
  await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await selectEffort(page, "自动"); await expect(modelEffortPicker(page)).not.toContainText("Ultra")
  await selectEffort(page, "Ultra"); await expect(modelEffortPicker(page)).toContainText("Ultra")
  await page.locator('button[aria-controls="right-workbench"]').click()
  await expect(workbench).toContainText("已有工单绑定与当前身份或版本不匹配")
  await expect(workbench).toContainText("离线恢复流程")
  await page.screenshot({ path: testInfo.outputPath("work-v1-old-binding.png") })
  await expect(workbench.getByRole("button", { name: "初始化空工单范围", exact: true })).toHaveCount(0)
  expect(runtime.initializeCalls).toHaveLength(1)
  expect(runtime.observation.pageErrors).toEqual([])
})

test("Work detail chunk failure retries in place without writing", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "One built Work chunk recovery case")
  let navigations = 0
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations += 1 })
  const runtime = await fixture(page, "v1-ready")
  const [original, alternate] = await Promise.all([
    artifactFileForSource("src/solid/workbench/work/TicketWorkPanel.tsx"),
    artifactFileForSource("src/solid/workbench/work/TicketWorkPanel.tsx?work-retry"),
  ])
  expect(original).not.toBe(alternate)
  expect(runtime.observation.staticUrls.filter((url) => /TicketWorkPanel-.*\.js/.test(url))).toEqual([])
  const requests: string[] = []
  let abort!: () => void
  const hold = new Promise<void>((resolve) => { abort = resolve })
  await page.route("**/assets/TicketWorkPanel-*.js", async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1)
    requests.push(path)
    if (path === original) {
      await hold
      return route.abort("failed")
    }
    return route.fallback()
  })
  try {
    const composer = page.getByRole("textbox", { name: "消息", exact: true })
    await composer.fill("保留缓慢加载中的草稿")
    const workbench = await openWork(page)
    await expect(workbench.getByTestId("ticket-work-loading")).toBeVisible()
    expect(requests).toEqual([original])
    abort()
    await expect(workbench.getByRole("alert")).toContainText("无法加载工单详情，对话仍可使用。")
    await expectComposerText(composer, "保留缓慢加载中的草稿")
    expect(navigations).toBe(1)
    await workbench.getByRole("button", { name: "重试", exact: true }).click()
    await expect(workbench.getByTestId("ticket-work-overview")).toBeVisible()
    expect(requests).toEqual([original, alternate])
    expect(navigations).toBe(1)
    expect(runtime.writes.filter((path) => !["/api/v1/tickets/search", "/api/v1/tickets/changes"].includes(path))).toEqual([])
    await expectComposerText(composer, "保留缓慢加载中的草稿")
  } finally {
    abort()
  }
})
