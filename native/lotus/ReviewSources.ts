import { parseConversationHistory } from "./ConversationHistory"
import { isRecord } from "./messageProjection"
import type { SessionItem } from "./BambooChat"
import { safeId, requireRecord, type withPanel } from "./WorkbenchParts"

interface Evidence {
  id: string
  result?: string
  failed?: boolean
  hidden?: boolean
}
export function changedFile(call: Evidence) {
  if (
    call.failed ||
    call.hidden ||
    !call.result ||
    !call.result.trimStart().startsWith("{") ||
    call.result.length > 1_048_576
  )
    return null
  try {
    const data = JSON.parse(call.result)
    if (
      typeof data.file_path !== "string" ||
      !data.file_path ||
      typeof data.operation !== "string" ||
      typeof data.diff?.unified !== "string" ||
      !data.diff.unified ||
      data.display_preference === "Hidden"
    )
      return null
    const lines = (data.diff.unified as string).split("\n")
    return {
      id: call.id,
      path: data.file_path as string,
      operation: data.operation as string,
      lines,
      partial: data.diff.truncated === true,
      plus: lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
      minus: lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length,
    }
  } catch {
    return null
  }
}
export type Edit = NonNullable<ReturnType<typeof changedFile>> & { source: string; workspace: string }
export function projectEdits(child: SessionItem, history: unknown) {
  const edits: Edit[] = []
  parseConversationHistory({ base: "", session: child.id }, history, (call, result, index) => {
    const edit = changedFile({ id: JSON.stringify([child.id, child.created_at, call.id, index]), result })
    if (edit) edits.push({ ...edit, source: child.title || child.id, workspace: child.workspace_path || "" })
  })
  return edits
}
export function validateChildren(root: string, rows: SessionItem[]) {
  const seen = new Set([root])
  for (const row of rows) {
    requireRecord(
      row?.kind === "child" &&
        row.root_session_id === root &&
        typeof row.id === "string" &&
        row.id.length > 0 &&
        !seen.has(row.id),
    )
    seen.add(row.id)
  }
  return rows
}

/** Read the persisted descendant index, including nested agents. No arbitrary session references from a tool result. */
export async function loadEdits(io: ReturnType<typeof withPanel>) {
  const children: SessionItem[] = []
  let incomplete = false
  do {
    const page = await io.read<{ sessions: SessionItem[]; total: number; offset: number }>(
      io.root +
        "sessions?limit=200&offset=" +
        children.length +
        "&kind=child&root_session_id=" +
        safeId(io.ref.session),
      { cache: "no-store" },
    )
    requireRecord(
      Array.isArray(page.sessions) &&
        page.sessions.length <= 200 &&
        Number.isSafeInteger(page.total) &&
        page.offset === children.length,
    )
    children.push(...page.sessions)
    if (children.length >= page.total) break
    if (!page.sessions.length || children.length >= 1000) {
      incomplete = true
      break
    }
  } while (io.alive())
  validateChildren(io.ref.session, children)
  const edits: Edit[][] = []
  let n = 0
  async function read() {
    while (io.alive() && n < children.length) {
      const i = n++,
        child = children[i]
      try {
        const history = await io.read<unknown>(io.root + "history/" + safeId(child.id), { cache: "no-store" })
        const files = projectEdits(child, history)
        if (isRecord(history) && history.truncated === true) incomplete = true
        edits[i] = files
      } catch {
        incomplete = true
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(children.length, 3) }, read))
  return { edits: edits.flat(), incomplete }
}
