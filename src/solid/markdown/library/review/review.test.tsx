import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { mapHistoryMessagesToUi } from "@shared/store/appStore/slices/chatSessionSlice/messageMapping"
import { apiClient } from "@services/api"
import type { Message } from "@shared/types/chatMessages"
import { FileReviewContext } from "../../../chat/history/fileReviewContext"
import { englishMarkdownText as text } from "../../text"
import type { ReviewBlock } from "../schema"
import { ReviewView } from "./index"
import { readInlineDiff } from "./InlineDiff"
import { previewDocument } from "./preview"

const created_at = "2026-12-01T00:00:00Z"
function pair(name: string, content: string, cmd = "", image?: string) {
  return mapHistoryMessagesToUi("review", [
    { role: "assistant", id: "call", content: "", created_at, tool_calls: [
      { id: "tool", type: "function", function: { name, arguments: JSON.stringify({ cmd }) } },
    ] },
    { role: "tool", id: "result", tool_call_id: "tool", tool_success: true, content, created_at,
      content_parts: image ? [{ type: "image_url", image_url: { url: image } }] : undefined },
  ])
}
const patch = "@@ -1 +1 @@\n-old\n+<img src=x>"
const edit = (file_path: string, unified = patch) =>
  pair("Edit", JSON.stringify({ operation: "Edit", file_path, diff: { unified } }))
const dispose: (() => void)[] = []
afterEach(() => { for (const cleanup of dispose.splice(0)) cleanup() })

function mount(block: ReviewBlock, initial: Message[][] = [], sessionId?: string, compact = false) {
  const host = document.body.appendChild(document.createElement("div"))
  const [sources, change] = createSignal(initial)
  const review = vi.fn()
  const preview = vi.fn()
  const unmount = render(() => <FileReviewContext value={review}>
    <ReviewView text={text} block={block} compact={compact} workspace="/repo" sources={sources()} sessionId={sessionId} onPreviewImage={preview} />
  </FileReviewContext>, host)
  dispose.push(() => { unmount(); host.remove() })
  flush()
  return {
    host, review, preview,
    click(label: string) {
      const button = [...host.querySelectorAll("button")].find(button => button.textContent?.includes(label))
      expect(button, label).toBeDefined()
      button!.click()
      flush()
    },
    update(next: Message[][]) { change(next); flush() },
  }
}

it("shows only this reply and switches split, wrap and unified modes, preserving text", () => {
  const view = mount({ type: "diff", source: "turn.fileChanges", mode: "split" }, [
    edit("/repo/src/code.ts", "--- a//repo/src/code.ts\n+++ b//repo/src/code.ts\n" + patch),
    edit("src/code.ts", "+second"),
  ])
  expect(view.host.querySelectorAll(".lv-file")).toHaveLength(1)
  expect(view.host.querySelectorAll("table")).toHaveLength(2)
  expect(view.host.textContent).not.toContain("a//repo/")
  expect(view.host.textContent).toContain("<img src=x>")
  expect(view.host.querySelector("img")).toBeNull()
  view.click("Unified")
  expect(view.host.querySelectorAll('[role="table"]')).toHaveLength(2)
  view.click("Wrap")
  expect(view.host.querySelector(".whitespace-pre")).not.toBeNull()
  view.click("src/code.ts")
  expect(view.host.querySelector(".lv-patch")).toBeNull()
  view.update([])
  expect(view.host.textContent).toBe(text("ui_review_no_files"))
})

it("highlights only changed words in compact mode and keeps full review available", () => {
  const path = "/repo/src/app.ts"
  const unified = [
    "--- a/" + path, "+++ b/" + path, "@@ -9,3 +9,3 @@", " const timeout = 1500;",
    "-const retries = [2, 120];", "+const retries = [4, 130];", " const copy = '<img src=x>';", "",
  ].join("\n")
  const block = { type: "diff", source: "turn.fileChanges", mode: "split" } as const
  const files = [edit(path, unified)]
  expect(mount(block, files).host.querySelector(".lv-inline")).toBeNull()
  const view = mount(block, files, undefined, true)
  const lines = view.host.querySelector(".lv-lines")!
  expect([...lines.querySelectorAll("del")].map(mark => mark.textContent)).toEqual(["2", "120"])
  expect([...lines.querySelectorAll("ins")].map(mark => mark.textContent)).toEqual(["4", "130"])
  expect(lines.querySelector("[data-change] > span")?.textContent).toBe("10")
  expect(view.host.querySelector("img")).toBeNull()
  const content = () => lines.querySelector("[data-change] code")?.textContent
  view.click("Before")
  expect(content()).toBe("const retries = [2, 120];")
  view.click("After")
  expect(content()).toBe("const retries = [4, 130];")
  view.click(text("ui_review_changes"))
  expect(lines.querySelector("del")).not.toBeNull()
  view.host.querySelector("summary")!.click()
  view.click("Open in Review")
  expect(view.review).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file_path: path }))
  view.update([...files, edit(path, unified)])
  expect(view.host.querySelector(".lv-inline")).toBeNull()
  expect(view.host.querySelectorAll("table")).toHaveLength(2)
  view.update(files)
  expect(view.host.querySelector(".lv-inline")).not.toBeNull()
  view.update([])
  expect(view.host.textContent).toBe(text("ui_review_no_files"))
})

