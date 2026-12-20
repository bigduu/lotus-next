import { describe, expect, it } from "vitest"
import { parseAnswerLayout } from "./answerLayout"

const metric = { type: "metric", field: "blocked" }
const tasks = { type: "tasks" }
const stack = (child: unknown) => ({ type: "stack", children: [child] })
const layout = { version: 2, source: "session.tasks", blocks: [
  { type: "row", children: [metric, stack({ type: "progress" })] }, { type: "breakdown" }, tasks,
] }

describe("read-only task layout", () => {
  it("preserves the order and nesting of a bounded layout", () => {
    expect(parseAnswerLayout(JSON.stringify(layout))).toEqual({ version: 2, blocks: layout.blocks })
  })
  it.each([
    { version: 3 }, { source: "other.tasks" }, { session_id: "foreign" }, { data: {} },
    { blocks: [] }, { blocks: [null] }, { blocks: [{ type: "button", onClick: "approve" }] },
    { blocks: [{ ...metric, value: 42 }] }, { blocks: [{ ...metric, field: "session" }] },
    { blocks: [{ type: "row", children: Array(5).fill(metric) }] }, { blocks: [stack(stack(stack(tasks)))] },
    { blocks: Array(17).fill(metric) }, { blocks: [tasks, stack(tasks)] }, { blocks: [tasks, { type: "html" }] },
  ])("rejects the entire invalid layout %#", change => {
    expect(parseAnswerLayout(JSON.stringify({ ...layout, ...change }))).toBeNull()
  })
})
