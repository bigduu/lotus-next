import { expect, test, type Page } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

for (const scoped of [false, true]) {
test(`manager Inspector opens the live Ticket with ${scoped ? "scoped actions in Chinese" : "legacy routes in English"}`, async ({ page }, info) => {
  const manager = "all-surface-session"
  await page.addInitScript(({ id, scoped }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", scoped ? "zh-CN" : "en-US")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
  }, { id: manager, scoped })
  const at = "2026-11-23T12:00:00Z"
  const mergedAt = "2026-11-23T11:34:00Z"
  const project = { id: "project-inspector", name: "Orchard", status: "active", revision: 1, resource_revision: 1,
    workspace_bindings: [], project_path: "/fixture/orchard", project_path_status: "configured", workspace_count: 0,
    schema_version: 3, project_manager_session_id: manager, sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
    created_at: at, updated_at: at }
  const sessions = [manager, "worker-index", "unrelated"].map((id) => ({
    id, title: id === manager ? "Orchard planning" : id, title_version: 1, kind: "root", project_id: project.id,
    parent_session_id: null, root_session_id: id, spawn_depth: 0, pinned: false, is_running: false, workspace_path: project.project_path,
    model: "fixture-model", created_at: at, updated_at: at, message_count: 0, subagent_count: 0,
    permission_mode: "default", bypass_permissions: false, root_orchestration_only: false, thinking_mode: "standard",
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
    ...(id === "worker-index" ? { worker_origin: "project_manager", activity: "waiting_user" } : {}),
  }))
  await installArtifactRuntime(page, standaloneScenario)
  await page.route("**/api/v1/projects", route => route.fulfill({ json: { projects: [project] } }))
  await page.route("**/api/v1/projects/project-inspector", route => route.fulfill({ json: project }))
  await page.route("**/api/v1/projects/project-inspector/scan", route => route.fulfill({ status: 404, json: {} }))
  await page.route("**/api/v1/sessions?*", route => {
    const rows = new URL(route.request().url()).searchParams.get("kind") === "child" ? [] : sessions
    return route.fulfill({ json: { sessions: rows, total: rows.length, limit: 200, offset: 0 } })
  })
  await page.route("**/api/v1/sessions/all-surface-session", route =>
    route.fulfill({ json: { session: sessions[0] }, headers: { ETag: '"1"' } }))
  await page.route("**/api/v1/actors/all-surface-session/snapshot", route => route.fulfill({ json: actorSnapshotFixture(manager, 0) }))
  await page.route("**/api/v1/tickets/sprints/list", route => route.fulfill({ status: 404, json: {} }))
  const ticket = { id: "t1", kind: "work", scope_id: "s1", state: "blocked", generation: 1, record_revision: 2,
    contract_revision: 1, updated_seq: 5, archived: false, depends_on: [], paused: false,
    contract: { title: "Refresh the search index", objective: "Rebuild", constraints: [], acceptance: [] },
    blocked: { reason: "Awaiting access" }, active_assignment: null, current_submission: null, accepted_submission: null }
  const envelope = { snapshot: { commit: "snapshot", seq: 5, authority_epoch: 1 }, index_seq: 5,
    coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null }
  await page.route("**/api/v1/tickets/project-board", route => {
    expect(route.request().postDataJSON().project_id).toBe(project.id)
    return route.fulfill({ json: { ...envelope, data: { project_id: project.id,
      counts: { todo: 0, doing: 0, testing: 0, done: 0, blocked: 1, cancelled: 0, total: 1 },
      rows: [{ ticket, stage: null, context: null, adopted_context: null }] } } })
  })
  await page.route("**/api/v1/tickets/inspect", route => route.fulfill({ json: { ...envelope,
    data: [{ ticket, assignments: [], requests: [], submissions: [] }] } }))
  const worker = { kind: "worker_changed", target: "worker-index:" + "b".repeat(115) }
  const progress = { kind: "ticket_changed", target: "t1:" + "d".repeat(65) }
  let replaced = false
  const actions = ["review_result", "review_result", "route_input", "wait_for_change", "inspect_status"].map((action, i) => ({
    target_kind: i === 4 ? "ticket" : "worker", target_id: i === 4 ? "t1" : "worker-" + i, display: "任务 " + i,
    action, allowed: i < 2 || i === 4, reason: null, responsible: i === 2 ? "authorized_session_user" : i === 3 ? "worker" : "project_manager",
    reference: "target-" + i, expires_at: new Date(Date.now() + 120000).toISOString(),
  }))
  await page.route("**/api/v1/sessions/all-surface-session/orchestration*", route => route.fulfill({ json: {
    process_v1: scoped ? { revision: "7", total: 3, valid: true, created_at: at, steps: [
      { id: "migration", group: false, ready: false, parent: null, depends_on: [], status: "in_progress", completed: false, held_by: null, phase: "execution", criteria: 0, evidence: 0 },
      { id: "index", group: true, ready: false, parent: null, depends_on: ["migration"], status: "pending", completed: false, held_by: null, phase: "execution", criteria: 0, evidence: 0 },
      { id: "review", group: false, ready: false, parent: "index", depends_on: [], status: "pending", completed: false, held_by: "index", phase: "verification", criteria: 2, evidence: 0 },
    ] } : undefined,
    review_outline: route.request().url().endsWith("?review_outline=true") ? { review_only: true, steps: [
      { step: 1, parent: null, after: [], phase: "execution", criteria_to_define: 0 },
      { step: 2, parent: null, after: [1], phase: "execution", criteria_to_define: 0 },
      { step: 3, parent: 2, after: [], phase: "verification", criteria_to_define: 2 },
    ] } : undefined,
    scoped_actions_v2: scoped ? { project_id: project.id,
      items: actions.map((a, i) => i === 2 && replaced ? { ...a, reference: "different" } : a) } : undefined,
    session_id: manager, created_at: at, ready: scoped ? [] : ["index"], blocked: [{ id: "review", reason: "dependency", waiting_on: ["migration"] }],
    delivery_status: "awaiting_evidence", next_action: scoped ? "await_event" : "advance_ready",
    delivery: scoped ? undefined : {
      request: { delivery: true, repository: "org/orchard", base: "dev", head: "a".repeat(40),
        conditions: [{ kind: "pr_merged", target: "17" }] },
      observations: ["pending"], satisfied: false, timed_out: true,
    },
    delivery_targets: scoped ? ["gitlab.com", "git.example:8443/git"].map((instance, index) => ({
      request: { delivery_task: "ship", delivery: true, repository: "org/long-subgroup/mobile/orchard", base: "dev",
        head: "a".repeat(40), conditions: [{ kind: "review_passed", target: "42" }, { kind: "change_merged", target: "42" }],
        delivery_v3: { id: "change-" + index, revision: 1, source: { provider: "gitlab", project_id: 26, instance } } },
      observations: ["unavailable", index === 0 ? "satisfied" : "pending"], satisfied: false, timed_out: false, observed_at: at,
      evidence: { "0": { detail: "approval_revision_unproven" }, "1": { mergedAt } },
    })) : undefined,
    wait_routes: { project_id: project.id, items: [{ ...worker, session_id: "worker-index" }, { ...progress, ticket_id: ticket.id }] },
    wait: { reason: "conditions", waited_on: ["42", worker.target, progress.target], elapsed_seconds: 90,
      until: { repository: "example/orchard", base: "dev", head: "a".repeat(40), conditions: [{ kind: "ci_passed", target: "42" }, worker, progress] } },
  } }))
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: scoped ? "打开侧边面板" : "Open side panel" }).click()
  await page.locator("#right-workbench").getByRole("button", { name: scoped ? "打开工作面板标签页" : "Open workbench tab" }).click()
  await page.getByRole("menuitem", { name: scoped ? "检查器" : "Inspector", exact: true }).click()
  const orchestration = page.locator("[data-orchestration]")
  const delivery = orchestration.getByRole("status", { name: scoped ? "进度与交付" : "Progress and delivery" })
  await expect(delivery).toHaveText(scoped ? "等待交付证据" : "Waiting for delivery evidence")
  await expect(delivery.locator("svg.lucide-clock-3")).toBeVisible()
  await expect(orchestration).toContainText(scoped ? "CI 通过" : "CI checks")
  await expect(orchestration).toContainText("migration")
  await expect(orchestration).not.toContainText("b".repeat(24))
  if (!scoped) {
    const expired = orchestration.getByText("The wait timed out", { exact: true })
    await expect(expired).toBeVisible()
    await expect(orchestration.getByText(/org\/orchard/)).toBeVisible()
    await info.attach("legacy-delivery-timeout", { body: await orchestration.screenshot(), contentType: "image/png" })
  }
  if (scoped) {
    const handoff = orchestration.locator("[data-delivery-handoff]")
    await handoff.getByText("交接清单").click()
    const checklist = handoff.getByRole("textbox", { name: "交接清单" })
    await expect(checklist).toHaveJSProperty("readOnly", true)
    await expect(checklist).toHaveValue(/gitlab\.com.*MR !42[\s\S]*\[x\] 合并 MR · 已确认/)
    await expect(checklist).toHaveValue(/git\.example:8443\/git.*MR !42[\s\S]*\[ \] 合并 MR · 等待中/)
    await expect(checklist).not.toHaveValue(/example\/orchard|worker-index/)
    expect(await checklist.inputValue()).toContain(`合并 MR · 已确认 · 合并于 ${mergedAt}`)
    expect((await checklist.inputValue()).split(mergedAt)).toHaveLength(2)
    await info.attach("delivery-handoff", { body: await handoff.screenshot(), contentType: "image/png" })
    await handoff.locator("summary").click()
    const plan = orchestration.locator("[data-process-plan]")
    await plan.locator("summary").click()
    await expect(plan).toContainText("计划 v7")
    await expect(plan).toContainText("等待上级任务「index」解除阻塞")
    await expect(plan).not.toContainText("上级会话")
    await plan.getByRole("button", { name: "预览可复用流程" }).click()
    await expect(plan.locator("textarea")).toHaveValue(/criteria_to_define/)
    await expect(plan.locator("textarea")).not.toHaveValue(/index|review_passed|gitlab/)
    await plan.locator("summary").click()
    await expect(orchestration.locator("[data-delivery-target]")).toHaveCount(2)
    await expect(orchestration).toContainText("MR !42")
    const merged = orchestration.locator("li time")
    await expect(merged).toHaveCount(1)
    await expect(merged).toHaveAttribute("datetime", mergedAt)
    await expect(merged).toContainText("合并于")
    expect(await merged.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await info.attach("inspector-merge-time", { body: await merged.locator("..").screenshot(), contentType: "image/png" })
    await expect(orchestration).toContainText("git.example:8443/git")
    await expect(orchestration).toContainText("无法确认审批对应当前提交")
    await expect(orchestration.getByText(/等待项目经理复核/)).toHaveCount(2)
    await expect(orchestration).toContainText("等待会话用户处理")
    await expect(orchestration).toContainText("Worker 执行中")
    await expect(orchestration).not.toContainText("worker-index")
    replaced = true
    await orchestration.locator('[data-scoped-action="route_input"] button').click()
    await expect(orchestration.getByRole("alert")).toContainText("目标已变化")
  } else await expect(orchestration.getByRole("button", { name: "Open Worker session" })).toBeVisible()
  expect(await orchestration.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  const panel = page.locator("[data-manager-organization]")
  await expect(panel.getByRole("heading", { name: scoped ? "会话" : "Sessions", exact: true })).toBeVisible()
  await expect(panel.getByRole("button", { name: /worker-index/ })).toContainText("Worker")
  await expect(panel).not.toContainText("unrelated")
  await expect(panel).toContainText("Awaiting access")
  if (!scoped) await expect(panel).toContainText("Needs a response")
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await expect(panel.getByRole("button", { name: /Refresh the search index/ })).toBeVisible()
  await orchestration.getByRole("button", { name: scoped ? "打开工单" : "Open Ticket" }).click()
  await expect(page.locator("[data-project-work-task-detail]")).toHaveAttribute("aria-label", ticket.contract.title)
})
}

