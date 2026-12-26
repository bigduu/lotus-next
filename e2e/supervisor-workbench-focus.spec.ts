import { expect, test, type Page } from "@playwright/test"
import { objectivePage, readyTicketScopeV1, ticketSnapshot } from "../src/services/tickets/testFixtures.js"
import type { ResponseCommand } from "../src/services/tickets/types.js"
import { artifactFilesForModule, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const id = "bamboo-default-supervisor"
const ordinaryId = "ordinary-root"
const ordinaryTitle = "Other session"
const title = "Supervisor focus fixture"
const timestamp = "2026-10-05T00:00:00Z"
const supervisor = {
  id, title, kind: "root", title_version: 1, root_session_id: id, parent_session_id: null,
  is_running: false, last_run_status: "completed", spawn_depth: 0,
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: timestamp, updated_at: timestamp, permission_mode: "default",
  root_orchestration_only: true, thinking_mode: "ultra",
  root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
}

async function install(
  page: Page,
  session: Omit<typeof supervisor, "parent_session_id"> & { parent_session_id: string | null },
  { objectives = false, tickets = ticketSnapshot() } = {},
) {
  const ordinary = { ...supervisor, id: ordinaryId, title: ordinaryTitle, root_session_id: ordinaryId }
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, session.id)
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { sessionId: session.id })
  const { scope, views } = tickets
  if (objectives) {
    Object.assign(scope, readyTicketScopeV1())
    scope.capabilities!.objective_world_v1 = true
  }
  scope.binding.supervisor_session_id = session.id
  await page.route("**/api/v1/sessions?*", (route) => {
    const child = new URL(route.request().url()).searchParams.get("kind") === "child"
    const sessions = [session, ordinary].filter((entry) => (entry.kind === "child") === child)
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
  })
  for (const entry of [session, ordinary]) {
    await page.route(`**/api/v1/sessions/${entry.id}`, (route) =>
      route.fulfill({ json: { session: entry }, headers: { ETag: '"1"' } }))
    await page.route(`**/api/v1/history/${entry.id}`, (route) =>
      route.fulfill({ json: { session_id: entry.id, messages: [] } }))
    await page.route(`**/api/v1/respond/${entry.id}/pending`, (route) =>
      route.fulfill({ json: { has_pending_question: false } }))
  }
  await page.route("**/api/v1/supervisor/default", (route) =>
    route.fulfill({ json: { session_id: id, incarnation_id: "fixture-incarnation" } }))
  await page.route("**/api/v1/supervisor/default/approvals", (route) => route.fulfill({ json: { approvals: [] } }))
  await page.route("**/api/v1/tickets/scope", (route) => route.fulfill({ json: scope }))
  await page.route("**/api/v1/tickets/search", (route) => route.fulfill({ json: {
    ...scope.overview, data: views.map(({ ticket }) => ({ id: ticket.id, kind: ticket.kind })),
  } }))
  await page.route("**/api/v1/tickets/inspect", (route) => {
    const ids: string[] = route.request().postDataJSON().ids
    return route.fulfill({ json: { ...scope.overview, data: views.filter(({ ticket }) => ids.includes(ticket.id)) } })
  })
  await page.route("**/api/v1/tickets/changes", (route) => route.fulfill({ json: { ...scope.overview, data: [] } }))
  return observation
}

