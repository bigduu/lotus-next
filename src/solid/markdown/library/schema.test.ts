import { expect, it } from "vitest"
import { parseAnswerLayout } from "../answerLayout"
import { examples } from "./prompt"

function parse(...blocks: unknown[]) {
  return parseAnswerLayout(JSON.stringify({ version: 3, blocks }))
}
const stack = (child: unknown) => ({ type: "stack", children: [child] })
const task = { type: "kanban", source: "session.tasks" }

it("accepts every composer example alone and nested, never arbitrary attributes", () => {
  for (const block of examples) {
    expect(parse(block), JSON.stringify(block)).toMatchObject({ version: 3, blocks: [{ type: block.type, source: block.source }] })
    expect(parse(stack(block))).not.toBeNull()
    expect(parse({ ...block, onClick: "submit" })).toBeNull()
    expect(parse({ ...block, session_id: "other" })).toBeNull()
  }
})

it("keeps generated content and recorded evidence separate", () => {
  for (const block of [
    { type: "diff", source: "turn.fileChanges", patch: "@@ -1 +1 @@\n-x\n+y" },
    { type: "approval", source: "session.approval", decision: "allow_once" },
    { type: "testReport", source: "answer.data", passed: 3 },
    { type: "terminal", source: "turn.commands", command: "echo hello" },
    { type: "dashboard", source: "turn.events" },
    { type: "gallery", source: "turn.images", url: "file:///secret" },
    { type: "preview", source: "answer.html", html: "x".repeat(16001) },
    { type: "metric", source: "session.tasks", field: "unknown" },
    { type: "diff", source: "turn.gitDiff", mode: "apply" },
    { type: "diff", source: "answer.patch", patch: "not a diff" },
    { type: "diff", source: "answer.patch", patch: "@@ -1 +1 @@\n" + "+a\n".repeat(600) },
    { type: "fileTree", source: "turn.fileChanges", path: "." },
  ]) expect(parse(task, stack(block))).toBeNull()
  expect(parseAnswerLayout(JSON.stringify({ version: 3, blocks: [task], source: "session.tasks" }))).toBeNull()
})

it("shares a finite budget across the entire layout", () => {
  const leaf = { type: "metric", field: "total", source: "session.tasks" }
  expect(parse(...Array(16).fill(leaf))).not.toBeNull()
  expect(parse(...Array(15).fill(leaf), stack(leaf))).toBeNull()
  expect(parse(task, stack(task))).toBeNull()
  expect(parse(stack(stack(stack(leaf))))).toBeNull()
  expect(parse({ type: "row", children: Array(5).fill(leaf) })).toBeNull()
})
