import { expect, test } from "@playwright/test"
import { actorSnapshotFixture } from "../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test("manager Inspector separates known Workers from Project membership and opens the exact Ticket", async ({ page }) => {
  const manager = "all-surface-session"
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
  }, manager)
  const at = "2026-11-23T12:00:00Z"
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
  await page.route("**/api/v1/sessions/all-surface-session/orchestration", route => route.fulfill({ json: {
    session_id: manager, created_at: at, ready: ["index"], blocked: [{ id: "review", reason: "dependency", waiting_on: ["migration"] }],
    delivery_status: "awaiting_evidence", next_action: "advance_ready",
    wait_routes: { project_id: project.id, items: [{ ...worker, session_id: "worker-index" }, { ...progress, ticket_id: ticket.id }] },
    wait: { reason: "conditions", waited_on: ["42", worker.target, progress.target], elapsed_seconds: 90,
      until: { repository: "example/orchard", base: "dev", head: "a".repeat(40), conditions: [{ kind: "ci_passed", target: "42" }, worker, progress] } },
  } }))
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "Open side panel" }).click()
  await page.locator("#right-workbench").getByRole("button", { name: "Open workbench tab" }).click()
  await page.getByRole("menuitem", { name: "Inspector", exact: true }).click()
  const orchestration = page.locator("[data-orchestration]")
  await expect(orchestration).toContainText("Waiting for delivery evidence")
  await expect(orchestration).toContainText("CI checks")
  await expect(orchestration).toContainText("migration")
  await expect(orchestration).not.toContainText("b".repeat(24))
  await expect(orchestration.getByRole("button", { name: "Open Worker session" })).toBeVisible()
  expect(await orchestration.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  const panel = page.locator("[data-manager-organization]")
  await expect(panel).toContainText("worker-index")
  await expect(panel).not.toContainText("unrelated")
  await expect(panel).toContainText("Awaiting access")
  await expect(panel).toContainText("Needs a response")
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await expect(panel.getByRole("button", { name: /Refresh the search index/ })).toBeVisible()
  await orchestration.getByRole("button", { name: "Open Ticket" }).click()
  await expect(page.locator("[data-project-work-task-detail]")).toHaveAttribute("aria-label", ticket.contract.title)
})
