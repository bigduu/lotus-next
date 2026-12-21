import { expect, test, type Locator, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const date = "2026-12-04T12:00:00Z"
const project = {
  id: "acceptance-project", name: "Acceptance fixture", status: "active", revision: 1, resource_revision: 1, schema_version: 3,
  sidebar: { sections: [], session_sections: {}, hidden_legacy: false }, project_path: "/fixture/acceptance", project_path_status: "configured",
  workspace_bindings: [], workspace_count: 0, created_at: date, updated_at: date,
}
const binding = { scope_id: "supervisor/acceptance-fixture", supervisor_session_id: "supervisor", binding_revision: 3 }
const label = "以用户身份验收"
const confirmationLabel = "我以用户身份验收此精确提交，并确认其中列出的未验证事项。"
type StopFact = "confirmed" | "running" | "unknown" | "missing" | "other-assignment" | "stale-submission" | "old-snapshot" | "unsettled-effect"

async function setup(page: Page, facts: StopFact[], responseMode: "receipt" | "lost" = "receipt") {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  let seq = 14
  let accepted: string | null = null
  let deferReadback = false
  let releaseReadback!: () => void
  const readback = new Promise<void>((resolve) => { releaseReadback = resolve })
  const requests: Array<Record<string, unknown>> = []
  const rows = () => facts.map((fact) => {
    const id = "work-" + fact
    const finished = accepted === id
    return {
      ticket: {
        id, scope_id: binding.scope_id, kind: "work", state: finished ? "accepted" : "submitted",
        generation: 2, record_revision: finished ? 9 : 8, contract_revision: 4, updated_seq: finished ? seq : 14, archived: false,
        contract: { title: "Work " + fact, objective: "Review exactly one submission", constraints: [], acceptance: [], user_acceptance_required: true },
        blocked: null, active_assignment: null, current_submission: "submission-" + fact,
        accepted_submission: finished ? "submission-" + fact : null, depends_on: [],
      },
      stage: finished ? "done" : "testing", context: null, adopted_context: null,
    }
  })
  const envelope = (revision = seq) => ({
    snapshot: { commit: "commit-" + revision, seq: revision, authority_epoch: 2 },
    index_seq: revision, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null,
  })
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { projects: [project] } }))
  await page.route("**/api/v1/projects/" + project.id, (route) => route.fulfill({ json: project }))
  await page.route("**/api/v1/projects/" + project.id + "/scan", (route) => route.fulfill({ status: 404, json: {} }))
  await page.route("**/api/v1/tickets/project-board", async (route) => {
    if (deferReadback) await readback
    return route.fulfill({ json: { ...envelope(), data: {
      project_id: project.id, rows: rows(),
      counts: { todo: 0, doing: 0, testing: facts.length - (accepted ? 1 : 0), done: accepted ? 1 : 0, blocked: 0, cancelled: 0, total: facts.length },
    } } })
  })
  await page.route("**/api/v1/tickets/sprints/list", (route) => route.fulfill({ json: { ...envelope(), data: [] } }))
  await page.route("**/api/v1/tickets/scope", (route) => route.fulfill({ json: {
    available: true, readable: true, mutation_enabled: true, dispatch_enabled: true, binding,
    overview: { ...envelope(), data: {} },
  } }))
  await page.route("**/api/v1/tickets/inspect", (route) => {
    const { ids: [id], sections, fixed_commit } = route.request().postDataJSON()
    const fact = id.slice("work-".length) as StopFact
    const row = rows().find((candidate) => candidate.ticket.id === id)!
    const controlRead = sections.includes("controls")
    const revision = Number(fixed_commit.slice("commit-".length))
    return route.fulfill({ json: {
      ...envelope(controlRead && fact === "old-snapshot" ? revision - 1 : revision),
      data: [{ ticket: row.ticket, sections, requests: [], assignments: [], submissions: [{
        id: row.ticket.current_submission, assignment_id: "assignment-" + fact, work_id: id, generation: 2,
        contract_revision: 4, stale: fact === "stale-submission", artifacts: [], evidence: ["Worker evidence remains visible after acceptance."],
        updated_seq: 14, effects: fact === "unsettled-effect" ? { effect: { state: "outcome_unknown" } } : {},
      }], ...(controlRead && fact !== "missing" ? { controls: {
        accept_requires_stopped_assignment: true, submission_id: row.ticket.current_submission,
        assignment_id: fact === "other-assignment" ? "prior-assignment" : "assignment-" + fact,
        process_stopped: fact === "unknown" ? null : fact !== "running",
      } } : {}) }],
    } })
  })
  await page.route("**/api/v1/tickets/update", async (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    expect(request).toMatchObject({
      operation_id: expect.any(String), binding, expected_seq: seq, expected_epoch: 2,
      operations: [{ op: "accept", work_id: "work-confirmed", submission_id: "submission-confirmed",
        evidence: ["The User reviewed and accepted this exact submission."] }],
    })
    seq += 1
    accepted = "work-confirmed"
    deferReadback = true
    if (responseMode === "lost") return route.abort("failed")
    return route.fulfill({ json: { operation_id: request.operation_id, principal: "user:host-owner", committed_seq: seq } })
  })
  const openBoard = async (phone: boolean) => {
    await page.goto(standaloneScenario.entryUrl)
    if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
    await page.getByRole("button", { name: project.name + " 项目操作", exact: true }).click()
    await page.getByRole("menuitem", { name: "工单", exact: true }).click()
    return page.locator("#project-work-pane")
  }
  return { observation, openBoard, requests, releaseReadback, advance: () => { seq += 1 } }
}

