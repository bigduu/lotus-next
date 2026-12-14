import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { agentClient, type CompactionHistory } from "@services/chat/AgentService"
import { resetBackendFeatures, setBackendFeatures } from "@/lib/backendFeatures"
import { CompactionHistoryPanel } from "./CompactionHistoryPanel"

const history = (id: string): CompactionHistory => ({
  session_id: id, revision: "rev-" + id, sources: [], versions: [], events: [],
  current: { content: "summary-" + id, updated_at: "2026-10-12T12:03:00Z", tokens: 40 },
  capabilities: { edit: true, reopen: true },
})
const host = document.createElement("div")
let dispose: () => void
afterEach(() => {
  dispose?.()
  host.remove()
  resetBackendFeatures()
  vi.restoreAllMocks()
})

function mount() {
  const [id, select] = createSignal("a")
  document.body.append(host)
  dispose = render(() => <CompactionHistoryPanel sessionId={id()} running={false} />, host)
  flush()
  return select
}

function open() {
  const details = host.querySelector("details")!
  details.open = true
  details.dispatchEvent(new Event("toggle"))
  flush()
}
async function visible(text: string) {
  await vi.waitFor(() => { flush(); expect(host.textContent).toContain(text) })
}

it("does not probe old servers or display a previous visit after navigation", async () => {
  let finish!: (value: CompactionHistory) => void
  const read = vi.spyOn(agentClient, "getCompactionHistory")
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ ...history("b"), capabilities: {} })
  const select = mount()
  expect(host.querySelector("details")).toBeNull()
  setBackendFeatures(["session_compaction_history"])
  flush()
  expect(read).not.toHaveBeenCalled()
  open()
  select("b")
  flush()
  await visible("summary-b")
  expect(read.mock.calls[0][1].aborted).toBe(true)
  finish(history("a"))
  await Promise.resolve()
  flush()
  expect(host.textContent).not.toContain("summary-a")
  expect(host.textContent).not.toContain("修正摘要")
})

it("keeps a failed edit visible and fences writes until reloading", async () => {
  setBackendFeatures(["session_compaction_history"])
  vi.spyOn(agentClient, "getCompactionHistory").mockResolvedValue(history("a"))
  const write = vi.spyOn(agentClient, "changeCompactionHistory").mockRejectedValue(new Error("stale"))
  mount()
  open()
  await visible("summary-a")
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find(node => node.textContent === name)!
  button("修正摘要").click()
  flush()
  const input = host.querySelector("textarea")!
  input.value = "correction"
  input.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  button("保存").click()
  await visible("无法确认最新状态")
  expect(input.value).toBe("correction")
  expect(button("保存").disabled).toBe(true)
  expect(write).toHaveBeenCalledWith("a", "rev-a", { action: "edit", content: "correction" })
  vi.mocked(agentClient.getCompactionHistory).mockResolvedValueOnce({ ...history("a"), revision: "rev-new" })
  button("刷新").click()
  await visible("上次修订尚未确认")
  await vi.waitFor(() => { flush(); expect(button("修正摘要").disabled).toBe(false) })
  button("修正摘要").click()
  flush()
  expect(host.querySelector("textarea")!.value).toBe("correction")
  button("保存").click()
  await visible("无法确认最新状态")
  expect(write).toHaveBeenLastCalledWith("a", "rev-new", { action: "edit", content: "correction" })
})