async function openDeliveryInspector(page: Page, snapshot: () => Record<string, unknown>) {
  const session = "all-surface-session"
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, session)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.route("**/api/v1/sessions/all-surface-session/orchestration*", route => route.fulfill({ json: {
    session_id: session, created_at: "2026-09-03T00:00:00.000Z", ready: [], blocked: [],
    ...snapshot(),
  } }))
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "Open side panel" }).click()
  await page.locator("#right-workbench").getByRole("button", { name: "Open workbench tab" }).click()
  await page.getByRole("menuitem", { name: "Inspector", exact: true }).click()
  const panel = page.locator("[data-orchestration]")
  return { panel, observation }
}

test("the Inspector distinguishes an ended run with an open PR from verified delivery", async ({ page }, info) => {
  let merged = false
  const { panel, observation } = await openDeliveryInspector(page, () => ({
    next_action: merged ? "none" : "verify_evidence",
    delivery_status: merged ? "verified" : "completed_with_open_loops",
    delivery: {
      request: { delivery: true, repository: "org/orchard", base: "dev", head: "a".repeat(40),
        conditions: [{ kind: "ci_passed", target: "17" }, { kind: "pr_merged", target: "17" }] },
      observations: ["satisfied", merged ? "satisfied" : "pending"], satisfied: merged, timed_out: false,
    },
  }))
  const capture = async (label: string, state: string) => {
    const status = panel.getByRole("status", { name: "Progress and delivery" })
    await expect(status).toHaveText(label)
    await expect(status.locator('svg[aria-hidden="true"]')).toBeVisible()
    expect(await status.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await info.attach("delivery-" + state, { body: await panel.screenshot(), contentType: "image/png" })
    return status.locator("svg").getAttribute("class")
  }
  const open = await capture("Run ended with requirements still open", "open")
  merged = true
  await panel.getByRole("button", { name: "Refresh", exact: true }).click()
  const verified = await capture("Delivery verified", "verified")
  expect(open).not.toEqual(verified)
  expect(observation.pageErrors).toEqual([])
})

test("delivery handoff keeps the target environment when deployment confirmation changes", async ({ page }, info) => {
  let confirmed = true
  const finishedAt = "2026-12-12T18:00:00.123+08:00"
  const { panel, observation } = await openDeliveryInspector(page, () => {
    const receipt = {
      request: { delivery: true, delivery_task: "release", repository: "org/orchard", head: "a".repeat(40),
        delivery_v3: { id: "deploy", revision: 1, source: { provider: "gitlab", instance: "gitlab.com",
          project_id: 72, environment_id: 81 } },
        conditions: [{ kind: "deployment_succeeded", target: "38" }] },
      observations: [confirmed ? "satisfied" : "unavailable"], satisfied: confirmed, timed_out: false,
      evidence: { "0": { deployment: { jobId: 25, finishedAt } } },
    }
    return { next_action: confirmed ? "none" : "verify_evidence",
      delivery_status: confirmed ? "verified" : "awaiting_evidence", delivery: receipt, delivery_targets: [receipt] }
  })
  const handoff = panel.locator("[data-delivery-handoff]")
  await handoff.locator("summary").click()
  const checklist = handoff.getByRole("textbox", { name: "Delivery handoff checklist" })
  await expect(checklist).toHaveValue(/Environment #81 · Job #25 · Finished /)
  expect(await checklist.inputValue()).toContain(finishedAt)
  await info.attach("deployment-handoff", { body: await handoff.screenshot(), contentType: "image/png" })
  confirmed = false
  await panel.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(panel.getByRole("status", { name: "Progress and delivery" })).toHaveText("Waiting for delivery evidence")
  await handoff.locator("summary").click()
  await expect(checklist).toHaveValue(/Recorded deployment success · Unconfirmed/)
  await expect(checklist).not.toHaveValue(/Job #25|Finished/)
  await expect(checklist).toHaveValue(/Environment #81/)
  await expect(panel.getByText(/Environment #81 · Job #25/)).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("the handoff distinguishes confirmed checks from an unfinished task", async ({ page }, info) => {
  let complete = false
  const { panel, observation } = await openDeliveryInspector(page, () => {
    const targets = ["build", "test"].map(id => ({
      request: { delivery: true, delivery_task: "ship",
        delivery_v3: { id, revision: 1, source: { provider: "host" } },
        conditions: [{ kind: "process_succeeded", target: id }] },
      observations: ["satisfied"], satisfied: true, timed_out: false,
    }))
    return {
      next_action: complete ? "none" : "verify_evidence",
      delivery_status: complete ? "verified" : "completed_with_open_loops",
      delivery: targets[1], delivery_targets: targets, pending_delivery_tasks: complete ? undefined : ["ship"],
    }
  })
  const status = panel.getByRole("status", { name: "Progress and delivery" })
  await expect(status).toContainText("Task ship is still open")
  const handoff = panel.locator("[data-delivery-handoff]")
  await handoff.locator("summary").click()
  const checklist = handoff.getByRole("textbox", { name: "Delivery handoff checklist" })
  await expect(checklist).toHaveValue(/\[ \] Task ship is still open/)
  expect((await checklist.inputValue()).match(/\[x\] Command success · Confirmed/g)).toHaveLength(2)
  await info.attach("unfinished-task", { body: await panel.screenshot(), contentType: "image/png" })
  complete = true
  await panel.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(status).toHaveText("Delivery verified")
  await handoff.locator("summary").click()
  await expect(checklist).not.toHaveValue(/\[ \]/)
  expect((await checklist.inputValue()).match(/\[x\]/g)).toHaveLength(2)
  expect(observation.pageErrors).toEqual([])
})