test("previous Assignments, stale snapshots and missing or unsettled stop facts keep User acceptance disabled", async ({ page }, info) => {
  const facts = ["running", "unknown", "missing", "other-assignment", "stale-submission", "old-snapshot", "unsettled-effect"] as const
  const fixture = await setup(page, [...facts])
  const pane = await fixture.openBoard(info.project.name === "phone-chromium")
  for (const fact of facts) {
    const controlsRead = page.waitForResponse((response) => response.url().endsWith("/tickets/inspect")
      && response.request().postDataJSON().sections.includes("controls"))
    await pane.getByTestId("project-work-work-" + fact).click()
    expect(await (await controlsRead).finished()).toBeNull()
    await expect(pane.getByLabel(confirmationLabel, { exact: true })).toBeDisabled()
    await expect(pane.getByRole("button", { name: label, exact: true })).toBeDisabled()
    if (fact === "unsettled-effect") await expect(pane.getByText("本次提交仍有执行结果未经 Bamboo 确认。")).toBeVisible()
    await pane.getByRole("button", { name: "关闭详情", exact: true }).click()
  }
  expect(fixture.requests).toEqual([])
  expect(fixture.observation.pageErrors).toEqual([])
})

for (const responseMode of ["receipt", "lost"] as const) {
  test("the exact stopped submission stays pending until authoritative readback (" + responseMode + " response)", async ({ page }, info) => {
    const fixture = await setup(page, ["confirmed"], responseMode)
    try {
      const pane = await fixture.openBoard(info.project.name === "phone-chromium")
      await pane.getByTestId("project-work-work-confirmed").click()
      const form = pane.getByTestId("project-work-owner-controls")
      const confirm = form.getByLabel(confirmationLabel, { exact: true })
      const accept = form.getByRole("button", { name: label, exact: true })
      await expect(confirm).toBeEnabled()
      await expect(accept).toBeDisabled()
      await expect(form.getByText(/submission-confirmed/)).toBeVisible()
      await confirm.check()
      await expect(accept).toBeEnabled()
      await accept.click()
      await expect.poll(() => fixture.requests.length).toBe(1)
      await expect(form.getByTestId("work-authoritative-state")).toHaveText("已提交")
      await expect(accept).toBeDisabled()
      await expect(form.getByText(responseMode === "receipt" ? /Bamboo 已记录验收/ : /请求结果未知/)).toBeVisible()
      fixture.releaseReadback()
      await expect(form.getByTestId("work-authoritative-state")).toHaveText("已验收")
      await expect(form.getByText(/已由用户验收/)).toBeVisible()
      await expect(pane.getByText("Worker evidence remains visible after acceptance.", { exact: true })).toBeVisible()
      expect(fixture.requests).toHaveLength(1)
      expect(fixture.observation.pageErrors).toEqual([])
      await info.attach("confirmed-project-work-acceptance", { body: await form.screenshot(), contentType: "image/png" })
    } finally {
      fixture.releaseReadback()
    }
  })
}

