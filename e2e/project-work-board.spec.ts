import { readFileSync } from "node:fs"
import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const artifact = JSON.parse(readFileSync("dist/lotus-next-manifest.json", "utf8"))
const assets = JSON.parse(readFileSync("dist/asset-manifest.json", "utf8")) as Record<string, { src?: string; file: string; isDynamicEntry?: boolean }>
const workChunk = assets["src/solid/project-work/ProjectWorkBoard.tsx"]

for (const failures of [1, 2, 4]) test(`Project Work retries after ${failures} failed board request${failures === 1 ? "" : "s"}`, async ({ page }, info) => {
  expect(workChunk.isDynamicEntry).toBe(true)
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
  })
  const project = { id: "project-board-retry", name: "Project Board Retry", status: "active", revision: 1,
    resource_revision: 1, workspace_bindings: [], project_path: "/fixture/project-board-retry",
    project_path_status: "configured", workspace_count: 0, schema_version: 3,
    sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
    created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }
  const observed = await installArtifactRuntime(page, standaloneScenario)
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project] } }))
  await page.route("**/api/v1/projects/project-board-retry", (route) => route.fulfill({ json: project }))
  await page.route("**/api/v1/projects/project-board-retry/scan", (route) => route.fulfill({ status: 404, json: {} }))
  const boardReads: unknown[] = []
  await page.route("**/api/v1/tickets/project-board", (route) => {
    boardReads.push(route.request().postDataJSON())
    return route.fulfill({ json: { snapshot: { commit: "retry-fixture", seq: 1, authority_epoch: 1 }, index_seq: 1,
      coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null,
      data: { project_id: project.id, rows: [], counts: { todo: 0, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 0 } },
    } })
  })
  await page.route("**/api/v1/tickets/sprints/list", (route) => route.fulfill({ status: 404, json: {} }))
  const commands: string[] = []
  const loads: string[] = []
  let navigations = 0
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations += 1 })
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() === "POST" && /\/tickets\/(?:sprints\/)?commands?(?:\/|$)/.test(path)) commands.push(path)
  })
  let resume!: () => void
  const pending = new Promise<void>(resolve => { resume = resolve })
  const isBoard = (url: URL) => url.pathname === "/" + workChunk.file
  await page.route(isBoard, async route => {
    loads.push(route.request().url())
    if (loads.length <= failures) return route.abort("failed")
    await pending
    await route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl)
  const openBoard = async (expectedDownloads: number) => {
    if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
    const projectActions = page.getByRole("button", { name: "Project Board Retry 项目操作", exact: true })
    await expect(projectActions).toBeVisible()
    await projectActions.click()
    await expect(page.getByRole("menuitem", { name: "新建会话", exact: true })).toBeVisible()
    expect(loads).toHaveLength(expectedDownloads)
    await page.getByRole("menuitem", { name: "工单", exact: true }).click()
  }
  const pane = page.locator("#project-work-pane")
  try {
    await openBoard(0)
    for (let attempt = 1; attempt <= failures; attempt++) {
      await expect.poll(() => loads.length).toBe(attempt)
      await expect(pane.getByRole("alert")).toContainText("无法加载工单详情")
      expect(boardReads).toEqual([])
      expect(navigations).toBe(1)
      if (attempt === 2 && failures === 2) {
        await info.attach("project-work-retry", { body: await pane.screenshot(), contentType: "image/png" })
      }
      await pane.getByRole("button", { name: "重试", exact: true }).click()
    }
    await expect.poll(() => loads.length).toBe(failures + 1)
    await expect(pane.getByTestId("project-work-loading")).toBeVisible()
    await expect.poll(() => pane.evaluate(element => element.contains(document.activeElement))).toBe(true)
    if (failures === 4) {
      const response = page.waitForResponse(r => isBoard(new URL(r.url())))
      await page.keyboard.press("Escape")
      await expect(pane).not.toBeVisible()
      resume()
      await (await response).finished()
      expect(boardReads).toEqual([])
      await openBoard(failures + 1)
    }
  } finally { resume() }
  await expect(pane.getByTestId("project-work-board")).toBeVisible()
  await expect(pane.getByTestId("project-work-board")).toHaveCSS("container-name", "project-work")
  await expect.poll(() => boardReads.length).toBe(1)
  expect(boardReads[0]).toMatchObject({ project_id: project.id })
  expect(loads).toHaveLength(failures + 1)
  expect(new Set(loads).size).toBe(loads.length)
  expect(commands).toEqual([])
  expect(navigations).toBe(1)
  expect(observed.pageErrors).toEqual([])
})

