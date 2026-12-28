import { ApiError } from "@services/api/errors"
import { clearSessionCompatibilityObservations, observeSessionExecutionConflict } from "@services/chat/sessionExecutionCompatibility"
import { createMemo, createRoot, createSignal, flush, type Accessor } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Message } from "@shared/types/chatMessages"
import { createGuidanceQueue } from "./createGuidanceQueue"
import { guidanceService } from "@services/chat/guidance"
import { beginRootModeOperation } from "@/lib/rootModeTransitionState"
import { clearSessionOrder, sessionOrderSnapshot } from "@/lib/sidebarSessionOrderState"
const beginRootModeTransition = (id: string, enabled: boolean) => beginRootModeOperation(id, 0, "a".repeat(64), enabled)
vi.mock("@services/chat/guidance", () => ({ guidanceService: {
  list: vi.fn(), send: vi.fn(), cancel: vi.fn(),
  imageUrl: (sessionId: string, id: string) => `${sessionId}/image/${id}`,
} }))
let dispose: (() => void) | undefined
let queue: ReturnType<typeof createGuidanceQueue>
async function settle(action?: () => unknown) {
  await action?.()
  flush()
}
function unmount() {
  dispose?.()
  dispose = undefined
}
beforeEach(() => {
  clearSessionCompatibilityObservations()
  localStorage.clear()
  clearSessionOrder()
  sessionStorage.clear()
  const randomUUID = crypto.randomUUID.bind(crypto)
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, bytes: Uint8Array) => Uint8Array.from(bytes).buffer } })
  vi.mocked(guidanceService.list).mockResolvedValue({ messages: [] })
  vi.mocked(guidanceService.send).mockImplementation(async (_session, id) => ({ id, activation_pending: false }))
})
afterEach(() => {
  unmount()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})
const mount = async (sessionId = () => "s/1", history?: Accessor<readonly Message[]>) => {
  unmount()
  createRoot((cleanup) => {
    dispose = cleanup
    queue = createGuidanceQueue(sessionId, () => true, history)
  })
  flush()
  await settle()
}
it("blocks a queued message after another composer fences the same Session", async () => {
  await mount()
  expect(beginRootModeTransition("s/1", false)).not.toBeNull()
  await settle(async () => { expect(await queue.send("queued without mode field")).toEqual({ kind: "blocked" }) })
  expect(guidanceService.send).not.toHaveBeenCalled()
})
it("rechecks the fence after hashing before sending queued guidance", async () => {
  let completeDigest!: (value: ArrayBuffer) => void
  const digest = new Promise<ArrayBuffer>((resolve) => { completeDigest = resolve })
  vi.spyOn(crypto.subtle, "digest").mockReturnValueOnce(digest)
  await mount()
  let submission!: ReturnType<typeof queue.send>
  submission = queue.send("queued while another tab switches mode")
  expect(guidanceService.send).not.toHaveBeenCalled()
  expect(beginRootModeTransition("s/1", false)).not.toBeNull()
  completeDigest(new Uint8Array([1]).buffer)
  await settle(async () => { expect(await submission).toEqual({ kind: "blocked" }) })
  expect(guidanceService.send).not.toHaveBeenCalled()
  expect(sessionStorage.getItem("lotus-next.guidance-submission.s/1")).toBeNull()
})
it("retries uncertain text and image admission with the same identity after remount", async () => {
  vi.mocked(guidanceService.send).mockRejectedValueOnce(new Error("connection lost"))
  await mount()
  await settle(async () => queue.setMode("after_run"))
  const images = [{ base64: "data:image/png;base64,aGVsbG8=", type: "image/png", name: "test.png" }]
  await settle(async () => { expect((await queue.send("结合图片", images)).kind).toBe("unconfirmed") })
  expect(sessionOrderSnapshot().activity["s/1"]).toBeUndefined()
  const first = vi.mocked(guidanceService.send).mock.calls[0]
  expect(first[3]).toBe("after_run")
  const receipt = sessionStorage.getItem("lotus-next.guidance-submission.s/1")!
  expect(receipt).not.toContain("aGVsbG8")
  unmount()
  await mount()
  await settle(async () => { expect((await queue.send("结合图片", images)).kind).toBe("accepted") })
  expect(sessionOrderSnapshot().activity["s/1"]).toBeGreaterThan(0)
  expect(vi.mocked(guidanceService.send).mock.calls[1]).toEqual(first)
  expect(sessionStorage.getItem("lotus-next.guidance-submission.s/1")).toBeNull()
})
async function loseAcknowledgement() {
  vi.mocked(guidanceService.send).mockRejectedValueOnce(new Error("lost acknowledgement"))
  await settle(async () => { expect((await queue.send("repeat")).kind).toBe("unconfirmed") })
  expect(queue.hasUnconfirmed).toBe(true)
  return vi.mocked(guidanceService.send).mock.calls.at(-1)![1]
}