for (const committed of [true, false]) {
  test("a lost User decision survives reload with its original identity (committed " + committed + ")", async ({ page }, info) => {
    const phone = info.project.name === "phone-chromium"
    const fixture = await setup(page, ["confirmed"], "lost")
    const writes: unknown[] = [], reads: unknown[] = []
    if (!committed) await page.route("**/api/v1/tickets/update", async route => {
      writes.push(route.request().postDataJSON())
      if (writes.length === 1) return route.abort("failed")
      return route.fallback()
    })
    await page.route("**/api/v1/tickets/control-receipt", route => {
      const sent = route.request().postDataJSON()
      reads.push(sent)
      return route.fulfill({ json: { operation_id: sent.operation_id, authority_epoch: 2,
        observed_seq: committed ? 15 : 14, committed_seq: committed ? 15 : null } })
    })
    const pane = await fixture.openBoard(phone)
    const form = pane.getByTestId("project-work-owner-controls")
    const confirm = form.getByLabel(confirmationLabel, { exact: true })
    const accept = form.getByRole("button", { name: label, exact: true })
    const act = async (button: Locator) => phone ? button.tap() : button.press("Enter")
    await pane.getByTestId("project-work-work-confirmed").click()
    await confirm.check()
    await act(accept)
    await expect(form.getByText(/请求结果未知/)).toBeVisible()
    const original = committed ? fixture.requests[0] : writes[0]
    fixture.releaseReadback()
    await page.reload()
    await fixture.openBoard(phone)
    await pane.getByTestId("project-work-work-confirmed").click()
    await expect(form.getByText(/请求结果未知/)).toBeVisible()
    expect(reads).toEqual([])
    if (!committed) {
      await expect(confirm).toBeDisabled()
      await expect(accept).toBeDisabled()
    }
    await act(form.getByRole("button", { name: "核对同一操作", exact: true }))
    if (committed) {
      await expect(pane.getByText(/Bamboo 已记录验收/)).toBeVisible()
    } else {
      await expect(pane.getByText(/尚未查到回执/)).toBeVisible()
      await expect(confirm).toBeEnabled()
      await expect(confirm).not.toBeChecked()
      await expect(accept).toBeDisabled()
      expect(writes).toHaveLength(1)
      await confirm.check()
      await act(accept)
      await expect.poll(() => writes.length).toBe(2)
      expect(writes[1]).toEqual(original)
    }
    await expect(form.getByTestId("work-authoritative-state")).toHaveText("已验收")
    expect(reads).toEqual([original])
    expect(fixture.requests).toEqual([original])
    expect(fixture.observation.pageErrors).toEqual([])
  })
}

