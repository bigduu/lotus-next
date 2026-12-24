import { expect, test } from "vitest"
import { recentReferences } from "./references"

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
