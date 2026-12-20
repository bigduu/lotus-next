import { request } from "./BambooSession"
import { isRecord } from "./messageProjection"

export type Trigger = { kind: "command" | "file"; from: number; to: number; filter: string }
export type Candidate = { kind: "file" | "skill" | "builtin"; id: string; label: string; detail?: string }
export function triggerAt(value: string, caret: number): Trigger | null {
  if (caret < 0 || caret > value.length) return null
  if (value.startsWith("/")) {
    if (caret !== value.length || /\s/.test(value)) return null
    return { kind: "command", from: 0, to: caret, filter: value.slice(1).toLowerCase() }
  }
  const match = /(?:^|[ \n(])@([^@\s]*)$/.exec(value.slice(0, caret))
  if (!match) return null
  return { kind: "file", from: caret - match[1].length - 1, to: caret, filter: match[1].toLowerCase() }
}
export function insertCandidate(value: string, trigger: Trigger, entry: Candidate) {
  const marker = entry.kind === "file" ? "@" + entry.id : entry.kind === "skill" ? "" : "/" + entry.id
  const space =
    entry.kind === "file" ? !/^\s/.test(value.slice(trigger.to)) : entry.kind === "builtin" && entry.id === "loop"
  const insert = marker + (space ? " " : "")
  return { text: value.slice(0, trigger.from) + insert + value.slice(trigger.to), caret: trigger.from + insert.length }
}
const valid = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && !/[\p{Cc}\p{Cs}]/u.test(value)
export function fileOptions(root: string, rows: unknown): Candidate[] {
  if (!valid(root) || !Array.isArray(rows)) throw Error()
  const prefix = root.replace(/\\/g, "/").replace(/\/+$/, "") + "/"
  const seen = new Set<string>(),
    result: Candidate[] = []
  for (const row of rows) {
    if (!isRecord(row) || row.is_directory !== false || !valid(row.path) || seen.has(row.path)) continue
    const path = row.path.replace(/\\/g, "/")
    if (!path.startsWith(prefix)) continue
    const relative = path.slice(prefix.length)
    if (relative.split("/").some((part) => !part || part.startsWith("."))) continue
    seen.add(row.path)
    result.push({ kind: "file", id: row.path, label: relative, detail: row.path })
    if (result.length === 500) break
  }
  return result
}
export async function files(base: string, workspace: string) {
  const response = await request(base + "/api/v1/workspace/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: workspace, max_depth: 3, max_entries: 500, include_hidden: false }),
  })
  return fileOptions(workspace, await response.json())
}
export async function skills(base: string): Promise<Candidate[]> {
  const data = await (await request(base + "/api/v1/skills", { headers: { "Cache-Control": "no-cache" } })).json()
  if (!Array.isArray(data?.skills)) throw Error()
  const entries: Candidate[] = [],
    seen = new Set<string>()
  for (const row of data.skills) {
    if (
      !isRecord(row) ||
      !valid(row.id) ||
      !valid(row.name) ||
      row.disabled === true ||
      row.enabled === false ||
      seen.has(row.id)
    )
      continue
    seen.add(row.id)
    // Only the callable catalog: never expose management-only rows or the prompt.
    entries.push({ kind: "skill", id: row.id, label: row.name, detail: "技能" })
  }
  return entries
}
