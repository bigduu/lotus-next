import { createHash } from "node:crypto"
import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const date = "2026-12-28T09:00:00Z"
const project = {
  id: "calendar", name: "团队日历", status: "active", project_manager_session_id: "pm-calendar",
  revision: 3, resource_revision: 2, schema_version: 3, sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
  project_path: "/workspace", project_path_status: "configured", workspace_count: 2,
  workspace_bindings: [{ path: "/workspace/api" }, { path: "/workspace/web" }], created_at: date, updated_at: date,
}
const snapshot = { commit: "board-14", seq: 14, authority_epoch: 2 }
const envelope = { snapshot, index_seq: 14, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null }
const report = "已验证跨时区日程。重复事件的提醒时间仍需人工检查。"
const hash = createHash("sha256").update(report).digest("hex")
const rows = ["web", "api", "docs"].map((id, i) => ({
  ticket: {
    id, scope_id: "calendar-work", kind: "work", state: ["active", "submitted", "ready"][i], depends_on: i === 2 ? ["api", "web"] : [],
    generation: 2, record_revision: 8, contract_revision: 4, updated_seq: 14, archived: false,
    contract: { title: ["在周视图显示本地时间", "按用户时区返回日程", "更新团队日历使用说明"][i],
      objective: "日程跨时区时仍显示正确的日期和时间。", constraints: [], acceptance: [], user_acceptance_required: true },
    blocked: null, active_assignment: i === 0 ? "work-web" : null, current_submission: i === 1 ? "sub-api" : null, accepted_submission: null,
  },
  stage: ["doing", "testing", "todo"][i], context: null, adopted_context: null,
}))

function change(repository: string, number: string, head: string, checks: string[]) {
  const url = "https://github.com/" + repository + "/pull/" + number
  return {
    observed_at: date, timed_out: false, satisfied: false,
    request: { delivery: true, delivery_task: "release", delivery_v3: { id: repository, revision: 1, source: { provider: "github" } },
      repository, head, base: "dev", conditions: ["ci_passed", "review_passed"].slice(0, checks.length).map(kind => ({ kind, target: number })) },
    observations: checks, evidence: Object.fromEntries(checks.map((_, i) => [i, { url }])),
  }
}

