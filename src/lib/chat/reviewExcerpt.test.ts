import { expect, it } from "vitest"
import { groupSessionFileChanges } from "../sessionFileChanges"
import { reviewExcerpt } from "./reviewExcerpt"

function group(path: string, patch: string) {
  return groupSessionFileChanges([{
    id: "edit", payload: { operation: "Edit", file_path: path, diff: { unified: patch } },
  }])[0]
}

it("keeps surrounding lines and preserves punctuation inside a verified text replacement", () => {
  expect(reviewExcerpt(group("README.md", "--- a\n+++ b\n@@ -5,3 +5,4 @@\r\n heading\r\n--- a\r\n+++ b\r\n+more\r\n tail\r\n")))
    .toEqual({ kind: "text", before: "heading\n-- a\ntail", after: "heading\n++ b\nmore\ntail" })
})

it("only extracts literal button copy or a color from matching declarations", () => {
  expect(reviewExcerpt(group("New.tsx", '@@ -3 +3 @@\n-<Button size="sm">New</Button>\n+<Button size="sm">New chat</Button>')))
    .toEqual({ kind: "button", before: "New", after: "New chat" })
  expect(reviewExcerpt(group("styles.css", "@@ -4 +4 @@\n-  --accent: #fff;\n+  --accent: #2563EB;")))
    .toEqual({ kind: "color", before: "#fff", after: "#2563EB" })
  expect(reviewExcerpt(group("styles.css", "@@ -4 +4 @@\n-color: #fff;\n+color: url(file);"))).toBeNull()
  expect(reviewExcerpt(group("New.tsx", "@@ -4 +4 @@\n-<button>New</button>\n+<button>{text()}</button>"))).toBeNull()
  expect(reviewExcerpt(group("New.tsx", "@@ -4 +4 @@\n-<button>New</button>\n+<button disabled>Chat</button>"))).toBeNull()
  expect(reviewExcerpt(group("New.tsx", "@@ -4,2 +4,2 @@\n-<button>New</button>\n context\n+<button>Chat</button>"))).toBeNull()
})

it("falls back to the original diff if any part is missing, ambiguous or combined", () => {
  const patch = "@@ -1 +1 @@\n-old\n+new"
  for (const value of ["-old\n+new", "@@ -1,2 +1 @@\n-old\n+new", patch + "\n" + patch, patch + "\n…", patch + "\n+extra"]) {
    expect(reviewExcerpt(group("copy.txt", value))).toBeNull()
  }
  const item = group("copy.txt", patch)
  expect(reviewExcerpt({ ...item, truncated: true })).toBeNull()
  expect(reviewExcerpt({ ...item, changes: [...item.changes, ...item.changes] })).toBeNull()
  item.changes[0].payload.diff.removed_lines = 2
  expect(reviewExcerpt(item)).toBeNull()
})
