import { expect, it } from "vitest"
import { mapHistoryMessagesToUi } from "@shared/store/appStore/slices/chatSessionSlice/messageMapping"
import type { Message } from "@shared/types/chatMessages"
import { turnResults } from "./collectTurnResults"
import { buildDisplayItems, buildRenderItems } from "./historyProjection"

const created_at = "2026-12-01T00:00:00Z"
const output = (file_path: string) => JSON.stringify({ operation: "Edit", file_path, diff: { unified: "@@ -1 +1 @@\n-x\n+y" } })
function pair(id: string, name: string, content: string, image?: string) {
  return mapHistoryMessagesToUi("test", [
    { role: "assistant", id: "call-" + id, content: "", created_at, tool_calls: [
      { id, type: "function", function: { name, arguments: "{}" } },
    ] },
    { role: "tool", id: "result-" + id, tool_call_id: id, tool_success: true, content, created_at,
      content_parts: image ? [{ type: "image_url", image_url: { url: image } }] : undefined },
  ])
}

it("keeps separate committed answers isolated even without an intervening user message", () => {
  const final = (id: string): Message => ({ role: "assistant", type: "text", content: id, id, phase: "final_answer", createdAt: created_at })
  const history = buildRenderItems([
    { role: "user", content: "Update", id: "ask", createdAt: created_at },
    ...pair("call", "Edit", output("one.ts")), final("first"),
    ...pair("call", "Write", output("two.ts")), final("second"),
  ])
  const items = buildDisplayItems(history, false)
  const resultIds = items.flatMap(item => item.kind === "msg" && item.resultSources
    ? [[item.m.id, ...turnResults(item.resultSources, "/app").map(entry => entry.id)]] : [])
  expect(resultIds).toEqual([["first", "file:/app/one.ts"], ["second", "file:/app/two.ts"]])
  expect(history.some(item => "resultSources" in item)).toBe(false)
})

it("only promotes paired, public, successful tool output and safe, distinct images", () => {
  const src = "data:image/png;base64,AAAA"
  const hidden = pair("private", "view_image", "private", src)
  const result = hidden[1]
  if (result.role !== "assistant" || result.type !== "tool_result") throw new Error("Expected tool result")
  result.result.display_preference = "Hidden"
  const error = pair("error", "Edit", output("failed.ts"))
  Object.assign(error[1], { isError: true })
  const duplicate = [...pair("same", "Edit", output("one.ts")), ...pair("same", "Read", output("two.ts"))]
  expect(turnResults([
    hidden, error, duplicate, pair("read", "Read", output("forged.ts"), src),
    pair("other", "view_image", "", "https://example.test/foreign.png"),
    pair("svg", "view_image", "", "data:image/svg+xml;base64,AAAA"),
    pair("bad", "Write", "not a patch"), pair("orphan", "Edit", output("missing.ts")).slice(1),
  ])).toEqual([])
  const results = turnResults([pair("a", "Edit", output("src/a.ts")), pair("b", "Write", output("/app/src/a.ts")),
    pair("c", "view_image", "", src), pair("d", "view_image", "", src)], "/app")
  expect(results).toMatchObject([
    { kind: "file", group: { filePath: "/app/src/a.ts", addedLines: 2, removedLines: 2 } },
    { kind: "image", src },
  ])
})