it("sends identical guidance with a fresh ID after a successful withdrawal", async () => {
  await mount()
  const id = await loseAcknowledgement()
  await settle(() => queue.cancel(id))
  expect.soft(queue.hasUnconfirmed).toBe(false)
  expect.soft(sessionStorage.getItem("lotus-next.guidance-submission.s/1")).toBeNull()
  await settle(() => queue.send("repeat"))
  expect(vi.mocked(guidanceService.send).mock.calls[1][1]).not.toBe(id)
})

it.each([true, false])("retires only successful after-run withdrawals during partial clear (matching success=%s)", async (success) => {
  await mount()
  await settle(() => queue.setMode("after_run"))
  const id = await loseAcknowledgement()
  vi.mocked(guidanceService.list).mockResolvedValueOnce({
    messages: [id, "other"].map((key) => ({ id: key, text: "repeat", created_at: "", mode: "after_run" as const })),
  })
  vi.mocked(guidanceService.cancel).mockImplementation(async (_, key) => {
    if ((key === id) !== success) throw new Error("claimed")
  })
  await mount()
  await settle(() => queue.clearQueue())
  expect(queue.pending.map((item) => item.id)).toEqual([success ? "other" : id])
  expect(queue.hasUnconfirmed).toBe(!success)
  await mount()
  await settle(() => queue.send("repeat"))
  expect(vi.mocked(guidanceService.send).mock.calls[1][1] === id).toBe(!success)
})

it.each([true, false])("finishes withdrawal across remount without losing a newer receipt (replacement=%s)", async (replacement) => {
  const { id, finish } = await remountDuringWithdrawal()
  if (replacement) {
    vi.mocked(guidanceService.send).mockRejectedValueOnce(new Error("lost acknowledgement"))
    await settle(() => queue.send("different"))
  }
  await createRoot(async (cleanup) => {
    try {
      const unconfirmed = createMemo(() => queue.hasUnconfirmed)
      expect(unconfirmed()).toBe(true)
      await finish()
      expect(unconfirmed()).toBe(replacement)
    } finally {
      cleanup()
    }
  })
  await mount()
  expect(queue.hasUnconfirmed).toBe(replacement)
  await settle(() => queue.send(replacement ? "different" : "repeat"))
  const calls = vi.mocked(guidanceService.send).mock.calls
  expect(calls.at(-1)![1]).not.toBe(id)
  if (replacement) expect(calls[2]).toEqual(calls[1])
})

async function remountDuringWithdrawal() {
  await mount()
  const id = await loseAcknowledgement()
  let release!: () => void
  vi.mocked(guidanceService.cancel).mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve }))
  const cancelling = queue.cancel(id)
  await mount()
  return { id, finish: async () => {
    release()
    await settle(() => cancelling)
  } }
}

it("retires a matching retry in the new queue when the old withdrawal succeeds", async () => {
  const { id, finish } = await remountDuringWithdrawal()
  expect(await loseAcknowledgement()).toBe(id)
  await finish()
  expect(queue.error).toBeNull()
  expect(queue.hasUnconfirmed).toBe(false)
  await settle(() => queue.send("repeat"))
  expect(vi.mocked(guidanceService.send).mock.calls.at(-1)![1]).not.toBe(id)
})

it("never restores withdrawn guidance when a different submission is refused", async () => {
  const { id, finish } = await remountDuringWithdrawal()
  vi.mocked(guidanceService.send).mockImplementationOnce(async () => {
    await finish()
    throw versionRefusal()
  })
  await settle(async () => { expect((await queue.send("different")).kind).toBe("blocked") })
  expect(sessionStorage.getItem("lotus-next.guidance-submission.s/1")).toBeNull()
  expect(queue.hasUnconfirmed).toBe(false)
  clearSessionCompatibilityObservations()
  await settle(() => queue.send("repeat"))
  expect(vi.mocked(guidanceService.send).mock.calls.at(-1)![1]).not.toBe(id)
})

