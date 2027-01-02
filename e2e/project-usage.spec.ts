import { expect, test } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

test("Project usage separates shared limits from session and Work charges", async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus.sidebar.grouping-mode.v1", "project")
  })
  await installArtifactRuntime(page, standaloneScenario)
  const project = { id: "usage", name: "Usage", status: "active", revision: 1, resource_revision: 1,
    project_manager_session_id: "manager", workspace_bindings: [], project_path: "/fixture/usage",
    project_path_status: "configured", workspace_count: 0, schema_version: 3,
    sidebar: { sections: [], session_sections: {}, hidden_legacy: false },
    created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }
  const snapshot = { commit: "usage", seq: 10, authority_epoch: 1 }
  const binding = { scope_id: "scope", supervisor_session_id: "supervisor", binding_revision: 1 }
  const reads: string[] = []
  const mutations: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (path.includes("/metrics/sessions/") || path.endsWith("/token-budget")) reads.push(path)
    if (request.method() !== "GET" && /\/(bamboo\/config|bamboo\/settings|tickets\/token-budget)/.test(path)) mutations.push(path)
  })
  await page.route("**/api/v1/projects", route => route.fulfill({ json: { projects: [project] } }))
  await page.route("**/api/v1/projects/usage", route => route.fulfill({ json: project }))
  await page.route("**/api/v1/projects/usage/scan", route => route.fulfill({ json: {
    project_id: project.id, mode: "off", last_result: "idle", model: "fast", available: true, in_flight: false,
    last_dispatch: { work_id: "w", assignment_id: "assignment", worker_session_id: "worker" },
    usage: { model_requests: 2, unknown_requests: 1, tokens: { prompt_tokens: 40, completion_tokens: 11, total_tokens: 51 } },
  } }))
  await page.route("**/api/v1/metrics/sessions/*", route => {
    const id = route.request().url().split("/").pop()
    return route.fulfill({ json: { session: { session_id: id, model: id + "-model",
      total_token_usage: { total_tokens: id === "manager" ? 133 : 278 } } } })
  })
  await page.route("**/api/v1/tickets/project-board", route => route.fulfill({ json: {
    snapshot, index_seq: 10, coverage: "authoritative_scope", truncated: false, omitted_count: 0, next_cursor: null,
    data: { project_id: project.id, counts: { todo: 1, doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0, total: 1 },
      rows: [{ ticket: { id: "w", scope_id: "scope", kind: "work", state: "ready", generation: 1, record_revision: 1,
        contract_revision: 1, updated_seq: 10, archived: false, depends_on: [], paused: false,
        contract: { title: "Example work", objective: "Test", constraints: [], acceptance: [] } },
        stage: "todo", context: null, adopted_context: null }] },
  } }))
  await page.route("**/api/v1/tickets/sprints/list", route => route.fulfill({ status: 404, json: {} }))
  await page.route("**/api/v1/tickets/scope", route => route.fulfill({ json: {
    binding, available: true, readable: true, mutation_enabled: true, overview: { snapshot },
  } }))
  await page.route("**/api/v1/tickets/token-budget", route => route.fulfill({ json: {
    binding, observed: snapshot, configured: true, quotas_enforced: true, budget_revision: 1,
    current_configuration: { revision: 1, committed_seq: 9,
      limits: { work_tokens: { w: 612, unrelated: 819 }, utc_day_tokens: 900, total_tokens: 990 } },
    accounting: { total_charged: 855, daily_charged: 800, accounting_utc_day: 20000, accounting_halted: false,
      work_charged: { w: 278, unrelated: 577 },
      reservations: { total: 2, pending_usage: 0, unknown_usage: 0, known_usage: 2, over_cap_usage: 0 } },
  } }))
  await page.route("**/api/v1/bamboo/config", route => route.fulfill({ json: { features: {
    ticket_mutation: true, ticket_dispatch: true, work_ultra_by_default: false,
    work_execution: { max_parallel: 3, reasoning_effort: "high" },
  } } }))
  await page.goto(standaloneScenario.entryUrl)
  if (info.project.name === "phone-chromium") await page.getByRole("button", { name: "菜单", exact: true }).click()
  await page.getByRole("button", { name: "Usage 项目操作", exact: true }).click()
  await page.getByRole("menuitem", { name: "工单", exact: true }).click()
  const pane = page.locator("#project-work-pane")
  await expect(pane).toContainText("Example work")
  expect(reads).toEqual([])
  const usage = pane.locator("details").filter({ hasText: "用量与限制" })
  await expect(usage).toBeVisible()
  await usage.locator("summary").click()
  for (const value of ["manager-model", "133", "worker-model", "278 / 612", "900", "990", "fixture-model", "high", "并发上限 3", "1 次请求未返回用量"]) {
    await expect(usage).toContainText(value)
  }
  await expect(usage).not.toContainText(/unrelated|819|577|411/)
  expect(await usage.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await pane.getByRole("button", { name: "刷新", exact: true }).click()
  await expect.poll(() => reads.filter(path => path.endsWith("/manager")).length).toBe(2)
  await expect(usage).toContainText("278 / 612")
  await usage.getByRole("button", { name: "系统设置" }).click()
  const settings = page.locator('[data-slot="settings-page"]')
  await expect(settings.getByRole("heading", { name: "系统", exact: true })).toBeVisible()
  await settings.getByRole("button", { name: "返回聊天", exact: true }).click()
  await expect(usage).not.toHaveAttribute("open")
  await usage.locator("summary").click()
  await usage.getByRole("button", { name: "提供方设置" }).click()
  await expect(settings.getByRole("heading", { name: "提供方", exact: true })).toBeVisible()
  expect(mutations).toEqual([])
})