for (const colorScheme of ["light", "dark"] as const) {
  test(`project Work board remains read-only and responsive in ${colorScheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme })
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    })
    const conversation = "有一项提交待验收，打开右侧的卡片就能查看提交证据。"
    const observation = await installArtifactRuntime(page, standaloneScenario, [
      { id: "board-question", role: "user", content: "看看当前有哪些任务需要我确认。", created_at: "2026-11-04T04:27:00Z" },
      { id: "board-answer", role: "assistant", content: conversation, created_at: "2026-11-04T04:28:00Z" },
    ])
    // Observe requests before routing: endpoint-specific fulfills bypass the
    // shared artifact helper's catch-all request log.
    const ticketRequests: Array<{ method: string; url: string; body: string | null }> = []
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/v1/tickets/")) {
        ticketRequests.push({ method: request.method(), url: request.url(), body: request.postData() })
      }
    })
    const project = { id: "project-board", name: "Project Board", status: "active", revision: 3, resource_revision: 2, schema_version: 3,
      sidebar: { sections: [], session_sections: {}, hidden_legacy: false }, project_path: "/workspace/frontend", project_path_status: "configured", workspace_count: 2,
      workspace_bindings: [{ path: "/workspace/frontend", label: "Frontend" }, { path: "/workspace/backend", label: "Backend" }], created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }
    const snapshot = { commit: "fixture-snapshot", seq: 10, authority_epoch: 1 }
    const envelope = { snapshot, index_seq: 10, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null }
    const rows = (["ready", "blocked", "submitted", "accepted", "cancelled"] as const).map((state, index) => ({
      ticket: { id: `work-${index}`, scope_id: "scope", kind: "work", state, generation: 1, record_revision: 1, contract_revision: 1, updated_seq: 10, archived: false,
        contract: { title: ["Draft the shared contract", "Waiting on backend", "Review submission evidence", "Verified acceptance", "Cancelled experiment"][index], objective: "Preserve explicit project membership", constraints: [], acceptance: ["Evidence verified"] },
        blocked: state === "blocked" ? { reason: "Dependency pending", resume_state: "active" } : null, paused: state === "blocked", active_assignment: state === "ready" || state === "cancelled" ? null : "assignment", current_submission: state === "submitted" ? "submission" : null, accepted_submission: null, depends_on: [] },
      stage: ["todo", "doing", "testing", "done", null][index], context: null, adopted_context: null,
    }))
    let questionSnapshot = false
    const currentEnvelope = () => questionSnapshot ? { ...envelope, snapshot: { ...snapshot, commit: "yielded-question-snapshot", authority_epoch: 2 } } : envelope
    const currentRows = () => questionSnapshot ? rows.map((row) => row === rows[1]
      ? { ...row, ticket: { ...row.ticket, active_assignment: null, blocked: { reason: "User input needed", resume_state: "active" } } } : row) : rows
    await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project] } }))
    await page.route("**/api/v1/projects/project-board", (route) => route.fulfill({ json: project }))
    await page.route("**/api/v1/projects/project-board/scan", (route) => route.fulfill({ status: 404, json: {} }))
    await page.route("**/api/v1/tickets/project-board", (route) => route.fulfill({ json: { ...currentEnvelope(), codex_handoff_available: true,
      project_run_v1: true, ticket_owner_actions_v1: true, owner_actions: { "work-0": ["start", "pause"] }, data: { project_id: project.id,
      counts: { todo: 1, doing: 1, testing: 1, done: 1, blocked: 1, cancelled: 1, total: 5 },
      rows: route.request().postDataJSON().include_cancelled ? currentRows() : currentRows().slice(0, 4),
    } } }))
    await page.route("**/api/v1/tickets/inspect", (route) => {
      const selected = currentRows().find((row) => row.ticket.id === route.request().postDataJSON().ids[0])!
      const current = selected.ticket.id === "work-1"
      const cancelled = selected.ticket.state === "cancelled"
      const yielded = current && questionSnapshot
      expect(route.request().postDataJSON().fixed_commit).toBe(currentEnvelope().snapshot.commit)
      return route.fulfill({ json: { ...currentEnvelope(), data: [{ ticket: selected.ticket,
        requests: yielded ? [{ id: "question", work_id: "work-1", assignment_id: "assignment", generation: 1, contract_revision: 1,
          prompt_revision: 1, kind: { kind: "question" }, prompt: "Input needed", status: "open", worker_packet_hash: "a".repeat(64) }] : [],
        assignments: [{ id: cancelled ? "stopped" : "assignment", state: cancelled ? "cancelled" : yielded ? "blocked" : "running", runtime: { session_id: "owner-session", run_id: "run-1" },
          workspace: null, ...(cancelled ? { process_stopped: true } : {}), ...(current || cancelled ? { work_id: selected.ticket.id, generation: 1, authority_epoch: 1, contract_revision: 1 } : {}),
          ...(yielded ? { process_stopped: true, awaiting_request: "question" } : {}) }],
        submissions: selected === rows[2] ? [{ id: "submission", work_id: "work-2", generation: 1, contract_revision: 1,
          stale: false, artifacts: [], evidence: ["All checks passed"], updated_seq: 10 }] : [],
      }] } })
    })
    const at = Date.parse("2026-11-04T04:30:00Z")
    const scope = { project_id: project.id, work_id: "work-1", assignment_id: "assignment", generation: 1, authority_epoch: 1 }
    // Exercise both delivery outcomes across refreshes at every viewport.
    const queued = colorScheme === "light"
    const diagnosing = colorScheme === "dark"
    // Both writes follow the incident, only the light fixture's write follows the diagnosis.
    const diagnosisAt = at - 2800
    const progressAt = diagnosisAt + (colorScheme === "dark" ? -1 : 1)
    const stopped = { project_id: project.id, work_id: "work-4", assignment_id: "stopped" }
    const terminal = { scope: { ...stopped, generation: 1, authority_epoch: 1 }, ticket_commit: snapshot.commit }
    let terminalReads = 0
    let statusReads = 0
    await page.route("**/api/v1/tickets/patrol/status", (route) => {
      expect(route.request().headers()["x-bamboo-shadow-card"]).toBeUndefined()
      if (route.request().postDataJSON().work_id === stopped.work_id) {
        expect(route.request().postDataJSON()).toEqual(stopped)
        return route.fulfill({ json: { ...terminal, state: "not_checked", checkpoint: null,
          ticket_cursor: snapshot.seq, execution_facts_revision: 9 } })
      }
      expect(route.request().method()).toBe("POST")
      expect(route.request().postDataJSON()).toEqual({ project_id: project.id, work_id: "work-1", assignment_id: "assignment" })
      const base = { scope, ticket_commit: currentEnvelope().snapshot.commit, ticket_cursor: snapshot.seq, execution_facts_revision: 9 }
      statusReads++
      if (statusReads >= 4) return route.fulfill({ json: { ...base, state: statusReads === 4 ? "busy" : "not_checked", checkpoint: null } })
      const resolved = statusReads === 3
      const stale = statusReads === 2
      const phase = resolved ? "resolved" : stale ? "blocked" : diagnosing ? "diagnosing" : "cooldown"
      const id = { scope, progress_sequence: 8 }
      return route.fulfill({ json: { ...base, state: stale ? "stale" : "available",
        checkpoint: { version: 1, cursor: resolved ? 10 : 9, source_revision: stale ? 8 : 9, execution_facts_match: !stale,
          last_check_ms: resolved ? at : at - 2000, next_check_ms: at + 28_000, incident: {
            id, reason: "evidence_unknown", phase, attempts: 1,
            ...(resolved ? {} : { diagnostic_attempt_limit: stale ? 1 : 3 }),
            opened: { at_ms: at - 8000, cursor: 8, source_revision: 7 },
            last_diagnosis_at_ms: diagnosisAt,
            last_diagnosis: { through_cursor: 8, source_revision: 8, advice: "observe", uncertain: true },
            ...(resolved ? { resolution: { at_ms: at - 250, cursor: 9 } } : {}),
            ...(phase === "cooldown" ? { cooldown_until_ms: at + 118_000 } : {}),
            ...(phase === "diagnosing" ? { diagnostic_deadline_ms: at + 15_000, pending_diagnostic_usage: "diagnosing" } : {}),
            accounting_pending: !resolved,
            ...(stale ? { pending_diagnostic_usage: "awaiting_provider" } : {}),
            blocked_reason: stale ? { budget: "daily" } : null,
            escalation: { operation: { kind: "escalation", incident: id }, reason: stale ? "budget_blocked" : "uncertain",
              ...(resolved ? {} : { cursor: 9, source_revision: 8 }),
              ...(resolved ? {} : { delivery_limit: 2 }),
              deliveries: queued || statusReads === 1 ? 1 : 2, queued, next_delivery_ms: at + 30_000 },
          },
        },
      } })
    })
    let runtimeReads = 0
    await page.route("**/api/v1/tickets/patrol/observation", (route) => {
      expect(route.request().headers()["x-bamboo-shadow-card"]).toBe("1")
      if (route.request().postDataJSON().work_id === stopped.work_id) {
        expect(route.request().postDataJSON()).toEqual(stopped)
        terminalReads++
        return route.fulfill({ json: { ...terminal, state: "observed", terminal_outcome: "cancelled",
          shadow_card: { assignment_state: "cancelled", process: "stopped" },
          started_at_ms: null, heartbeat_at_ms: null, progress: null, expected_wait: null, execution_outcome_unknown: false } })
      }
      expect(route.request().method()).toBe("POST")
      expect(route.request().postDataJSON()).toEqual({ project_id: project.id, work_id: "work-1", assignment_id: "assignment" })
      runtimeReads++
      if (runtimeReads === 4) return route.fulfill({ status: 404, json: { error: "Legacy route" } })
      return route.fulfill({ json: { state: "observed",
        scope,
        ticket_commit: currentEnvelope().snapshot.commit, started_at_ms: questionSnapshot ? null : at - 9000,
        heartbeat_at_ms: questionSnapshot ? null : at,
        shadow_card: questionSnapshot ? { assignment_state: "blocked", process: "stopped" }
          : runtimeReads === 1 ? { assignment_state: "running", process: "running_reported" }
          : runtimeReads === 2 ? { assignment_state: "blocked", process: "stopped" } : undefined,
        progress: runtimeReads === 2 || runtimeReads === 3 ? { sequence: 9, at_ms: progressAt } : null,
        expected_wait: runtimeReads === 1 ? null : { kind: questionSnapshot ? "user" : "dependency",
          issued_at_ms: at, diagnostic_allowance_until_ms: at + 300_000 },
        execution_outcome_unknown: false,
      } })
    })
    await page.route("**/api/v1/tickets/sprints/list", (route) => route.fulfill({ json: { ...currentEnvelope(), data: [] } }))
    expect(workChunk?.isDynamicEntry).toBe(true)
    let releaseWork!: () => void
    const workGate = new Promise<void>((resolve) => { releaseWork = resolve })
    const workLoads: string[] = []
    await page.route(`**/${workChunk!.file}`, async (route) => {
      workLoads.push(route.request().url())
      await workGate
      await route.fallback()
    })
    await page.goto(standaloneScenario.entryUrl)
    const phone = info.project.name === "phone-chromium"
    const docked = info.project.name === "desktop-chromium"
    const openWork = async () => {
      if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
      await page.getByRole("button", { name: "Project Board 项目操作", exact: true }).click()
      await page.getByRole("menuitem", { name: "工单", exact: true }).click()
    }
    const pane = page.locator("#project-work-pane")
    const workReads = () => ticketRequests.filter((request) => /tickets\/(project-board|inspect)(?:\?|$)/.test(request.url))
    await expect(page.getByRole("button", { name: "Project Board 项目操作", exact: true })).toBeAttached()
    const chatWidths = docked && await page.locator("#chat-panel [data-chat-layout]").evaluateHandle(element => {
      const full = element.clientWidth
      const widths = new Set([full])
      const observer = new ResizeObserver(([entry]) => widths.add(Math.round(entry.contentRect.width)))
      observer.observe(element)
      return () => {
        observer.disconnect()
        return { full, widths: [...widths] }
      }
    })
    try {
      expect(workLoads).toEqual([])
      expect(workReads()).toEqual([])
      await openWork()
      await expect(pane.getByRole("heading")).toContainText("Project Board")
      await expect(pane.getByTestId("project-work-loading")).toBeVisible()
      await expect.poll(() => pane.evaluate((element) => element.contains(document.activeElement))).toBe(true)
      await expect.poll(() => workLoads.length).toBe(1)
      expect(workReads()).toEqual([])
      const loadedWork = page.waitForResponse((response) => response.url().endsWith(workChunk!.file))
      await info.attach(`project-work-loading-${colorScheme}-mock`, { body: await page.screenshot(), contentType: "image/png" })
      await page.keyboard.press("Escape")
      await expect(pane).not.toBeVisible()
      releaseWork()
      await (await loadedWork).finished()
      expect(workReads()).toEqual([])
    } finally { releaseWork() }
    await openWork()
    await expect(pane.getByText("Draft the shared contract", { exact: true })).toBeVisible()
    expect(workLoads).toHaveLength(1)
    expect(workReads().some((request) => request.url.endsWith("/tickets/project-board"))).toBe(true)
    const listButton = pane.getByRole("button", { name: "列表", exact: true })
    const boardButton = pane.getByRole("button", { name: "看板", exact: true })
    await expect(boardButton).toHaveAttribute("aria-pressed", "true")
    await listButton.click()
    await expect(listButton).toHaveAttribute("aria-pressed", "true")
    const firstRow = pane.getByTestId("project-work-work-0")
    const nextRow = pane.getByTestId("project-work-work-1")
    await expect(firstRow).toHaveCSS("border-bottom-width", "1px")
    await expect(nextRow).toHaveCSS("border-top-width", "0px")
    await expect(firstRow).toHaveCSS("border-left-width", "0px")
    const firstTitle = firstRow.getByText("Draft the shared contract", { exact: true })
    expect(Math.abs((await firstTitle.boundingBox())!.x - (await firstRow.boundingBox())!.x)).toBeLessThanOrEqual(1)
    await boardButton.click()
    const viewport = page.viewportSize()!
    const columns = await pane.locator(".project-work-stages").evaluate((element) => element.ownerDocument.defaultView!.getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).length)
    expect(columns).toBe(phone ? 1 : 2)
    expect(await pane.locator(".project-work-stages").evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    const chat = page.locator("#chat-panel > main")
    const divider = page.locator('[role="separator"][aria-controls="project-work-pane"]')
    if (chatWidths) {
      await expect(chat.getByText(conversation, { exact: true })).toBeInViewport()
      await expect(divider).toBeVisible()
      const [chatBounds, dividerBounds, boardBounds] = await Promise.all([chat.boundingBox(), divider.boundingBox(), pane.boundingBox()])
      // Opening, closing and reopening must never expose a pane without its divider.
      const { full, widths } = await chatWidths.evaluate(finish => finish())
      expect(widths).toEqual([full, Math.round(chatBounds!.width)])
      expect(dividerBounds!.x).toBeCloseTo(chatBounds!.x + chatBounds!.width, 0)
      expect(boardBounds!.x).toBeCloseTo(dividerBounds!.x + dividerBounds!.width, 0)
      expect(boardBounds!.width).toBeLessThanOrEqual(chatBounds!.width)
      expect(boardBounds!.height).toBeCloseTo(chatBounds!.height, 0)
    } else {
      await expect(divider).toHaveCount(0)
      await expect(chat).toBeHidden()
      expect((await pane.boundingBox())!.width).toBeCloseTo((await page.locator("#chat-panel").boundingBox())!.width, 0)
      if (phone) expect((await pane.boundingBox())!.width).toBeCloseTo(viewport.width, 0)
    }
    await pane.getByRole("checkbox", { name: "显示已取消" }).focus()
    await expect(boardButton).toHaveAttribute("aria-pressed", "true")
    await expect(listButton).toHaveAttribute("aria-pressed", "false")
    const boardTabBackground = await boardButton.evaluate((button) => getComputedStyle(button).backgroundColor)
    const listTabBackground = await listButton.evaluate((button) => getComputedStyle(button).backgroundColor)
    expect(boardTabBackground).not.toBe(listTabBackground)
    const doing = pane.getByRole("region", { name: "进行中", exact: true })
    await expect(doing.getByRole("heading").getByText("1", { exact: true })).toBeVisible()
    await expect(doing).toContainText("Dependency pending")
    await expect(doing.getByTestId("project-work-work-1")).toContainText("work-1")
    await info.attach(`task-board-${colorScheme}`, { body: await page.screenshot(), contentType: "image/png" })
    await pane.getByRole("checkbox", { name: "显示已取消" }).check()
    await expect(pane.getByText("Cancelled experiment", { exact: true })).toBeVisible()
    await expect(pane.getByRole("region", { name: "已验收", exact: true })).not.toContainText("Cancelled experiment")
    await pane.getByTestId("project-work-work-4").click()
    const outcome = pane.getByTestId("assignment-observation")
    await expect(outcome).toContainText("确认结果已取消")
    await expect(outcome).toContainText("执行进程报告为已停止")
    await expect(outcome).toContainText("最后有效进展未知")
    await expect(pane.getByTestId("patrol-checkpoint-state")).toHaveText("尚无检查记录")
    await expect(pane.getByTestId("assignment-patrol")).not.toContainText("巡检记录为已解决")
    expect(terminalReads).toBe(1)
    await pane.getByRole("button", { name: "关闭详情" }).click()
    await pane.getByTestId("project-work-work-2").click()
    await expect(pane.getByTestId("project-work-details")).toContainText("All checks passed")
    await expect(pane.getByText("使用外部工具")).toHaveCount(0)
    await expect(pane.getByRole("button", { name: "在 Bamboo 运行" })).toHaveCount(0)
    await expect(pane.getByTestId("project-work-details")).toContainText("owner-session")
    await pane.getByRole("button", { name: "关闭详情" }).click()
    expect(runtimeReads).toBe(0)
    expect(statusReads).toBe(0)
    await pane.getByTestId("project-work-work-1").click()
    const runtime = pane.getByTestId("assignment-observation")
    const patrol = pane.getByTestId("assignment-patrol")
    const checkpointState = patrol.getByTestId("patrol-checkpoint-state")
    const position = patrol.getByTestId("patrol-checkpoint-cursor")
    await expect(runtime.getByRole("heading", { name: "运行时观测" })).toBeVisible()
    const fact = (label: string) => runtime.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd")
    await expect(fact("最后心跳").locator("time")).toHaveAttribute("datetime", new Date(at).toISOString())
    await expect(fact("最后有效进展")).toHaveText("未知")
    expect(runtimeReads).toBe(1)
    const revision = patrol.getByTestId("patrol-execution-revision")
    await expect(checkpointState).toHaveText("已保存检查点")
    await expect(position).toHaveText("事件位置 9")
    await expect(revision).toHaveText("巡检依据当前执行记录（第 9 版）。")
    const delivery = queued ? "已排入 Supervisor 收件箱" : "排队投递未确认"
    await expect(patrol.getByText(delivery, { exact: true })).toBeVisible()
    await expect(patrol.getByText("诊断结论不确定", { exact: true })).toBeVisible()
    await expect(patrol.locator("time").first()).toHaveAttribute("datetime", new Date(at - 2000).toISOString())
    const patrolField = (label: string) => patrol.locator("dl > div")
      .filter({ has: page.getByText(label, { exact: true }) }).locator("dd")
    const escalationField = patrolField("升级状态")
    await expect(patrolField("诊断次数")).toHaveText("1 · 当前上限 3")
    await expect(patrolField("投递次数")).toHaveText("1 · 当前上限 2")
    await expect(escalationField).toContainText("事件 9 · 执行记录第 8 版")
    const expectSavedIncident = async () => {
      await expect(patrolField("项目 ID")).toHaveText(project.id)
      await expect(patrolField("工单 ID")).toHaveText("work-1")
      await expect(patrolField("认领记录")).toHaveText("assignment")
      await expect(patrolField("任务代次")).toHaveText("1")
      await expect(patrolField("权限纪元")).toHaveText("1")
      await expect(patrolField("异常基准序号")).toHaveText("8")
      await expect(patrolField("异常首次记录时间").locator("time")).toHaveAttribute("datetime", new Date(at - 8000).toISOString())
      await expect(patrolField("异常首次记录时间")).toContainText("事件 8 · 执行记录第 7 版")
      await expect(patrolField("上次记录的诊断")).toContainText("事件 8 · 执行记录第 8 版")
      await expect(patrolField("诊断建议")).toHaveText("继续观察")
      await expect(patrolField("诊断不确定性")).toHaveText("已标记为不确定")
      expect(await patrol.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    }
    await expectSavedIncident()
    await expect(fact("执行进程")).toHaveText("报告为运行中")
    await expect(fact("异常记录后的进展")).toHaveText("尚未确认新进展")
    await expect(fact("上次诊断后的进展")).toHaveText("尚未确认新进展")
    for (const section of [runtime, patrol, pane.getByTestId("assignment-history")]) {
      await expect(section).toHaveCSS("border-top-width", "1px")
      await expect(section).toHaveCSS("border-left-width", "0px")
    }
    const firstRuntimeValue = (await runtime.locator("dd").first().boundingBox())!
    const firstPatrolValue = (await patrol.locator("dd").first().boundingBox())!
    expect(Math.abs(firstRuntimeValue.x - firstPatrolValue.x)).toBeLessThanOrEqual(1)
    const patrolTime = (label: string) => patrolField(label).locator("time")
    if (queued) await expect(patrolField("记录的下次投递")).toHaveCount(0)
    else await expect(patrolTime("记录的下次投递")).toHaveAttribute("datetime", new Date(at + 30_000).toISOString())
    await expect(patrolTime("记录的下次检查")).toHaveAttribute("datetime", new Date(at + 28_000).toISOString())
    if (diagnosing) {
      await expect(patrolTime("诊断截止时间")).toHaveAttribute("datetime", new Date(at + 15_000).toISOString())
      await expect(patrolField("诊断冷却结束时间")).toHaveCount(0)
    } else {
      await expect(patrolTime("诊断冷却结束时间")).toHaveAttribute("datetime", new Date(at + 118_000).toISOString())
      await expect(patrolField("诊断截止时间")).toHaveCount(0)
    }
    await expect(patrol).not.toContainText("恢复成功")
    await expect(patrolField("巡检记录的解决时间")).toHaveCount(0)
    const usage = patrol.locator("p").filter({ hasText: "巡检用量待对账" })
    await expect(usage).toBeVisible()
    await expect(usage).toHaveText(diagnosing ? /^巡检用量待对账\s*正在诊断$/ : "巡检用量待对账")
    await expect(patrol).not.toContainText("等待服务提供方返回用量")
    await info.attach(`project-work-patrol-${queued ? "queued" : "unconfirmed"}-${colorScheme}`, { body: await patrol.screenshot(), contentType: "image/png" })
    await info.attach(`project-work-runtime-heartbeat-only-${colorScheme}`, { body: await runtime.screenshot(), contentType: "image/png" })
    if (info.project.name === "desktop-chromium" && colorScheme === "light") {
      // Replay the same saved checkpoint on a fresh page before advancing the fixture.
      expect(statusReads).toBe(1)
      statusReads = runtimeReads = 0
      await page.reload()
      await openWork()
      await pane.getByTestId("project-work-work-1").click()
      await expectSavedIncident()
      await expect(fact("异常记录后的进展")).toHaveText("尚未确认新进展")
      await expect(fact("上次诊断后的进展")).toHaveText("尚未确认新进展")
      await expect(fact("最后心跳").locator("time")).toHaveAttribute("datetime", new Date(at).toISOString())
      expect(statusReads).toBe(1)
      expect(runtimeReads).toBe(1)
    }
    await pane.getByRole("button", { name: "刷新", exact: true }).click()
    await expect(fact("最后有效进展").locator("time")).toHaveAttribute("datetime", new Date(progressAt).toISOString())
    const diagnosisTime = patrolTime("上次记录的诊断")
    await expect(diagnosisTime).toHaveAttribute("datetime", new Date(diagnosisAt).toISOString())
    await expect(diagnosisTime).toContainText(".200")
    await expect(fact("最后有效进展").locator("time")).toContainText(colorScheme === "dark" ? ".199" : ".201")
    await expect(fact("已核验进展序号")).toHaveText("9")
    await expect(fact("异常记录后的进展")).toHaveText("已观察到有效进展")
    await expect(fact("上次诊断后的进展")).toHaveText(colorScheme === "dark" ? "尚未确认新进展" : "已观察到有效进展")
    await expect(fact("等待原因")).toHaveText("等待依赖项")
    await expect(fact("上次巡检时的诊断宽限期")).toHaveText("未知")
    await expect(fact("巡检诊断宽限至").locator("time")).toHaveAttribute("datetime", new Date(at + 300_000).toISOString())
    await expect(fact("执行进程")).toHaveText("未知")
    expect(runtimeReads).toBe(2)
    await expect(checkpointState).toHaveText("检查点已过期")
    await expect(position).toHaveText("事件位置 9")
    await expect(revision).toHaveText("巡检时的执行记录为第 8 版，当前为第 9 版。以下字段显示历史记录。")
    await expectSavedIncident()
    await expect(patrolField("诊断次数")).toHaveText("1 · 当前上限 1")
    await expect(patrolField("投递次数")).toHaveText(queued ? "1 · 当前上限 2" : "2 · 当前上限 2")
    await expect(patrol.getByText("每日 Token 预算不足", { exact: true })).toBeVisible()
    await expect(escalationField).toContainText("事件 9 · 执行记录第 8 版")
    await expect(patrolField("记录的下次投递")).toHaveCount(0)
    if (queued) await expect(patrol).not.toContainText("投递次数已达上限")
    else await expect(escalationField).toContainText("投递次数已达上限")
    await expect(patrol.getByText("预算限制导致无法诊断", { exact: true })).toBeVisible()
    await expect(patrol).not.toContainText("诊断结论不确定")
    await expect(patrol).not.toContainText("诊断冷却结束时间")
    await expect(patrolField("诊断截止时间")).toHaveCount(0)
    await expect(patrolField("巡检记录的解决时间")).toHaveCount(0)
    await expect(patrol).toContainText("等待服务提供方返回用量")
    await info.attach(`project-work-patrol-stale-${colorScheme}`, { body: await patrol.screenshot(), contentType: "image/png" })
    await info.attach(`project-work-runtime-progress-and-wait-${colorScheme}`, { body: await runtime.screenshot(), contentType: "image/png" })
    await pane.getByRole("button", { name: "刷新", exact: true }).click()
    await expect(patrolTime("巡检记录的解决时间")).toHaveAttribute("datetime", new Date(at - 250).toISOString())
    await expect(patrolField("巡检记录的解决时间")).toContainText("事件 9")
    await expect(patrol).toContainText("巡检记录为已解决")
    await expect(position).toHaveText("事件位置 10")
    await expect(patrolField("记录的下次投递")).toHaveCount(0)
    await expect(patrol.getByText(delivery, { exact: true })).toBeVisible()
    await expect(escalationField).toHaveText(delivery)
    await expect(patrolField("诊断次数")).toHaveText("1")
    await expect(patrolField("投递次数")).toHaveText(queued ? "1" : "2")
    await expect(patrolField("升级原因")).toHaveText("诊断结论不确定")
    await info.attach(`project-work-patrol-resolved-${colorScheme}`, { body: await patrol.screenshot(), contentType: "image/png" })
    await expect(patrol).not.toContainText("巡检用量待对账")
    await expect(patrol).not.toContainText("等待服务提供方返回用量")
    await expect(fact("异常记录后的进展")).toHaveCount(0)
    await expect(fact("上次诊断后的进展")).toHaveCount(0)
    await expect(patrol).not.toContainText("恢复成功")
    await expectSavedIncident()
    expect(statusReads).toBe(3)
    await expect(fact("上次巡检时的诊断宽限期")).toHaveText("仍在宽限期内")
    await info.attach(`project-work-allowance-${colorScheme}`, { body: await runtime.screenshot(), contentType: "image/png" })
    await expect(fact("执行进程")).toHaveCount(0)
    expect(runtimeReads).toBe(3)
    await pane.getByRole("button", { name: "刷新", exact: true }).click()
    await expect(runtime.getByTestId("assignment-observation-status")).toHaveText("当前选择的运行时观测不可用。")
    await expect(fact("最后心跳")).toHaveText("未知")
    await expect(fact("最后有效进展")).toHaveText("未知")
    await expect(fact("上次巡检时的诊断宽限期")).toHaveCount(0)
    expect(runtimeReads).toBe(4)
    await expect(checkpointState).toHaveText("检查点暂时忙碌")
    await expect(position).toHaveCount(0)
    await expect(revision).toHaveCount(0)
    await expect(patrol.locator("time")).toHaveCount(0)
    await expect(patrolField("工单 ID")).toHaveCount(0)
    await expect(patrolField("诊断建议")).toHaveCount(0)
    await expect(patrol).not.toContainText("每日 Token 预算不足")
    await expect(patrol).not.toContainText(delivery)
    await expect(patrol).not.toContainText("预算限制导致无法诊断")
    questionSnapshot = true
    await pane.getByRole("button", { name: "刷新", exact: true }).click()
    await expect(fact("等待原因")).toHaveText("等待用户输入")
    await expect(fact("上次巡检时的诊断宽限期")).toHaveText("未知")
    await pane.getByText("待回答 · question").click()
    await expect(pane.getByText("Input needed", { exact: true })).toBeVisible()
    await expect(fact("巡检诊断宽限至").locator("time")).toHaveAttribute("datetime", new Date(at + 300_000).toISOString())
    await expect(fact("最后心跳")).toHaveText("未知")
    await expect(fact("最后有效进展")).toHaveText("未知")
    await expect(pane.getByTestId("assignment-owner-status")).toHaveText("当前无活跃认领引用")
    await expect(fact("执行进程")).toHaveText("报告为已停止")
    expect(runtimeReads).toBe(5)
    await expect(checkpointState).toHaveText("尚无检查记录")
    expect(statusReads).toBe(5)
    await info.attach(`project-work-runtime-user-wait-${colorScheme}`, { body: await runtime.screenshot(), contentType: "image/png" })
    await pane.getByRole("button", { name: "关闭详情" }).click()
    await expect(pane.getByTestId("project-work-work-1")).toBeFocused()
    expect(await pane.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await info.attach(`project-work-${colorScheme}`, { body: await page.screenshot(), contentType: "image/png" })
    await page.keyboard.press("Escape")
    await expect(pane).not.toBeVisible()
    expect(observation.pageErrors).toEqual([])
    expect(workReads().some((request) => request.url.endsWith("/tickets/inspect"))).toBe(true)
    expect(ticketRequests.filter((request) => request.method === "POST").every((request) => /tickets\/(project-board|inspect|sprints\/list|patrol\/(observation|status))$/.test(request.url))).toBe(true)
    await page.route("**/api/v1/tickets/project-run", (route) => {
      const { target, start } = route.request().postDataJSON()
      expect(start).toBeUndefined()
      expect(target).toEqual({ project_id: project.id, work_id: "work-0", scope_id: "scope", record_revision: 1, authority_epoch: 2 })
      return route.fulfill({ json: { target, project_revision: 3, sections: [], coding_available: colorScheme === "dark" ? true : undefined,
        worktrees: [{ worktree: "/workspace/frontend/linked-checkout-with-a-long-path", branch: "topic", head: "d".repeat(40) }] } })
    })
    await openWork()
    await pane.getByTestId("project-work-work-0").click()
    await pane.getByRole("button", { name: "在 Bamboo 运行", exact: true }).click()
    await expect(pane.getByRole("button", { name: "确认派工", exact: true })).toBeEnabled()
    await expect(pane.getByRole("button", { name: "在 Codex 继续" })).toBeHidden()
    expect(await pane.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    const coding = pane.getByRole("checkbox", { name: /仅本次允许编辑文件和执行主机命令/ })
    if (colorScheme === "dark") {
      await expect(coding).not.toBeChecked()
      await expect(pane.getByText(/项目 project-board · 版本 3.*工单 work-0 · 版本 1/)).toBeVisible()
      await coding.check()
      const confirm = pane.getByRole("button", { name: "确认并开始编码", exact: true })
      await expect(confirm).toBeEnabled()
      await confirm.scrollIntoViewIfNeeded()
      expect(await pane.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await page.screenshot({ path: info.outputPath("coding-consent.png"), animations: "disabled" })
      await coding.uncheck()
      await expect(pane.getByRole("button", { name: "确认派工", exact: true })).toBeEnabled()
    } else await expect(coding).toHaveCount(0)
    await info.attach("native-dispatch", { body: await pane.screenshot(), contentType: "image/png" })
    if (colorScheme === "light" && info.project.name === "desktop-chromium") {
      const offerId = "11a11111-22b2-43c3-84d4-55e555555555"
      await page.route("**/api/v1/tickets/codex-handoff", (route) => {
        expect(route.request().postDataJSON()).toEqual({
          project_id: project.id, work_id: "work-0", generation: 1, record_revision: 1, authority_epoch: 2,
        })
        return route.fulfill({ json: { offer_id: offerId, cwd: "/workspace/Project's Work" } })
      })
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
      await pane.getByText("使用外部工具", { exact: true }).click()
      const continueInCodex = pane.getByRole("button", { name: "在 Codex 继续", exact: true })
      await expect(continueInCodex).toBeVisible()
      expect(ticketRequests.some((request) => request.url.endsWith("/codex-handoff"))).toBe(false)
      await continueInCodex.click()
      const command = pane.getByRole("textbox", { name: "Codex 交接命令" })
      const windows = /Windows/i.test(await page.evaluate<string>("navigator.userAgent"))
      const claim = windows ? Buffer.from(JSON.stringify({ offer_id: offerId })).toString("base64") : offerId
      await expect.poll(async () => (await command.inputValue()).includes(claim)).toBe(true)
      await pane.getByRole("button", { name: "复制命令", exact: true }).click()
      await expect(pane.getByText("已复制命令", { exact: true })).toBeVisible()
      expect(await page.evaluate<string>("navigator.clipboard.readText()")).toBe(await command.inputValue())
      expect(ticketRequests.some((request) => request.url.endsWith("/codex-handoff/claim"))).toBe(false)
      await info.attach("work-codex-handoff", { body: await pane.screenshot(), contentType: "image/png" })
    }
    await info.attach("project-work-lazy-boundary-mock-evidence", { body: Buffer.from(JSON.stringify({
      source: artifact.sourceRevision, sourceDirty: artifact.sourceDirty,
      mode: "controlled HTTP/WebSocket and locally fulfilled production assets; no Bamboo server",
      mock: true, real_owner_acceptance: false, provider_execution: false,
      viewport: page.viewportSize(), theme: colorScheme, chunk: workChunk!.file,
      chunk_requests: workLoads, ticket_requests: ticketRequests, requests: observation.httpRequests, pageErrors: observation.pageErrors,
    }, null, 2)), contentType: "application/json" })
  })
}
