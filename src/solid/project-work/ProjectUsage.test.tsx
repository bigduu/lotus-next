import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { apiClient, ApiError } from "@services/api"
import type { ProjectManifest } from "@services/project"
import { projectBoardClient, type ProjectBoardPage } from "@services/tickets/projectBoard"
import { ticketSnapshot } from "@services/tickets/testFixtures"
import { changeLocale } from "@shared/i18n/runtime"
import { mountProjectWorkBoard, settle } from "./projectWorkTestHarness"
import { workUsage } from "./readProjectUsage"

const project: ProjectManifest = { id: "one", name: "One", revision: 3, status: "active", resource_revision: 2,
  schema_version: 3, project_path: "/work", project_path_status: "configured", workspace_count: 1,
  created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z",
  workspace_bindings: [], project_manager_session_id: "manager" }
const fixture = ticketSnapshot()
const page: ProjectBoardPage = { ...fixture.scope.overview, data: {
  project_id: project.id, counts: { todo: 0, doing: 1, testing: 0, done: 0, blocked: 1, cancelled: 0, total: 1 },
  rows: [{ ticket: { ...fixture.views[0].ticket, depends_on: [], scope_id: "scope" }, stage: "doing", context: null, adopted_context: null }],
} }
const scan = { project_id: "one", mode: "off", last_result: "idle", available: true, in_flight: false,
  last_dispatch: { work_id: "A", assignment_id: "assignment-A", worker_session_id: "manager" },
  usage: { model_requests: 0, unknown_requests: 0, tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } } }
const missing = () => { throw new ApiError("unsupported", 404, "Not found") }
let view: ReturnType<typeof mountProjectWorkBoard>
const details = () => document.querySelector<HTMLDetailsElement>("[data-project-usage]")
async function open() {
  await settle(() => {
    details()!.open = true
    details()!.dispatchEvent(new Event("toggle"))
  })
  await settle()
}
beforeEach(async () => {
  await changeLocale("en-US")
  vi.spyOn(projectBoardClient, "page").mockResolvedValue(page)
  view = mountProjectWorkBoard()
})
afterEach(() => {
  view.dispose()
  vi.restoreAllMocks()
})

it("makes no owner reads for a viewer, and reports missing and denied coverage independently on legacy Hosts", async () => {
  const get = vi.spyOn(apiClient, "getOnce").mockImplementation(async path => {
    if (path === "metrics/sessions/manager") throw new ApiError("private failure", 403, "Forbidden")
    return missing()
  })
  await view.update({ project, ownerAccess: false })
  expect(details()).toBeNull()
  const reads = () => get.mock.calls.filter(([path]) => /metrics|provider-instances|bamboo.config|token-budget/.test(path))
  expect(reads()).toHaveLength(0)
  await view.update({ project, ownerAccess: true })
  expect(reads()).toHaveLength(0)
  await open()
  expect(details()!.textContent).toContain("Access denied")
  expect(details()!.textContent).toContain("Unavailable")
  expect(details()!.textContent).not.toMatch(/private failure|quotas are off|Scheduler limits|Model default/)
  await settle(() => changeLocale("zh-CN"))
  expect(details()!.textContent).toContain("无权读取")
  expect(details()!.textContent).toContain("暂无数据")
  for (const [locale, label] of [["zh-TW", "用量與限制"], ["ja-JP", "使用量と上限"],
    ["fr-FR", "Utilisation et limites"], ["hi-IN", "उपयोग और सीमाएँ"]] as const) {
    await settle(() => changeLocale(locale))
    expect(details()!.querySelector("summary")?.textContent).toBe(label)
  }
  await view.update({ project, ownerAccess: false })
  expect(details()).toBeNull()
})