it.each([false, true])("ignores a matching retry that settles after withdrawal (acknowledged=%s)", async (acknowledged) => {
  const { id, finish } = await remountDuringWithdrawal()
  vi.mocked(guidanceService.send).mockImplementationOnce(async () => {
    await finish()
    if (!acknowledged) throw new Error("lost acknowledgement")
    return { id, activation_pending: false }
  })
  await settle(() => queue.send("repeat"))
  expect(queue.hasUnconfirmed).toBe(false)
  expect(queue.transcript).toEqual([])
  await settle(() => queue.send("repeat"))
  expect(vi.mocked(guidanceService.send).mock.calls.at(-1)![1]).not.toBe(id)
})

it("keeps the in-memory retry ID until its own withdrawal succeeds without storage", async () => {
  vi.stubGlobal("sessionStorage", undefined)
  await mount()
  const id = await loseAcknowledgement()
  await settle(() => queue.cancel("other"))
  expect(queue.hasUnconfirmed).toBe(true)
  expect(await loseAcknowledgement()).toBe(id)
  await settle(() => queue.cancel(id))
  expect(queue.hasUnconfirmed).toBe(false)
  await settle(() => queue.send("repeat"))
  expect(vi.mocked(guidanceService.send).mock.calls.at(-1)![1]).not.toBe(id)
})

it("accepts an image-only message and assigns a new identity after acknowledgement", async () => {
  await mount()
  const images = [{ base64: "data:image/png;base64,aGVsbG8=" }]
  vi.mocked(guidanceService.send).mockImplementationOnce(async (_session, id) => {
    vi.mocked(guidanceService.list).mockResolvedValueOnce({
      messages: [{ id, text: "", created_at: "", images: ["stored-image"] }],
    })
    return { id, activation_pending: false }
  })
  await settle(async () => { expect((await queue.send("", images)).kind).toBe("accepted") })
  const initialId = vi.mocked(guidanceService.send).mock.calls[0][1]
  expect(queue.pending.map((item) => item.id)).toEqual([initialId])
  expect(queue.transcript.map((item) => item.message.id)).toEqual([initialId])

  await settle(async () => { expect((await queue.send("", images)).kind).toBe("accepted") })
  const calls = vi.mocked(guidanceService.send).mock.calls
  expect(calls[0][1]).not.toBe(calls[1][1])
  expect(calls[0][2]).toBe("")
  expect(calls[0][4]).toEqual(images)
})

it("shows the acknowledged guidance before polling and waits for its exact history ID", async () => {
  const [history, setHistory] = createSignal<Message[]>([])
  await mount(undefined, history)
  await settle(() => queue.setMode("after_run"))
  let releaseList!: () => void
  vi.mocked(guidanceService.list).mockReturnValueOnce(new Promise((resolve) => {
    releaseList = () => resolve({ messages: [] })
  }))
  const image = { base64: "aGVsbG8=", type: "image/png", name: "test.png" }
  const submission = queue.send("repeat this", [image])
  const settled = vi.fn()
  void submission.then(settled)
  try {
    await vi.waitFor(() => {
      flush()
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({ kind: "accepted" }))
      expect(guidanceService.list).toHaveBeenCalledTimes(2)
      expect(queue.busy).toBe(false)
      expect(queue.transcript).toHaveLength(1)
    })
  } finally {
    releaseList()
    await settle(() => submission)
  }
  const id = vi.mocked(guidanceService.send).mock.calls[0][1]
  expect(queue.transcript[0]).toMatchObject({
    mode: "after_run", message: { id, role: "user", content: "repeat this", images: [image] },
  })
  expect(queue.pending).toEqual([])
  expect(queue.transcript[0].message.id).toBe(id)
  await settle(() => setHistory([{ id: "older", role: "user", content: "repeat this", createdAt: "" }]))
  expect(queue.transcript[0].message.id).toBe(id)
  await settle(() => setHistory([{ id, role: "user", content: "repeat this", createdAt: "" }]))
  expect(queue.transcript).toEqual([])
})

