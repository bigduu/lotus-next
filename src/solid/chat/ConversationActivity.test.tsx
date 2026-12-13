import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { ApiError } from "@services/api/errors"
import { workflowRuns, type WorkflowRunSnapshot } from "@services/workflow/workflowRuns"
import { uiText } from "@shared/i18n/text"
import { ConversationActivity } from "./ConversationActivity"

vi.mock("@lucide/solid", () => ({ CirclePlay: () => null, Gauge: () => null, MessageSquare: () => null }))

const run: WorkflowRunSnapshot = {
  session_id: "chat", run_id: "job", workflow_id: "Check layout", workflow_revision: 1,
  status: "running", can_cancel: true, last_sequence: 4,
  steps: [
    { id: "desktop", status: "succeeded", attempts: 1 },
    { id: "phone", status: "running", attempts: 2 },
    { id: "optional", status: "skipped", attempts: 0 },
  ],
  budget: { max_steps: 12, max_retries: 2, max_agents: 0, wall_time_ms: 30000, max_tokens: null, max_cost_micros: null },
  usage: { steps: 3, retries: 1, agents: 0, tokens: 0, cost_micros: null }, child_agent_count: 0,
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:01Z",
}

let dispose: () => void
function mount() {
  vi.useFakeTimers()
  const read = vi.spyOn(workflowRuns, "detail")
  const update = vi.fn()
  const [watch, setWatch] = createSignal(true)
  const [current, setCurrent] = createSignal<WorkflowRunSnapshot | null>(run)
  const host = document.createElement("div")
  dispose = render(() => <ConversationActivity workflow={current()} watchWorkflow={watch()}
    onWorkflowUpdate={(id, snapshot) => { update(id, snapshot); setCurrent(snapshot) }}
    sideChat={null} pressure={null} onActivity={() => {}} />, host)
  flush()
  const advance = async () => { await vi.advanceTimersByTimeAsync(5_000); flush() }
  return { host, read, update, advance, setWatch, setCurrent }
}

afterEach(() => {
  dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it("leaves failed or older reads unconfirmed and stops following a removed run", async () => {
  const { host, read, update, advance } = mount()
  expect(host.textContent).toContain("1 / 2")
  read.mockRejectedValueOnce(new ApiError("offline", 503, "Unavailable"))
    .mockResolvedValueOnce({ ...run, last_sequence: 3 })
    .mockResolvedValueOnce(run)
    .mockRejectedValueOnce(new ApiError("removed", 404, "Not Found"))
  for (let i = 0; i < 2; i++) {
    await advance()
    expect(host.textContent).toContain(uiText("plugin_connection_unknown"))
    expect(host.textContent).not.toContain("1 / 2")
    expect(host.querySelector(".activity-pulse")).toBeNull()
  }
  await advance()
  expect(host.querySelector(".activity-pulse")).not.toBeNull()
  await advance()
  expect(update).toHaveBeenCalledWith("job", null)
  expect(host.querySelector("button")).toBeNull()
  await advance()
  expect(read).toHaveBeenCalledTimes(4)
})

it("never overlaps a detail read, ignores an aborted response and stops on completion", async () => {
  const { read, advance, update, setWatch, setCurrent } = mount()
  let resolve!: (run: WorkflowRunSnapshot) => void
  read.mockReturnValueOnce(new Promise(done => { resolve = done }))
  await advance()
  await advance()
  expect(read).toHaveBeenCalledTimes(1)
  const [session, id, signal] = read.mock.calls[0]!
  expect([session, id]).toEqual(["chat", "job"])
  setWatch(false)
  flush()
  expect(signal?.aborted).toBe(true)
  resolve({ ...run, last_sequence: 5 })
  await advance()
  expect(update).not.toHaveBeenCalled()
  const next = { ...run, run_id: "next" }
  setCurrent(next)
  setWatch(true)
  flush()
  const done = { ...next, last_sequence: 6, status: "succeeded" as const }
  read.mockResolvedValueOnce(done)
  await advance()
  expect(update).toHaveBeenCalledWith("next", done)
  await advance()
  expect(read).toHaveBeenCalledTimes(2)
})