it("shows a shared session once, uses Fast and Ultra, and keeps missing scope distinct from disabled quotas", async () => {
  const get = vi.spyOn(apiClient, "getOnce").mockImplementation(async path => {
    if (path.endsWith("/scan")) return scan
    if (path === "metrics/sessions/manager") return { session: { session_id: "manager", total_token_usage: { total_tokens: 555 } } }
    if (path === "bamboo/settings/provider-instances") return {
      instances: [{ id: "p", type: "openai", label: "P", enabled: true, config: { model: "chat", reasoning_effort: "medium" } }],
      defaults: { chat: { provider: "p", model: "chat" }, fast: { provider: "p", model: "small", reasoning_effort: "low" } },
    }
    if (path === "bamboo/config") return { features: { ticket_dispatch: false, work_ultra_by_default: true,
      work_execution: { max_parallel: null, reasoning_effort: "high" } } }
    return missing()
  })
  await view.update({ project, ownerAccess: true })
  await open()
  expect(get.mock.calls.filter(([path]) => path.includes("metrics/sessions"))).toHaveLength(1)
  const value = details()!.textContent!
  expect(value.match(/555/g)).toHaveLength(1)
  expect(value).toContain("Same session as Manager")
  expect(value).toContain("p / chat · Effort medium")
  expect(value).toContain("p / small · Effort Ultra")
  expect(value).toContain("Scheduler limits apply")
  expect(value).toContain("Ticket dispatch is disabled")
  expect(value).not.toContain("quotas are off")
})

it("discards late session metrics after rebinding and rejects mismatched session details", async () => {
  let resolve!: (data: unknown) => void
  let signal: AbortSignal | undefined
  vi.spyOn(apiClient, "getOnce").mockImplementation(async (path, init) => {
    if (path === "metrics/sessions/manager") {
      signal = init?.signal ?? undefined
      return new Promise(res => { resolve = res })
    }
    if (path === "metrics/sessions/new") return { session: { session_id: "foreign", total_token_usage: { total_tokens: 777 } } }
    return missing()
  })
  await view.update({ project, ownerAccess: true })
  await open()
  expect(signal?.aborted).toBe(false)
  await view.update({ project: { ...project, project_manager_session_id: "new" }, ownerAccess: true })
  expect(signal?.aborted).toBe(true)
  await settle(() => resolve({ session: { session_id: "manager", total_token_usage: { total_tokens: 888 } } }))
  expect(details()!.textContent).not.toMatch(/777|888/)
})

it("requires a matching scope and snapshot even for read-only budgets", async () => {
  const signal = new AbortController().signal
  const scope = { ...fixture.scope, readable: true, mutation_enabled: false }
  const get = vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce({ ...scope, binding: { ...scope.binding, scope_id: "foreign" } })
  expect(await workUsage(page, signal)).toBeNull()
  expect(get).toHaveBeenCalledTimes(1)
  const budget = { binding: scope.binding, observed: fixture.snapshot, configured: false,
    quotas_enforced: false, budget_revision: 0, current_configuration: null, accounting: null }
  get.mockResolvedValueOnce(scope).mockResolvedValueOnce({ ...budget, observed: ticketSnapshot(12).snapshot })
  expect(await workUsage(page, signal)).toBeNull()
  get.mockResolvedValueOnce(scope).mockResolvedValueOnce(budget)
  expect(await workUsage(page, signal)).toMatchObject({ entries: [], total: undefined })
})

it("drops scan totals and the old Worker when a refresh loses access, including after reopening", async () => {
  let denied = false
  const get = vi.spyOn(apiClient, "getOnce").mockImplementation(async path => {
    if (path.endsWith("/scan")) {
      if (denied) throw new ApiError("access revoked", 403, "Forbidden")
      return { ...scan, last_dispatch: { ...scan.last_dispatch, worker_session_id: "old-worker" },
        usage: { model_requests: 1, unknown_requests: 0, tokens: { prompt_tokens: 40, completion_tokens: 11, total_tokens: 51 } } }
    }
    if (path === "metrics/sessions/old-worker") return { session: { session_id: "old-worker", total_token_usage: { total_tokens: 345 } } }
    return missing()
  })
  await view.update({ project, ownerAccess: true })
  await open()
  expect(details()!.textContent).toContain("345")
  expect(details()!.textContent).toContain("51")
  denied = true
  await settle(() => [...document.querySelectorAll("button")].find(button => button.textContent === "Refresh")!.click())
  await settle()
  expect(details()!.textContent).not.toMatch(/345|51/)
  await settle(() => {
    details()!.open = false
    details()!.dispatchEvent(new Event("toggle"))
  })
  await open()
  expect(details()!.textContent).not.toMatch(/345|51/)
  expect(get.mock.calls.filter(([path]) => path === "metrics/sessions/old-worker")).toHaveLength(1)
})
