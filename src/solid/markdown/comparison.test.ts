import { describe, expect, it } from "vitest"
import { parseAnswerLayout } from "./answerLayout"

const input = { version: 1, title: "Usage", columns: ["name", "count"], rows: [["A", 0]], bars: "count" }

describe("comparison schema", () => {
  it("accepts zero and an optional categorical column", () => {
    expect(parseAnswerLayout(JSON.stringify({ ...input, filter: "name" }))).toEqual({
      version: 1, data: { title: "Usage", columns: input.columns, rows: input.rows, bars: 1, filter: 0 },
    })
  })
  it.each([
    { version: 2 }, { title: " " }, { columns: ["count", "count"] }, { columns: ["name", ""] },
    { columns: Array.from({ length: 9 }, (_, i) => String(i)) },
    { filter: "absent" }, { bars: ["count"] }, { rows: [] }, { rows: [["A"]] },
    { rows: [["A", -1]] }, { rows: [["A", "1"]] }, { rows: [["a".repeat(257), 1]] },
    { rows: Array(101).fill(["A", 1]) }, { rows: [[{}, 1]] }, { onClick: "doSomething()" },
  ])("rejects invalid schema %#", change => {
    expect(parseAnswerLayout(JSON.stringify({ ...input, ...change }))).toBeNull()
  })
  it("rejects malformed, non-finite and oversized sources", () => {
    expect(parseAnswerLayout("{")).toBeNull()
    expect(parseAnswerLayout(JSON.stringify(input).replace(",0", ",1e999"))).toBeNull()
    expect(parseAnswerLayout(" ".repeat(32768) + JSON.stringify(input))).toBeNull()
  })
})
