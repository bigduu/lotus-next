import { createSignal } from "solid-js"
import { render } from "@solidjs/web"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { apiClient, ApiError } from "@services/api"
import { objectivePage, ticketSnapshot } from "@services/tickets/testFixtures"
import { applyTicketSnapshot } from "@services/tickets/state"
import { changeLocale } from "@shared/i18n/runtime"
import { ObjectiveOverview } from "./ObjectiveOverview"
import { settleWorkTest } from "./workTestHarness"

let host: HTMLDivElement
let dispose: () => void
const refresh = vi.fn(async () => {})
const select = vi.fn()
const request = () => vi.spyOn(apiClient, "postOnce")
beforeEach(async () => {
  await changeLocale("en-US")
  sessionStorage.clear()
  host = document.body.appendChild(document.createElement("div"))
})
afterEach(() => {
  dispose?.()
  host.remove()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})
async function mount(epoch = 1) {
  const [seq, update] = createSignal(10)
  const snapshot = () => {
    const value = ticketSnapshot(seq())
    value.snapshot.authority_epoch = epoch
    return applyTicketSnapshot(null, value)
  }
  await settleWorkTest(() => {
    dispose = render(() => <ObjectiveOverview state={snapshot()}
      onSelectWork={select} refresh={refresh} />, host)
  })
  return update
}
const click = (label: string) => settleWorkTest(() => {
  const control = Array.from(host.querySelectorAll("button")).find((element) => element.textContent?.includes(label))
  expect(control).toBeDefined()
  control!.click()
})

it("pins every drill-down to the board and opens only the matching revision", async () => {
  const global = objectivePage()
  const goal = { ...global.data.rows[0], id: "goal", kind: "goal" as const, state: "submitted" as const, outcomes: 2, completed_outcomes: 2,
    title: "Verify export", open_questions: 0, depends_on: [], dependencies_ready: true, attempt: null, blocked: null }
  global.data.rows = [goal]
  const objective = objectivePage()
  objective.data.view = "objective"
  objective.data.rows.unshift(goal)
  objective.data.total = 2
  const focus = objectivePage()
  focus.data.view = "focus"
  focus.data.rows[0].record_revision = 3
  focus.data.rows[0].evidence = { submission_id: "sub", checks: 2, artifacts: 1, artifact_verification: "pending" }
  const read = request().mockResolvedValueOnce(global).mockResolvedValueOnce(objective).mockResolvedValueOnce(focus)
    .mockResolvedValueOnce(objective)
  await mount()
  expect(host.textContent).toContain("Review the overall goal")
  await click("View outcomes")
  expect(host.textContent).toContain("worker-A")
  await click("Dependencies")
  expect(host.textContent).toContain("2 evidence entries")
  expect(host.textContent).not.toContain("Artifact check passed")
  expect(host.textContent).not.toContain("Open ticket")
  expect(read.mock.calls.map((call) => call[1])).toEqual([
    { view: "global", fixed_commit: "commit-10", limit: 4 },
    { view: "objective", id: "goal", fixed_commit: "commit-10", limit: 4 },
    { view: "focus", id: "A", fixed_commit: "commit-10", limit: 4 },
  ])
  await click("Back")
  await click("Open ticket")
  expect(select).toHaveBeenCalledWith("A")
})

it("discards a partial page on expiry, refreshes once, and restarts at the new commit", async () => {
  const first = objectivePage()
  const cursor = { commit: "commit-10", query_hash: "query", offset: 1 }
  Object.assign(first, { truncated: true, omitted_count: 1, next_cursor: cursor })
  first.data.total = 2
  const fresh = objectivePage()
  fresh.snapshot = ticketSnapshot(11).snapshot
  fresh.index_seq = 11
  fresh.data.rows[0].title = "Fresh"
  const read = request().mockResolvedValueOnce(first).mockRejectedValueOnce(new ApiError("Expired", 410, "Gone"))
    .mockResolvedValueOnce(fresh)
  const update = await mount()
  await click("Next page")
  expect(read.mock.calls[1][1]).toMatchObject({ cursor, fixed_commit: "commit-10" })
  expect(host.textContent).not.toContain("Export compatibility")
  expect(refresh).toHaveBeenCalledTimes(1)
  await settleWorkTest(() => update(11))
  expect(read.mock.calls[2][1]).toEqual({ view: "global", fixed_commit: "commit-11", limit: 4 })
  expect(host.textContent).toContain("Fresh")
})

it("separates verification from advisory suggestions and remembers dismissals only for that opportunity", async () => {
  const read = request()
  for (const [index, id] of ["one", "one", "changed"].entries()) {
    const response = objectivePage()
    response.snapshot = ticketSnapshot(index + 10).snapshot
    response.index_seq = response.snapshot.seq
    Object.assign(response.data.rows[0], {
      state: "ready", attempt: null, open_questions: 0, blocked: null, dependencies_ready: true,
      verification: { work_id: "A", generation: 1, contract_revision: 1, submission_id: "failed",
        user_acceptance_required: true, action: "correct", reason: "verification_failed" },
      opportunity: { id, work_id: "A", kind: "unblocked", affected: 0, suggestion_only: true },
    })
    read.mockResolvedValueOnce(response)
  }
  const update = await mount()
  expect(host.textContent).toContain("Correct the failed submission")
  expect(host.textContent).toContain("Suggestion")
  await click("Hide this suggestion")
  expect(host.textContent).not.toContain("Suggestion")
  await settleWorkTest(() => update(11))
  expect(host.textContent).not.toContain("Suggestion")
  await settleWorkTest(() => update(12))
  expect(host.textContent).toContain("Suggestion")
  expect(read.mock.calls.map((call) => call[0])).toEqual(["tickets/world", "tickets/world", "tickets/world"])
  expect(select).not.toHaveBeenCalled()
})

it("deduplicates rolled-up suggestions and scopes local dismissals to the tab and authority", async () => {
  const global = objectivePage()
  const work = global.data.rows[0]
  work.opportunity = { id: "hint", work_id: work.id, kind: "shared_blocker", affected: 2, suggestion_only: true }
  const goal = { ...work, kind: "goal" as const, id: "goal", title: "Delivery", attempt: null }
  global.data.rows = [goal]
  const detail = structuredClone(global)
  detail.data.rows.push(work)
  detail.data.total = 2
  detail.data.view = "objective"
  const next = structuredClone(global)
  next.snapshot.authority_epoch = 2
  request().mockResolvedValueOnce(global).mockResolvedValueOnce(detail).mockResolvedValueOnce(global)
    .mockResolvedValueOnce(next)
  await mount()
  expect(host.textContent).toContain("View suggested work")
  await click("View outcomes")
  expect(host.textContent?.match(/Suggestion/g)).toHaveLength(1)
  expect(host.textContent).not.toContain("View suggested work")
  await click("Hide this suggestion")
  dispose()
  await mount()
  expect(host.textContent).toContain("Delivery")
  expect(host.textContent).not.toContain("Suggestion")
  dispose()
  await mount(2)
  expect(host.textContent).toContain("Suggestion")
})

it("rejects a mismatched authority and never shows protected response text", async () => {
  const stale = objectivePage()
  stale.snapshot.authority_epoch++
  request().mockResolvedValueOnce(stale).mockRejectedValueOnce(new ApiError("private", 403, "Forbidden"))
  await mount()
  expect(host.textContent).toContain("board changed")
  expect(host.textContent).not.toContain("Export compatibility")
  await click("Retry")
  expect(host.textContent).toContain("permission")
  expect(host.textContent).not.toContain("private")
})