it("keeps a late acknowledgement in its originating session and removes it on successful withdrawal", async () => {
  const [sessionId, setSessionId] = createSignal("s/1")
  await mount(sessionId)
  let acknowledge!: () => void
  vi.mocked(guidanceService.send).mockImplementationOnce((_session, id) => new Promise((resolve) => {
    acknowledge = () => resolve({ id, activation_pending: false })
  }))
  const submission = queue.send("queued")
  await vi.waitFor(() => {
    expect(guidanceService.send).toHaveBeenCalledOnce()
  })
  const id = vi.mocked(guidanceService.send).mock.calls[0][1]
  await settle(() => setSessionId("s/2"))
  acknowledge()
  await settle(() => submission)
  expect(queue.transcript).toEqual([])
  vi.mocked(guidanceService.list).mockResolvedValueOnce({
    messages: [{ id, text: "queued", created_at: "", mode: "after_round" }],
  })
  await settle(() => setSessionId("s/1"))
  expect(queue.transcript.map((item) => item.message.id)).toEqual([id])
  await vi.waitFor(() => {
    flush()
    expect(queue.pending.map((item) => item.id)).toEqual([id])
  })

  vi.mocked(guidanceService.cancel).mockResolvedValueOnce(undefined)
  await settle(() => queue.cancel(id))
  expect(guidanceService.cancel).toHaveBeenCalledExactlyOnceWith("s/1", id)
  expect(queue.transcript).toEqual([])
})

it("retains queued images if withdrawal loses the claim race", async () => {
  vi.mocked(guidanceService.list).mockResolvedValue({ messages: [{ id: "m", text: "", images: ["image"], created_at: "now" }] })
  vi.mocked(guidanceService.cancel).mockRejectedValueOnce(new Error("claimed"))
  await mount()
  await settle(async () => queue.cancel("m"))
  expect(queue.pending).toHaveLength(1)
  expect(queue.pending[0].images).toEqual(["image"])
  expect(queue.error).toContain("已经开始应用")
})

it("clears a previous withdrawal failure when the next withdrawal succeeds", async () => {
  vi.mocked(guidanceService.list).mockResolvedValue({ messages: [{ id: "m", text: "", images: ["image"], created_at: "now" }] })
  vi.mocked(guidanceService.cancel).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined)
  await mount()
  await settle(async () => queue.cancel("m"))
  expect(queue.error).toContain("已经开始应用")
  await settle(async () => queue.cancel("m"))
  expect(queue.pending).toHaveLength(0)
  expect(queue.error).toBeNull()
})

const versionRefusal = () => new ApiError("incompatible", 409, "", JSON.stringify({ session_id: "s/1",
  error: { code: "session_execution_incompatible" }, compatibility: { session_version: null, current_session_version: 1,
    status: "conflict", history_readable: true, execution_allowed: false,
    conflicts: [{ code: "unsupported_runtime_state_version", message: "Unsupported runtime" }] } }))
it("blocks guidance only for an explicit compatibility conflict", async () => {
  await mount(); observeSessionExecutionConflict("s/1", versionRefusal())
  await settle(async () => { expect((await queue.send("keep draft")).kind).toBe("blocked") })
  expect(guidanceService.send).not.toHaveBeenCalled()
})
it("records a typed guidance refusal without resending or marking the new request uncertain", async () => {
  await mount(); vi.mocked(guidanceService.send).mockRejectedValueOnce(versionRefusal())
  await settle(async () => { expect((await queue.send("keep draft")).kind).toBe("blocked") })
  await settle(async () => { expect((await queue.send("keep draft")).kind).toBe("blocked") })
  expect(guidanceService.send).toHaveBeenCalledTimes(1)
  expect(queue.hasUnconfirmed).toBe(false)
})

it("preserves an earlier uncertain guidance receipt after a later compatibility refusal", async () => {
  await mount(); vi.mocked(guidanceService.send).mockRejectedValueOnce(new Error("lost acknowledgement"))
  await settle(async () => { expect((await queue.send("same uncertain draft")).kind).toBe("unconfirmed") })
  const previous = sessionStorage.getItem("lotus-next.guidance-submission.s/1")
  vi.mocked(guidanceService.send).mockRejectedValueOnce(versionRefusal())
  await settle(async () => { expect((await queue.send("same uncertain draft")).kind).toBe("blocked") })
  expect(sessionStorage.getItem("lotus-next.guidance-submission.s/1")).toBe(previous)
  expect(queue.hasUnconfirmed).toBe(true)
  expect(guidanceService.send).toHaveBeenCalledTimes(2)
})


