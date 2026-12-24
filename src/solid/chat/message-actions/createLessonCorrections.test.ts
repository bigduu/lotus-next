import { createRoot, createSignal, flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { applyCorrection, listLessons, type LessonSource } from "@services/chat/lessonCorrections"
import type { MessageTarget } from "./createMessageActions"
import { createLessonCorrections } from "./createLessonCorrections"

vi.mock("@services/chat/lessonCorrections", () => ({ applyCorrection: vi.fn(), listLessons: vi.fn() }))
vi.mock("@services/api", () => ({ getBackendStorageScope: () => "local" }))

const target: MessageTarget = {
  key: "r", text: "answer",
  message: { id: "r", role: "assistant", type: "text", content: "answer", createdAt: "2026-10-22T00:00:00Z" },
}
const item: LessonSource = { target: "token", id: "id", scope: "project", title: "Original", pending: false, can_skip: true, can_withdraw: true }

function setup() {
  vi.clearAllMocks()
  const [session, setSession] = createSignal({ id: "session" })
  const [project, setProject] = createSignal("project")
  const ret = createRoot(dispose => ({ dispose, setSession, setProject, controller: createLessonCorrections(session, project, () => true) }))
  flush()
  return ret
}

it("discards stale previews and cannot submit a stale selection after a project change", async () => {
  const { controller, setSession, setProject, dispose } = setup()
  try {
    vi.mocked(listLessons).mockResolvedValue([item])
    const preview = controller.open(target)
    setSession({ id: "next" })
    flush()
    await preview
    expect(controller.panel).toBeNull()
    await controller.open(target)
    flush()
    controller.choose(controller.panel!.rows![0], "withdraw")
    setProject("other")
    flush()
    await controller.confirm()
    flush()
    expect(controller.panel).toBeNull()
    expect(applyCorrection).not.toHaveBeenCalled()
  } finally { dispose() }
})

it("requires a decision for one row, coalesces double clicks and preserves pending sync", async () => {
  const { controller, dispose } = setup()
  try {
    vi.mocked(listLessons).mockResolvedValue([item, { ...item, id: "second", target: "other", can_withdraw: false }])
    vi.mocked(applyCorrection).mockResolvedValueOnce("pending").mockResolvedValueOnce("withdrawn")
    await controller.open(target)
    flush()
    controller.choose(controller.panel!.rows![1], "withdraw")
    await controller.confirm()
    flush()
    expect(applyCorrection).not.toHaveBeenCalled()
    controller.choose(controller.panel!.rows![0], "withdraw")
    await Promise.all([controller.confirm(), controller.confirm()])
    flush()
    expect(applyCorrection).toHaveBeenCalledTimes(1)
    expect(controller.panel?.rows?.[0].result).toBe("pending")
    controller.choose(controller.panel!.rows![0], "withdraw")
    await controller.confirm()
    flush()
    expect(applyCorrection).toHaveBeenLastCalledWith("session", "r", "token", "withdraw")
    expect(controller.panel?.rows?.[0].result).toBe("withdrawn")
    expect(controller.panel?.rows?.[1].result).toBeUndefined()
  } finally { dispose() }
})

it("never infers permanent success from a transport error or a legacy response", async () => {
  const { controller, dispose } = setup()
  try {
    vi.mocked(listLessons).mockRejectedValueOnce(new Error("404")).mockResolvedValueOnce([item])
    await controller.open(target)
    flush()
    expect(controller.panel?.error).toBe("read")
    await controller.open(target)
    flush()
    vi.mocked(applyCorrection).mockRejectedValueOnce(new Error("offline"))
    controller.choose(controller.panel!.rows![0], "once")
    await controller.confirm()
    flush()
    expect(controller.panel?.error).toBe("write")
    expect(controller.panel?.rows?.[0].result).toBeUndefined()
  } finally { dispose() }
})

it.each(["read", "write"])("drops a pending %s when the session becomes busy", async phase => {
  const [allowed, setAllowed] = createSignal(true)
  const session = { id: "current", lifetime: "first" }
  const { controller, dispose } = createRoot(cleanup => ({
    controller: createLessonCorrections(() => session, () => null, allowed), dispose: cleanup,
  }))
  try {
    vi.mocked(listLessons).mockResolvedValue([item])
    vi.mocked(applyCorrection).mockResolvedValue("pending")
    let request = controller.open(target)
    if (phase === "write") {
      await request
      flush()
      controller.choose(controller.panel!.rows![0], "withdraw")
      request = controller.confirm()
    }
    setAllowed(false)
    flush()
    await request
    setAllowed(true)
    flush()
    expect(controller.panel).toBeNull()
    await controller.open(target)
    flush()
    expect(controller.panel?.rows).toHaveLength(1)
  } finally { dispose() }
})