it("does not compact truncated evidence or ambiguous replacements", () => {
  const file = pair("Edit", JSON.stringify({ operation: "Edit", file_path: "a.ts", diff: { unified: patch, truncated: true } }))
  const view = mount({ type: "diff", source: "turn.fileChanges" }, [file], undefined, true)
  expect(view.host.querySelector(".lv-inline")).toBeNull()
  expect(view.host.textContent).toContain(text("truncated_4fb9aa6e"))
  for (const value of [
    patch + "\n" + patch, patch + "\n+extra", patch.replace("-1", "-2"), patch.replace("-1", "-1,3"),
    "@@ -1,2 +1,2 @@\n-a\n context\n+b", "@@ -1 +1 @@\n-a b\n+a  b",
    "@@ -1 +1 @@\n--- old\n+++ new", "@@ -1 +1 @@\n-" + "a.".repeat(80) + "\n+b",
  ]) expect(readInlineDiff(value)).toBeNull()
})

it("opens the full file from a nested path and labels capped display", () => {
  const view = mount({ type: "fileTree", source: "turn.fileChanges" }, [
    edit("/repo/src/view/code.ts", "+new\n".repeat(700)), edit("/repo/src/code.ts"),
  ])
  expect(view.host.querySelectorAll(".lv-folder")).toHaveLength(2)
  expect(view.host.querySelector(".lv-patch")).toBeNull()
  view.click("code.ts")
  expect(view.host.textContent).toContain(text("truncated_4fb9aa6e"))
  expect(view.host.querySelectorAll('[role="row"]')).toHaveLength(600)
  view.click("Open in Review")
  expect(view.review).toHaveBeenCalledWith(expect.objectContaining({ file_path: "/repo/src/view/code.ts" }))
})

it("shows only completed, untruncated Git results with the command and file headers", () => {
  const output = "diff --git a/a b/a\n--- a/a\n+++ b/a\n" + patch
  const git = (cmd: string, exit_code = 0, truncated = false) =>
    pair("exec_command", JSON.stringify({ output, exit_code, truncated }), cmd)
  const view = mount({ type: "diff", source: "turn.gitDiff" }, [
    edit("fake.ts"), git("git diff && ls"), git("git diff", 1), git("git diff", 0, true), git("echo git diff"),
  ])
  expect(view.host.textContent).toBe(text("ui_review_no_git"))
  view.update([git("git diff --cached -- src/a")])
  expect(view.host.textContent).toContain("git diff --cached -- src/a")
  expect(view.host.textContent).toContain("+++ b/a")
  expect(view.host.textContent).not.toContain("Open in Review")
})

it("previews only valid tool images and allows choosing two for comparison", () => {
  const first = "data:image/png;base64,AAAA"
  const second = "data:image/webp;base64,BBBB"
  const view = mount({ type: "gallery", source: "turn.images" }, [first, second, first, "https://invalid.example/remote.jpg"]
    .map(src => pair("view_image", "", "", src)))
  expect(view.host.querySelectorAll("img")).toHaveLength(2)
  view.click("Tool image 2")
  expect(view.preview).toHaveBeenCalledWith(second)
  view.click(text("compare_side_by_side_a17b7763"))
  expect([...view.host.querySelectorAll("img")].map(i => i.src)).toEqual([first, second])
  const select = view.host.querySelector("select")!
  select.value = "1"
  select.dispatchEvent(new Event("change", { bubbles: true }))
  flush()
  expect([...view.host.querySelectorAll("img")].map(i => i.src)).toEqual([second, second])
})

it("never loads saved attachments automatically and restricts explicit preview to the bound session", () => {
  const block = { type: "gallery", source: "turn.images" } as const
  const same = pair("view_image", "", "", "bamboo-attachment://review/asset-1")
  const foreign = pair("view_image", "", "", "bamboo-attachment://other/asset-1")
  expect(mount(block, [same]).host.textContent).toBe(text("ui_review_no_images"))
  const view = mount(block, [same, foreign], "review")
  expect(view.host.querySelectorAll("button")).toHaveLength(1)
  expect(view.host.querySelector("img")).toBeNull()
  view.click("Tool image 1")
  expect(view.preview).toHaveBeenCalledExactlyOnceWith(apiClient.resolveUrl("sessions/review/attachments/asset-1"))
  view.update([foreign])
  expect(view.host.textContent).toBe(text("ui_review_no_images"))
})

it("rebuilds a static page without resources, active content or navigations", () => {
  const html = `<base href="//untrusted"><meta http-equiv=refresh content="0;url=//untrusted">
  <style>@import '//untrusted'</style><main onclick="alert(1)" style="color: #157; background: url(//untrusted)">
  <h1>Report</h1><a href="//untrusted">Stats</a><form><input autofocus></form>
  <iframe srcdoc="<script>foo</script>"></iframe><script>alert(1)</script>
  <svg onload="alert(1)"></svg><img src="//untrusted">&lt;img src=x&gt;</main>`
  const { host, click } = mount({ type: "preview", source: "answer.html", html })
  const frame = host.querySelector("iframe")!
  expect(frame.getAttribute("sandbox")).toBe("")
  expect(frame.srcdoc).toContain("default-src 'none'")
  expect(frame.srcdoc).toContain("<h1>Report</h1><span>Stats</span>")
  expect(frame.srcdoc).toContain('style="color:#157"')
  expect(frame.srcdoc).toContain("&lt;img src=x&gt;")
  expect(frame.srcdoc).not.toMatch(/untrusted|onclick|<form|<input|<script|<img|<svg|<iframe/)
  expect(frame.width).toBe("1024")
  click(text("ui_review_phone"))
  expect(frame.width).toBe("375")
  expect(previewDocument("<p></p>".repeat(1100))).toBeNull()
  expect(previewDocument("<div>".repeat(64))).toBeNull()
  expect(previewDocument("<script>hello</script>")).toBeNull()
})
