import { expect, it, vi } from "vitest"
import { evaluate, readExpression, validId, type Expression } from "./expression"

it("recomputes whole-pack costs from the selected sales volume and reserve percentage", () => {
  const ids = new Set(["cups", "reserve"])
  const target = readExpression(["ceil", ["/", ["*", "cups", ["+", 100, "reserve"]], 100]], ids)!
  const packs = readExpression(["ceil", ["/", target, 100]], ids)!
  const price = readExpression(["+", ["*", 650, ["floor", ["/", "packs", 2]]], ["*", 360, ["%", "packs", 2]]],
    new Set(["packs"]))!
  for (const [cups, reserve, expected, cost] of [[72, 10, 80, 360], [72, 50, 108, 650], [119, 10, 131, 650], [250, 0, 250, 1010]]) {
    const read = (id: string) => id === "cups" ? cups : reserve
    expect(evaluate(target, read)).toBe(expected)
    expect(evaluate(price, () => evaluate(packs, read)!)).toBe(cost)
  }
})

it("rejects unknown references, ambiguous identifiers and invalid operators or arities", () => {
  for (const id of ["a", "x".repeat(32), "Unit_price-2"]) expect(validId(id)).toBe(true)
  for (const id of ["", "1x", "x".repeat(33), " count", "x.y", "__proto__", "constructor", "prototype", "valueOf", "toString"]) {
    expect(validId(id)).toBe(false)
    expect(readExpression(id, new Set([id]))).toBeNull()
  }
  const malformed = [
    null, {}, false, "later", "x + 1", NaN, Infinity, [], ["abs"], ["abs", 2, 3], ["max", 1],
    ["+", 1, 2, 3], ["toString", 1], ["constructor", 1, 2], [["round"], 1], ["call", "x"], ["if", 1, 2],
    ["if", 1, 2, "later"], ["if", 0, ["+", "x", -Infinity], 1],
  ]
  for (const item of malformed) expect(readExpression(item, new Set(["x"]))).toBeNull()
})

it("counts references, literals and operations across both branches within a fixed budget", () => {
  const ids = new Set(["x"])
  let deep: Expression = "x"
  for (let i = 0; i < 7; i++) deep = ["abs", deep]
  expect(readExpression(deep, ids)).toEqual(deep)
  expect(readExpression(["abs", deep], ids)).toBeNull()
  let tree: Expression = 1
  for (let i = 0; i < 5; i++) tree = ["+", tree, tree]
  expect(readExpression(["abs", tree], ids)).not.toBeNull() // 64 nodes
  expect(readExpression(["+", tree, 1], ids)).toBeNull()
  expect(readExpression(["if", 1, 0, tree], ids)).toBeNull()
  const cyclic: Expression = ["ceil", 0]
  cyclic[1] = cyclic
  expect(readExpression(cyclic, ids)).toBeNull()
  expect(evaluate(cyclic, () => 1)).toBeNull()
})

it("returns numeric comparisons and only reads the selected branch", () => {
  const read = vi.fn((id: string) => id === "x" ? -2.6 : NaN)
  const value = readExpression(["if", "x", ["round", ["abs", "x"]], "unused"], new Set(["x", "unused"]))!
  expect(evaluate(value, read)).toBe(3)
  expect(read.mock.calls).toEqual([["x"], ["x"]])
  expect(evaluate(["if", 0, ["/", 1, 0], ["-", ["max", 5, 2], ["min", 3, 8]]], read)).toBe(2)
  for (const op of [">", "<", ">=", "<=", "=="] as const) {
    expect(evaluate([op, 2, 2], read)).toBe(op === ">" || op === "<" ? 0 : 1)
  }
  expect(evaluate(["<", -1, 0], read)).toBe(1)
  expect(evaluate([">", -1, 0], read)).toBe(0)
})

it("rejects non-finite values even inside otherwise finite comparisons", () => {
  const invalid: Expression[] = [
    ["%", 3, 0], ["/", 2, -0], ["*", Number.MAX_VALUE, 2], [">", ["/", 1, 0], 1], ["min", 2, "missing"],
  ]
  for (const expr of invalid) expect(evaluate(expr, () => NaN)).toBeNull()
})
