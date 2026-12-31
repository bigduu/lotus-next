import { createRoot, createSignal, flush } from "solid-js"
import { beforeEach, expect, it, vi } from "vitest"
import { ticketClient } from "@services/tickets/client"
import * as work from "./ChatTicketWork"
import { createLazyChatTicketWork } from "./LazyChatTicketWork"
import { settleWorkTest } from "./workTestHarness"

vi.mock("@services/tickets/client", () => ({ ticketClient: { load: vi.fn(async () => null) } }))

beforeEach(() => { vi.clearAllMocks() })

it("starts only with admitted work, retires late imports and removes polling on return to ordinary chat", async () => {
  const client = vi.mocked(ticketClient.load)
  let finish!: (module: typeof work) => void
  const pending = new Promise<typeof work>(resolve => { finish = resolve })
  const load = vi.fn(async () => work).mockReturnValueOnce(pending)
  const { session, owner, runtime, dispose } = createRoot(dispose => {
    const [sessionId, session] = createSignal<string | null>(null)
    const [ownerAccess, owner] = createSignal(false)
    return { session, owner, runtime: createLazyChatTicketWork({ sessionId, ownerAccess }, load), dispose }
  })
  try {
    await settleWorkTest(() => session("legacy"))
    expect(runtime.negotiated()).toBe(true)
    await settleWorkTest(() => { session(null); owner(true) })
    expect(load).not.toHaveBeenCalled()
    await settleWorkTest(() => session("legacy"))
    expect(runtime.negotiated()).toBe(false)
    expect(load).toHaveBeenCalledTimes(1)
    await settleWorkTest(() => session(null))
    await settleWorkTest(() => finish(work))
    expect(runtime.current()).toBeUndefined()
    expect(client).not.toHaveBeenCalled()
    expect(runtime.negotiated()).toBe(true)

    await settleWorkTest(() => session("supervisor"))
    expect(client).toHaveBeenCalledTimes(1)
    const [id, signal] = client.mock.calls[0]
    expect(id).toBe("supervisor")
    expect(signal?.aborted).toBe(false)
    expect(runtime.negotiated()).toBe(true)
    await settleWorkTest(() => session(null))
    expect(signal?.aborted).toBe(true)
    expect(runtime.current()).toBeUndefined()
    window.dispatchEvent(new Event("focus"))
    window.dispatchEvent(new Event("online"))
    flush()
    expect(client).toHaveBeenCalledTimes(1)
  } finally { dispose() }
})

it("drops a failed visit and retires an active read immediately when owner access is lost", async () => {
  const load = vi.fn(async () => work).mockRejectedValueOnce(new Error("offline"))
  const { runtime, owner, session, dispose } = createRoot(dispose => {
    const [sessionId, session] = createSignal("old")
    const [ownerAccess, owner] = createSignal(true)
    return { runtime: createLazyChatTicketWork({ sessionId, ownerAccess }, load), session, owner, dispose }
  })
  try {
    await settleWorkTest()
    expect(runtime.failed()).toBe(true)
    expect(runtime.negotiated()).toBe(false)
    await settleWorkTest(() => session("new"))
    expect(runtime.failed()).toBe(false)
    const calls = vi.mocked(ticketClient.load).mock.calls
    expect(calls.map(([id]) => id)).toEqual(["new"])
    await settleWorkTest(() => owner(false))
    expect(calls[0][1]?.aborted).toBe(true)
    expect(runtime.current()).toBeUndefined()
    expect(runtime.negotiated()).toBe(true)
  } finally { dispose() }
})
