import { expect, test } from "vitest"
import { containsFilePath, recentReferences } from "./references"

test("limited composer history is scoped and prefers the newest source for duplicates", () => {
  const history = recentReferences()
  const file = { path: "/a.docx", local: true }
  history.remember("a", [{path:file.path}, {path:"bad\npath"}, {path:"/b"}])
  history.remember("a", [file])
  expect(history.read("a")).toEqual([file, {path:"/b"}])
  expect(history.read("b")).toEqual([])
  history.remember("a", Array.from({length:13}, (_, i) => ({path:"/" + i})))
  expect(history.read("a")).toHaveLength(12)
  expect(recentReferences().read("a")).toEqual([])
})

test("offers analysis for pasted paths, not ordinary links or slash commands", () => {
  for (const value of ["请分析C:\\临时 文件\\内容", "See @/home/docs/a.txt", "Read \\\\server\\folder", "Files.ZIP"]) {
    expect(containsFilePath(value)).toBe(true)
  }
  for (const value of ["Hi", "/loop 1m test", "See https://example.com/docs/guide"]) {
    expect(containsFilePath(value)).toBe(false)
  }
})
