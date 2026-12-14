import { expect, it } from "vitest"
import { summaryDiff } from "./summaryDiff"

it("aligns unchanged lines and keeps repeated and blank lines in both versions", () => {
  const a = "header\nsame\nremove\n\nsame\nend"
  const b = "header\nsame\nadd\n\nsame\nanother\nend"
  const diff = summaryDiff(a, b)
  expect(diff.coarse).toBe(false)
  expect(diff.blocks.filter(x => x.kind !== "added").map(x => x.text).join("\n")).toBe(a)
  expect(diff.blocks.filter(x => x.kind !== "removed").map(x => x.text).join("\n")).toBe(b)
  expect(summaryDiff(a, a).blocks).toEqual([{ kind: "same", text: a }])
})

it("bounds long unrelated summaries without losing the last line", () => {
  const a = "a\n".repeat(30000)
  const b = "b\n".repeat(30000)
  const diff = summaryDiff(a, b)
  expect(diff.coarse).toBe(true)
  expect(diff.blocks).toHaveLength(3)
  expect(diff.blocks[1].text + "\n").toBe(b)
})