for (const outcome of ["ready", "new pointer", "session navigation", "hidden page"] as const) {
  test(`lazy Work overview respects ${outcome}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "desktop Workbench focus path")
    const observation = await install(page, supervisor)
    let release!: () => void
    const waitForRelease = new Promise<void>((resolve) => { release = resolve })
    let requests = 0
    await page.route("**/assets/TicketWorkPanel-*.js", async (route) => {
      requests += 1
      await waitForRelease
      await route.fallback()
    })
    await page.goto(standaloneScenario.entryUrl)
    const button = page.getByTestId("ticket-work-status")
    const overview = page.getByTestId("ticket-work-overview")
    const settings = page.locator('[data-slot="settings-page"]')
    const heading = page.getByRole("heading", { name: title, exact: true })
    const selectSession = async (name: string) => {
      await page.locator("aside").getByRole("button", { name, exact: true }).click()
      await expect(page.getByRole("banner")).toContainText(name)
    }
    await expect(button).toContainText("5 张工单")
    expect(requests).toBe(0)
    await button.click()
    try {
      await page.getByRole("button", { name: "查看全部工单", exact: true }).click()
      await expect.poll(() => requests).toBe(1)
      await expect(overview).toHaveCount(0)
      if (outcome === "new pointer") await heading.click()
      if (outcome === "session navigation") {
        await selectSession(ordinaryTitle)
        await selectSession(title)
      }
      if (outcome === "hidden page") {
        await page.keyboard.press("Control+k")
        const search = page.getByPlaceholder("搜索会话或操作…")
        await search.fill("系统设置")
        await search.press("Enter")
        await expect(settings).toBeVisible()
      }
    } finally {
      release()
    }
    if (outcome === "hidden page") {
      await settings.getByRole("button", { name: "返回聊天", exact: true }).click()
      await expect(settings).toBeHidden()
    }
    await expect(overview).toBeVisible()
    if (outcome === "ready") await expect(overview).toBeFocused()
    else await expect(overview).not.toBeFocused()
    expect(observation.pageErrors).toEqual([])
  })
}

for (const [name, session] of [
  ["ordinary title", { ...supervisor, id: "ordinary-titled", root_session_id: "ordinary-titled" }],
  ["builtin child", { ...supervisor, kind: "child", parent_session_id: ordinaryId, root_session_id: ordinaryId, spawn_depth: 1 }],
  ["builtin ID with a parent", { ...supervisor, parent_session_id: ordinaryId }],
] as const) {
  test(`Work controls require the actual Supervisor identity: ${name}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium", "one canonical identity check per fixture")
    await install(page, session)
    await page.goto(standaloneScenario.entryUrl)
    // The reserved builtin ID cannot restore as a Child. The ordinary Root
    // becomes the initial conversation in that fixture.
    await expect(page.getByRole("banner")).toContainText(session.kind === "child" ? ordinaryTitle : title)
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await expect(page.getByTestId("ticket-work-status")).toHaveCount(0)
  })
}

test("Work stays reachable if the floating Supervisor overview fails to load", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "desktop Workbench navigation")
  const observation = await install(page, supervisor)
  const files = await artifactFilesForModule("src/solid/workbench/work/SupervisorOverview.tsx")
  let navigations = 0
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) navigations += 1 })
  let failed = false
  for (const file of files) {
    await page.route(`**/${file}`, (route) => {
      failed = true
      return route.abort()
    })
  }
  await page.goto(standaloneScenario.entryUrl)
  await expect.poll(() => failed).toBe(true)
  const button = page.getByTestId("ticket-work-status")
  await expect(button).toBeVisible()
  await button.click()
  await expect(page.getByTestId("ticket-work-overview")).toBeVisible()
  expect(navigations).toBe(1)
  await info.attach("supervisor-work-fallback", { body: await page.screenshot(), contentType: "image/png" })
  expect(observation.pageErrors).toEqual([])
})

