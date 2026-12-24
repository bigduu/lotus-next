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

function mount(automaticReads = true, scope?: string) {
  return createRoot((cleanup) => {
    dispose = cleanup
    const [session, setSession] = createSignal<{ id: string } | null>({ id: "first" })
    const select = (id: string | null) => setSession(id === null ? null : { id })
    const [running, setRunning] = createSignal(false)
    return { view: createSessionLoopStatus(() => session()?.id ?? null, running, automaticReads, scope), select, setRunning }
  })
}

afterEach(() => {
  dispose?.()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("Loop status observations", () => {
  it("shows blocked Inbox work only on a fresh stopped loop and never persists it", async () => {
    const blocked = { ...stopped, loop: { ...stopped.loop, inbox_attention: "blocked_activation" } } as const
    const scope = "loop-inbox"
    const key = `lotus-next.recent-loops.v1.${scope}`
    vi.spyOn(agentClient, "applySessionLoop")
      .mockResolvedValueOnce(blocked)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(blocked)
      .mockResolvedValueOnce(stopped)
      .mockResolvedValue({ session_id: "other", loop: null })
    try {
      const { view, select } = mount(true, scope)
      await settleChat()
      expect(view.snapshot).toEqual({ ...blocked, stale: false })
      expect(sessionStorage.getItem(key)).not.toContain("inbox_attention")
      await settleChat(() => view.refresh())
      expect(view.snapshot).toEqual({ ...stopped, stale: true })
      await settleChat(() => view.refresh())
      expect(view.snapshot?.loop?.inbox_attention).toBe("blocked_activation")
      await settleChat(() => view.refresh())
      expect(view.snapshot).toEqual({ ...stopped, stale: false })
      await settleChat(() => view.accept(blocked))
      await settleChat(() => select("other"))
      expect(view.snapshot).toEqual({ session_id: "other", loop: null, stale: false })
    } finally {
      sessionStorage.removeItem(key)
    }
  })

  it("ignores unknown Inbox hints and hints on a scheduled loop", async () => {
    const unknown = { ...stopped, loop: { ...stopped.loop, inbox_attention: "future" } }
    vi.spyOn(agentClient, "applySessionLoop").mockResolvedValue(unknown as SessionLoopStatus)
    const { view } = mount()
    await settleChat()
    expect(view.snapshot).toEqual({ ...stopped, stale: false })
    await settleChat(() => view.accept({ ...active, loop: { ...scheduledLoop, inbox_attention: "blocked_activation" } }))
    expect(view.snapshot).toEqual({ ...active, stale: false })
  })

  it("allows an explicit check and retry without assuming an unsupported server has no loop", async () => {
    const read = vi.spyOn(agentClient, "applySessionLoop")
      .mockRejectedValueOnce(new ApiError("Missing endpoint", 404, "Not Found"))
      .mockResolvedValueOnce({ session_id: "first", loop: null })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(active)
    const { view } = mount(false)
    await settleChat()
    expect(read).not.toHaveBeenCalled()
    await settleChat(() => view.inspect())
    expect(view.readFailed).toBe(true)
    expect(view.snapshot).toBeNull()
    await settleChat(() => view.inspect())
    expect(view.snapshot).toEqual({ session_id: "first", loop: null, stale: false })
    await settleChat(() => view.refresh())
    expect(view.readFailed).toBe(true)
    expect(view.snapshot).toBeNull()
    await settleChat(() => view.inspect())
    expect(view.readFailed).toBe(false)
    expect(view.snapshot).toEqual({ ...active, stale: false })
  })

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

  it("keeps an in-flight read when the same session record is replaced", async () => {
    const pending = deferred<SessionLoopStatus>()
    const read = vi.spyOn(agentClient, "applySessionLoop").mockReturnValue(pending.promise)
    const { view, select } = mount()
    await settleChat()

    await settleChat(() => select("first"))
    expect(read).toHaveBeenCalledExactlyOnceWith("first", { action: "status" }, expect.any(AbortSignal))
    expect(read.mock.calls[0][2]?.aborted).toBe(false)
    await settleChat(() => pending.resolve(active))
    expect(view.snapshot).toEqual({ ...active, stale: false })
  })

  it("coalesces overlapping refreshes and publishes the trailing observation", async () => {
    const first = deferred<SessionLoopStatus>()
    const trailing = deferred<SessionLoopStatus>()
    const read = vi.spyOn(agentClient, "applySessionLoop")
      .mockReturnValueOnce(first.promise).mockReturnValue(trailing.promise)
    const { view, setRunning } = mount()
    await settleChat()

    await settleChat(() => setRunning(true))
    await settleChat(() => {
      setRunning(false)
      view.refresh()
      view.refresh()
    })
    expect(read).toHaveBeenCalledExactlyOnceWith("first", { action: "status" }, expect.any(AbortSignal))
    expect(read.mock.calls[0][2]?.aborted).toBe(false)

    await settleChat(() => first.resolve(active))
    expect(view.snapshot).toBeNull()
    expect(read).toHaveBeenCalledTimes(2)
    await settleChat(() => trailing.resolve(stopped))
    expect(view.snapshot).toEqual({ ...stopped, stale: false })
  })

  it("does not replace a newer command confirmation with an older read", async () => {
    const pending = deferred<SessionLoopStatus>()
    const read = vi.spyOn(agentClient, "applySessionLoop").mockReturnValue(pending.promise)
    const { view } = mount()
    await settleChat()
    expect(read).toHaveBeenCalledExactlyOnceWith("first", { action: "status" }, expect.any(AbortSignal))

    await settleChat(() => view.refresh())
    await settleChat(() => view.accept(stopped))
    expect(read.mock.calls[0][2]?.aborted).toBe(true)
    await settleChat(() => pending.resolve(active))
    expect(read).toHaveBeenCalledTimes(1)
    expect(view.snapshot).toEqual({ ...stopped, stale: false })
  })

  it("starts a fresh read when the page returns before the cancelled read settles", async () => {
    const pending = deferred<SessionLoopStatus>()
    const read = vi.spyOn(agentClient, "applySessionLoop")
      .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(stopped)
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")
    const { view } = mount()
    await settleChat()
    await settleChat(() => view.refresh())

    await settleChat(() => {
      visibility.mockReturnValue("hidden")
      document.dispatchEvent(new Event("visibilitychange"))
      visibility.mockReturnValue("visible")
      document.dispatchEvent(new Event("visibilitychange"))
    })
    expect(read.mock.calls[0][2]?.aborted).toBe(true)
    expect(read).toHaveBeenCalledTimes(2)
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

  it("restores the marker immediately but waits for live settings on return to its session", async () => {
    const refreshed = deferred<SessionLoopStatus>()
    const other = { session_id: "other", loop: null }
    vi.spyOn(agentClient, "applySessionLoop").mockResolvedValueOnce(active)
      .mockResolvedValueOnce(other).mockReturnValueOnce(refreshed.promise)
    const { view, select } = mount()
    await settleChat()
    await settleChat(() => select("other"))
    expect(view.snapshot).toEqual({ ...other, stale: false })

    await settleChat(() => select("first"))
    expect(view.snapshot).toEqual({ ...active, stale: true })
    await settleChat(() => refreshed.resolve({ session_id: "first", loop: null }))
    expect(view.snapshot?.loop).toBeNull()
  })

  it("rechecks a marker on returning to an unversioned host after an explicit read proved support", async () => {
    const refreshed = deferred<SessionLoopStatus>()
    const known = { ...active, loop: { ...active.loop, prompt: "Check build", mode: "fixed" as const, interval_seconds: 7200 } }
    const read = vi.spyOn(agentClient, "applySessionLoop").mockResolvedValueOnce(known)
      .mockResolvedValueOnce({ session_id: "other", loop: null }).mockReturnValueOnce(refreshed.promise)
    const { view, select } = mount(false)
    await settleChat()
    expect(read).not.toHaveBeenCalled()
    await settleChat(() => view.inspect())
    expect(view.snapshot).toEqual({ ...known, stale: false })
    await settleChat(() => select("other"))
    await settleChat(() => select("first"))
    expect(view.snapshot).toEqual({ ...active, stale: true })
    await settleChat(() => view.inspect())
    expect(read.mock.calls.map(([id]) => id)).toEqual(["first", "other", "first"])
    await settleChat(() => refreshed.resolve(known))
    expect(view.snapshot).toEqual({ ...known, stale: false })
  })

  it("keeps the last known state on an unavailable read and refreshes again", async () => {
    vi.useFakeTimers()
    vi.spyOn(agentClient, "applySessionLoop").mockResolvedValueOnce(active)
      .mockRejectedValueOnce(new ApiError("Temporarily unavailable", 404, "Not Found"))
      .mockResolvedValueOnce(stopped)
    const { view } = mount()
    await settleChat()

    await vi.advanceTimersByTimeAsync(30_000)
    await settleChat()
    expect(view.snapshot).toEqual({ ...active, stale: true })
    await vi.advanceTimersByTimeAsync(30_000)
    await settleChat()
    expect(view.snapshot).toEqual({ ...stopped, stale: false })
  })

  it("records a confirmed command for its originating session while a different session is open", async () => {
    const refreshed = deferred<SessionLoopStatus>()
    const other = { session_id: "other", loop: null }
    vi.spyOn(agentClient, "applySessionLoop").mockResolvedValueOnce(active)
      .mockResolvedValueOnce(other).mockReturnValueOnce(refreshed.promise)
    const { view, select } = mount()
    await settleChat()
    await settleChat(() => select("other"))
    await settleChat(() => view.accept(stopped))
    expect(view.snapshot).toEqual({ ...other, stale: false })
    await settleChat(() => select("first"))
    expect(view.snapshot).toEqual({ ...stopped, stale: true })
  })

  it("restores only the current backend's display fields before a new page gets a response", async () => {
    const scope = "loop-reload-test"
    const key = `lotus-next.recent-loops.v1.${scope}`
    const refreshed = deferred<SessionLoopStatus>()
    const firstReceipt = { ...active, loop: { ...active.loop, prompt: "private loop instructions",
      mode: "fixed" as const, interval_seconds: 900, expires_at: "2026-12-07T11:00:00Z" } }
    vi.spyOn(agentClient, "applySessionLoop").mockResolvedValueOnce(firstReceipt).mockReturnValue(refreshed.promise)
    try {
      const live = mount(true, scope)
      await settleChat()
      expect(live.view.snapshot).toEqual({ ...firstReceipt, stale: false })
      expect(sessionStorage.getItem(key)).not.toContain(firstReceipt.loop.prompt)
      expect(sessionStorage.getItem(key)).not.toContain("interval_seconds")
      dispose?.()
      await settleChat()

      const different = mount(true, "different-backend")
      await settleChat()
      expect(different.view.snapshot).toBeNull()
      dispose?.()
      await settleChat()

      const restored = mount(true, scope)
      await settleChat()
      expect(restored.view.snapshot).toEqual({ ...active, stale: true })
      await settleChat(() => refreshed.resolve(stopped))
      expect(restored.view.snapshot).toEqual({ ...stopped, stale: false })
    } finally {
      sessionStorage.removeItem(key)
    }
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

  it("keeps a confirmed marker without polling an explicitly unsupported method", async () => {
    vi.useFakeTimers()
    const read = vi.spyOn(agentClient, "applySessionLoop")
      .mockRejectedValue(new ApiError("Method not supported", 405, "Method Not Allowed"))
    const { view } = mount(false)
    await settleChat(() => view.accept(active))
    await vi.advanceTimersByTimeAsync(90_000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(view.snapshot).toEqual({ ...active, stale: true })
  })
})