test("Project delivery opens only current records and keeps the same Project on refresh", async ({ page }, info) => {
  const phone = info.project.name === "phone-chromium"
  await page.emulateMedia({ colorScheme: phone ? "dark" : "light" })
  const id = project.project_manager_session_id
  await page.addInitScript(session => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", session)
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  }, id)
  const observation = await installArtifactRuntime(page, standaloneScenario, [
    { id: "q", role: "user", content: "日历的时区调整进展怎么样？", created_at: date },
    { id: "a", role: "assistant", content: "接口已提交，等待验收。周视图的检查失败，需要修复后再更新使用说明。", created_at: date },
  ], { sessionId: id, bootstrapCapabilities: ["projects.manager_goals.v1"] })
  const manager = { id, kind: "root", root_session_id: id, title: "团队日历时区调整", title_version: 1,
    project_id: project.id, model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    permission_mode: "default", thinking_mode: "standard", root_orchestration_only: false,
    root_mode_transition_epoch: 1, root_mode_birth_token: "a".repeat(64), created_at: date, updated_at: date, message_count: 2 }
  await page.route("**/api/v1/sessions?*", route => route.fulfill({ json: { sessions: [manager], total: 1, limit: 200, offset: 0 } }))
  await page.route("**/api/v1/sessions/" + id, route => route.fulfill({ json: { session: manager }, headers: { ETag: '"1"' } }))
  let empty = false
  let oldHost = false
  const writes: string[] = []
  page.on("request", req => {
    const path = new URL(req.url()).pathname
    if (path.startsWith("/api/v1/tickets/") && req.method() !== "GET"
      && !/(project-board|inspect|sprints\/list|changes|patrol\/status)$/.test(path)) writes.push(path)
  })
  await page.route("**/api/v1/projects", route => route.fulfill({ json: { projects: [project] } }))
  await page.route("**/api/v1/projects/calendar", route => route.fulfill({ json: project }))
  await page.route("**/api/v1/projects/calendar/scan", route => route.fulfill({ status: 404, json: {} }))
  await page.route("**/api/v1/tickets/sprints/list", route => route.fulfill({ json: { ...envelope, data: [] } }))
  await page.route("**/api/v1/tickets/project-board", route => {
    expect(route.request().postDataJSON().project_id).toBe(project.id)
    return route.fulfill({ json: { ...envelope, data: {
      project_id: project.id, rows: empty ? [] : rows,
      counts: { todo: +!empty, doing: +!empty, testing: +!empty, done: 0, blocked: 0, cancelled: 0, total: empty ? 0 : rows.length },
    } } })
  })
  await page.route("**/api/v1/tickets/inspect", route => {
    const { ids, fixed_commit } = route.request().postDataJSON()
    expect(fixed_commit).toBe(snapshot.commit)
    const id = ids[0]
    const { ticket } = rows.find(r => r.ticket.id === id)!
    const match = { work_id: id, generation: 2, contract_revision: 4 }
    const runtime = { session_id: "worker-" + id, run_id: "run-" + id }
    return route.fulfill({ json: { ...envelope, data: [{
      ticket, sections: ["assignments", "requests", "submissions"], requests: [],
      assignments: id === "docs" ? [] : [{ ...match, id: "work-" + id, authority_epoch: 2, runtime,
        state: id === "web" ? "running" : "submitted", workspace: { worktree: "/trees/" + id, branch: "feat/timezone" } }],
      managed_admissions: { ["work-" + id]: { target_session_id: runtime.session_id, target_created_at: date, run_id: runtime.run_id } },
      submissions: id === "api" ? [{ ...match, id: "sub-api", assignment_id: "work-api", runtime, stale: false, updated_seq: 14,
        evidence: [], artifacts: [{ uri: "artifact://ticket/" + hash, sha256: hash }] }] : [],
    }] } })
  })
  await page.route("**/api/v1/tickets/artifacts/" + hash, route => route.fulfill({ body: report }))
  await page.route("**/api/v1/sessions/worker-*", route => route.fulfill({ json: {
    session: { id: route.request().url().split("/").pop(), kind: "root", created_at: date, project_id: project.id },
  } }))
  await page.route("**/api/v1/projects/calendar/worktrees", route => route.fulfill({ json: {
    project_id: project.id, repositories: project.workspace_bindings.map(({ path }) => ({
      path, worktrees: [{ path: path.replace("/workspace", "/trees"), branch: "feat/timezone" }],
    })),
  } }))
  await page.route("**/api/v1/sessions/pm-calendar/orchestration", route => oldHost ? route.fulfill({ status: 404, json: {} }) :
    route.fulfill({ json: {
      session_id: project.project_manager_session_id, scoped_actions_v2: { project_id: project.id, items: [] },
      created_at: date, observed_at: date, ready: [], blocked: [], delivery_status: "awaiting_evidence",
      delivery_targets: [
        change("calendar/api", "42", "93a24b67".repeat(5), ["satisfied", "pending"]),
        change("calendar/web", "51", "ace45bc7".repeat(5), ["failed"]),
      ],
    } }))
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "工单", exact: true }).first().click()
  const pane = page.locator("#project-work-pane")
  await pane.getByRole("button", { name: "交付", exact: true }).click()
  const overview = pane.getByTestId("project-delivery")
  await expect(overview.getByText("待你处理 · 1")).toBeVisible()
  await expect(overview.locator("[data-result] strong")).toHaveText(["通过", "等待中", "失败", "未确认"])
  await expect(overview.getByText("/workspace/api · feat/timezone")).toBeVisible()
  await expect(overview.getByRole("button", { name: /worker-web/ })).toBeEnabled()
  await expect(overview.getByText("第 2 批")).toBeVisible()
  expect(await overview.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await pane.getByTestId("project-work-board").evaluate(el => { el.scrollTop = 0 })
  await page.screenshot({ path: info.outputPath("delivery.png"), scale: "css", animations: "disabled" })
  await overview.getByRole("button", { name: "calendar/api #42" }).click()
  await expect(page.getByText("https://github.com/calendar/api/pull/42", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await overview.getByRole("button", { name: "查看提交内容" }).click()
  await expect(overview.getByText(report)).toBeVisible()
  await overview.getByTestId("project-work-docs").click()
  const detail = pane.locator("[data-project-work-task-detail]")
  await expect(detail).toHaveAccessibleName("更新团队日历使用说明")
  await detail.press("Escape")
  await expect(overview.getByTestId("project-work-docs")).toBeFocused()
  oldHost = true
  empty = true
  await pane.getByRole("button", { name: "刷新", exact: true }).first().click()
  await expect(overview.getByText("记录不可用，请刷新后重试。")).toBeVisible()
  await expect(overview.getByRole("button")).toHaveCount(0)
  await expect(pane.getByText("此视图没有显式关联的工单。")).toBeVisible()
  expect(writes).toEqual([])
  expect(observation.pageErrors).toEqual([])
})
