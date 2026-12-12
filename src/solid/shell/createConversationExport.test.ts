import { createRoot, createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { appStore } from "@shared/store/appStore/state"
import type { Message } from "@shared/types/chatMessages"
import { createConversationExport } from "./createConversationExport"

const downloads = vi.hoisted(() => ({
  downloadMarkdown: vi.fn(() => "Fixture.md"),
  downloadPdf: vi.fn(async () => "Fixture.pdf"),
}))
vi.mock("../chat/export/index", () => downloads)

const visible: Message[] = [{ id: "last", role: "user", content: "Latest", createdAt: "2026-09-01" }]
const session = { id: "session", title: "Fixture" }
const paged = { ...session, historyWindow: { startIndex: 1, messageIds: ["last"], beforeMessageId: "earlier" } }
let dispose: () => void
afterEach(() => { dispose(); vi.restoreAllMocks(); vi.clearAllMocks() })

function mount() {
  const scope = createRoot((cleanup) => {
    dispose = cleanup
    const [current, setCurrent] = createSignal(true)
    return { ...createConversationExport(), current, setCurrent }
  })
  flush()
  return scope
}

it("locks both formats immediately, aborts on cancellation and ignores a late result after retry", async () => {
  const job = mount()
  let release!: (messages: Message[]) => void
  const read = vi.spyOn(appStore.getState(), "readHistoryPrefix")
    .mockReturnValue(new Promise((resolve) => { release = resolve }))
  const first = job.start("markdown", paged, visible, job.current)
  await job.start("pdf", paged, visible, job.current)
  flush()
  expect(job.busy()).toBe(true)
  expect(read).toHaveBeenCalledTimes(1)
  job.dismiss()
  expect(read.mock.calls[0]![3]?.aborted).toBe(true)
  await job.start("pdf", session, visible, job.current)
  flush()
  const result = job.state()?.notice
  expect(result?.message).toContain("Fixture.pdf")
  release([])
  await first
  flush()
  expect(job.state()?.notice).toBe(result)
  expect(job.busy()).toBe(false)
  expect(downloads.downloadMarkdown).not.toHaveBeenCalled()
  expect(downloads.downloadPdf).toHaveBeenCalledTimes(1)
})

it("leaves another view untouched if the origin goes away before history resolves", async () => {
  const job = mount()
  const read = vi.spyOn(appStore.getState(), "readHistoryPrefix").mockResolvedValue([])
  const pending = job.start("markdown", paged, visible, job.current)
  flush()
  job.setCurrent(false)
  flush()
  await pending
  flush()
  expect(read.mock.calls[0]![3]?.aborted).toBe(true)
  expect(job.state()).toBeNull()
  expect(downloads.downloadMarkdown).not.toHaveBeenCalled()
})

it("reports a prefix failure without exporting partial history or leaking server details", async () => {
  const job = mount()
  vi.spyOn(appStore.getState(), "readHistoryPrefix").mockRejectedValue(new Error("PRIVATE_FIXTURE"))
  await job.start("markdown", paged, visible, job.current)
  flush()
  expect(job.state()?.notice?.kind).toBe("error")
  expect(job.state()?.notice?.message).not.toContain("PRIVATE_FIXTURE")
  expect(job.busy()).toBe(false)
  expect(downloads.downloadMarkdown).not.toHaveBeenCalled()
  await job.start("markdown", session, visible, job.current)
  flush()
  expect(job.state()?.notice?.message).toContain("Fixture.md")
})