it.each([false, true])("restores a prior uncertain receipt when changed guidance is definitively incompatible (image=%s)", async (image) => {
  await mount()
  vi.mocked(guidanceService.send).mockRejectedValueOnce(new Error("lost acknowledgement"))
  await settle(async () => { expect((await queue.send("original uncertain draft")).kind).toBe("unconfirmed") })
  const first = vi.mocked(guidanceService.send).mock.calls[0]
  const previous = sessionStorage.getItem("lotus-next.guidance-submission.s/1")
  vi.mocked(guidanceService.send).mockRejectedValueOnce(versionRefusal())
  await settle(async () => { expect((await queue.send(image ? "original uncertain draft" : "changed draft", image ? [{ base64: "new-image" }] : [])).kind).toBe("blocked") })
  expect(vi.mocked(guidanceService.send).mock.calls[1][1]).not.toBe(first[1])
  expect(sessionStorage.getItem("lotus-next.guidance-submission.s/1")).toBe(previous)
  expect(queue.hasUnconfirmed).toBe(true)
  expect(guidanceService.send).toHaveBeenCalledTimes(2)
  clearSessionCompatibilityObservations()
  if (image) { unmount(); await mount() }
  await settle(async () => { expect((await queue.send("original uncertain draft")).kind).toBe("accepted") })
  expect(vi.mocked(guidanceService.send).mock.calls[2]).toEqual(first)
  expect(sessionStorage.getItem("lotus-next.guidance-submission.s/1")).toBeNull()
})

it("clears only pending after-run IDs and retains failed withdrawals for retry", async () => {
  const messages = [
    { id: "a", text: "open App Store", mode: "after_run" as const, created_at: "now" },
    { id: "b", text: "interject", mode: "after_round" as const, created_at: "now" },
    { id: "c", text: "open detail", mode: "after_run" as const, created_at: "now" },
    { id: "d", text: "legacy", created_at: "now" },
  ]
  vi.mocked(guidanceService.list).mockResolvedValue({ messages })
  vi.mocked(guidanceService.cancel).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("claimed"))
  await mount()
  await settle(() => queue.clearQueue())
  expect(vi.mocked(guidanceService.cancel).mock.calls).toEqual([["s/1", "a"], ["s/1", "c"]])
  expect(queue.pending.map((item) => item.id)).toEqual(["b", "c", "d"])
  expect(queue.error).toContain("1 条消息未能撤回")
  await settle(() => queue.clearQueue())
  expect(queue.error).toBeNull()
  expect(queue.pending.map((item) => item.id)).toEqual(["b", "d"])
})

it("binds an in-flight queue clear to its original session even across batches", async () => {
  const [id, setId] = createSignal("old")
  const messages = Array.from({ length: 6 }, (_, i) => ({
    id: String(i), text: "follow-up", mode: "after_run" as const, created_at: "now",
  }))
  vi.mocked(guidanceService.list).mockResolvedValue({ messages })
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  vi.mocked(guidanceService.cancel).mockImplementation(() => gate)
  await mount(id)
  const clearing = queue.clearQueue()
  flush()
  expect(queue.busy).toBe(true)
  await queue.clearQueue()
  setId("new")
  flush()
  await settle()
  expect(queue.pending).toEqual(messages)
  expect(queue.busy).toBe(true)
  await queue.clearQueue()
  expect(guidanceService.cancel).toHaveBeenCalledTimes(4)
  release()
  await settle(() => clearing)
  expect(vi.mocked(guidanceService.cancel).mock.calls).toEqual(messages.map((m) => ["old", m.id]))
  expect(queue.pending).toEqual(messages)
  expect(queue.busy).toBe(false)
  await settle(() => queue.clearQueue())
  expect(vi.mocked(guidanceService.cancel).mock.calls.slice(messages.length)).toEqual(messages.map((m) => ["new", m.id]))
  expect(queue.pending).toEqual([])
})
