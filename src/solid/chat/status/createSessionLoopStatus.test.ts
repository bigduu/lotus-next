import { createRoot, createSignal } from "solid-js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { agentClient } from "@services/chat/AgentService"
import { ApiError } from "@services/api/errors"
import type { SessionLoopStatus } from "@services/chat/sessionLoop"
import { deferred } from "../chatStreamTestHarness"
import { settleChat } from "../chatInteractionTestHarness"
import { createSessionLoopStatus } from "./createSessionLoopStatus"

const scheduledLoop = {
  state: "scheduled", next_fire_at: "2026-12-01T06:00:00Z", last_run_status: null,
} as const
const active = { session_id: "first", loop: scheduledLoop } satisfies SessionLoopStatus
const stopped = {
  session_id: "first", loop: { state: "stopped", next_fire_at: null, last_run_status: null },
} as const

let dispose: (() => void) | undefined

function mount(automaticReads = true) {
  return createRoot((cleanup) => {
    dispose = cleanup
    const [id, select] = createSignal<string | null>("first")
    return { view: createSessionLoopStatus(id, () => false, automaticReads), select }
  })
}

afterEach(() => {
  dispose?.()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("Loop status observations", () => {
  it("waits for an explicit command confirmation on an unversioned server", async () => {
    const other = { session_id: "other", loop: null }
    const read = vi.spyOn(agentClient, "applySessionLoop").mockResolvedValue(other)
    const { view, select } = mount(false)
    await settleChat()
    expect(read).not.toHaveBeenCalled()

    await settleChat(() => view.accept(active))
    expect(view.snapshot).toEqual({ ...active, stale: false })
    await settleChat(() => select("other"))
    expect(read).toHaveBeenCalledExactlyOnceWith("other", { action: "status" }, expect.any(AbortSignal))
  })

  it("does not replace a newer command confirmation with an older read", async () => {
    const pending = deferred<SessionLoopStatus>()
    const read = vi.spyOn(agentClient, "applySessionLoop").mockReturnValue(pending.promise)
    const { view } = mount()
    await settleChat()
    expect(read).toHaveBeenCalledExactlyOnceWith("first", { action: "status" }, expect.any(AbortSignal))

    await settleChat(() => view.accept(stopped))
    expect(read.mock.calls[0][2]?.aborted).toBe(true)
    await settleChat(() => pending.resolve(active))
    expect(view.snapshot).toEqual({ ...stopped, stale: false })
  })

  it("drops a delayed observation when the user opens another session", async () => {
    const pending = deferred<SessionLoopStatus>()
    const other = { session_id: "other", loop: null }
    const read = vi.spyOn(agentClient, "applySessionLoop")
      .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(other)
    const { view, select } = mount()
    await settleChat()
    await settleChat(() => select("other"))
    expect(read.mock.calls[0][2]?.aborted).toBe(true)
    await settleChat(() => pending.resolve(active))
    expect(view.snapshot).toEqual({ ...other, stale: false })
  })

  it("stops probing a backend without the Loop endpoint", async () => {
    vi.useFakeTimers()
    const read = vi.spyOn(agentClient, "applySessionLoop")
      .mockRejectedValue(new ApiError("Missing endpoint", 404, "Not Found"))
    const { view } = mount()
    await settleChat()
    await vi.advanceTimersByTimeAsync(90_000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(view.snapshot).toBeNull()
  })
})
