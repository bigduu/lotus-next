import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { expectComposerText } from "./support/composer.js"
import { expect, test } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import type { TicketSnapshot, WorkView } from "../src/services/tickets/types.js"

test("Supervisor floating overview opens focused Work details and preserves drafts, results and exact decisions", async ({ page }, testInfo) => {
  const supervisor = "bamboo-default-supervisor"
  const opaque = "63f417ee-0828-41b6-a40d-21f0ac37cf96"
  const hash = "a".repeat(64)
  const stamp = { seq: 10, authority_epoch: 1, commit: "fixture-10" }
  const views: WorkView[] = ["A", "B", "C"].map((id) => ({
    ticket: { id, kind: "work", state: "blocked", generation: 1, record_revision: 2, contract_revision: 1,
      updated_seq: 5, archived: false, contract: { title: "报告" + id, objective: "独立报告", constraints: [], acceptance: ["证据"] },
      blocked: { reason: "等待用户" }, active_assignment: "assignment-" + id, current_submission: null, accepted_submission: null },
    requests: [{ id: "q-" + id, work_id: id, assignment_id: "assignment-" + id, generation: 1,
      contract_revision: 1, prompt_revision: 1, updated_seq: 5, kind: { kind: "question" }, prompt: "颜色？", status: "open", answer: null }],
    submissions: [], sections: ["assignments", "requests", "submissions"],
    assignments: [{ id: "assignment-" + id, work_id: id, generation: 1, contract_revision: 1,
      state: "blocked", runtime: { session_id: "work-session-" + id, run_id: "run-" + id } }],
  }))
  const scopeOverview = { snapshot: stamp, index_seq: 10, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null,
    data: { ticket_count: 3, work_count: 3, states: { blocked: 2, accepted: 1 }, open_questions: 1, open_approvals: 1, needs_acceptance: 0 } }
  const snapshot: TicketSnapshot = { snapshot: stamp, views, complete: true, scope: {
    available: true, readable: true, can_initialize: false, initialization: null,
    availability: { kind: "ready", reason_code: "scope_ready" }, mutation_enabled: true, dispatch_enabled: true, health: "writable",
    binding: { scope_id: "scope", supervisor_session_id: supervisor, binding_revision: 1 }, overview: scopeOverview,
    capabilities: { ticket_scope_v1: true, multi_pending_v1: true, precise_request_response_v1: true, message_references_v1: true, semantic_messages_v1: true },
  } }
  const [question, approval, completed] = snapshot.views
  question.ticket.contract.objective = "核对报告结论并等待用户选择颜色"
  approval.requests[0].kind = { kind: "approval", fingerprint: "exact-fingerprint", action: {
    kind: "file_write", target: "README.md", amount: null, data_hash: "b".repeat(64), permissions: ["Write"], risk: "修改共享文档",
  } }
  approval.requests[0].prompt = "允许更新 README 吗？"
  completed.requests = []; completed.ticket.state = "accepted"; completed.ticket.blocked = null
  completed.ticket.active_assignment = null
  completed.assignments![0].state = "submitted"; completed.assignments![0].process_stopped = true
  completed.ticket.accepted_submission = opaque
  completed.ticket.contract.title = "代码交付"
  completed.ticket.contract.objective = "Read /private/internal/worktree/answer.rs"
  completed.submissions = [{ id: opaque, assignment_id: "assignment-C", work_id: completed.ticket.id, generation: 1, contract_revision: 1,
    stale: false, updated_seq: 10, artifacts: [{ uri: "managed:result.rs", sha256: hash }], evidence: [`canonical Child ${opaque}; sha256 ${hash}`] }]
  Object.assign(snapshot.scope.overview.data, { work_count: 3, ticket_count: 3, open_questions: 1, open_approvals: 1, needs_acceptance: 0 })
  const decisions: unknown[] = []
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, supervisor)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
  const childId = "supervisor-child"
  const actor = actorSnapshotFixture(supervisor, 1, `at1-${"a".repeat(64)}-7`)
  Object.assign(actor.nodes[1], { actor_id: childId, title: "核对证据", logical_state: "cold",
    activation: { activation_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", attempt: 1, status: "succeeded" } })
  const history = [
    { id: "sup-user", role: "user", content: "核对交付证据", created_at: "2026-10-05T00:00:00Z" },
    { id: "sup-create", role: "assistant", content: "", created_at: "2026-10-05T00:00:01Z", tool_calls: [
      { id: "sup-create-call", function: { name: "sub_agent", arguments: JSON.stringify({ action: "create", title: "核对证据" }) } }] },
    { id: "sup-created", role: "tool", tool_call_id: "sup-create-call", tool_success: true,
      content: JSON.stringify({ child_session_id: childId, parent_session_id: supervisor }), created_at: "2026-10-05T00:00:02Z" },
    { id: "sup-answer", role: "assistant", content: "已核对证据", created_at: "2026-10-05T00:00:03Z" },
    { id: "sup-later", role: "user", content: "查看工作进展", created_at: "2026-10-05T00:00:04Z" },
    { id: "sup-task-list", role: "assistant", content: "", created_at: "2026-10-05T00:00:05Z", tool_calls: [
      { id: "task-list", function: { name: "TaskList", arguments: "{}" } }] },
  ]
  const session = { id: supervisor, title: "Supervisor", title_version: 1, kind: "root", root_session_id: supervisor,
    parent_session_id: null, spawn_depth: 0, pinned: false, model: "fixture-model",
    model_ref: { provider: "fixture-provider", model: "fixture-model" },
    created_at: "2026-10-05T00:00:00Z", updated_at: "2026-10-05T00:00:00Z", message_count: 0, is_running: false,
    root_orchestration_only: true, thinking_mode: "ultra", root_tool_authority_revision: 1,
    root_mode_transition_epoch: 1, root_mode_birth_token: "a".repeat(64), subagent_count: 1 }
  const child = { id: childId, title: "核对证据", title_version: 1, kind: "child", parent_session_id: supervisor,
    root_session_id: supervisor, spawn_depth: 1, pinned: false, subagent_count: 0, is_running: true, last_run_status: "completed",
    model: "fixture-model", model_ref: session.model_ref, created_at: session.created_at, updated_at: session.updated_at, message_count: 0 }
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname
    const envelope = (data: unknown) => ({ ...snapshot.scope.overview, data })
    if (path === "/api/v1/sessions" && request.method() === "GET") {
      const kind = new URL(request.url()).searchParams.get("kind")
      const sessions = [session, child].filter((row) => !kind || row.kind === kind)
      await route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
    }
    else if (path === `/api/v1/actors/${supervisor}/snapshot`) await route.fulfill({ json: actor })
    else if (path === `/api/v1/sessions/${childId}`) await route.fulfill({ json: { session: child } })
    else if (path === `/api/v1/sessions/${supervisor}`) await route.fulfill({ json: request.method() === "GET" ? { session } : {} })
    else if (path === `/api/v1/history/${supervisor}`) await route.fulfill({ json: { session_id: supervisor, messages: history } })
    else if (path === `/api/v1/respond/${supervisor}/pending`) await route.fulfill({ json: { has_pending_question: false } })
    else if (path === "/api/v1/tickets/scope") await route.fulfill({ json: snapshot.scope })
    else if (path === "/api/v1/tickets/search") await route.fulfill({ json: envelope(snapshot.views.map((v) => ({ id: v.ticket.id, kind: "work", state: v.ticket.state }))) })
    else if (path === "/api/v1/tickets/inspect") {
      const selected = snapshot.views.filter((v) => request.postDataJSON().ids.includes(v.ticket.id))
      const current = selected[0].ticket.state === "submitted"
      expect(request.postDataJSON().sections).toEqual(["assignments", "requests", "submissions", ...(current ? ["controls"] : [])])
      const actions = ["accept", "reject"].map(action => ({ action, target_kind: "ticket", target_id: "A",
        display: "报告A", revision: question.ticket.record_revision, responsible: "user", allowed: true, reason: null }))
      await route.fulfill({ json: { ...envelope(selected), scoped_actions_v2: current ? { A: actions } : undefined } })
    }
    else if (path === "/api/v1/tickets/update") {
      const command = request.postDataJSON()
      decisions.push(command)
      expect(command).toMatchObject({ binding: snapshot.scope.binding, expected_seq: stamp.seq, expected_epoch: 1,
        operations: [{ op: "accept", work_id: "A", submission_id: "submission-A" }] })
      stamp.seq++
      stamp.commit = "accepted"
      snapshot.scope.overview.index_seq = stamp.seq
      question.ticket.state = "accepted"
      question.ticket.accepted_submission = "submission-A"
      snapshot.scope.overview.data.needs_acceptance = 0
      await route.fulfill({ json: { operation_id: command.operation_id, committed_seq: stamp.seq, principal: "user:owner" } })
    }
    else if (path === "/api/v1/tickets/changes") await route.fulfill({ json: envelope([]) })
    else if (path === `/api/v1/tickets/artifacts/${hash}`) await route.fulfill({ body: "pub fn answer() -> u8 { 42 }\n", contentType: "text/plain" })
    else if (path === "/api/v1/tickets/requests/respond") {
      const command = request.postDataJSON(); decisions.push(command)
      await route.fulfill({ json: { operation_id: command.operation_id, committed_seq: command.expected_seq + 1 } })
    } else await route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  const childCard = page.locator(`[data-subagent-id="${childId}"]`).first()
  // The finished first turn folds its spawn record behind the turn divider;
  // open that fold before exercising the nested child card.
  const turnDivider = page.locator("[data-turn-toggle]").first()
  await expect(turnDivider).toHaveAttribute("aria-expanded", "false")
  await expect(childCard).toHaveCount(0)
  await turnDivider.click()
  await expect(childCard).toHaveAttribute("data-subagent-status", "done")
  await expect(childCard.getByRole("button", { name: "打开 核对证据 的会话" })).toBeVisible()
  const childOrigin = () => childCard.evaluate((node) => node.closest("[data-history-entry-key]")?.getAttribute("data-history-entry-key"))
  await expect.poll(childOrigin).toBe("collapsed-turn-sup-answer")
  const status = page.getByTestId("ticket-work-status")
  await expect(status).toContainText("3 张工单")
  await expect(status).toContainText("2 项待处理")
  await expect(page.getByTestId("ticket-work-overview")).toHaveCount(0)
  expect(observation.staticUrls.some((url) => /TicketWorkPanel-.*\.js/.test(url))).toBe(false)
  const popover = page.getByTestId("supervisor-overview")
  const openAll = async () => {
    await status.click()
    await popover.getByRole("button", { name: "查看全部工单", exact: true }).click()
  }
  const composer = page.locator("[data-composer-region] [data-composer-editor]").first()
  await composer.fill("保留我的输入")
  await status.click()
  await expect(popover).toBeVisible()
  await expect(popover.getByRole("button", { name: /报告A/ })).toContainText("待回答")
  await expect(popover.getByRole("button", { name: /报告B/ })).toContainText("待审批")
  await expect(popover).toContainText("最近工单")
  await expect(popover).toContainText("交付成果")
  await expect(popover).toContainText("代码交付")
  const floatingText = await popover.innerText()
  expect(floatingText).not.toContain(opaque); expect(floatingText).not.toContain(hash); expect(floatingText).not.toContain("/private/internal")
  const box = await popover.boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  await page.screenshot({ path: testInfo.outputPath("supervisor-floating-overview.png") })
  await page.keyboard.press("Escape")
  await expect(popover).toHaveCount(0)
  await expect(status).toBeFocused()
  await expectComposerText(composer, "保留我的输入")
  await status.click()
  await popover.getByRole("button", { name: /报告A/ }).click()
  const workbench = page.locator("#right-workbench")
  const overview = workbench.getByTestId("ticket-work-overview")
  await expect(overview).toBeVisible()
  expect(observation.staticUrls.some((url) => /TicketWorkPanel-.*\.js/.test(url))).toBe(true)
  await expect(overview.getByText("代码交付", { exact: true })).toBeHidden()
  await expect(overview).toBeFocused()
  await expectComposerText(composer, "保留我的输入")
  await expect(overview).toContainText(question.ticket.contract.objective)
  await expect(overview).toContainText("work-session-A")
  await expect(overview.getByTestId("ticket-work-A")).toContainText("Worker")
  await expect(overview).toContainText("最近快照中的执行状态")
  await expect(overview).toContainText("跨会话长程控制暂不可用")
  await expect(childCard).toHaveAttribute("data-subagent-status", "done")
  await expect(turnDivider).toHaveAttribute("aria-expanded", "true")
  await expect.poll(childOrigin).toBe("collapsed-turn-sup-answer")
  await expect(overview.getByRole("button", { name: /启动循环|修改循环|停止循环/ })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath("supervisor-managed-execution.png") })
  const text = await overview.innerText()
  expect(text).not.toContain(opaque); expect(text).not.toContain(hash); expect(text).not.toContain("/private/internal")
  const input = overview.getByRole("textbox", { name: "回答 报告A" })
  await input.fill("蓝色")
  await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await expect(workbench).toBeHidden()
  const shortcut = page.locator('.conversation-work [data-result="work"]')
  await expect(shortcut).toContainText("报告A")
  await expect(shortcut).toContainText("等你决定")
  await shortcut.click()
  await expect(overview).toBeFocused()
  await expect(input).toHaveValue("蓝色")
  await expect(overview.getByText("代码交付", { exact: true })).toBeHidden()
  await expectComposerText(composer, "保留我的输入")
  await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await status.click()
  await popover.getByRole("button", { name: /代码交付.*读取成果 1/ }).click()
  await expect(overview.getByText("代码交付", { exact: true })).toBeVisible()
  await expect(overview).toContainText("work-session-C")
  await expect(overview).toContainText("执行进程已确认结束")
  await expect(input).toBeHidden()
  await overview.getByRole("button", { name: "所有工单", exact: true }).click()
  const row = (id: string) => overview.getByTestId("ticket-work-" + id)
  const toggle = (id: string) => row(id).locator("button[aria-expanded]").first()
  const expand = async (id: string) => {
    const button = toggle(id)
    if (await button.getAttribute("aria-expanded") === "false") await button.click()
    await expect(button).toHaveAttribute("aria-expanded", "true")
  }
  await expect(toggle("A")).toHaveAttribute("aria-expanded", "false")
  await expect(toggle("B")).toHaveAttribute("aria-expanded", "false")
  await expect(toggle("A")).toContainText("待回答")
  await expect(toggle("B")).toContainText("待审批")
  await expect(input).toBeHidden()
  await expect(overview.getByRole("button", { name: "批准此动作", exact: true })).toBeHidden()
  await expand("A")
  await expect(input).toHaveValue("蓝色")
  await expect(input).toBeInViewport()
  await expect(row("B")).toBeVisible()
  await row("A").getByRole("button", { name: /打开工单.*报告A/ }).click()
  await expect(input).toBeInViewport()
  await expect(overview.getByTestId("ticket-request-q-B")).toBeHidden()
  await overview.getByRole("button", { name: "所有工单", exact: true }).click()
  await workbench.getByRole("button", { name: "打开工作面板标签页" }).click()
  await page.getByRole("menuitem", { name: /检查器/ }).click()
  await workbench.getByRole("tab", { name: "工单", exact: true }).click()
  await expand("A")
  await expect(input).toHaveValue("蓝色")
  await toggle("A").click()
  await expect(input).toBeHidden()
  await expand("B")
  const approvalCard = row("B").getByTestId(`ticket-request-${approval.requests[0].id}`)
  await expect(approvalCard).toContainText("README.md")
  await expect(approvalCard).toContainText("修改共享文档")
  await expect(approvalCard.getByRole("button", { name: "批准此动作", exact: true })).toBeInViewport()
  expect(decisions).toEqual([])
  await approvalCard.getByRole("button", { name: "批准此动作", exact: true }).click()
  await expect.poll(() => decisions.length).toBe(1)
  expect(decisions[0]).toMatchObject({ target: { request_id: approval.requests[0].id, work_id: approval.ticket.id },
    decision: { kind: "approval", fingerprint: "exact-fingerprint", approve: true } })
  const delivery = row("C")
  await expand("C")
  const downloadEvent = page.waitForEvent("download")
  await overview.getByRole("button", { name: "读取成果 1", exact: true }).click()
  const download = await downloadEvent
  expect(await readFile((await download.path())!, "utf8")).toBe("pub fn answer() -> u8 { 42 }\n")
  await page.screenshot({ path: testInfo.outputPath("supervisor-compact-work.png") })
  await delivery.getByText("提交诊断", { exact: true }).click()
  await expect(overview.getByText(`canonical Child ${opaque}; sha256 ${hash}`, { exact: true })).toBeVisible()
  await delivery.getByText("提交诊断", { exact: true }).click()
  await expand("A")
  await overview.getByTestId(`ticket-request-${question.requests[0].id}`).locator("..").getByRole("button", { name: "在普通输入中引用此请求" }).click()
  if (testInfo.project.name !== "desktop-chromium") await expect(workbench).toBeHidden()
  await expect(page.getByTestId("ticket-reference")).toContainText("报告A")
  await expect(page.locator("[data-composer-region] [data-composer-editor]").first()).toBeFocused()
  await openAll()
  await expand("A")
  await expect(input).toHaveValue("蓝色")

  // A committed Start is an intent. Refreshing the same Work must not imply
  // that a Child or Run exists, or automatically attempt another dispatch.
  question.ticket.state = "active"; question.ticket.blocked = null
  question.ticket.generation = 2; question.ticket.active_assignment = "assignment-A-current"
  question.requests[0].status = "superseded"
  question.requests[0].updated_seq = stamp.seq + 1
  question.assignments!.unshift({ id: "assignment-A-current", work_id: "A", generation: 2,
    contract_revision: 1, state: "dispatch_pending", runtime: null })
  snapshot.scope.overview.data.open_questions = 0
  snapshot.scope.overview.data.states = { active: 1, blocked: 1, accepted: 1 }
  const refresh = async () => {
    stamp.seq += 1; stamp.commit = `fixture-${stamp.seq}`
    snapshot.scope.overview.index_seq = stamp.seq
    await overview.getByRole("button", { name: "刷新", exact: true }).click()
  }
  const heading = toggle("A")
  await refresh()
  await expect(heading).toContainText("等待派发确认")
  await expand("A")
  await expect(heading).not.toContainText("执行中")
  await expect(overview).not.toContainText("work-session-A")
  await expect(overview.getByTestId("ticket-work-A")).not.toContainText("Worker")
  await expect(overview).toContainText("执行会话信息尚未确认")
  await page.screenshot({ path: testInfo.outputPath("supervisor-work-dispatch-pending.png") })
  await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await expect(workbench).toBeHidden()
  await status.click()
  await expect(popover).toContainText("等待派发确认")
  await expect(popover).not.toContainText("会话活跃")
  await popover.getByRole("button", { name: "查看全部工单", exact: true }).click()
  await expect(overview).toBeVisible()

  question.assignments![0].state = "admitted"
  question.assignments![0].runtime = { session_id: "work-session-A", run_id: "run-A" }
  await refresh()
  await expect(heading).toContainText("已受理")
  await expand("A")
  await expect(overview).toContainText("work-session-A")
  question.assignments![0].state = "running"
  await refresh()
  await expect(heading).toContainText("进行中")
  await expect(overview).toContainText("最近快照中的执行状态")
  question.assignments![0].process_stopped = true
  await refresh()
  await expect(heading).toContainText("执行进程已确认结束")
  await expect(toggle("C")).toContainText("已验收")
  expect(decisions).toHaveLength(1)
  expect(observation.httpRequests.filter((request) => request.method === "POST"
    && /\/tickets\/(dispatch|update)$|\/execute\//.test(request.url))).toHaveLength(0)

  Object.assign(question.ticket, { state: "submitted", active_assignment: null, current_submission: "submission-A", scope_id: "scope" })
  Object.assign(question.assignments![0], { state: "submitted" })
  question.sections!.push("controls")
  question.controls = { accept_requires_stopped_assignment: true, process_stopped: true, submission_id: "submission-A", assignment_id: "assignment-A-current" }
  question.submissions = [{ id: "submission-A", assignment_id: "assignment-A-current", work_id: "A", generation: 2,
    contract_revision: 1, effects: {}, stale: false, artifacts: [{ uri: "report.txt", sha256: hash }], evidence: ["报告已提交"], updated_seq: stamp.seq + 1 }]
  snapshot.scope.overview.data.needs_acceptance = 1
  await refresh()
  await expect(heading).toContainText("待验收")
  await expand("A")
  const card = overview.getByTestId("ticket-work-A")
  const accept = card.getByRole("button", { name: "以用户身份验收" })
  await expect(accept).toBeDisabled()
  await card.getByRole("checkbox").check()
  await expect(accept).toBeEnabled()
  await accept.scrollIntoViewIfNeeded()
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("supervisor-submission.png") })
  await accept.click()
  await expect(heading).toContainText("已验收")
  await expect(accept).toHaveCount(0)
  expect(decisions).toHaveLength(2)

  // The board now contains only two past deliveries. Neither belongs to the next question.
  snapshot.views = [question, completed]
  completed.ticket.contract.objective = "交付已验收的代码"
  Object.assign(snapshot.scope.overview.data, { ticket_count: 2, work_count: 2, states: { accepted: 2 },
    open_approvals: 0, pending_ingress: { count: 3, oldest: { message_id: "old-chat", proposal_saved: false } } })
  const ingress: string[] = []
  page.on("request", request => { if (request.url().includes("/tickets/ingress/")) ingress.push(request.method()) })
  await refresh()
  const queue = overview.getByText("整个看板有 3 条消息待分类", { exact: true })
  await expect(queue).toBeVisible()
  await workbench.getByRole("button", { name: "收起工作面板", exact: true }).click()
  await composer.fill("蓝色纸有几张？")
  await expect(shortcut).toHaveCount(0)
  await status.click()
  await expect(popover).toContainText("最近工单")
  await popover.getByRole("button", { name: /代码交付.*读取成果 1/ }).click()
  await expect(delivery.getByText("这张工单无需你做决定。")).toBeVisible()
  await expect(delivery.getByRole("button", { name: "读取成果 1 · 代码交付" })).toBeVisible()
  await expect(delivery.getByText("work-session-C", { exact: true })).toBeHidden()
  await expect(queue).toHaveCount(0)
  await expect(overview.getByRole("button", { name: "查看最早的消息" })).toHaveCount(0)
  await testInfo.attach("accepted-ticket", { body: await overview.screenshot(), contentType: "image/png" })
  await delivery.getByText("工单详情与诊断", { exact: true }).click()
  await expect(delivery.getByText("work-session-C", { exact: true })).toBeVisible()
  await overview.getByRole("button", { name: "所有工单", exact: true }).click()
  await expect(queue).toBeVisible()
  await expect(overview.getByRole("button", { name: "查看最早的消息" })).toBeVisible()
  await testInfo.attach("board-messages", { body: await overview.screenshot(), contentType: "image/png" })
  await row("A").getByRole("button", { name: /打开工单.*报告A/ }).click()
  await expect(row("A").getByRole("button", { name: "读取成果 1 · 报告A" })).toBeVisible()
  await expect(queue).toHaveCount(0)
  await expectComposerText(composer, "蓝色纸有几张？")
  expect(ingress).toEqual([])
  expect(decisions).toHaveLength(2)
})
