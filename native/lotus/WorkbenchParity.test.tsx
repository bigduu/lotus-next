import { expect, test } from "nsh/test"
import { keyInput, samePage, verifiedDom, verifiedScreenshot } from "./BrowserTools"
import { parseDock, clampWidth } from "./WorkbenchLayout"
import { safeImageURL, moveTab } from "../lotus-kit"
import { projectEdits, validateChildren, changedFile } from "./ReviewSources"
import { readyVersion } from "./DesktopEngine"
import { managedOrigin, revokeEngine, sendRequest, streamSocket } from "./Transport"
const child = { id: "task", title: "Build", kind: "child", root_session_id: "main", workspace_path: "/app" }
const content = JSON.stringify({
  file_path: "App.ts",
  operation: "modify",
  diff: { unified: "--- old\n+++ new\n@@ -1 +1 @@\n-old\n+new" },
})
const call = { id: "op", function: { name: "Edit", arguments: "{}" } }
const assistant = { id: "a", role: "assistant", created_at: "2026-01-01", tool_calls: [call] }
const result = { id: "b", role: "tool", tool_call_id: "op", content }
function edits(...messages: unknown[]) {
  return projectEdits(child, { session_id: child.id, messages })
}
test("child edits require a unique, scoped descendant and the matching full history", () => {
  expect(validateChildren("main", [child])).toEqual([child])
  for (const item of [
    { ...child, id: "main" },
    { ...child, kind: "root" },
    { ...child, root_session_id: "other" },
    child,
  ])
    expect(() => validateChildren("main", [child, item])).toThrow()
  for (const history of [
    { session_id: "other", messages: [] },
    { session_id: "task", messages: [], is_delta: true },
  ])
    expect(() => projectEdits(child, history)).toThrow()
  const rows = edits(assistant, result, result)
  expect(rows.length).toBe(1)
  expect([rows[0].workspace, rows[0].source, rows[0].path, rows[0].plus, rows[0].minus]).toEqual([
    "/app",
    "Build",
    "App.ts",
    1,
    1,
  ])
})
test("hidden, failed, unpaired and sensitive tool evidence cannot surface in a parent review", () => {
  expect(edits(result)).toEqual([])
  for (const message of [
    { ...assistant, hidden_from_ui: true },
    { ...assistant, metadata: { hidden_from_ui: true } },
    { ...assistant, tool_calls: [{ ...call, function: { name: "Edit", arguments: "authorization" } }] },
  ])
    expect(edits(message, result)).toEqual([])
  for (const message of [
    { ...result, tool_success: false },
    { ...result, metadata: { hidden_from_ui: true } },
    { ...result, tool_call_id: "different" },
    { ...result, content: content.replace("App.ts", "api-key.ts") },
  ])
    expect(edits(assistant, message)).toEqual([])
  expect(changedFile({ id: "x", result: content, hidden: true })).toBe(null)
})
test("valid diffs longer than a transcript card remain reviewable", () => {
  const long = { ...result, content: content.replace("old", "x".repeat(19000)) }
  expect(edits(assistant, long).length).toBe(1)
  expect(edits(assistant, { ...result, content: content.replace("old", "y".repeat(1048576)) })).toEqual([])
})
test("tabs restore only known unique tools and reordering leaves the input unchanged", () => {
  const valid = { active: "review", tabs: ["review", "files", "details"], open: true, expanded: true }
  expect(parseDock(JSON.stringify(valid))).toEqual(valid)
  for (const fields of [
    { active: "browser" },
    { tabs: ["review", "review"] },
    { tabs: ["review", "unknown"] },
    { tabs: [] },
  ])
    expect(parseDock(JSON.stringify({ ...valid, ...fields }))).toEqual(parseDock(null))
  expect(moveTab(valid.tabs, "review", "details")).toEqual(["files", "details", "review"])
  expect(moveTab(valid.tabs, "not present", "details")).toEqual(["review", "files", "details"])
  expect([clampWidth(300, 208, 260), clampWidth(260, 340, 302), clampWidth(30, 208, 500)]).toEqual([260, 302, 208])
})
const page = {
  page_epoch: 3,
  active_tab_id: "tab-1",
  url: "https://example.org/",
  title: "Contents",
  can_go_back: false,
  can_go_forward: false,
  frame_seq: 5,
  viewport: { width: 20, height: 12 },
}
test("browser readbacks are bound to the active epoch, tab and profile", () => {
  const snapshot = { ...page, snapshot: "Contents" }
  expect(verifiedDom(page, snapshot).snapshot).toBe("Contents")
  for (const change of [{ page_epoch: 2 }, { active_tab_id: "other" }, { snapshot: 123 }])
    expect(() => verifiedDom(page, { ...snapshot, ...change } as typeof snapshot)).toThrow()
  for (const change of [
    { native_view_id: "other" },
    { active_tab_id: "other" },
    { page_epoch: 4 },
    { storage_shared: true },
  ])
    expect(samePage(page, { ...page, ...change })).toBe(false)
  expect(samePage(page, { ...page, frame_seq: 7 })).toBe(true)
})
test("screenshots reject stale, wrong type and invalid content", async () => {
  const metadata = { "X-Tab-Id": "tab-1", "X-Page-Epoch": "3", "Content-Type": "image/jpeg" }
  const data = new Uint8Array([255, 216, 255, 211, 255, 217])
  const jpg = await verifiedScreenshot(page, new Response(data, { headers: metadata }))
  expect(jpg.length).toBe(6)
  for (const headers of [
    metadata,
    { ...metadata, "X-Page-Epoch": "4" },
    { ...metadata, "X-Tab-Id": "tab-2" },
    { ...metadata, "Content-Type": "text/html" },
  ]) {
    let refused = false
    try {
      await verifiedScreenshot(page, new Response(headers === metadata ? "wrong" : data, { headers }))
    } catch {
      refused = true
    }
    expect(refused).toBe(true)
  }
})
test("composing keys are local, plain text and shortcuts stay distinct", () => {
  const modifiers = { control: false, platform: false, shift: false, alt: false }
  const input = { key: "好", modifiers, isComposing: false } as Parameters<typeof keyInput>[0]
  expect(keyInput(input)).toEqual({ kind: "type", text: "好" })
  expect(keyInput({ ...input, isComposing: true })).toBe(null)
  expect(keyInput({ ...input, key: "ArrowDown" })).toEqual({ kind: "key", key: "ArrowDown" })
})
test("inline image consent never admits paths or credentials", () => {
  for (const value of [
    "file:///tmp/test",
    "http://name:pass@host/path",
    "data:image/png;base64,xyz",
    "https://host/\na",
    "//host/image",
  ])
    expect(safeImageURL(value)).toBe(null)
  expect(safeImageURL("https://example.org/image")?.host).toBe("example.org")
})
test("managed mode rejects new REST and streams after shutdown", () => {
  expect(readyVersion("lotus-ready-v1 2026.12.4")).toBe("2026.12.4")
  for (const value of ["ready", "lotus-ready-v1 2026.12.4 xyz", "\nlotus-ready-v1 1.0.0"])
    expect(!!readyVersion(value)).toBe(false)
  revokeEngine()
  expect(() => sendRequest("http://localhost:49562/api/v1/bootstrap")).toThrow()
  expect(() => streamSocket("http://127.0.0.1:9562", "ws://127.0.0.1:49562/v2/stream")).toThrow()
  expect(() => sendRequest(managedOrigin + "/api/v1/sessions")).toThrow()
  expect(() => streamSocket(managedOrigin, managedOrigin.replace("http", "ws") + "/v2/stream")).toThrow()
})