test("Supervisor timeline keeps drafts while collapsing and answers or denies in place", async ({ page }) => {
  const tickets = ticketSnapshot()
  const { overview } = tickets.scope
  const [question, approval] = tickets.views.map((view) => view.requests[0])
  approval.kind = { kind: "approval", fingerprint: "write-report", action: {
    kind: "file_write", target: "report.md", amount: null, data_hash: "a".repeat(64), permissions: ["Write"], risk: "替换现有报告",
  } }
  approval.prompt = "允许写入报告吗？"
  overview.data.open_questions = 4
  overview.data.open_approvals = 1
  const observation = await install(page, supervisor, { tickets })
  const decisions: ResponseCommand[] = []
  await page.route("**/api/v1/tickets/requests/respond", (route) => {
    const command = route.request().postDataJSON() as ResponseCommand
    decisions.push(command)
    const seq = ++overview.snapshot.seq
    overview.snapshot.commit = "commit-" + seq
    overview.index_seq = seq
    if (command.decision.kind === "question") {
      Object.assign(question, { status: "answered", answer: command.decision.answer, updated_seq: seq })
      overview.data.open_questions--
    } else {
      Object.assign(approval, { status: "denied", updated_seq: seq })
      overview.data.open_approvals--
    }
    return route.fulfill({ json: { operation_id: command.operation_id, committed_seq: seq } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const status = page.getByTestId("ticket-work-status")
  await expect(status).toContainText("5 张工单")
  await status.click()
  await page.getByRole("button", { name: "查看全部工单", exact: true }).click()
  const panel = page.getByTestId("ticket-work-overview")
  const a = panel.getByTestId("ticket-work-A")
  const b = panel.getByTestId("ticket-work-B")
  const toggle = a.locator("button[aria-expanded]").first()
  const answer = a.getByRole("textbox", { name: "回答 报告A" })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await toggle.press("Enter")
  await answer.fill("蓝色")
  await toggle.press("Space")
  await expect(answer).toBeHidden()
  await b.locator("button[aria-expanded]").first().click()
  await expect(b).toContainText("替换现有报告")
  await expect(b).toContainText("report.md")
  expect(decisions).toHaveLength(0)
  await b.getByRole("button", { name: "拒绝", exact: true }).click()
  await expect(panel.getByText("已处理和失效请求（1）", { exact: true })).toBeVisible()
  await expect(b.getByRole("button", { name: "批准此动作" })).toHaveCount(0)
  await toggle.click()
  await expect(answer).toHaveValue("蓝色")
  await a.getByRole("button", { name: "回答", exact: true }).click()
  await expect(panel.getByText("已处理和失效请求（2）", { exact: true })).toBeVisible()
  await expect(answer).toBeHidden()
  await expect(panel.getByTestId("ticket-work-C")).toBeVisible()
  expect(decisions).toMatchObject([
    { expected_seq: 10, target: { work_id: "B", request_id: "q-B" }, decision: { kind: "approval", fingerprint: "write-report", approve: false } },
    { expected_seq: 11, target: { work_id: "A", request_id: "q-A" }, decision: { kind: "question", answer: "蓝色" } },
  ])
  expect(observation.pageErrors).toEqual([])
})

async function holdAnswer(page: Page, outcome: "remaining" | "goal" | "selected" | "last" | "failed" | "uncertain" = "remaining") {
  const tickets = ticketSnapshot()
  const { overview } = tickets.scope
  const goal = outcome === "goal" || outcome === "selected"
  const view = tickets.views[goal ? 1 : 0]
  const request = view.requests[0]
  if (goal) {
    view.ticket.kind = "goal"
    overview.data.work_count--
  } else if (outcome !== "last") {
    view.requests.push({ ...request, id: "next-A", prompt: "下一题？" })
    overview.data.open_questions++
  }
  const observation = await install(page, supervisor, { tickets })
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const decisions: ResponseCommand[] = []
  await page.route("**/api/v1/tickets/requests/respond", async route => {
    expect(route.request().method()).toBe("POST")
    const command = route.request().postDataJSON() as ResponseCommand
    decisions.push(command)
    await held
    if (decisions.length === 1 && (outcome === "failed" || outcome === "uncertain")) {
      return route.fulfill({ status: outcome === "failed" ? 422 : 503, json: { error: "fixture rejection" } })
    }
    const seq = ++overview.snapshot.seq
    overview.snapshot.commit = "commit-" + seq
    overview.index_seq = seq
    overview.data.open_questions--
    Object.assign(request, { status: "answered", answer: "蓝色", updated_seq: seq })
    return route.fulfill({ json: { operation_id: command.operation_id, committed_seq: seq } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const status = page.getByTestId("ticket-work-status")
  await expect(status).toContainText(goal ? "4 张工单" : "5 张工单")
  await status.click()
  await page.getByRole("button", { name: "查看全部工单", exact: true }).click()
  const panel = page.getByTestId("ticket-work-overview")
  const row = panel.getByTestId("ticket-work-" + view.ticket.id)
  const toggle = row.locator("button[aria-expanded]").first()
  if (outcome === "selected") await row.getByRole("button", { name: /打开工单.*报告B/ }).click()
  else await toggle.press("Enter")
  const card = row.getByTestId("ticket-request-" + request.id)
  const input = card.getByRole("textbox")
  const submit = card.getByRole("button", { name: "回答", exact: true })
  await input.fill("蓝色")
  await input.press("Tab")
  await expect(submit).toBeFocused()
  const url = page.url()
  if (["uncertain", "goal", "last"].includes(outcome)) await page.keyboard.down("Enter")
  else await page.keyboard.press("Enter")
  await expect.poll(() => decisions.length).toBe(1)
  expect(decisions[0]).toMatchObject({
    expected_seq: 10, expected_epoch: 1, target: { work_id: view.ticket.id, request_id: request.id,
      assignment_id: request.assignment_id, generation: 1, prompt_revision: 1, contract_revision: 1 },
    decision: { kind: "question", answer: "蓝色" },
  })
  const verify = () => {
    expect(decisions).toHaveLength(1)
    expect(page.url()).toBe(url)
    expect(observation.pageErrors).toEqual([])
  }
  return { release, panel, row, toggle, card, input, verify, decisions }
}

for (const outcome of ["remaining", "goal", "last"] as const) {
  test(`inline keyboard decision keeps focus for ${outcome}`, async ({ page }) => {
    const { release, panel, card, toggle, verify } = await holdAnswer(page, outcome)
    try {
      await expect(card).toBeFocused()
      await expect(card).toHaveAttribute("aria-busy", "true")
      if (outcome === "remaining") await page.keyboard.press("Enter")
      verify()
    } finally { release() }
    await expect(card).toHaveCount(0)
    const destination = outcome === "last" ? toggle : outcome === "goal" ? panel.locator(".work-summary button")
      : panel.getByTestId("ticket-request-next-A").getByRole("textbox")
    await expect(destination).toBeVisible()
    await expect(destination).toBeFocused()
    if (outcome !== "remaining") {
      await page.keyboard.down("Enter")
      await page.keyboard.up("Enter")
      await expect(destination).toBeFocused()
      if (outcome === "last") await expect(toggle).toHaveAttribute("aria-expanded", "true")
    }
    await page.keyboard.press("Tab")
    await expect(destination).not.toBeFocused()
    await page.keyboard.press("Shift+Tab")
    await expect(destination).toBeFocused()
    verify()
  })
}

for (const move of ["other Ticket", "collapse"] as const) {
  test(`inline keyboard decision respects deliberate focus movement: ${move}`, async ({ page }) => {
    const { release, panel, card, toggle, verify } = await holdAnswer(page)
    const other = panel.getByTestId("ticket-work-C").locator("button[aria-expanded]").first()
    const target = move === "collapse" ? toggle : other
    try {
      await expect(card).toBeFocused()
      await target.focus()
      if (move === "collapse") await target.press("Enter")
      await expect(target).toBeFocused()
    } finally { release() }
    await expect(card).toHaveCount(0)
    await expect(target).toBeFocused()
    if (move === "collapse") await expect(panel.getByTestId("ticket-request-next-A")).toBeHidden()
    verify()
  })
}

test("inline keyboard decision follows the selected Goal into its rebuilt detail", async ({ page }) => {
  const { release, card, row, verify } = await holdAnswer(page, "selected")
  try { await expect(card).toBeFocused() } finally { release() }
  await expect(card).toHaveCount(0)
  await expect(row.locator(".work-row-title")).toBeFocused()
  verify()
})

test("inline keyboard decision waits for a late canonical poll", async ({ page }) => {
  const { release, panel, card, input, verify } = await holdAnswer(page)
  let unblock!: () => void
  const poll = new Promise<void>(resolve => { unblock = resolve })
  let markStarted!: () => void
  const started = new Promise<void>(resolve => { markStarted = resolve })
  await page.route("**/api/v1/tickets/changes", async route => {
    markStarted()
    await poll
    await route.fallback()
  }, { times: 1 })
  try {
    await started
    release()
    await expect(input).toBeEnabled()
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(card).toBeFocused()
  } finally {
    release()
    unblock()
  }
  await expect(card).toHaveCount(0)
  await expect(panel.getByTestId("ticket-request-next-A").getByRole("textbox")).toBeFocused()
  verify()
})

test("inline keyboard decision leaves another Session in place", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "Desktop has a persistent Session list")
  const { release, panel, card, decisions } = await holdAnswer(page)
  const sent = page.waitForResponse("**/api/v1/tickets/requests/respond")
  const other = page.locator("aside").getByRole("button", { name: ordinaryTitle, exact: true })
  try {
    await expect(card).toBeFocused()
    await other.press("Enter")
    await expect(page.getByRole("banner")).toContainText(ordinaryTitle)
    await expect(panel).toBeHidden()
    await other.focus()
  } finally { release() }
  await sent
  await expect(other).toBeFocused()
  await expect(panel).toBeHidden()
  expect(decisions).toHaveLength(1)
})

test("inline keyboard decision cannot reopen a closed overview", async ({ page }) => {
  const { release, panel, card, verify } = await holdAnswer(page)
  const sent = page.waitForResponse("**/api/v1/tickets/requests/respond")
  try {
    await expect(card).toBeFocused()
    await page.getByRole("button", { name: "收起工作面板", exact: true }).press("Enter")
    await expect(panel).toBeHidden()
  } finally { release() }
  await sent
  await expect(page.getByTestId("ticket-work-status")).toContainText("5 项待处理")
  await expect(panel).toBeHidden()
  verify()
})

for (const outcome of ["failed", "uncertain"] as const) {
  test(`inline keyboard decision restores the ${outcome} action without resubmitting`, async ({ page }) => {
    const { release, card, input, verify, decisions } = await holdAnswer(page, outcome)
    try { await expect(card).toBeFocused() } finally { release() }
    const action = card.getByRole("button", {
      name: outcome === "failed" ? "回答" : "确认同一请求的发送结果", exact: true,
    })
    await expect(action).toBeFocused()
    if (outcome === "uncertain") {
      // Autorepeat from the original submission must not confirm the retry.
      await page.keyboard.down("Enter")
      await page.keyboard.up("Enter")
    }
    await expect(input).toHaveValue("蓝色")
    await page.keyboard.press("Tab")
    await page.keyboard.press("Shift+Tab")
    await expect(action).toBeFocused()
    verify()
    if (outcome === "uncertain") {
      await action.press("Enter")
      await expect(card).toHaveCount(0)
      await expect(page.getByTestId("ticket-request-next-A").getByRole("textbox")).toBeFocused()
      expect(decisions).toEqual([decisions[0], decisions[0]])
    }
  })
}

test("Supervisor objective progress links to existing Work controls", async ({ page }, info) => {
  const observation = await install(page, supervisor, { objectives: true })
  const response = objectivePage()
  response.data.rows[0].attempt!.session_id = "worker-" + "a".repeat(96)
  response.data.rows.push({
    ...response.data.rows[0], id: "G", kind: "goal", title: "Prepare release", state: "ready",
    blocked: null, attempt: null, open_questions: 0, outcomes: 4, completed_outcomes: 2,
    dependencies_ready: true, depends_on: [],
    opportunity: { id: "shared", work_id: "B", kind: "shared_blocker", affected: 2, suggestion_only: true },
  })
  response.data.total = 2
  await page.route("**/api/v1/tickets/world", (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ view: "global", fixed_commit: "commit-10" })
    return route.fulfill({ json: response })
  })
  await page.goto(standaloneScenario.entryUrl)
  const status = page.getByTestId("ticket-work-status")
  await expect(status).toContainText("5 张工单")
  await status.click()
  await page.getByRole("button", { name: "查看全部工单", exact: true }).click()
  const panel = page.getByTestId("supervisor-objectives")
  await expect(panel).toContainText("Export compatibility")
  await expect(panel).toContainText("Waiting for sample data")
  await expect(panel).toContainText("worker-")
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await expect(panel.getByRole("progressbar", { name: "Prepare release" })).toHaveAttribute("value", "2")
  await expect(panel).toContainText("共同阻塞")
  const screenshot = info.outputPath("objectives.png")
  await panel.screenshot({ path: screenshot })
  await info.attach("objectives", { path: screenshot, contentType: "image/png" })
  await panel.getByRole("button", { name: "隐藏此建议" }).click()
  await expect(panel).not.toContainText("共同阻塞")
  await panel.getByRole("button", { name: "打开工单" }).click()
  await expect(page.getByTestId("ticket-work-A")).toBeVisible()
  const request = page.getByTestId("ticket-request-q-A")
  await expect(request).toContainText("颜色？")
  await expect(request.getByRole("textbox")).toBeEditable()
  await expect(page.getByTestId("ticket-work-B")).toBeHidden()
  await expect(panel).toHaveCount(0)
  expect(observation.pageErrors).toEqual([])
})
