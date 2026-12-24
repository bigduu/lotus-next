import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { mapHistoryMessagesToUi } from "@shared/store/appStore/slices/chatSessionSlice/messageMapping"
import { FileReviewContext } from "./fileReviewContext"
import { TurnResults } from "./TurnResults"

vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return { ChevronDown: Icon, FileDiff: Icon, Image: Icon, Maximize2: Icon }
})

function edit(id: string, file_path: string) {
  const created_at = "2026-12-01T00:00:00Z"
  return mapHistoryMessagesToUi("session", [
    { id: "call-" + id, created_at, role: "assistant", content: "", tool_calls: [
      { id, type: "function", function: { name: "Edit", arguments: "{}" } },
    ] },
    { id: "result-" + id, created_at, role: "tool", tool_call_id: id, tool_success: true,
      content: JSON.stringify({ file_path, operation: "Edit", diff: { unified: "@@ -1 +1 @@\n-before\n+after" } }) },
  ])
}

it("distinguishes duplicate names, totals repeated edits and opens the requested Review scope", () => {
  const host = document.createElement("div")
  const review = vi.fn()
  const [sources, update] = createSignal([
    edit("a", "/work/src/app.tsx"), edit("b", "/work/test/app.tsx"), edit("c", "test/app.tsx"),
  ])
  const dispose = render(() => <FileReviewContext value={review}>
    <TurnResults sources={sources()} workspace="/work" rowKey="reply"
      disclosure={{ isOpen: () => false, toggle: vi.fn() }} onPreviewImage={vi.fn()} />
  </FileReviewContext>, host)
  try {
    flush()
    const [source, test] = host.querySelectorAll("button")
    expect(source.textContent).toContain("src/app.tsx")
    expect(source.getAttribute("aria-description")).toBe("+1 −1")
    expect(test.textContent).toContain("test/app.tsx")
    expect(test.getAttribute("aria-description")).toBe("+2 −2")
    test.click()
    expect(review).toHaveBeenCalledWith(expect.objectContaining({ file_path: "/work/test/app.tsx" }))
    expect(review).toHaveBeenCalledOnce()
    update([])
    flush()
    expect(host.querySelector("button")).toBeNull()
  } finally { dispose() }
})