test("a scope change after confirmation requires another review before any acceptance command", async ({ page }, info) => {
  const fixture = await setup(page, ["confirmed"])
  const pane = await fixture.openBoard(info.project.name === "phone-chromium")
  await pane.getByTestId("project-work-work-confirmed").click()
  const confirm = pane.getByLabel(confirmationLabel, { exact: true })
  await confirm.check()
  fixture.advance()
  const accept = pane.getByRole("button", { name: label, exact: true })
  await accept.click()
  await expect(pane.getByText("范围版本已改变，请重新加载后再发起新请求。", { exact: true })).toBeVisible()
  await expect(confirm).not.toBeChecked()
  await expect(accept).toBeDisabled()
  expect(fixture.requests).toEqual([])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("a lost cancellation survives a reload and reconciles separately from the exact runtime stop", async ({ page }, info) => {
  const fixture = await setup(page, [])
  const phone = info.project.name === "phone-chromium"
  const activate = async (button: Locator) => {
    if (info.project.use.hasTouch) await button.tap()
    else await button.press("Enter")
  }
  let seq = 14
  const submitted: unknown[] = []
  const reads: unknown[] = []
  const envelope = () => ({ snapshot: { commit: "commit-" + seq, seq, authority_epoch: 2 },
    index_seq: seq, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null })
  const ticket = () => ({
    id: "running", scope_id: binding.scope_id, kind: "work", state: seq === 14 ? "active" : "cancelled",
    generation: 2, record_revision: seq, contract_revision: 4, updated_seq: seq, archived: false,
    contract: { title: "Running work", objective: "Observe the exact stop", constraints: [], acceptance: [] },
    blocked: null, active_assignment: seq === 16 ? null : "current", current_submission: null, accepted_submission: null, depends_on: [],
  })
  await page.route("**/api/v1/tickets/project-board", route => {
    const hidden = seq > 14 && !route.request().postDataJSON().include_cancelled
    return route.fulfill({ json: { ...envelope(), ticket_owner_actions_v1: true,
      owner_actions: { running: seq === 14 ? ["cancel", "pause"] : seq === 16 ? ["reopen"] : [] },
      data: { project_id: project.id, counts: { todo: 0, doing: Number(seq === 14), testing: 0, done: 0, blocked: 0, cancelled: Number(seq > 14), total: 1 },
        rows: hidden ? [] : [{ ticket: ticket(), stage: seq === 14 ? "doing" : null, context: null, adopted_context: null }] } } })
  })
  await page.route("**/api/v1/tickets/scope", route => route.fulfill({ json: { available: true, readable: true,
    mutation_enabled: true, dispatch_enabled: false, binding, overview: { ...envelope(), data: {} } } }))
  await page.route("**/api/v1/tickets/inspect", route => route.fulfill({ json: { ...envelope(), data: [{
    ticket: ticket(), sections: route.request().postDataJSON().sections, requests: [], submissions: [], assignments: [
      { id: "previous", work_id: "running", generation: 1, contract_revision: 4, authority_epoch: 2, state: "cancelled", process_stopped: true, runtime: null },
      { id: "current", work_id: "running", generation: 2, contract_revision: 4, authority_epoch: 2,
        state: seq === 14 ? "running" : seq === 15 ? "cancelling" : "cancelled",
        process_stopped: seq === 16, runtime: { session_id: "child", run_id: "run" } },
    ],
  }] } }))
  await page.route("**/api/v1/tickets/update", route => {
    submitted.push(route.request().postDataJSON())
    seq = 15
    return route.abort("failed")
  })
  await page.route("**/api/v1/tickets/control-receipt", route => {
    const body = route.request().postDataJSON()
    reads.push(body)
    return route.fulfill({ json: { operation_id: body.operation_id, authority_epoch: 2, observed_seq: seq, committed_seq: 15 } })
  })
  const pane = await fixture.openBoard(phone)
  const button = (name: string) => pane.getByRole("button", { name, exact: true })
  const status = pane.getByTestId("project-work-control-status")
  await activate(pane.getByTestId("project-work-running"))
  await pane.getByText("管理工单", { exact: true }).click()
  await activate(button("请求取消"))
  await activate(button("确认 · 请求取消"))
  await expect(status).toContainText("正在等待 Bamboo")
  expect(submitted).toEqual([{ operation_id: expect.any(String), binding, expected_seq: 14, expected_epoch: 2,
    operations: [{ op: "cancel", work_id: "running" }] }])
  await page.reload()
  await fixture.openBoard(phone)
  await pane.getByRole("checkbox", { name: "显示已取消" }).check()
  await activate(pane.getByTestId("project-work-running"))
  await expect(button("重新打开工单")).toHaveCount(0)
  await activate(button("核对同一操作"))
  await expect(button("核对同一操作")).toHaveCount(0)
  await expect(pane.getByText(/已记录请求，请查看当前派工/)).toBeVisible()
  await expect(status).toContainText("正在等待 Bamboo")
  expect(reads).toEqual(submitted)
  seq = 16
  await activate(button("刷新"))
  await expect(status).toContainText("已确认进程停止")
  expect(submitted).toHaveLength(1)
  expect(fixture.observation.pageErrors).toEqual([])
})
