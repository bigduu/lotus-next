import type { SessionFileChangeGroup } from "../sessionFileChanges"

export type ReviewExcerpt = {
  kind: "text" | "button" | "color"
  before: string
  after: string
}

// The tool result is a patch, not the working tree. Only preview one complete,
// small replacement. Never evaluate JSX, insert markup or apply a stylesheet.
export function reviewExcerpt(group: SessionFileChangeGroup): ReviewExcerpt | null {
  if (group.truncated || group.changes.length !== 1) return null
  const { diff } = group.changes[0].payload
  if (diff.truncated || diff.unified.length > 12_000) return null
  const lines = diff.unified.replace(/\r?\n$/, "").split(/\r?\n/)
  if (lines[0]?.startsWith("--- ") && lines[1]?.startsWith("+++ ")) lines.splice(0, 2)
  const header = /^@@ -[1-9]\d*(?:,(\d+))? \+[1-9]\d*(?:,(\d+))? @@(?: .*)?$/.exec(lines.shift() ?? "")
  if (!header || lines.length > 64) return null
  const before: string[] = []
  const after: string[] = []
  let context = 0
  for (const line of lines) {
    if (line.startsWith(" ")) context++
    else if (line.startsWith("-")) before.push(line.slice(1))
    else if (line.startsWith("+")) after.push(line.slice(1))
    else return null
  }
  if (!before.length || !after.length || context + before.length !== Number(header[1] ?? 1)
    || context + after.length !== Number(header[2] ?? 1)
    || (diff.added_lines !== undefined && after.length !== diff.added_lines)
    || (diff.removed_lines !== undefined && before.length !== diff.removed_lines)) return null

  if (/\.(md|txt|markdown)$/i.test(group.filePath)) {
    const original = lines.filter(line => line[0] !== "+").map(line => line.slice(1)).join("\n")
    const changed = lines.filter(line => line[0] !== "-").map(line => line.slice(1)).join("\n")
    if (!original.trim() || !changed.trim() || original === changed) return null
    return { kind: "text", before: original, after: changed }
  }
  if (before.length !== 1 || after.length !== 1
    || lines.indexOf("+" + after[0]) !== lines.indexOf("-" + before[0]) + 1) return null
  const button = /\.(html|tsx|jsx|vue|svelte)$/i.test(group.filePath)
  if (!button && !/\.(css|scss)$/i.test(group.filePath)) return null
  const pattern = button
    ? /^(\s*<[bB]utton(?:\s[^<>]*)?>)([^<>&{}]+)(<\/[bB]utton>\s*)$/
    : /^(\s*[\w-]+\s*:\s*)(#(?:[\da-f]{3}|[\da-f]{6}))(;\s*)$/i
  const a = pattern.exec(before[0])
  const b = pattern.exec(after[0])
  if (!a || !b || a[1] !== b[1] || a[3] !== b[3] || a[2].trim() === b[2].trim()) return null
  if (button && (a[1].trimStart()[1] !== a[3][2] || !a[2].trim() || !b[2].trim())) return null
  return { kind: button ? "button" : "color", before: a[2], after: b[2] }
}
