import { describe, expect, it } from "vitest"
import { parseComparison } from "./comparison"

const input = { version: 1, title: "Usage", columns: ["name", "count"], rows: [["A", 0]], bars: "count" }

describe("comparison schema", () => {
  it("accepts zero and an optional categorical column", () => {
    expect(parseComparison(JSON.stringify({ ...input, filter: "name" }))).toEqual({
      title: "Usage", columns: input.columns, rows: input.rows, bars: 1, filter: 0,
    })
  })
  it.each([
    { version: 2 }, { title: " " }, { columns: ["count", "count"] }, { columns: ["name", ""] },
    { columns: Array.from({ length: 9 }, (_, i) => String(i)) },
    { filter: "absent" }, { bars: ["count"] }, { rows: [] }, { rows: [["A"]] },
    { rows: [["A", -1]] }, { rows: [["A", "1"]] }, { rows: [["a".repeat(257), 1]] },
    { rows: Array(101).fill(["A", 1]) }, { rows: [[{}, 1]] }, { onClick: "doSomething()" },
  ])("rejects invalid schema %#", change => {
    expect(parseComparison(JSON.stringify({ ...input, ...change }))).toBeNull()
  })
  it("rejects malformed, non-finite and oversized sources", () => {
    expect(parseComparison("{")).toBeNull()
    expect(parseComparison(JSON.stringify(input).replace(",0", ",1e999"))).toBeNull()
    expect(parseComparison(" ".repeat(32768) + JSON.stringify(input))).toBeNull()
  })
})
